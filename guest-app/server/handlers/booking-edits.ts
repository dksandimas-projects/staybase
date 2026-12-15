import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { adminDb } from "../lib/firebase-admin";
import {
  ApproveBookingEditRequestSchema,
  BOOKING_EDIT_ALLOWED_STATUSES,
  BOOKING_OCCUPYING_STATUSES,
  CreateBookingEditRequestSchema,
  RejectBookingEditRequestSchema,
  WithdrawBookingEditRequestSchema,
  computeReservationActualDateRange,
  formatBookingEditDiffSummary,
  redateBreakfastSelections,
  redateOtherAddOnSelections,
  roundToTwoDecimals,
  type BookingEditChanges,
  type BookingEditSnapshot,
  type BreakfastSelectionEntry,
  type OtherAddOnSelectionEntry,
  type PaymentCorrectionChanges,
  type PaymentCorrectionSnapshot,
} from "@spark-inn/shared";
import {
  buildServerAuditEntry,
  serverAuditActor,
  stageServerAuditRow,
} from "../lib/audit-writer";
import { BookingValidationError } from "../lib/bookingValidationError";
import { resolveStaffDisplayName } from "../lib/staffNames";
import { buildReservationEmailView, sendBookingTrigger } from "./email";

function toYmd(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
  }
  if (typeof (value as any).toDate === "function") {
    return (value as any).toDate().toISOString().slice(0, 10);
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return "";
}

function parseYmdToDate(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function countNights(checkInYmd: string, checkOutYmd: string): number {
  const start = parseYmdToDate(checkInYmd).getTime();
  const end = parseYmdToDate(checkOutYmd).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return Math.round((end - start) / 86_400_000);
}

function datesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function getStaffInfo(req: any): { uid: string; role: "front-desk" | "admin"; email: string } {
  const staff = req.staff || {};
  return {
    uid: String(staff.uid || ""),
    role: staff.role === "admin" ? "admin" : "front-desk",
    email: String(staff.email || ""),
  };
}

export async function handleCreateBookingEditRequest(req: any, res: any) {
  const staff = getStaffInfo(req);
  if (!staff.uid) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  const parsed = CreateBookingEditRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      error: parsed.error.issues[0]?.message || "Invalid edit request payload.",
    });
  }

  const data = parsed.data;
  if (data.applyImmediately && staff.role !== "admin") {
    return res.status(403).json({
      success: false,
      error: "Forbidden: only administrators can apply edits immediately.",
    });
  }

  try {
    const staffName = (await resolveStaffDisplayName(staff.uid)) || staff.email || "Staff";
    const requestRef = adminDb.collection("bookingEditRequests").doc();
    const now = new Date();
    const nowTs = Timestamp.fromDate(now);
    const todayKey = now.toISOString().slice(0, 10);

    let resultPayload: {
      requestId: string;
      status: "pending" | "approved";
      appliedImmediately: boolean;
      emailBookingId?: string;
      reservationId?: string | null;
      notifyGuest?: boolean;
    } = {
      requestId: requestRef.id,
      status: data.applyImmediately ? "approved" : "pending",
      appliedImmediately: Boolean(data.applyImmediately),
    };

    await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(data.bookingId);
      const bookingSnap = await transaction.get(bookingRef);
      if (!bookingSnap.exists) {
        throw new BookingValidationError("Booking not found.", 404);
      }

      const booking = bookingSnap.data() || {};
      const status = String(booking.status || "");
      if (!(BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(status)) {
        throw new BookingValidationError(
          `Bookings with status "${status}" cannot be edited.`,
          400
        );
      }

      const pendingQuery = adminDb
        .collection("bookingEditRequests")
        .where("bookingId", "==", data.bookingId)
        .where("status", "==", "pending")
        .limit(1);
      const pendingSnap = await transaction.get(pendingQuery);
      if (!pendingSnap.empty) {
        throw new BookingValidationError(
          "This booking already has a pending edit request. Withdraw or resolve it first.",
          409
        );
      }

      const reservationId = typeof booking.reservationId === "string" && booking.reservationId
        ? booking.reservationId
        : null;

      // Pre-read payment doc (and its attributed booking if different from open room) before any branch writes (FOL-03)
      let preReadPaymentRef: FirebaseFirestore.DocumentReference | null = null;
      let preReadPaymentSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      let preReadAttributedBookingRef: FirebaseFirestore.DocumentReference | null = null;
      let preReadAttributedBookingSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      if (data.kind === "payment-correction") {
        const paymentChanges = data.changes as PaymentCorrectionChanges;
        preReadPaymentRef = adminDb.doc(paymentChanges.paymentPath);
        preReadPaymentSnap = await transaction.get(preReadPaymentRef);
        const attrBookingId = preReadPaymentSnap.exists
          ? String((preReadPaymentSnap.data() || {}).bookingId || "").trim()
          : "";
        if (attrBookingId && attrBookingId !== data.bookingId) {
          preReadAttributedBookingRef = adminDb.collection("bookings").doc(attrBookingId);
          preReadAttributedBookingSnap = await transaction.get(preReadAttributedBookingRef);
        }
      }

      if (data.kind === "booking-edit") {
        const changes = data.changes as BookingEditChanges;
        const currentCheckIn = toYmd(booking.checkIn);
        const currentCheckOut = toYmd(booking.checkOut);
        const targetCheckIn = changes.checkIn ?? currentCheckIn;
        const targetCheckOut = changes.checkOut ?? currentCheckOut;
        const targetNights = countNights(targetCheckIn, targetCheckOut);
        if (targetNights < 1) {
          throw new BookingValidationError("Check-out date must be after check-in date.", 400);
        }

        const currentRoomId = String(booking.roomId || "");
        const targetRoomId = changes.roomId ?? currentRoomId;
        const roomOrDatesChanged =
          targetRoomId !== currentRoomId ||
          targetCheckIn !== currentCheckIn ||
          targetCheckOut !== currentCheckOut;

        let targetRoomNumber = String(booking.roomNumber || "");
        let targetRoomType = changes.roomType ?? String(booking.roomType || "");

        // Pre-read all docs needed before any writes (FOL-03)
        let targetRoomSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let overlapSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let blockSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let reservationSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let resChildrenSnap: FirebaseFirestore.QuerySnapshot | null = null;

        if (roomOrDatesChanged) {
          targetRoomSnap = await transaction.get(adminDb.collection("rooms").doc(targetRoomId));
          if (!targetRoomSnap.exists) {
            throw new BookingValidationError("Target room not found.", 404);
          }
          const targetRoom = targetRoomSnap.data() || {};
          if (targetRoom.isActive === false) {
            throw new BookingValidationError("Target room is inactive.", 400);
          }
          targetRoomNumber = String(targetRoom.roomNumber || targetRoomNumber);
          if (!changes.roomType && targetRoom.type) {
            targetRoomType = String(targetRoom.type);
          }

          overlapSnap = await transaction.get(
            adminDb
              .collection("bookings")
              .where("roomId", "==", targetRoomId)
              .where("status", "in", BOOKING_OCCUPYING_STATUSES)
          );
          blockSnap = await transaction.get(
            adminDb
              .collection("roomBlocks")
              .where("roomId", "==", targetRoomId)
              .where("status", "==", "active")
          );
        }

        if (reservationId) {
          reservationSnap = await transaction.get(
            adminDb.collection("reservations").doc(reservationId)
          );
          resChildrenSnap = await transaction.get(
            adminDb.collection("bookings").where("reservationId", "==", reservationId)
          );
        }

        if (roomOrDatesChanged && overlapSnap && blockSnap) {
          for (const docSnap of overlapSnap.docs) {
            if (docSnap.id === data.bookingId) continue;
            const other = docSnap.data() || {};
            const oStart = toYmd(other.checkIn);
            const oEnd = toYmd(other.checkOut);
            if (oStart && oEnd && datesOverlap(targetCheckIn, targetCheckOut, oStart, oEnd)) {
              throw new BookingValidationError(
                "Target room already has a conflicting booking in that date range.",
                409
              );
            }
          }
          for (const blockDoc of blockSnap.docs) {
            const b = blockDoc.data() || {};
            const bStart = toYmd(b.startDate || b.fromDate);
            const bEnd = toYmd(b.endDate || b.toDate);
            if (bStart && bEnd && datesOverlap(targetCheckIn, targetCheckOut, bStart, bEnd)) {
              throw new BookingValidationError(
                "Target room is blocked for that date range.",
                409
              );
            }
          }
        }

        const currentTotalPrice = roundToTwoDecimals(Number(booking.totalPrice || 0));
        const nextTotalPrice =
          changes.totalPriceOverride !== undefined && changes.totalPriceOverride !== null
            ? roundToTwoDecimals(changes.totalPriceOverride)
            : currentTotalPrice;

        const currentAdults = Number.isFinite(Number(booking.numAdults))
          ? Math.floor(Number(booking.numAdults))
          : Math.max(1, Math.floor(Number(booking.numGuests) || 1));
        const currentChildren = Math.max(0, Math.floor(Number(booking.numChildren) || 0));
        const currentExtraBeds = Math.max(0, Math.floor(Number(booking.extraBedCount) || 0));

        const nextAdults = changes.numAdults ?? currentAdults;
        const nextChildren = changes.numChildren ?? currentChildren;
        const nextExtraBeds = changes.extraBedCount ?? currentExtraBeds;

        const beforeSnapshot: BookingEditSnapshot = {
          guestName: String(booking.guestName || ""),
          guestEmail: String(booking.guestEmail || ""),
          guestPhone: String(booking.guestPhone || ""),
          checkIn: currentCheckIn,
          checkOut: currentCheckOut,
          roomId: currentRoomId,
          roomNumber: String(booking.roomNumber || ""),
          roomType: String(booking.roomType || ""),
          numAdults: currentAdults,
          numChildren: currentChildren,
          extraBedCount: currentExtraBeds,
          totalPrice: currentTotalPrice,
        };

        const afterSnapshot: BookingEditSnapshot = {
          guestName: changes.guestName ?? beforeSnapshot.guestName,
          guestEmail: changes.guestEmail ?? beforeSnapshot.guestEmail,
          guestPhone: changes.guestPhone ?? beforeSnapshot.guestPhone,
          checkIn: targetCheckIn,
          checkOut: targetCheckOut,
          roomId: targetRoomId,
          roomNumber: targetRoomNumber,
          roomType: targetRoomType,
          numAdults: nextAdults,
          numChildren: nextChildren,
          extraBedCount: nextExtraBeds,
          totalPrice: nextTotalPrice,
        };

        const priceDelta = roundToTwoDecimals(nextTotalPrice - currentTotalPrice);

        const requestDoc = {
          id: requestRef.id,
          kind: "booking-edit",
          bookingId: data.bookingId,
          bookingRef: String(booking.bookingRef || ""),
          reservationId,
          reservationRef: booking.reservationRef ? String(booking.reservationRef) : null,
          roomNumber: String(booking.roomNumber || ""),
          status: data.applyImmediately ? "approved" : "pending",
          reason: data.reason,
          before: beforeSnapshot,
          after: afterSnapshot,
          changes,
          priceDelta,
          requestedBy: staff.uid,
          requestedByName: staffName,
          requestedAt: now.toISOString(),
          resolvedBy: data.applyImmediately ? staff.uid : null,
          resolvedByName: data.applyImmediately ? staffName : null,
          resolvedAt: data.applyImmediately ? now.toISOString() : null,
          rejectionReason: null,
          notifyGuest: Boolean(data.notifyGuest),
          createdAt: nowTs,
          updatedAt: nowTs,
        };

        if (data.applyImmediately) {
          const datesChanged = targetCheckIn !== currentCheckIn || targetCheckOut !== currentCheckOut;
          const bookingUpdate: Record<string, unknown> = {
            guestName: afterSnapshot.guestName,
            guestEmail: afterSnapshot.guestEmail,
            guestPhone: afterSnapshot.guestPhone,
            roomId: targetRoomId,
            roomNumber: targetRoomNumber,
            roomType: targetRoomType,
            numAdults: nextAdults,
            numChildren: nextChildren,
            extraBedCount: nextExtraBeds,
            numGuests: nextAdults + nextChildren,
            totalPrice: nextTotalPrice,
            updatedAt: nowTs,
            handledBy: staff.uid,
            editHistory: FieldValue.arrayUnion({
              requestId: requestRef.id,
              kind: "booking-edit",
              reason: data.reason,
              priceDelta,
              summary: buildEditSummary(beforeSnapshot, afterSnapshot),
              requestedBy: staff.uid,
              requestedByName: staffName,
              approvedBy: staff.uid,
              approvedByName: staffName,
              approvedAt: now.toISOString(),
            }),
          };

          if (datesChanged) {
            bookingUpdate.checkIn = Timestamp.fromDate(parseYmdToDate(targetCheckIn));
            bookingUpdate.checkOut = Timestamp.fromDate(parseYmdToDate(targetCheckOut));
            bookingUpdate.numNights = targetNights;

            const paidAmount = Math.max(0, Number(booking.paidAmount || 0));
            const redatedBreakfast = redateBreakfastSelections({
              mode: "reschedule",
              window: { checkIn: targetCheckIn, checkOut: targetCheckOut },
              today: todayKey,
              selections: (booking.breakfastSelections || {}) as Record<string, BreakfastSelectionEntry>,
              paidAmount,
            });
            const redatedOtherAddOns = redateOtherAddOnSelections({
              mode: "reschedule",
              window: { checkIn: targetCheckIn, checkOut: targetCheckOut },
              today: todayKey,
              selections: (booking.otherAddOnSelections || {}) as Record<string, OtherAddOnSelectionEntry[]>,
              paidAmount,
            });

            bookingUpdate.breakfastSelections = redatedBreakfast.selections;
            bookingUpdate.breakfastTotal = redatedBreakfast.total;
            bookingUpdate.hasAnyBreakfast = redatedBreakfast.total > 0;
            bookingUpdate.otherAddOnSelections = redatedOtherAddOns.selections;
            bookingUpdate.otherAddOnTotal = redatedOtherAddOns.total;
            bookingUpdate.hasAnyOtherAddOns = redatedOtherAddOns.total > 0;
          }

          transaction.update(bookingRef, bookingUpdate);

          if (status === "checked-in" && targetRoomId !== currentRoomId) {
            if (currentRoomId) {
              transaction.update(adminDb.collection("rooms").doc(currentRoomId), {
                status: "available",
                updatedAt: nowTs,
              });
            }
            transaction.update(adminDb.collection("rooms").doc(targetRoomId), {
              status: "occupied",
              updatedAt: nowTs,
            });
          }

          if (reservationId && reservationSnap?.exists && resChildrenSnap) {
            const childUpdates = resChildrenSnap.docs.map((childDoc) => {
              const childData = childDoc.data() || {};
              if (childDoc.id === data.bookingId) {
                return {
                  status: String(childData.status || ""),
                  checkIn: targetCheckIn,
                  checkOut: targetCheckOut,
                  totalPrice: nextTotalPrice,
                };
              }
              return {
                status: String(childData.status || ""),
                checkIn: toYmd(childData.checkIn),
                checkOut: toYmd(childData.checkOut),
                totalPrice: Number(childData.totalPrice || 0),
              };
            });

            const activeChildren = childUpdates.filter((c) => c.status !== "cancelled");
            const newResTotal = roundToTwoDecimals(
              activeChildren.reduce((sum, c) => sum + c.totalPrice, 0)
            );
            const resData = reservationSnap.data() || {};
            const actualDateRange = computeReservationActualDateRange(
              toYmd(resData.checkIn) || targetCheckIn,
              toYmd(resData.checkOut) || targetCheckOut,
              activeChildren.map((c) => ({
                checkIn: c.checkIn,
                checkOut: c.checkOut,
              }))
            );

            transaction.update(adminDb.collection("reservations").doc(reservationId), {
              totalPrice: newResTotal,
              actualDateRange,
              updatedAt: nowTs,
            });
          }

          const actor = serverAuditActor(staff, staffName);
          const auditEntry = buildServerAuditEntry({
            action: "bookings.edit-approved",
            targetCollection: "bookings",
            targetId: data.bookingId,
            targetLabel: String(booking.bookingRef || data.bookingId),
            changedFields: Object.keys(changes),
            before: beforeSnapshot as unknown as Record<string, unknown>,
            after: afterSnapshot as unknown as Record<string, unknown>,
            actor,
            reason: data.reason,
            timestamp: nowTs,
          });
          if (auditEntry) stageServerAuditRow(transaction, auditEntry);

          resultPayload.emailBookingId = data.bookingId;
          resultPayload.reservationId = reservationId;
          resultPayload.notifyGuest = Boolean(data.notifyGuest);
        }

        transaction.set(requestRef, requestDoc);
        return;
      }

      // kind === "payment-correction"
      const changes = data.changes as PaymentCorrectionChanges;
      const paymentRef = preReadPaymentRef!;
      const paymentSnap = preReadPaymentSnap!;
      if (!paymentSnap.exists) {
        throw new BookingValidationError("Target payment record not found.", 404);
      }

      const paymentData = paymentSnap.data() || {};
      if (paymentData.voided === true) {
        throw new BookingValidationError("This payment record has already been voided.", 400);
      }
      const oldAmount = roundToTwoDecimals(Number(paymentData.amount || 0));
      if (oldAmount <= 0) {
        throw new BookingValidationError("Only positive payment records can be corrected.", 400);
      }

      const pathOk =
        changes.paymentPath.startsWith(`bookings/${data.bookingId}/payments/`) ||
        (reservationId && changes.paymentPath.startsWith(`reservations/${reservationId}/payments/`));
      if (!pathOk) {
        throw new BookingValidationError("Payment record does not belong to this booking.", 400);
      }

      const newAmount = roundToTwoDecimals(changes.amount);
      const amountDelta = roundToTwoDecimals(newAmount - oldAmount);

      const beforePayment: PaymentCorrectionSnapshot = {
        paymentId: paymentSnap.id,
        paymentPath: changes.paymentPath,
        amount: oldAmount,
        method: String(paymentData.method || ""),
        transactionReference: paymentData.transactionReference
          ? String(paymentData.transactionReference)
          : null,
      };
      const afterPayment: PaymentCorrectionSnapshot = {
        paymentId: paymentSnap.id,
        paymentPath: changes.paymentPath,
        amount: newAmount,
        method: changes.method,
        transactionReference: changes.transactionReference ?? null,
      };

      const requestDoc = {
        id: requestRef.id,
        kind: "payment-correction",
        bookingId: data.bookingId,
        bookingRef: String(booking.bookingRef || ""),
        reservationId,
        reservationRef: booking.reservationRef ? String(booking.reservationRef) : null,
        roomNumber: String(booking.roomNumber || ""),
        status: data.applyImmediately ? "approved" : "pending",
        reason: data.reason,
        before: beforePayment,
        after: afterPayment,
        changes,
        priceDelta: amountDelta,
        requestedBy: staff.uid,
        requestedByName: staffName,
        requestedAt: now.toISOString(),
        resolvedBy: data.applyImmediately ? staff.uid : null,
        resolvedByName: data.applyImmediately ? staffName : null,
        resolvedAt: data.applyImmediately ? now.toISOString() : null,
        rejectionReason: null,
        notifyGuest: false,
        createdAt: nowTs,
        updatedAt: nowTs,
      };

      if (data.applyImmediately) {
        const replacementRef = paymentRef.parent.doc();
        transaction.update(paymentRef, {
          voided: true,
          voidedAt: nowTs,
          voidedBy: staff.uid,
          voidReason: data.reason,
          replacedByPaymentId: replacementRef.id,
        });

        transaction.set(replacementRef, {
          ...paymentData,
          id: replacementRef.id,
          amount: newAmount,
          method: changes.method,
          transactionReference: changes.transactionReference ?? null,
          replacesPaymentId: paymentSnap.id,
          correctedBy: staff.uid,
          correctedAt: nowTs,
          correctionReason: data.reason,
          voided: false,
          recordedAt: paymentData.recordedAt ?? nowTs,
        });

        const historyEntry = {
          requestId: requestRef.id,
          kind: "payment-correction",
          reason: data.reason,
          priceDelta: amountDelta,
          summary: `₱${oldAmount.toLocaleString()} (${beforePayment.method}) → ₱${newAmount.toLocaleString()} (${changes.method})`,
          requestedBy: staff.uid,
          requestedByName: staffName,
          approvedBy: staff.uid,
          approvedByName: staffName,
          approvedAt: now.toISOString(),
        };
        if (preReadAttributedBookingRef && preReadAttributedBookingSnap?.exists) {
          const attrPaid = Number((preReadAttributedBookingSnap.data() || {}).paidAmount || 0);
          transaction.update(preReadAttributedBookingRef, {
            paidAmount: roundToTwoDecimals(Math.max(0, attrPaid + amountDelta)),
            updatedAt: nowTs,
            handledBy: staff.uid,
            editHistory: FieldValue.arrayUnion(historyEntry),
          });
          transaction.update(bookingRef, {
            updatedAt: nowTs,
            handledBy: staff.uid,
            editHistory: FieldValue.arrayUnion(historyEntry),
          });
        } else {
          const currentPaid = Number(booking.paidAmount || 0);
          const nextPaid = roundToTwoDecimals(Math.max(0, currentPaid + amountDelta));
          transaction.update(bookingRef, {
            paidAmount: nextPaid,
            updatedAt: nowTs,
            handledBy: staff.uid,
            editHistory: FieldValue.arrayUnion(historyEntry),
          });
        }

        const actor = serverAuditActor(staff, staffName);
        const auditEntry = buildServerAuditEntry({
          action: "bookings.payment-corrected",
          targetCollection: "bookings",
          targetId: data.bookingId,
          targetLabel: String(booking.bookingRef || data.bookingId),
          changedFields: ["amount", "method", "transactionReference"],
          before: beforePayment as unknown as Record<string, unknown>,
          after: afterPayment as unknown as Record<string, unknown>,
          actor,
          reason: data.reason,
          timestamp: nowTs,
        });
        if (auditEntry) stageServerAuditRow(transaction, auditEntry);
      }

      transaction.set(requestRef, requestDoc);
    });

    let emailQueued: boolean | undefined;
    if (resultPayload.appliedImmediately && resultPayload.notifyGuest && resultPayload.emailBookingId) {
      emailQueued = await sendOptionalEditGuestEmail(
        resultPayload.emailBookingId,
        resultPayload.reservationId ?? null
      );
    }

    return res.status(200).json({
      success: true,
      data: {
        requestId: resultPayload.requestId,
        status: resultPayload.status,
        appliedImmediately: resultPayload.appliedImmediately,
        ...(emailQueued !== undefined ? { emailQueued } : {}),
      },
    });
  } catch (error: any) {
    if (error instanceof BookingValidationError) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    console.error("[booking-edits] create failed:", error?.message || error);
    return res.status(500).json({ success: false, error: error?.message || "Failed to create edit request." });
  }
}

export async function handleWithdrawBookingEditRequest(req: any, res: any) {
  const staff = getStaffInfo(req);
  if (!staff.uid) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  const parsed = WithdrawBookingEditRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: "Invalid requestId." });
  }

  try {
    const staffName = (await resolveStaffDisplayName(staff.uid)) || staff.email || "Staff";
    const now = new Date();
    const nowTs = Timestamp.fromDate(now);

    await adminDb.runTransaction(async (transaction) => {
      const ref = adminDb.collection("bookingEditRequests").doc(parsed.data.requestId);
      const snap = await transaction.get(ref);
      if (!snap.exists) {
        throw new BookingValidationError("Edit request not found.", 404);
      }
      const docData = snap.data() || {};
      if (docData.status !== "pending") {
        throw new BookingValidationError("Only pending edit requests can be withdrawn.", 400);
      }
      if (docData.requestedBy !== staff.uid && staff.role !== "admin") {
        throw new BookingValidationError("Only the requester or an admin can withdraw this request.", 403);
      }
      transaction.update(ref, {
        status: "withdrawn",
        resolvedBy: staff.uid,
        resolvedByName: staffName,
        resolvedAt: now.toISOString(),
        updatedAt: nowTs,
      });
    });

    return res.status(200).json({ success: true });
  } catch (error: any) {
    if (error instanceof BookingValidationError) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    console.error("[booking-edits] withdraw failed:", error?.message || error);
    return res.status(500).json({ success: false, error: "Failed to withdraw edit request." });
  }
}

export async function handleApproveBookingEditRequest(req: any, res: any) {
  const staff = getStaffInfo(req);
  if (!staff.uid) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
  if (staff.role !== "admin") {
    return res.status(403).json({ success: false, error: "Forbidden: admin role required." });
  }

  const parsed = ApproveBookingEditRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: "Invalid approval payload." });
  }

  try {
    const staffName = (await resolveStaffDisplayName(staff.uid)) || staff.email || "Admin";
    const now = new Date();
    const nowTs = Timestamp.fromDate(now);
    const todayKey = now.toISOString().slice(0, 10);

    let emailTarget: { bookingId: string; reservationId: string | null } | null = null;

    await adminDb.runTransaction(async (transaction) => {
      const reqRef = adminDb.collection("bookingEditRequests").doc(parsed.data.requestId);
      const reqSnap = await transaction.get(reqRef);
      if (!reqSnap.exists) {
        throw new BookingValidationError("Edit request not found.", 404);
      }
      const reqData = reqSnap.data() || {};
      if (reqData.status !== "pending") {
        throw new BookingValidationError("Edit request is no longer pending.", 400);
      }

      const bookingId = String(reqData.bookingId || "");
      const bookingRef = adminDb.collection("bookings").doc(bookingId);
      const bookingSnap = await transaction.get(bookingRef);
      if (!bookingSnap.exists) {
        throw new BookingValidationError("Booking not found.", 404);
      }

      const booking = bookingSnap.data() || {};
      const status = String(booking.status || "");
      if (!(BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(status)) {
        throw new BookingValidationError(`Bookings with status "${status}" cannot be edited.`, 400);
      }

      const reservationId = typeof booking.reservationId === "string" && booking.reservationId
        ? booking.reservationId
        : null;

      // Pre-read payment doc (and its attributed booking if different from open room) before any branch writes (FOL-03)
      let preReadPaymentRef: FirebaseFirestore.DocumentReference | null = null;
      let preReadPaymentSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      let preReadAttributedBookingRef: FirebaseFirestore.DocumentReference | null = null;
      let preReadAttributedBookingSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      if (reqData.kind === "payment-correction") {
        const paymentChanges = (reqData.changes || {}) as PaymentCorrectionChanges;
        preReadPaymentRef = adminDb.doc(paymentChanges.paymentPath);
        preReadPaymentSnap = await transaction.get(preReadPaymentRef);
        const attrBookingId = preReadPaymentSnap.exists
          ? String((preReadPaymentSnap.data() || {}).bookingId || "").trim()
          : "";
        if (attrBookingId && attrBookingId !== bookingId) {
          preReadAttributedBookingRef = adminDb.collection("bookings").doc(attrBookingId);
          preReadAttributedBookingSnap = await transaction.get(preReadAttributedBookingRef);
        }
      }

      if (reqData.kind === "booking-edit") {
        const changes = (reqData.changes || {}) as BookingEditChanges;
        const currentCheckIn = toYmd(booking.checkIn);
        const currentCheckOut = toYmd(booking.checkOut);
        const targetCheckIn = changes.checkIn ?? currentCheckIn;
        const targetCheckOut = changes.checkOut ?? currentCheckOut;
        const targetNights = countNights(targetCheckIn, targetCheckOut);
        if (targetNights < 1) {
          throw new BookingValidationError("Check-out date must be after check-in date.", 400);
        }

        const currentRoomId = String(booking.roomId || "");
        const targetRoomId = changes.roomId ?? currentRoomId;
        const roomOrDatesChanged =
          targetRoomId !== currentRoomId ||
          targetCheckIn !== currentCheckIn ||
          targetCheckOut !== currentCheckOut;

        let targetRoomNumber = String(booking.roomNumber || "");
        let targetRoomType = changes.roomType ?? String(booking.roomType || "");

        let targetRoomSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let overlapSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let blockSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let reservationSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let resChildrenSnap: FirebaseFirestore.QuerySnapshot | null = null;

        if (roomOrDatesChanged) {
          targetRoomSnap = await transaction.get(adminDb.collection("rooms").doc(targetRoomId));
          if (!targetRoomSnap.exists) {
            throw new BookingValidationError("Target room not found.", 404);
          }
          const targetRoom = targetRoomSnap.data() || {};
          if (targetRoom.isActive === false) {
            throw new BookingValidationError("Target room is inactive.", 400);
          }
          targetRoomNumber = String(targetRoom.roomNumber || targetRoomNumber);
          if (!changes.roomType && targetRoom.type) {
            targetRoomType = String(targetRoom.type);
          }

          overlapSnap = await transaction.get(
            adminDb
              .collection("bookings")
              .where("roomId", "==", targetRoomId)
              .where("status", "in", BOOKING_OCCUPYING_STATUSES)
          );
          blockSnap = await transaction.get(
            adminDb
              .collection("roomBlocks")
              .where("roomId", "==", targetRoomId)
              .where("status", "==", "active")
          );
        }

        if (reservationId) {
          reservationSnap = await transaction.get(
            adminDb.collection("reservations").doc(reservationId)
          );
          resChildrenSnap = await transaction.get(
            adminDb.collection("bookings").where("reservationId", "==", reservationId)
          );
        }

        if (roomOrDatesChanged && overlapSnap && blockSnap) {
          for (const docSnap of overlapSnap.docs) {
            if (docSnap.id === bookingId) continue;
            const other = docSnap.data() || {};
            const oStart = toYmd(other.checkIn);
            const oEnd = toYmd(other.checkOut);
            if (oStart && oEnd && datesOverlap(targetCheckIn, targetCheckOut, oStart, oEnd)) {
              throw new BookingValidationError(
                "Target room already has a conflicting booking in that date range.",
                409
              );
            }
          }
          for (const blockDoc of blockSnap.docs) {
            const b = blockDoc.data() || {};
            const bStart = toYmd(b.startDate || b.fromDate);
            const bEnd = toYmd(b.endDate || b.toDate);
            if (bStart && bEnd && datesOverlap(targetCheckIn, targetCheckOut, bStart, bEnd)) {
              throw new BookingValidationError(
                "Target room is blocked for that date range.",
                409
              );
            }
          }
        }

        const currentTotalPrice = roundToTwoDecimals(Number(booking.totalPrice || 0));
        const nextTotalPrice =
          changes.totalPriceOverride !== undefined && changes.totalPriceOverride !== null
            ? roundToTwoDecimals(changes.totalPriceOverride)
            : currentTotalPrice;

        const currentAdults = Number.isFinite(Number(booking.numAdults))
          ? Math.floor(Number(booking.numAdults))
          : Math.max(1, Math.floor(Number(booking.numGuests) || 1));
        const currentChildren = Math.max(0, Math.floor(Number(booking.numChildren) || 0));
        const currentExtraBeds = Math.max(0, Math.floor(Number(booking.extraBedCount) || 0));

        const nextAdults = changes.numAdults ?? currentAdults;
        const nextChildren = changes.numChildren ?? currentChildren;
        const nextExtraBeds = changes.extraBedCount ?? currentExtraBeds;

        const beforeSnapshot: BookingEditSnapshot = {
          guestName: String(booking.guestName || ""),
          guestEmail: String(booking.guestEmail || ""),
          guestPhone: String(booking.guestPhone || ""),
          checkIn: currentCheckIn,
          checkOut: currentCheckOut,
          roomId: currentRoomId,
          roomNumber: String(booking.roomNumber || ""),
          roomType: String(booking.roomType || ""),
          numAdults: currentAdults,
          numChildren: currentChildren,
          extraBedCount: currentExtraBeds,
          totalPrice: currentTotalPrice,
        };

        const afterSnapshot: BookingEditSnapshot = {
          guestName: changes.guestName ?? beforeSnapshot.guestName,
          guestEmail: changes.guestEmail ?? beforeSnapshot.guestEmail,
          guestPhone: changes.guestPhone ?? beforeSnapshot.guestPhone,
          checkIn: targetCheckIn,
          checkOut: targetCheckOut,
          roomId: targetRoomId,
          roomNumber: targetRoomNumber,
          roomType: targetRoomType,
          numAdults: nextAdults,
          numChildren: nextChildren,
          extraBedCount: nextExtraBeds,
          totalPrice: nextTotalPrice,
        };

        const priceDelta = roundToTwoDecimals(nextTotalPrice - currentTotalPrice);
        const datesChanged = targetCheckIn !== currentCheckIn || targetCheckOut !== currentCheckOut;

        const bookingUpdate: Record<string, unknown> = {
          guestName: afterSnapshot.guestName,
          guestEmail: afterSnapshot.guestEmail,
          guestPhone: afterSnapshot.guestPhone,
          roomId: targetRoomId,
          roomNumber: targetRoomNumber,
          roomType: targetRoomType,
          numAdults: nextAdults,
          numChildren: nextChildren,
          extraBedCount: nextExtraBeds,
          numGuests: nextAdults + nextChildren,
          totalPrice: nextTotalPrice,
          updatedAt: nowTs,
          handledBy: staff.uid,
          editHistory: FieldValue.arrayUnion({
            requestId: reqSnap.id,
            kind: "booking-edit",
            reason: String(reqData.reason || ""),
            priceDelta,
            summary: buildEditSummary(beforeSnapshot, afterSnapshot),
            requestedBy: String(reqData.requestedBy || ""),
            requestedByName: String(reqData.requestedByName || "Staff"),
            approvedBy: staff.uid,
            approvedByName: staffName,
            approvedAt: now.toISOString(),
          }),
        };

        if (datesChanged) {
          bookingUpdate.checkIn = Timestamp.fromDate(parseYmdToDate(targetCheckIn));
          bookingUpdate.checkOut = Timestamp.fromDate(parseYmdToDate(targetCheckOut));
          bookingUpdate.numNights = targetNights;

          const paidAmount = Math.max(0, Number(booking.paidAmount || 0));
          const redatedBreakfast = redateBreakfastSelections({
            mode: "reschedule",
            window: { checkIn: targetCheckIn, checkOut: targetCheckOut },
            today: todayKey,
            selections: (booking.breakfastSelections || {}) as Record<string, BreakfastSelectionEntry>,
            paidAmount,
          });
          const redatedOtherAddOns = redateOtherAddOnSelections({
            mode: "reschedule",
            window: { checkIn: targetCheckIn, checkOut: targetCheckOut },
            today: todayKey,
            selections: (booking.otherAddOnSelections || {}) as Record<string, OtherAddOnSelectionEntry[]>,
            paidAmount,
          });

          bookingUpdate.breakfastSelections = redatedBreakfast.selections;
          bookingUpdate.breakfastTotal = redatedBreakfast.total;
          bookingUpdate.hasAnyBreakfast = redatedBreakfast.total > 0;
          bookingUpdate.otherAddOnSelections = redatedOtherAddOns.selections;
          bookingUpdate.otherAddOnTotal = redatedOtherAddOns.total;
          bookingUpdate.hasAnyOtherAddOns = redatedOtherAddOns.total > 0;
        }

        transaction.update(bookingRef, bookingUpdate);

        if (status === "checked-in" && targetRoomId !== currentRoomId) {
          if (currentRoomId) {
            transaction.update(adminDb.collection("rooms").doc(currentRoomId), {
              status: "available",
              updatedAt: nowTs,
            });
          }
          transaction.update(adminDb.collection("rooms").doc(targetRoomId), {
            status: "occupied",
            updatedAt: nowTs,
          });
        }

        if (reservationId && reservationSnap?.exists && resChildrenSnap) {
          const childUpdates = resChildrenSnap.docs.map((childDoc) => {
            const childData = childDoc.data() || {};
            if (childDoc.id === bookingId) {
              return {
                status: String(childData.status || ""),
                checkIn: targetCheckIn,
                checkOut: targetCheckOut,
                totalPrice: nextTotalPrice,
              };
            }
            return {
              status: String(childData.status || ""),
              checkIn: toYmd(childData.checkIn),
              checkOut: toYmd(childData.checkOut),
              totalPrice: Number(childData.totalPrice || 0),
            };
          });

          const activeChildren = childUpdates.filter((c) => c.status !== "cancelled");
          const newResTotal = roundToTwoDecimals(
            activeChildren.reduce((sum, c) => sum + c.totalPrice, 0)
          );
          const resData = reservationSnap.data() || {};
          const actualDateRange = computeReservationActualDateRange(
            toYmd(resData.checkIn) || targetCheckIn,
            toYmd(resData.checkOut) || targetCheckOut,
            activeChildren.map((c) => ({
              checkIn: c.checkIn,
              checkOut: c.checkOut,
            }))
          );

          transaction.update(adminDb.collection("reservations").doc(reservationId), {
            totalPrice: newResTotal,
            actualDateRange,
            updatedAt: nowTs,
          });
        }

        transaction.update(reqRef, {
          status: "approved",
          resolvedBy: staff.uid,
          resolvedByName: staffName,
          resolvedAt: now.toISOString(),
          notifyGuest: Boolean(parsed.data.notifyGuest),
          updatedAt: nowTs,
        });

        const actor = serverAuditActor(staff, staffName);
        const auditEntry = buildServerAuditEntry({
          action: "bookings.edit-approved",
          targetCollection: "bookings",
          targetId: bookingId,
          targetLabel: String(booking.bookingRef || bookingId),
          changedFields: Object.keys(changes),
          before: beforeSnapshot as unknown as Record<string, unknown>,
          after: afterSnapshot as unknown as Record<string, unknown>,
          actor,
          reason: String(reqData.reason || ""),
          timestamp: nowTs,
        });
        if (auditEntry) stageServerAuditRow(transaction, auditEntry);

        if (parsed.data.notifyGuest) {
          emailTarget = { bookingId, reservationId };
        }
        return;
      }

      // kind === "payment-correction"
      const changes = (reqData.changes || {}) as PaymentCorrectionChanges;
      const paymentRef = preReadPaymentRef!;
      const paymentSnap = preReadPaymentSnap!;
      if (!paymentSnap.exists) {
        throw new BookingValidationError("Target payment record not found.", 404);
      }

      const paymentData = paymentSnap.data() || {};
      if (paymentData.voided === true) {
        throw new BookingValidationError("This payment record has already been voided.", 400);
      }
      const oldAmount = roundToTwoDecimals(Number(paymentData.amount || 0));
      const newAmount = roundToTwoDecimals(changes.amount);
      const amountDelta = roundToTwoDecimals(newAmount - oldAmount);

      const replacementRef = paymentRef.parent.doc();
      transaction.update(paymentRef, {
        voided: true,
        voidedAt: nowTs,
        voidedBy: staff.uid,
        voidReason: String(reqData.reason || ""),
        replacedByPaymentId: replacementRef.id,
      });

      transaction.set(replacementRef, {
        ...paymentData,
        id: replacementRef.id,
        amount: newAmount,
        method: changes.method,
        transactionReference: changes.transactionReference ?? null,
        replacesPaymentId: paymentSnap.id,
        correctedBy: staff.uid,
        correctedAt: nowTs,
        correctionReason: String(reqData.reason || ""),
        voided: false,
        recordedAt: paymentData.recordedAt ?? nowTs,
      });

      const historyEntry = {
        requestId: reqSnap.id,
        kind: "payment-correction",
        reason: String(reqData.reason || ""),
        priceDelta: amountDelta,
        summary: `₱${oldAmount.toLocaleString()} (${String(paymentData.method || "")}) → ₱${newAmount.toLocaleString()} (${changes.method})`,
        requestedBy: String(reqData.requestedBy || ""),
        requestedByName: String(reqData.requestedByName || "Staff"),
        approvedBy: staff.uid,
        approvedByName: staffName,
        approvedAt: now.toISOString(),
      };
      if (preReadAttributedBookingRef && preReadAttributedBookingSnap?.exists) {
        const attrPaid = Number((preReadAttributedBookingSnap.data() || {}).paidAmount || 0);
        transaction.update(preReadAttributedBookingRef, {
          paidAmount: roundToTwoDecimals(Math.max(0, attrPaid + amountDelta)),
          updatedAt: nowTs,
          handledBy: staff.uid,
          editHistory: FieldValue.arrayUnion(historyEntry),
        });
        transaction.update(bookingRef, {
          updatedAt: nowTs,
          handledBy: staff.uid,
          editHistory: FieldValue.arrayUnion(historyEntry),
        });
      } else {
        const currentPaid = Number(booking.paidAmount || 0);
        const nextPaid = roundToTwoDecimals(Math.max(0, currentPaid + amountDelta));
        transaction.update(bookingRef, {
          paidAmount: nextPaid,
          updatedAt: nowTs,
          handledBy: staff.uid,
          editHistory: FieldValue.arrayUnion(historyEntry),
        });
      }

      transaction.update(reqRef, {
        status: "approved",
        resolvedBy: staff.uid,
        resolvedByName: staffName,
        resolvedAt: now.toISOString(),
        updatedAt: nowTs,
      });

      const actor = serverAuditActor(staff, staffName);
      const auditEntry = buildServerAuditEntry({
        action: "bookings.payment-corrected",
        targetCollection: "bookings",
        targetId: bookingId,
        targetLabel: String(booking.bookingRef || bookingId),
        changedFields: ["amount", "method", "transactionReference"],
        before: (reqData.before || {}) as Record<string, unknown>,
        after: (reqData.after || {}) as Record<string, unknown>,
        actor,
        reason: String(reqData.reason || ""),
        timestamp: nowTs,
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);
    });

    let emailQueued: boolean | undefined;
    if (emailTarget) {
      emailQueued = await sendOptionalEditGuestEmail(
        (emailTarget as { bookingId: string; reservationId: string | null }).bookingId,
        (emailTarget as { bookingId: string; reservationId: string | null }).reservationId
      );
    }

    return res.status(200).json({
      success: true,
      data: {
        status: "approved",
        ...(emailQueued !== undefined ? { emailQueued } : {}),
      },
    });
  } catch (error: any) {
    if (error instanceof BookingValidationError) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    console.error("[booking-edits] approve failed:", error?.message || error);
    return res.status(500).json({ success: false, error: error?.message || "Failed to approve edit request." });
  }
}

export async function handleRejectBookingEditRequest(req: any, res: any) {
  const staff = getStaffInfo(req);
  if (!staff.uid) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
  if (staff.role !== "admin") {
    return res.status(403).json({ success: false, error: "Forbidden: admin role required." });
  }

  const parsed = RejectBookingEditRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      error: parsed.error.issues[0]?.message || "Rejection reason is required.",
    });
  }

  try {
    const staffName = (await resolveStaffDisplayName(staff.uid)) || staff.email || "Admin";
    const now = new Date();
    const nowTs = Timestamp.fromDate(now);

    await adminDb.runTransaction(async (transaction) => {
      const ref = adminDb.collection("bookingEditRequests").doc(parsed.data.requestId);
      const snap = await transaction.get(ref);
      if (!snap.exists) {
        throw new BookingValidationError("Edit request not found.", 404);
      }
      const docData = snap.data() || {};
      if (docData.status !== "pending") {
        throw new BookingValidationError("Only pending edit requests can be rejected.", 400);
      }
      transaction.update(ref, {
        status: "rejected",
        rejectionReason: parsed.data.rejectionReason,
        resolvedBy: staff.uid,
        resolvedByName: staffName,
        resolvedAt: now.toISOString(),
        updatedAt: nowTs,
      });
    });

    return res.status(200).json({ success: true });
  } catch (error: any) {
    if (error instanceof BookingValidationError) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    console.error("[booking-edits] reject failed:", error?.message || error);
    return res.status(500).json({ success: false, error: "Failed to reject edit request." });
  }
}

function buildEditSummary(before: BookingEditSnapshot, after: BookingEditSnapshot): string {
  return formatBookingEditDiffSummary(
    before as unknown as Record<string, unknown>,
    after as unknown as Record<string, unknown>
  );
}

async function sendOptionalEditGuestEmail(
  bookingId: string,
  reservationId: string | null
): Promise<boolean> {
  try {
    const snap = await adminDb.collection("bookings").doc(bookingId).get();
    if (!snap.exists) return false;
    const bookingData = { id: snap.id, ...(snap.data() || {}) };
    if (reservationId) {
      const [resSnap, childrenSnap] = await Promise.all([
        adminDb.collection("reservations").doc(reservationId).get(),
        adminDb.collection("bookings").where("reservationId", "==", reservationId).get(),
      ]);
      if (resSnap.exists && !childrenSnap.empty) {
        const resData = { id: resSnap.id, ...(resSnap.data() || {}) };
        const childrenData = childrenSnap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
        const view = buildReservationEmailView(resData, childrenData);
        if (view) {
          await sendBookingTrigger("booking-rescheduled", view);
          return true;
        }
      }
    }
    await sendBookingTrigger("booking-rescheduled", bookingData);
    return true;
  } catch (err) {
    console.error("[booking-edits] optional guest email failed:", err);
    return false;
  }
}
