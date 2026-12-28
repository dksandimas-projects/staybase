import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { adminDb } from "../lib/firebase-admin";
import {
  ApproveBookingEditRequestSchema,
  BOOKING_EDIT_ALLOWED_STATUSES,
  BOOKING_OCCUPYING_STATUSES,
  CreateBookingEditRequestSchema,
  EXPIRED_HOLD_CANCELLATION_REASON,
  RejectBookingEditRequestSchema,
  WithdrawBookingEditRequestSchema,
  applyRoomTypeDefaults,
  assertBookingRevenueAllocationInvariant,
  checkExtraBedInventory,
  checkRoomTotalOccupancy,
  computeReservationActualDateRange,
  countExtraBedsInUse,
  formatBookingEditDiffSummary,
  getDateKeyInTimezone,
  isBookingOccupyingRoom,
  isValidIsoDate,
  redateBreakfastSelections,
  redateOtherAddOnSelections,
  requiredExtraBedsFor,
  resolveMaxStayNights,
  roundToTwoDecimals,
  sumAttributedLedgerEntryAmounts,
  sumCollectedPayments,
  sumLedgerEntryAmounts,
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
import {
  auditBreakfastOp,
  createBreakfastRefundLiability,
} from "../lib/breakfast-selections";
import {
  auditOtherAddOnOp,
  createOtherAddOnRefundLiability,
} from "../lib/otherAddOn-selections";
import { BookingValidationError } from "../lib/bookingValidationError";
import { resolveStaffDisplayName } from "../lib/staffNames";
import { hasActiveStaffInventoryHoldConflict } from "./staff-inventory-holds";
import { buildReservationEmailView, sendBookingTrigger } from "./email";

function toDateOrNull(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof (value as any).toDate === "function") {
    const d = (value as any).toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
  }
  if (typeof value === "object" && typeof (value as any).seconds === "number") {
    const d = new Date((value as any).seconds * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function toYmd(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
  }
  const d = toDateOrNull(value);
  return d ? d.toISOString().slice(0, 10) : "";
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

function splitGuestName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: parts[0] };
  return {
    firstName: parts.slice(0, -1).join(" "),
    lastName: parts[parts.length - 1],
  };
}

function computeChangedSnapshotKeys(
  before: BookingEditSnapshot,
  after: BookingEditSnapshot
): string[] {
  const keys: Array<keyof BookingEditSnapshot> = [
    "guestName",
    "guestEmail",
    "guestPhone",
    "checkIn",
    "checkOut",
    "roomId",
    "roomNumber",
    "roomType",
    "numAdults",
    "numChildren",
    "extraBedCount",
    "totalPrice",
  ];
  return keys.filter((key) => before[key] !== after[key]);
}

function hasLiveBreakfastSelections(
  selections: Record<string, BreakfastSelectionEntry> | null | undefined
): boolean {
  if (!selections || typeof selections !== "object") return false;
  return Object.values(selections).some(
    (entry) => Boolean(entry && (entry.removedAt === null || entry.removedAt === undefined) && entry.mealId)
  );
}

function hasLiveOtherAddOnSelections(
  selections: Record<string, OtherAddOnSelectionEntry[]> | null | undefined
): boolean {
  if (!selections || typeof selections !== "object") return false;
  return Object.values(selections).some(
    (list) =>
      Array.isArray(list) &&
      list.some((entry) => Boolean(entry && (entry.removedAt === null || entry.removedAt === undefined)))
  );
}

function buildManualOverrideBreakdownAndAllocation(params: {
  checkIn: string;
  checkOut: string;
  nights: number;
  totalPrice: number;
  breakfastTotal: number;
  otherAddOnTotal: number;
}) {
  const totalPrice = roundToTwoDecimals(Math.max(0, params.totalPrice));
  const breakfastTotal = roundToTwoDecimals(Math.max(0, params.breakfastTotal));
  const otherAddOnTotal = roundToTwoDecimals(Math.max(0, params.otherAddOnTotal));
  const effectiveRoomSubtotal = roundToTwoDecimals(Math.max(0, totalPrice - breakfastTotal));
  const overrideDeduction =
    breakfastTotal > totalPrice ? roundToTwoDecimals(breakfastTotal - totalPrice) : 0;
  const nightlyRate = params.nights > 0 ? roundToTwoDecimals(effectiveRoomSubtotal / params.nights) : 0;

  const rateBreakdown = {
    roomSubtotal: effectiveRoomSubtotal,
    roomLines: [
      {
        source: "manual" as const,
        label: "Manual rate override",
        startDate: params.checkIn,
        endDate: params.checkOut,
        nights: params.nights,
        nightlyRate,
        subtotal: effectiveRoomSubtotal,
      },
    ],
    addOns: breakfastTotal > 0 ? [{ label: "Breakfast add-on", amount: breakfastTotal }] : [],
    deductions:
      overrideDeduction > 0
        ? [{ label: "Manual rate override adjustment", amount: overrideDeduction }]
        : [],
    finalTotal: totalPrice,
  };

  const wholeBill = roundToTwoDecimals(totalPrice + otherAddOnTotal);
  const revenueAllocation = assertBookingRevenueAllocationInvariant(
    {
      roomNet: effectiveRoomSubtotal,
      breakfastNet: breakfastTotal,
      addOnNet: otherAddOnTotal,
      deductionNet: overrideDeduction,
      totalNet: wholeBill,
    },
    wholeBill
  );

  const originalTotalPrice = roundToTwoDecimals(effectiveRoomSubtotal + breakfastTotal);

  return {
    ratePerNight: nightlyRate,
    rateBreakdown,
    originalTotalPrice,
    revenueAllocation,
  };
}

function sumAggregateReservationAllocation(
  allocations: Array<Record<string, any> | null | undefined>
) {
  let roomNet = 0;
  let breakfastNet = 0;
  let addOnNet = 0;
  let deductionNet = 0;
  let totalNet = 0;
  for (const alloc of allocations) {
    if (!alloc || typeof alloc !== "object") continue;
    roomNet += Number(alloc.roomNet) || 0;
    breakfastNet += Number(alloc.breakfastNet) || 0;
    addOnNet += Number(alloc.addOnNet) || 0;
    deductionNet += Number(alloc.deductionNet) || 0;
    totalNet += Number(alloc.totalNet) || 0;
  }
  return {
    roomNet: roundToTwoDecimals(roomNet),
    breakfastNet: roundToTwoDecimals(breakfastNet),
    addOnNet: roundToTwoDecimals(addOnNet),
    deductionNet: roundToTwoDecimals(deductionNet),
    totalNet: roundToTwoDecimals(totalNet),
  };
}

function normalizeEmail(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.trim().toLowerCase();
}

function parsePaymentEntries(
  snap: FirebaseFirestore.QuerySnapshot | null | undefined
): Array<{ amount?: number; type?: string; status?: string; voided?: boolean; bookingId?: string }> {
  if (!snap) return [];
  return snap.docs.map((docSnap) => {
    const d = docSnap.data() || {};
    return {
      amount: Number(d.amount || 0),
      type: typeof d.type === "string" ? d.type : undefined,
      status: typeof d.status === "string" ? d.status : undefined,
      voided: d.voided === true,
      bookingId: typeof d.bookingId === "string" ? d.bookingId : undefined,
    };
  });
}

async function readLedgerForBookingInTx(
  transaction: FirebaseFirestore.Transaction,
  bookingId: string,
  reservationId: string | null
) {
  const reads: Array<Promise<FirebaseFirestore.QuerySnapshot>> = [
    transaction.get(adminDb.collection("bookings").doc(bookingId).collection("payments")),
    transaction.get(adminDb.collection("bookings").doc(bookingId).collection("refunds")),
  ];
  if (reservationId) {
    reads.push(
      transaction.get(adminDb.collection("reservations").doc(reservationId).collection("payments")),
      transaction.get(adminDb.collection("reservations").doc(reservationId).collection("refunds"))
    );
  }
  const results = await Promise.all(reads);
  return {
    bookingPayments: parsePaymentEntries(results[0]),
    bookingRefunds: parsePaymentEntries(results[1]),
    reservationPayments: parsePaymentEntries(results[2]),
    reservationRefunds: parsePaymentEntries(results[3]),
  };
}

function resolvePaidSeedFromLedger(
  ledger: Awaited<ReturnType<typeof readLedgerForBookingInTx>>,
  bookingId: string,
  reservationId: string | null
): number {
  const legacySum = sumCollectedPayments([...ledger.bookingPayments, ...ledger.bookingRefunds]);
  if (!reservationId) return roundToTwoDecimals(legacySum);
  const resEntries = [...ledger.reservationPayments, ...ledger.reservationRefunds].filter(
    (entry) => String(entry.bookingId || "").trim() === bookingId
  );
  const resSum = sumCollectedPayments(resEntries);
  return roundToTwoDecimals(legacySum + resSum);
}

function computeNextPaidAmountAfterCorrection(params: {
  bookingData: Record<string, any>;
  bookingId: string;
  reservationId: string | null;
  amountDelta: number;
  ledger: Awaited<ReturnType<typeof readLedgerForBookingInTx>> | null;
}): number {
  const { bookingData, bookingId, reservationId, amountDelta, ledger } = params;
  const rawPaid = bookingData.paidAmount;
  if (typeof rawPaid === "number" && Number.isFinite(rawPaid)) {
    return roundToTwoDecimals(Math.max(0, rawPaid + amountDelta));
  }
  if (!ledger) {
    return roundToTwoDecimals(Math.max(0, amountDelta));
  }
  const legacyBase = reservationId
    ? sumAttributedLedgerEntryAmounts(
        [...ledger.reservationPayments, ...ledger.reservationRefunds],
        bookingId
      ) +
      sumLedgerEntryAmounts([...ledger.bookingPayments, ...ledger.bookingRefunds])
    : sumLedgerEntryAmounts([...ledger.bookingPayments, ...ledger.bookingRefunds]);
  return roundToTwoDecimals(Math.max(0, legacyBase + amountDelta));
}

function isLingeringCheckedIn(other: Record<string, any>, targetCheckIn: string, todayKey: string): boolean {
  if (String(other.status || "") !== "checked-in") return false;
  const otherCheckOut = toYmd(other.checkOut);
  if (!otherCheckOut) return false;
  return otherCheckOut <= targetCheckIn && (otherCheckOut < todayKey || (otherCheckOut === todayKey && targetCheckIn === todayKey));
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
      // ── READ PHASE (FOL-03: every transaction.get before any write) ──
      const bookingRef = adminDb.collection("bookings").doc(data.bookingId);
      const [bookingSnap, hotelConfigSnap] = await Promise.all([
        transaction.get(bookingRef),
        transaction.get(adminDb.collection("settings").doc("hotelConfig")),
      ]);
      if (!bookingSnap.exists) {
        throw new BookingValidationError("Booking not found.", 404);
      }

      const hotelConfig = (hotelConfigSnap.data() || {}) as Record<string, any>;
      const timezone = String(hotelConfig.timezone || "Asia/Manila");
      const todayKey = getDateKeyInTimezone(timezone);
      const maxStayNights = resolveMaxStayNights(hotelConfig.maxStayNights);
      const roomTypesArr: any[] = Array.isArray(hotelConfig.roomTypes) ? hotelConfig.roomTypes : [];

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

      const reservationId =
        typeof booking.reservationId === "string" && booking.reservationId
          ? booking.reservationId
          : null;

      // Pre-read payment-correction docs before any branch writes (FOL-03 static & runtime order)
      let pcPaymentRef: FirebaseFirestore.DocumentReference | null = null;
      let pcPaymentSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      let pcTargetBookingId = data.bookingId;
      let pcTargetBookingRef: FirebaseFirestore.DocumentReference = bookingRef;
      let pcTargetBookingSnap: FirebaseFirestore.DocumentSnapshot = bookingSnap;
      let pcLedgerForPaidAmount: Awaited<ReturnType<typeof readLedgerForBookingInTx>> | null = null;
      if (data.kind === "payment-correction") {
        const paymentChanges = data.changes as PaymentCorrectionChanges;
        const pendingPaymentQuery = adminDb
          .collection("bookingEditRequests")
          .where("status", "==", "pending")
          .where("changes.paymentPath", "==", paymentChanges.paymentPath)
          .limit(1);
        const pendingPaymentSnap = await transaction.get(pendingPaymentQuery);
        if (!pendingPaymentSnap.empty) {
          throw new BookingValidationError(
            "This payment already has a pending correction request. Withdraw or resolve it first.",
            409
          );
        }
        pcPaymentRef = adminDb.doc(paymentChanges.paymentPath);
        pcPaymentSnap = await transaction.get(pcPaymentRef);
        const attrId = pcPaymentSnap.exists
          ? String((pcPaymentSnap.data() || {}).bookingId || "").trim()
          : "";
        if (attrId && attrId !== data.bookingId) {
          pcTargetBookingId = attrId;
          pcTargetBookingRef = adminDb.collection("bookings").doc(attrId);
          pcTargetBookingSnap = await transaction.get(pcTargetBookingRef);
        }
        const preTargetData = pcTargetBookingSnap.exists ? pcTargetBookingSnap.data() || {} : booking;
        if (
          data.applyImmediately &&
          (typeof preTargetData.paidAmount !== "number" || !Number.isFinite(preTargetData.paidAmount))
        ) {
          pcLedgerForPaidAmount = await readLedgerForBookingInTx(
            transaction,
            pcTargetBookingId,
            reservationId
          );
        }
      }

      if (data.kind === "booking-edit") {
        const changes = data.changes as BookingEditChanges;
        const currentCheckIn = toYmd(booking.checkIn);
        const currentCheckOut = toYmd(booking.checkOut);
        const targetCheckIn = changes.checkIn ?? currentCheckIn;
        const targetCheckOut = changes.checkOut ?? currentCheckOut;
        if (!isValidIsoDate(targetCheckIn) || !isValidIsoDate(targetCheckOut)) {
          throw new BookingValidationError("Invalid stay date.", 400);
        }
        const targetNights = countNights(targetCheckIn, targetCheckOut);
        if (targetNights < 1) {
          throw new BookingValidationError("Check-out date must be after check-in date.", 400);
        }
        if (targetNights > maxStayNights) {
          throw new BookingValidationError(
            `Stay cannot exceed ${maxStayNights} nights.`,
            400
          );
        }

        const currentRoomId = String(booking.roomId || "");
        const targetRoomId = changes.roomId ?? currentRoomId;
        const datesChanged = targetCheckIn !== currentCheckIn || targetCheckOut !== currentCheckOut;
        const roomChanged = targetRoomId !== currentRoomId;
        const roomOrDatesChanged = roomChanged || datesChanged;

        const currentAdults = Number.isFinite(Number(booking.numAdults))
          ? Math.floor(Number(booking.numAdults))
          : Math.max(1, Math.floor(Number(booking.numGuests) || 1));
        const currentChildren = Math.max(0, Math.floor(Number(booking.numChildren) || 0));
        const currentExtraBeds = Math.max(0, Math.floor(Number(booking.extraBedCount) || 0));

        const nextAdults = changes.numAdults ?? currentAdults;
        const nextChildren = changes.numChildren ?? currentChildren;
        const nextExtraBeds = changes.extraBedCount ?? currentExtraBeds;
        const occupancyChanged =
          nextAdults !== currentAdults ||
          nextChildren !== currentChildren ||
          nextExtraBeds !== currentExtraBeds;

        let targetRoomNumber = String(booking.roomNumber || "");
        let targetRoomType = changes.roomType ?? String(booking.roomType || "");

        let targetRoomSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let overlapSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let blockSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let staffHoldConflict = false;
        let extraBedOverlapSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let reservationSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let resChildrenSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let paidAmountLedger: Awaited<ReturnType<typeof readLedgerForBookingInTx>> | null = null;

        const checkInDate = parseYmdToDate(targetCheckIn);
        const checkOutDate = parseYmdToDate(targetCheckOut);

        if (roomOrDatesChanged) {
          targetRoomSnap = await transaction.get(adminDb.collection("rooms").doc(targetRoomId));
          if (!targetRoomSnap.exists) {
            throw new BookingValidationError("Target room not found.", 404);
          }
          const targetRoom = targetRoomSnap.data() || {};
          if (targetRoom.isActive === false) {
            throw new BookingValidationError("Target room is inactive.", 400);
          }
          if (targetRoom.status === "blocked") {
            const blockedFrom = toYmd(targetRoom.blockedFrom);
            const blockedTo = toYmd(targetRoom.blockedTo);
            const windowActive =
              blockedFrom && blockedTo
                ? datesOverlap(targetCheckIn, targetCheckOut, blockedFrom, blockedTo)
                : true;
            if (windowActive) {
              throw new BookingValidationError("Target room is blocked for those dates.", 409);
            }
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
          staffHoldConflict = await hasActiveStaffInventoryHoldConflict(
            transaction,
            targetRoomId,
            checkInDate,
            checkOutDate
          );
        }

        if (nextExtraBeds > 0 && (roomOrDatesChanged || nextExtraBeds !== currentExtraBeds)) {
          extraBedOverlapSnap = await transaction.get(
            adminDb
              .collection("bookings")
              .where("status", "in", BOOKING_OCCUPYING_STATUSES)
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

        const rawPaidAmount = Number(booking.paidAmount);
        const needsLedgerForDates =
          data.applyImmediately &&
          datesChanged &&
          (!Number.isFinite(rawPaidAmount) || rawPaidAmount <= 0);
        if (needsLedgerForDates) {
          paidAmountLedger = await readLedgerForBookingInTx(transaction, data.bookingId, reservationId);
        }

        // ── VALIDATION PHASE (all reads complete) ──
        if (roomOrDatesChanged || occupancyChanged) {
          const rawTypeEntry = roomTypesArr.find((entry) => entry && entry.value === targetRoomType);
          if (rawTypeEntry) {
            const typeEntry = applyRoomTypeDefaults(rawTypeEntry);
            const totalCapCheck = checkRoomTotalOccupancy({
              numAdults: nextAdults,
              numChildren: nextChildren,
              maxTotalGuests: typeEntry.maxTotalGuests,
            });
            if (totalCapCheck.exceedsTotalCap) {
              throw new BookingValidationError(
                `Exceeds the room type's maximum of ${totalCapCheck.maxTotalGuests} total guest(s) per room.`,
                400
              );
            }
            const maxExtraBeds = Math.max(0, Number(typeEntry.maxExtraBeds) || 0);
            if (nextExtraBeds > maxExtraBeds) {
              throw new BookingValidationError(
                `This room type allows at most ${maxExtraBeds} extra person(s).`,
                400
              );
            }
            const overflow = requiredExtraBedsFor({
              numAdults: nextAdults,
              numChildren: nextChildren,
              maxCapacity: Math.max(0, Number(typeEntry.maxCapacity) || 0),
              maxChildren: Math.max(0, Number(typeEntry.maxChildren) || 0),
            });
            if (overflow.requiredExtraBeds > nextExtraBeds) {
              throw new BookingValidationError(
                `Occupancy requires ${overflow.requiredExtraBeds} extra person(s) for this room type (currently ${nextExtraBeds}).`,
                400
              );
            }
          }
        }

        if (extraBedOverlapSnap) {
          const inventoryBookings = extraBedOverlapSnap.docs.map((d) => {
            const docData = d.data() || {};
            return {
              id: d.id,
              status: docData.status,
              holdExpiresAt: docData.holdExpiresAt,
              checkIn: toDateOrNull(docData.checkIn),
              checkOut: toDateOrNull(docData.checkOut),
              extraBedCount: docData.extraBedCount,
            };
          });
          const inUse = countExtraBedsInUse(
            inventoryBookings,
            checkInDate,
            checkOutDate,
            data.bookingId,
            now
          );
          const invCheck = checkExtraBedInventory(
            Math.max(0, Number(hotelConfig.extraBedInventory) || 0),
            inUse,
            nextExtraBeds
          );
          if (!invCheck.ok) {
            throw new BookingValidationError(
              `Not enough extra persons: ${inUse} already booked across overlapping stays + ${nextExtraBeds} requested exceeds inventory (${hotelConfig.extraBedInventory}).`,
              409
            );
          }
        }

        const expiredHoldRetirements: Array<FirebaseFirestore.DocumentReference> = [];
        if (roomOrDatesChanged && overlapSnap && blockSnap) {
          for (const docSnap of overlapSnap.docs) {
            if (docSnap.id === data.bookingId) continue;
            const other = docSnap.data() || {};
            const oStart = toYmd(other.checkIn);
            const oEnd = toYmd(other.checkOut);
            if (!isBookingOccupyingRoom({ status: other.status, holdExpiresAt: other.holdExpiresAt }, now)) {
              if (oStart && oEnd && datesOverlap(targetCheckIn, targetCheckOut, oStart, oEnd)) {
                expiredHoldRetirements.push(docSnap.ref);
              }
              continue;
            }
            if (oStart && oEnd && datesOverlap(targetCheckIn, targetCheckOut, oStart, oEnd)) {
              throw new BookingValidationError(
                "Target room already has a conflicting booking in that date range.",
                409
              );
            }
            if (isLingeringCheckedIn(other, targetCheckIn, todayKey)) {
              throw new BookingValidationError(
                "Target room is not ready because the previous guest has not checked out yet.",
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
          if (staffHoldConflict) {
            throw new BookingValidationError(
              "Target room is temporarily held for a front-desk booking.",
              409
            );
          }
        }

        const effectivePaidAmount =
          Number.isFinite(rawPaidAmount) && rawPaidAmount > 0
            ? rawPaidAmount
            : paidAmountLedger
              ? resolvePaidSeedFromLedger(paidAmountLedger, data.bookingId, reservationId)
              : 0;

        const redatedBreakfast = datesChanged
          ? redateBreakfastSelections({
              mode: "reschedule",
              window: { checkIn: targetCheckIn, checkOut: targetCheckOut },
              today: todayKey,
              selections: (booking.breakfastSelections || {}) as Record<string, BreakfastSelectionEntry>,
              paidAmount: effectivePaidAmount,
            })
          : null;
        const redatedOtherAddOns = datesChanged
          ? redateOtherAddOnSelections({
              mode: "reschedule",
              window: { checkIn: targetCheckIn, checkOut: targetCheckOut },
              today: todayKey,
              selections: (booking.otherAddOnSelections || {}) as Record<string, OtherAddOnSelectionEntry[]>,
              paidAmount: effectivePaidAmount,
            })
          : null;

        const currentTotalPrice = roundToTwoDecimals(Number(booking.totalPrice || 0));
        let nextTotalPrice =
          changes.totalPriceOverride !== undefined && changes.totalPriceOverride !== null
            ? roundToTwoDecimals(changes.totalPriceOverride)
            : currentTotalPrice;
        if (
          datesChanged &&
          redatedBreakfast &&
          (changes.totalPriceOverride === undefined || changes.totalPriceOverride === null)
        ) {
          const oldBreakfastTotal = Math.max(0, Number(booking.breakfastTotal) || 0);
          const breakfastDrop = Math.max(0, roundToTwoDecimals(oldBreakfastTotal - redatedBreakfast.total));
          nextTotalPrice = roundToTwoDecimals(Math.max(0, currentTotalPrice - breakfastDrop));
        }

        const normalizedChangesEmail = normalizeEmail(changes.guestEmail);
        const beforeSnapshot: BookingEditSnapshot = {
          guestName: String(booking.guestName || ""),
          guestEmail: String(booking.guestEmail || "").trim().toLowerCase(),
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
          guestEmail: normalizedChangesEmail ?? beforeSnapshot.guestEmail,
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

        const changedFields = computeChangedSnapshotKeys(beforeSnapshot, afterSnapshot);
        if (changedFields.length === 0) {
          throw new BookingValidationError("No fields were changed.", 400);
        }

        const normalizedChangesPayload: BookingEditChanges = {
          ...changes,
          ...(normalizedChangesEmail !== undefined ? { guestEmail: normalizedChangesEmail } : {}),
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
          changes: normalizedChangesPayload,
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

        // ── WRITE PHASE ──
        if (data.applyImmediately) {
          for (const holdRef of expiredHoldRetirements) {
            transaction.update(holdRef, {
              status: "cancelled",
              cancellationReason: EXPIRED_HOLD_CANCELLATION_REASON,
              cancelledBy: "system",
              cancellationSource: "system",
              cancelledAt: nowTs,
              updatedAt: nowTs,
            });
          }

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

          const guestNameChanged = afterSnapshot.guestName !== beforeSnapshot.guestName;
          const guestEmailChanged = afterSnapshot.guestEmail !== beforeSnapshot.guestEmail;
          const guestPhoneChanged = afterSnapshot.guestPhone !== beforeSnapshot.guestPhone;
          if (guestNameChanged || guestEmailChanged || guestPhoneChanged) {
            const existingDetails =
              booking.guestDetails && typeof booking.guestDetails === "object"
                ? { ...(booking.guestDetails as Record<string, unknown>) }
                : {};
            if (guestNameChanged) {
              const split = splitGuestName(afterSnapshot.guestName || "");
              existingDetails.firstName = split.firstName;
              existingDetails.lastName = split.lastName;
            }
            if (guestEmailChanged) {
              existingDetails.email = afterSnapshot.guestEmail;
            }
            if (guestPhoneChanged) {
              existingDetails.phone = afterSnapshot.guestPhone;
            }
            bookingUpdate.guestDetails = existingDetails;
          }

          const nextBreakfastTotal =
            datesChanged && redatedBreakfast
              ? redatedBreakfast.total
              : Math.max(0, Number(booking.breakfastTotal) || 0);
          const nextOtherAddOnTotal =
            datesChanged && redatedOtherAddOns
              ? redatedOtherAddOns.total
              : Math.max(0, Number(booking.otherAddOnTotal) || 0);

          let rebuiltAccounting: ReturnType<typeof buildManualOverrideBreakdownAndAllocation> | null =
            null;
          if (nextTotalPrice !== currentTotalPrice || roomOrDatesChanged || nextExtraBeds !== currentExtraBeds) {
            rebuiltAccounting = buildManualOverrideBreakdownAndAllocation({
              checkIn: targetCheckIn,
              checkOut: targetCheckOut,
              nights: targetNights,
              totalPrice: nextTotalPrice,
              breakfastTotal: nextBreakfastTotal,
              otherAddOnTotal: nextOtherAddOnTotal,
            });
            bookingUpdate.ratePerNight = rebuiltAccounting.ratePerNight;
            bookingUpdate.rateBreakdown = rebuiltAccounting.rateBreakdown;
            bookingUpdate.originalTotalPrice = rebuiltAccounting.originalTotalPrice;
            bookingUpdate.revenueAllocation = rebuiltAccounting.revenueAllocation;
          }

          if (datesChanged && redatedBreakfast && redatedOtherAddOns) {
            bookingUpdate.checkIn = Timestamp.fromDate(checkInDate);
            bookingUpdate.checkOut = Timestamp.fromDate(checkOutDate);
            bookingUpdate.numNights = targetNights;
            bookingUpdate.breakfastSelections = redatedBreakfast.selections;
            bookingUpdate.breakfastTotal = redatedBreakfast.total;
            bookingUpdate.hasAnyBreakfast = hasLiveBreakfastSelections(redatedBreakfast.selections);
            bookingUpdate.otherAddOnSelections = redatedOtherAddOns.selections;
            bookingUpdate.otherAddOnTotal = redatedOtherAddOns.total;
            bookingUpdate.hasAnyOtherAddOns =
              redatedOtherAddOns.total > 0 || hasLiveOtherAddOnSelections(redatedOtherAddOns.selections);

            for (const removed of redatedBreakfast.removed) {
              auditBreakfastOp({
                transaction,
                bookingId: String(data.bookingId),
                slotKey: removed.key,
                action: "remove",
                mealSnapshot: {
                  mealId: String(removed.entry.mealId || ""),
                  mealName: String(removed.entry.mealName || ""),
                  price: removed.amount,
                },
                actorUid: staff.uid,
                actorRole: "admin",
                reasonOrCutoff: {
                  reason: `Auto-cancelled — booking edited to ${targetCheckIn} → ${targetCheckOut} and this date is outside the new window.`,
                  occurredAfterCutoff: false,
                },
              });
              if (removed.wasPaid) {
                createBreakfastRefundLiability({
                  transaction,
                  booking: {
                    id: String(data.bookingId),
                    bookingRef: String(booking.bookingRef || ""),
                  },
                  slotKey: removed.key,
                  mealEntry: {
                    mealId: String(removed.entry.mealId || ""),
                    mealName: String(removed.entry.mealName || ""),
                    price: removed.amount,
                  },
                  amount: removed.amount,
                  reason: "Booking edited — breakfast date is outside the new stay window.",
                  recordedBy: "admin",
                  recordedByUid: staff.uid,
                });
              }
            }

            for (const removed of redatedOtherAddOns.removed) {
              auditOtherAddOnOp({
                transaction,
                bookingId: String(data.bookingId),
                selectionKey: removed.selectionKey,
                action: "remove",
                addOnSnapshot: {
                  addOnId: removed.addOnId,
                  name: String(removed.entry.nameSnapshot || ""),
                  price: Number(removed.entry.priceSnapshot) || 0,
                  quantity: Math.max(0, Math.floor(Number(removed.entry.quantity) || 0)),
                },
                actorUid: staff.uid,
                actorRole: "admin",
                reasonOrCutoff: {
                  reason: `Auto-cancelled — booking edited to ${targetCheckIn} → ${targetCheckOut} and this date is outside the new window.`,
                  occurredAfterCutoff: false,
                },
              });
              if (removed.wasPaid) {
                createOtherAddOnRefundLiability({
                  transaction,
                  booking: {
                    id: String(data.bookingId),
                    bookingRef: String(booking.bookingRef || ""),
                  },
                  selectionKey: removed.selectionKey,
                  addOnEntry: {
                    addOnId: removed.addOnId,
                    nameSnapshot: String(removed.entry.nameSnapshot || ""),
                    priceSnapshot: Number(removed.entry.priceSnapshot) || 0,
                    quantity: Math.max(0, Math.floor(Number(removed.entry.quantity) || 0)),
                  },
                  amount: removed.amount,
                  reason: "Booking edited — add-on date is outside the new stay window.",
                  recordedBy: "admin",
                  recordedByUid: staff.uid,
                });
              }
            }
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
            const resData = reservationSnap.data() || {};
            const childUpdates = resChildrenSnap.docs.map((childDoc) => {
              const childData = childDoc.data() || {};
              if (childDoc.id === data.bookingId) {
                return {
                  status: String(childData.status || ""),
                  checkIn: targetCheckIn,
                  checkOut: targetCheckOut,
                  totalPrice: nextTotalPrice,
                  originalTotalPrice:
                    rebuiltAccounting?.originalTotalPrice ??
                    Number(childData.originalTotalPrice ?? childData.totalPrice ?? 0),
                  revenueAllocation:
                    rebuiltAccounting?.revenueAllocation ?? childData.revenueAllocation ?? null,
                };
              }
              return {
                status: String(childData.status || ""),
                checkIn: toYmd(childData.checkIn),
                checkOut: toYmd(childData.checkOut),
                totalPrice: Number(childData.totalPrice || 0),
                originalTotalPrice: Number(
                  childData.originalTotalPrice ?? childData.totalPrice ?? 0
                ),
                revenueAllocation: childData.revenueAllocation ?? null,
              };
            });

            const activeChildren = childUpdates.filter((c) => c.status !== "cancelled");
            const newResTotal = roundToTwoDecimals(
              activeChildren.reduce((sum, c) => sum + c.totalPrice, 0)
            );
            const newResSubtotal = roundToTwoDecimals(
              activeChildren.reduce((sum, c) => sum + c.originalTotalPrice, 0)
            );
            const aggregateRevenueAllocation = sumAggregateReservationAllocation(
              activeChildren.map((c) => c.revenueAllocation)
            );
            const actualDateRange = computeReservationActualDateRange(
              toYmd(resData.checkIn) || targetCheckIn,
              toYmd(resData.checkOut) || targetCheckOut,
              activeChildren.map((c) => ({
                checkIn: c.checkIn,
                checkOut: c.checkOut,
              }))
            );

            const resUpdate: Record<string, unknown> = {
              totalPrice: newResTotal,
              subtotal: newResSubtotal,
              originalSubtotal: newResSubtotal,
              aggregateRevenueAllocation,
              actualDateRange,
              updatedAt: nowTs,
            };

            const isLeadChild =
              resChildrenSnap.docs.length <= 1 ||
              Number(booking.reservationPosition || 1) === 1 ||
              String(resData.leadGuestEmail || "").trim().toLowerCase() ===
                (beforeSnapshot.guestEmail || "");
            if (isLeadChild) {
              if (guestNameChanged) resUpdate.leadGuestName = afterSnapshot.guestName;
              if (guestEmailChanged) resUpdate.leadGuestEmail = afterSnapshot.guestEmail;
              if (guestPhoneChanged) resUpdate.leadGuestPhone = afterSnapshot.guestPhone;
            }

            transaction.update(adminDb.collection("reservations").doc(reservationId), resUpdate);
          }

          const actor = serverAuditActor(staff, staffName);
          const auditEntry = buildServerAuditEntry({
            action: "bookings.edit-approved",
            targetCollection: "bookings",
            targetId: data.bookingId,
            targetLabel: String(booking.bookingRef || data.bookingId),
            changedFields,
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

      // ── kind === "payment-correction" ──
      const changes = data.changes as PaymentCorrectionChanges;
      const paymentRef = pcPaymentRef!;
      const paymentSnap = pcPaymentSnap!;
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

      const targetBookingId = pcTargetBookingId;
      const targetBookingRef = pcTargetBookingRef;
      const targetBookingSnap = pcTargetBookingSnap;
      const targetBookingData = targetBookingSnap.exists ? targetBookingSnap.data() || {} : booking;

      if (targetBookingId !== data.bookingId && targetBookingSnap.exists) {
        const targetStatus = String(targetBookingData.status || "");
        if (!(BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(targetStatus)) {
          throw new BookingValidationError(
            `Payments attributed to a booking with status "${targetStatus}" cannot be corrected.`,
            400
          );
        }
      }

      const oldMethod = String(paymentData.method || "");
      const oldRef = paymentData.transactionReference ? String(paymentData.transactionReference) : null;
      const newAmount = roundToTwoDecimals(changes.amount);
      const newRef = changes.transactionReference ? changes.transactionReference.trim() || null : null;
      if (newAmount === oldAmount && changes.method === oldMethod && newRef === oldRef) {
        throw new BookingValidationError("No payment fields were changed.", 400);
      }

      const ledgerForPaidAmount = pcLedgerForPaidAmount;

      const amountDelta = roundToTwoDecimals(newAmount - oldAmount);

      const beforePayment: PaymentCorrectionSnapshot = {
        paymentId: paymentSnap.id,
        paymentPath: changes.paymentPath,
        amount: oldAmount,
        method: oldMethod,
        transactionReference: oldRef,
      };
      const afterPayment: PaymentCorrectionSnapshot = {
        paymentId: paymentSnap.id,
        paymentPath: changes.paymentPath,
        amount: newAmount,
        method: changes.method,
        transactionReference: newRef,
      };

      const requestDoc = {
        id: requestRef.id,
        kind: "payment-correction",
        bookingId: targetBookingId,
        bookingRef: String(targetBookingData.bookingRef || booking.bookingRef || ""),
        reservationId,
        reservationRef: booking.reservationRef ? String(booking.reservationRef) : null,
        roomNumber: String(targetBookingData.roomNumber || booking.roomNumber || ""),
        status: data.applyImmediately ? "approved" : "pending",
        reason: data.reason,
        before: beforePayment,
        after: afterPayment,
        changes: {
          ...changes,
          transactionReference: newRef,
        },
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
          transactionReference: newRef,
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
        const nextPaid = computeNextPaidAmountAfterCorrection({
          bookingData: targetBookingData,
          bookingId: targetBookingId,
          reservationId,
          amountDelta,
          ledger: ledgerForPaidAmount,
        });
        transaction.update(targetBookingRef, {
          paidAmount: nextPaid,
          updatedAt: nowTs,
          handledBy: staff.uid,
          editHistory: FieldValue.arrayUnion(historyEntry),
        });

        const actor = serverAuditActor(staff, staffName);
        const auditEntry = buildServerAuditEntry({
          action: "bookings.payment-corrected",
          targetCollection: "bookings",
          targetId: targetBookingId,
          targetLabel: String(targetBookingData.bookingRef || targetBookingId),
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

    let emailTarget: { bookingId: string; reservationId: string | null } | null = null;

    await adminDb.runTransaction(async (transaction) => {
      // ── READ PHASE (FOL-03: every transaction.get before any write) ──
      const reqRef = adminDb.collection("bookingEditRequests").doc(parsed.data.requestId);
      const [reqSnap, hotelConfigSnap] = await Promise.all([
        transaction.get(reqRef),
        transaction.get(adminDb.collection("settings").doc("hotelConfig")),
      ]);
      if (!reqSnap.exists) {
        throw new BookingValidationError("Edit request not found.", 404);
      }
      const reqData = reqSnap.data() || {};
      if (reqData.status !== "pending") {
        throw new BookingValidationError("Edit request is no longer pending.", 400);
      }

      const hotelConfig = (hotelConfigSnap.data() || {}) as Record<string, any>;
      const timezone = String(hotelConfig.timezone || "Asia/Manila");
      const todayKey = getDateKeyInTimezone(timezone);
      const maxStayNights = resolveMaxStayNights(hotelConfig.maxStayNights);
      const roomTypesArr: any[] = Array.isArray(hotelConfig.roomTypes) ? hotelConfig.roomTypes : [];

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

      const reservationId =
        typeof booking.reservationId === "string" && booking.reservationId
          ? booking.reservationId
          : null;

      // Pre-read payment-correction docs before any branch writes (FOL-03 static & runtime order)
      let approvePaymentRef: FirebaseFirestore.DocumentReference | null = null;
      let approvePaymentSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      let approveTargetBookingId = bookingId;
      let approveTargetBookingRef: FirebaseFirestore.DocumentReference = bookingRef;
      let approveTargetBookingSnap: FirebaseFirestore.DocumentSnapshot = bookingSnap;
      let approveLedgerForPaidAmount: Awaited<ReturnType<typeof readLedgerForBookingInTx>> | null = null;
      if (reqData.kind === "payment-correction") {
        const paymentChanges = (reqData.changes || {}) as PaymentCorrectionChanges;
        approvePaymentRef = adminDb.doc(paymentChanges.paymentPath);
        approvePaymentSnap = await transaction.get(approvePaymentRef);
        const attrId = approvePaymentSnap.exists
          ? String((approvePaymentSnap.data() || {}).bookingId || "").trim()
          : "";
        if (attrId && attrId !== bookingId) {
          approveTargetBookingId = attrId;
          approveTargetBookingRef = adminDb.collection("bookings").doc(attrId);
          approveTargetBookingSnap = await transaction.get(approveTargetBookingRef);
        }
        const preTargetData = approveTargetBookingSnap.exists
          ? approveTargetBookingSnap.data() || {}
          : booking;
        if (typeof preTargetData.paidAmount !== "number" || !Number.isFinite(preTargetData.paidAmount)) {
          approveLedgerForPaidAmount = await readLedgerForBookingInTx(
            transaction,
            approveTargetBookingId,
            reservationId
          );
        }
      }

      if (reqData.kind === "booking-edit") {
        const changes = (reqData.changes || {}) as BookingEditChanges;
        const currentCheckIn = toYmd(booking.checkIn);
        const currentCheckOut = toYmd(booking.checkOut);
        const targetCheckIn = changes.checkIn ?? currentCheckIn;
        const targetCheckOut = changes.checkOut ?? currentCheckOut;
        if (!isValidIsoDate(targetCheckIn) || !isValidIsoDate(targetCheckOut)) {
          throw new BookingValidationError("Invalid stay date.", 400);
        }
        const targetNights = countNights(targetCheckIn, targetCheckOut);
        if (targetNights < 1) {
          throw new BookingValidationError("Check-out date must be after check-in date.", 400);
        }
        if (targetNights > maxStayNights) {
          throw new BookingValidationError(
            `Stay cannot exceed ${maxStayNights} nights.`,
            400
          );
        }

        const currentRoomId = String(booking.roomId || "");
        const targetRoomId = changes.roomId ?? currentRoomId;
        const datesChanged = targetCheckIn !== currentCheckIn || targetCheckOut !== currentCheckOut;
        const roomOrDatesChanged = targetRoomId !== currentRoomId || datesChanged;

        const currentAdults = Number.isFinite(Number(booking.numAdults))
          ? Math.floor(Number(booking.numAdults))
          : Math.max(1, Math.floor(Number(booking.numGuests) || 1));
        const currentChildren = Math.max(0, Math.floor(Number(booking.numChildren) || 0));
        const currentExtraBeds = Math.max(0, Math.floor(Number(booking.extraBedCount) || 0));

        const nextAdults = changes.numAdults ?? currentAdults;
        const nextChildren = changes.numChildren ?? currentChildren;
        const nextExtraBeds = changes.extraBedCount ?? currentExtraBeds;
        const occupancyChanged =
          nextAdults !== currentAdults ||
          nextChildren !== currentChildren ||
          nextExtraBeds !== currentExtraBeds;

        let targetRoomNumber = String(booking.roomNumber || "");
        let targetRoomType = changes.roomType ?? String(booking.roomType || "");

        let targetRoomSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let overlapSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let blockSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let staffHoldConflict = false;
        let extraBedOverlapSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let reservationSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let resChildrenSnap: FirebaseFirestore.QuerySnapshot | null = null;
        let paidAmountLedger: Awaited<ReturnType<typeof readLedgerForBookingInTx>> | null = null;

        const checkInDate = parseYmdToDate(targetCheckIn);
        const checkOutDate = parseYmdToDate(targetCheckOut);

        if (roomOrDatesChanged) {
          targetRoomSnap = await transaction.get(adminDb.collection("rooms").doc(targetRoomId));
          if (!targetRoomSnap.exists) {
            throw new BookingValidationError("Target room not found.", 404);
          }
          const targetRoom = targetRoomSnap.data() || {};
          if (targetRoom.isActive === false) {
            throw new BookingValidationError("Target room is inactive.", 400);
          }
          if (targetRoom.status === "blocked") {
            const blockedFrom = toYmd(targetRoom.blockedFrom);
            const blockedTo = toYmd(targetRoom.blockedTo);
            const windowActive =
              blockedFrom && blockedTo
                ? datesOverlap(targetCheckIn, targetCheckOut, blockedFrom, blockedTo)
                : true;
            if (windowActive) {
              throw new BookingValidationError("Target room is blocked for those dates.", 409);
            }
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
          staffHoldConflict = await hasActiveStaffInventoryHoldConflict(
            transaction,
            targetRoomId,
            checkInDate,
            checkOutDate
          );
        }

        if (nextExtraBeds > 0 && (roomOrDatesChanged || nextExtraBeds !== currentExtraBeds)) {
          extraBedOverlapSnap = await transaction.get(
            adminDb
              .collection("bookings")
              .where("status", "in", BOOKING_OCCUPYING_STATUSES)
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

        const rawPaidAmount = Number(booking.paidAmount);
        if (datesChanged && (!Number.isFinite(rawPaidAmount) || rawPaidAmount <= 0)) {
          paidAmountLedger = await readLedgerForBookingInTx(transaction, bookingId, reservationId);
        }

        // ── VALIDATION PHASE ──
        if (roomOrDatesChanged || occupancyChanged) {
          const rawTypeEntry = roomTypesArr.find((entry) => entry && entry.value === targetRoomType);
          if (rawTypeEntry) {
            const typeEntry = applyRoomTypeDefaults(rawTypeEntry);
            const totalCapCheck = checkRoomTotalOccupancy({
              numAdults: nextAdults,
              numChildren: nextChildren,
              maxTotalGuests: typeEntry.maxTotalGuests,
            });
            if (totalCapCheck.exceedsTotalCap) {
              throw new BookingValidationError(
                `Exceeds the room type's maximum of ${totalCapCheck.maxTotalGuests} total guest(s) per room.`,
                400
              );
            }
            const maxExtraBeds = Math.max(0, Number(typeEntry.maxExtraBeds) || 0);
            if (nextExtraBeds > maxExtraBeds) {
              throw new BookingValidationError(
                `This room type allows at most ${maxExtraBeds} extra person(s).`,
                400
              );
            }
            const overflow = requiredExtraBedsFor({
              numAdults: nextAdults,
              numChildren: nextChildren,
              maxCapacity: Math.max(0, Number(typeEntry.maxCapacity) || 0),
              maxChildren: Math.max(0, Number(typeEntry.maxChildren) || 0),
            });
            if (overflow.requiredExtraBeds > nextExtraBeds) {
              throw new BookingValidationError(
                `Occupancy requires ${overflow.requiredExtraBeds} extra person(s) for this room type (currently ${nextExtraBeds}).`,
                400
              );
            }
          }
        }

        if (extraBedOverlapSnap) {
          const inventoryBookings = extraBedOverlapSnap.docs.map((d) => {
            const docData = d.data() || {};
            return {
              id: d.id,
              status: docData.status,
              holdExpiresAt: docData.holdExpiresAt,
              checkIn: toDateOrNull(docData.checkIn),
              checkOut: toDateOrNull(docData.checkOut),
              extraBedCount: docData.extraBedCount,
            };
          });
          const inUse = countExtraBedsInUse(
            inventoryBookings,
            checkInDate,
            checkOutDate,
            bookingId,
            now
          );
          const invCheck = checkExtraBedInventory(
            Math.max(0, Number(hotelConfig.extraBedInventory) || 0),
            inUse,
            nextExtraBeds
          );
          if (!invCheck.ok) {
            throw new BookingValidationError(
              `Not enough extra persons: ${inUse} already booked across overlapping stays + ${nextExtraBeds} requested exceeds inventory (${hotelConfig.extraBedInventory}).`,
              409
            );
          }
        }

        const expiredHoldRetirements: Array<FirebaseFirestore.DocumentReference> = [];
        if (roomOrDatesChanged && overlapSnap && blockSnap) {
          for (const docSnap of overlapSnap.docs) {
            if (docSnap.id === bookingId) continue;
            const other = docSnap.data() || {};
            const oStart = toYmd(other.checkIn);
            const oEnd = toYmd(other.checkOut);
            if (!isBookingOccupyingRoom({ status: other.status, holdExpiresAt: other.holdExpiresAt }, now)) {
              if (oStart && oEnd && datesOverlap(targetCheckIn, targetCheckOut, oStart, oEnd)) {
                expiredHoldRetirements.push(docSnap.ref);
              }
              continue;
            }
            if (oStart && oEnd && datesOverlap(targetCheckIn, targetCheckOut, oStart, oEnd)) {
              throw new BookingValidationError(
                "Target room already has a conflicting booking in that date range.",
                409
              );
            }
            if (isLingeringCheckedIn(other, targetCheckIn, todayKey)) {
              throw new BookingValidationError(
                "Target room is not ready because the previous guest has not checked out yet.",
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
          if (staffHoldConflict) {
            throw new BookingValidationError(
              "Target room is temporarily held for a front-desk booking.",
              409
            );
          }
        }

        const effectivePaidAmount =
          Number.isFinite(rawPaidAmount) && rawPaidAmount > 0
            ? rawPaidAmount
            : paidAmountLedger
              ? resolvePaidSeedFromLedger(paidAmountLedger, bookingId, reservationId)
              : 0;

        const redatedBreakfast = datesChanged
          ? redateBreakfastSelections({
              mode: "reschedule",
              window: { checkIn: targetCheckIn, checkOut: targetCheckOut },
              today: todayKey,
              selections: (booking.breakfastSelections || {}) as Record<string, BreakfastSelectionEntry>,
              paidAmount: effectivePaidAmount,
            })
          : null;
        const redatedOtherAddOns = datesChanged
          ? redateOtherAddOnSelections({
              mode: "reschedule",
              window: { checkIn: targetCheckIn, checkOut: targetCheckOut },
              today: todayKey,
              selections: (booking.otherAddOnSelections || {}) as Record<string, OtherAddOnSelectionEntry[]>,
              paidAmount: effectivePaidAmount,
            })
          : null;

        const currentTotalPrice = roundToTwoDecimals(Number(booking.totalPrice || 0));
        let nextTotalPrice =
          changes.totalPriceOverride !== undefined && changes.totalPriceOverride !== null
            ? roundToTwoDecimals(changes.totalPriceOverride)
            : currentTotalPrice;
        if (
          datesChanged &&
          redatedBreakfast &&
          (changes.totalPriceOverride === undefined || changes.totalPriceOverride === null)
        ) {
          const oldBreakfastTotal = Math.max(0, Number(booking.breakfastTotal) || 0);
          const breakfastDrop = Math.max(0, roundToTwoDecimals(oldBreakfastTotal - redatedBreakfast.total));
          nextTotalPrice = roundToTwoDecimals(Math.max(0, currentTotalPrice - breakfastDrop));
        }

        const normalizedChangesEmail = normalizeEmail(changes.guestEmail);
        const beforeSnapshot: BookingEditSnapshot = {
          guestName: String(booking.guestName || ""),
          guestEmail: String(booking.guestEmail || "").trim().toLowerCase(),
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
          guestEmail: normalizedChangesEmail ?? beforeSnapshot.guestEmail,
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

        const changedFields = computeChangedSnapshotKeys(beforeSnapshot, afterSnapshot);
        const priceDelta = roundToTwoDecimals(nextTotalPrice - currentTotalPrice);

        // ── WRITE PHASE ──
        for (const holdRef of expiredHoldRetirements) {
          transaction.update(holdRef, {
            status: "cancelled",
            cancellationReason: EXPIRED_HOLD_CANCELLATION_REASON,
            cancelledBy: "system",
            cancellationSource: "system",
            cancelledAt: nowTs,
            updatedAt: nowTs,
          });
        }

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

        const guestNameChanged = afterSnapshot.guestName !== beforeSnapshot.guestName;
        const guestEmailChanged = afterSnapshot.guestEmail !== beforeSnapshot.guestEmail;
        const guestPhoneChanged = afterSnapshot.guestPhone !== beforeSnapshot.guestPhone;
        if (guestNameChanged || guestEmailChanged || guestPhoneChanged) {
          const existingDetails =
            booking.guestDetails && typeof booking.guestDetails === "object"
              ? { ...(booking.guestDetails as Record<string, unknown>) }
              : {};
          if (guestNameChanged) {
            const split = splitGuestName(afterSnapshot.guestName || "");
            existingDetails.firstName = split.firstName;
            existingDetails.lastName = split.lastName;
          }
          if (guestEmailChanged) {
            existingDetails.email = afterSnapshot.guestEmail;
          }
          if (guestPhoneChanged) {
            existingDetails.phone = afterSnapshot.guestPhone;
          }
          bookingUpdate.guestDetails = existingDetails;
        }

        const nextBreakfastTotal =
          datesChanged && redatedBreakfast
            ? redatedBreakfast.total
            : Math.max(0, Number(booking.breakfastTotal) || 0);
        const nextOtherAddOnTotal =
          datesChanged && redatedOtherAddOns
            ? redatedOtherAddOns.total
            : Math.max(0, Number(booking.otherAddOnTotal) || 0);

        let rebuiltAccounting: ReturnType<typeof buildManualOverrideBreakdownAndAllocation> | null =
          null;
        if (nextTotalPrice !== currentTotalPrice || roomOrDatesChanged || nextExtraBeds !== currentExtraBeds) {
          rebuiltAccounting = buildManualOverrideBreakdownAndAllocation({
            checkIn: targetCheckIn,
            checkOut: targetCheckOut,
            nights: targetNights,
            totalPrice: nextTotalPrice,
            breakfastTotal: nextBreakfastTotal,
            otherAddOnTotal: nextOtherAddOnTotal,
          });
          bookingUpdate.ratePerNight = rebuiltAccounting.ratePerNight;
          bookingUpdate.rateBreakdown = rebuiltAccounting.rateBreakdown;
          bookingUpdate.originalTotalPrice = rebuiltAccounting.originalTotalPrice;
          bookingUpdate.revenueAllocation = rebuiltAccounting.revenueAllocation;
        }

        if (datesChanged && redatedBreakfast && redatedOtherAddOns) {
          bookingUpdate.checkIn = Timestamp.fromDate(checkInDate);
          bookingUpdate.checkOut = Timestamp.fromDate(checkOutDate);
          bookingUpdate.numNights = targetNights;
          bookingUpdate.breakfastSelections = redatedBreakfast.selections;
          bookingUpdate.breakfastTotal = redatedBreakfast.total;
          bookingUpdate.hasAnyBreakfast = hasLiveBreakfastSelections(redatedBreakfast.selections);
          bookingUpdate.otherAddOnSelections = redatedOtherAddOns.selections;
          bookingUpdate.otherAddOnTotal = redatedOtherAddOns.total;
          bookingUpdate.hasAnyOtherAddOns =
            redatedOtherAddOns.total > 0 || hasLiveOtherAddOnSelections(redatedOtherAddOns.selections);

          for (const removed of redatedBreakfast.removed) {
            auditBreakfastOp({
              transaction,
              bookingId: String(bookingId),
              slotKey: removed.key,
              action: "remove",
              mealSnapshot: {
                mealId: String(removed.entry.mealId || ""),
                mealName: String(removed.entry.mealName || ""),
                price: removed.amount,
              },
              actorUid: staff.uid,
              actorRole: "admin",
              reasonOrCutoff: {
                reason: `Auto-cancelled — booking edited to ${targetCheckIn} → ${targetCheckOut} and this date is outside the new window.`,
                occurredAfterCutoff: false,
              },
            });
            if (removed.wasPaid) {
              createBreakfastRefundLiability({
                transaction,
                booking: {
                  id: String(bookingId),
                  bookingRef: String(booking.bookingRef || ""),
                },
                slotKey: removed.key,
                mealEntry: {
                  mealId: String(removed.entry.mealId || ""),
                  mealName: String(removed.entry.mealName || ""),
                  price: removed.amount,
                },
                amount: removed.amount,
                reason: "Booking edited — breakfast date is outside the new stay window.",
                recordedBy: "admin",
                recordedByUid: staff.uid,
              });
            }
          }

          for (const removed of redatedOtherAddOns.removed) {
            auditOtherAddOnOp({
              transaction,
              bookingId: String(bookingId),
              selectionKey: removed.selectionKey,
              action: "remove",
              addOnSnapshot: {
                addOnId: removed.addOnId,
                name: String(removed.entry.nameSnapshot || ""),
                price: Number(removed.entry.priceSnapshot) || 0,
                quantity: Math.max(0, Math.floor(Number(removed.entry.quantity) || 0)),
              },
              actorUid: staff.uid,
              actorRole: "admin",
              reasonOrCutoff: {
                reason: `Auto-cancelled — booking edited to ${targetCheckIn} → ${targetCheckOut} and this date is outside the new window.`,
                occurredAfterCutoff: false,
              },
            });
            if (removed.wasPaid) {
              createOtherAddOnRefundLiability({
                transaction,
                booking: {
                  id: String(bookingId),
                  bookingRef: String(booking.bookingRef || ""),
                },
                selectionKey: removed.selectionKey,
                addOnEntry: {
                  addOnId: removed.addOnId,
                  nameSnapshot: String(removed.entry.nameSnapshot || ""),
                  priceSnapshot: Number(removed.entry.priceSnapshot) || 0,
                  quantity: Math.max(0, Math.floor(Number(removed.entry.quantity) || 0)),
                },
                amount: removed.amount,
                reason: "Booking edited — add-on date is outside the new stay window.",
                recordedBy: "admin",
                recordedByUid: staff.uid,
              });
            }
          }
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
          const resData = reservationSnap.data() || {};
          const childUpdates = resChildrenSnap.docs.map((childDoc) => {
            const childData = childDoc.data() || {};
            if (childDoc.id === bookingId) {
              return {
                status: String(childData.status || ""),
                checkIn: targetCheckIn,
                checkOut: targetCheckOut,
                totalPrice: nextTotalPrice,
                originalTotalPrice:
                  rebuiltAccounting?.originalTotalPrice ??
                  Number(childData.originalTotalPrice ?? childData.totalPrice ?? 0),
                revenueAllocation:
                  rebuiltAccounting?.revenueAllocation ?? childData.revenueAllocation ?? null,
              };
            }
            return {
              status: String(childData.status || ""),
              checkIn: toYmd(childData.checkIn),
              checkOut: toYmd(childData.checkOut),
              totalPrice: Number(childData.totalPrice || 0),
              originalTotalPrice: Number(
                childData.originalTotalPrice ?? childData.totalPrice ?? 0
              ),
              revenueAllocation: childData.revenueAllocation ?? null,
            };
          });

          const activeChildren = childUpdates.filter((c) => c.status !== "cancelled");
          const newResTotal = roundToTwoDecimals(
            activeChildren.reduce((sum, c) => sum + c.totalPrice, 0)
          );
          const newResSubtotal = roundToTwoDecimals(
            activeChildren.reduce((sum, c) => sum + c.originalTotalPrice, 0)
          );
          const aggregateRevenueAllocation = sumAggregateReservationAllocation(
            activeChildren.map((c) => c.revenueAllocation)
          );
          const actualDateRange = computeReservationActualDateRange(
            toYmd(resData.checkIn) || targetCheckIn,
            toYmd(resData.checkOut) || targetCheckOut,
            activeChildren.map((c) => ({
              checkIn: c.checkIn,
              checkOut: c.checkOut,
            }))
          );

          const resUpdate: Record<string, unknown> = {
            totalPrice: newResTotal,
            subtotal: newResSubtotal,
            originalSubtotal: newResSubtotal,
            aggregateRevenueAllocation,
            actualDateRange,
            updatedAt: nowTs,
          };

          const isLeadChild =
            resChildrenSnap.docs.length <= 1 ||
            Number(booking.reservationPosition || 1) === 1 ||
            String(resData.leadGuestEmail || "").trim().toLowerCase() ===
              (beforeSnapshot.guestEmail || "");
          if (isLeadChild) {
            if (guestNameChanged) resUpdate.leadGuestName = afterSnapshot.guestName;
            if (guestEmailChanged) resUpdate.leadGuestEmail = afterSnapshot.guestEmail;
            if (guestPhoneChanged) resUpdate.leadGuestPhone = afterSnapshot.guestPhone;
          }

          transaction.update(adminDb.collection("reservations").doc(reservationId), resUpdate);
        }

        transaction.update(reqRef, {
          status: "approved",
          before: beforeSnapshot,
          after: afterSnapshot,
          priceDelta,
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
          changedFields,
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

      // ── kind === "payment-correction" ──
      const changes = (reqData.changes || {}) as PaymentCorrectionChanges;
      const paymentRef = approvePaymentRef!;
      const paymentSnap = approvePaymentSnap!;
      if (!paymentSnap.exists) {
        throw new BookingValidationError("Target payment record not found.", 404);
      }

      const paymentData = paymentSnap.data() || {};
      if (paymentData.voided === true) {
        throw new BookingValidationError("This payment record has already been voided.", 400);
      }

      const targetBookingId = approveTargetBookingId;
      const targetBookingRef = approveTargetBookingRef;
      const targetBookingSnap = approveTargetBookingSnap;
      const targetBookingData = targetBookingSnap.exists ? targetBookingSnap.data() || {} : booking;

      if (targetBookingId !== bookingId && targetBookingSnap.exists) {
        const targetStatus = String(targetBookingData.status || "");
        if (!(BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(targetStatus)) {
          throw new BookingValidationError(
            `Payments attributed to a booking with status "${targetStatus}" cannot be corrected.`,
            400
          );
        }
      }

      const ledgerForPaidAmount = approveLedgerForPaidAmount;

      const oldAmount = roundToTwoDecimals(Number(paymentData.amount || 0));
      const newAmount = roundToTwoDecimals(changes.amount);
      const newRef = changes.transactionReference ? changes.transactionReference.trim() || null : null;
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
        transactionReference: newRef,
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
      const nextPaid = computeNextPaidAmountAfterCorrection({
        bookingData: targetBookingData,
        bookingId: targetBookingId,
        reservationId,
        amountDelta,
        ledger: ledgerForPaidAmount,
      });
      transaction.update(targetBookingRef, {
        paidAmount: nextPaid,
        updatedAt: nowTs,
        handledBy: staff.uid,
        editHistory: FieldValue.arrayUnion(historyEntry),
      });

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
        targetId: targetBookingId,
        targetLabel: String(targetBookingData.bookingRef || targetBookingId),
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

      const actor = serverAuditActor(staff, staffName);
      const auditEntry = buildServerAuditEntry({
        action: "bookings.edit-rejected",
        targetCollection: "bookings",
        targetId: String(docData.bookingId || parsed.data.requestId),
        targetLabel: String(docData.bookingRef || docData.bookingId || ""),
        changedFields: ["editRequestStatus"],
        before: { status: "pending", kind: String(docData.kind || "booking-edit") },
        after: { status: "rejected", kind: String(docData.kind || "booking-edit") },
        actor,
        reason: parsed.data.rejectionReason,
        timestamp: nowTs,
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);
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
