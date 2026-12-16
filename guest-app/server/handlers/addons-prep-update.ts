// Per AOP (Add-On Advance Prep, decision #348): staff endpoint to update
// the 3-state operational prep status (`pending` | `arranged` | `done`) and
// optional staff logistics note (`note`, max 300 chars) on a booking's
// non-breakfast add-on selection.
//
//   POST /api/bookings/addons/prep-update
//
// Transactional contract (FOL-03 read-before-write):
//   1. Read `bookings/{bookingId}`.
//   2. Enforce `isOtherAddOnBookingMutable(liveBooking.status)`.
//   3. Validate `selectionKey` and confirm an active selection
//      (`removedAt == null && quantity > 0`) exists at `otherAddOnSelections[date]`.
//   4. Write `otherAddOnPrep[selectionKey]` with status, note, timestamp, and
//      staff attribution (`updatedBy`, `updatedByName`).
//   5. Bidirectional sync with `otherAddOnServed`:
//      - `status === "done"` -> stamp `otherAddOnServed[selectionKey]` (preserving
//        existing `servedAt` if already stamped).
//      - `status !== "done"` -> remove `otherAddOnServed[selectionKey]`.
//   6. Append `otherAddOnAudit` (`action: "prep-update"`) and stage a server
//      `auditLogs` row (`action: "bookings.update"`, PII-safe: never copies
//      free-text `prepNote` into `before`/`after`).

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Timestamp } from "firebase-admin/firestore";
import { adminDb } from "../lib/firebase-admin";
import {
  OtherAddOnPrepUpdateSchema,
  parseOtherAddOnSelectionKey,
  isOtherAddOnBookingMutable,
  OTHER_ADD_ON_READ_ONLY_ERROR,
  normalizeOtherAddOnPrepStatus,
  type OtherAddOnPrepEntry,
  type OtherAddOnSelectionEntry
} from "@spark-inn/shared";
import { auditOtherAddOnOp } from "../lib/otherAddOn-selections";
import { buildServerAuditEntry, stageServerAuditRow } from "../lib/audit-writer";
import { resolveStaffDisplayName } from "../lib/staffNames";

export async function handleUpdateOtherAddOnPrep(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const parsed = OtherAddOnPrepUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      error: parsed.error.issues[0]?.message || "Invalid add-on prep payload."
    });
  }

  const { bookingId, selectionKey, status, note } = parsed.data;
  const parsedKey = parseOtherAddOnSelectionKey(selectionKey);
  if (!parsedKey) {
    return res.status(400).json({ success: false, error: "Invalid add-on selection key." });
  }

  const staff = (req as any).staff || {};
  const actorUid = String(staff.uid || "staff");
  const actorRole: "admin" | "front-desk" = staff.role === "admin" ? "admin" : "front-desk";
  const actorName = await resolveStaffDisplayName(actorUid);

  const bookingRef = adminDb.collection("bookings").doc(bookingId);
  const now = Timestamp.now();

  let opCode: string | null = null;
  let updatedPrepEntry: OtherAddOnPrepEntry | null = null;

  try {
    await adminDb.runTransaction(async (transaction) => {
      const live = await transaction.get(bookingRef);
      if (!live.exists) {
        opCode = "BOOKING_NOT_FOUND";
        return;
      }

      const liveBooking = live.data() || {};
      if (!isOtherAddOnBookingMutable(liveBooking.status)) {
        opCode = "BOOKING_READ_ONLY";
        return;
      }

      const liveSelections: Record<string, OtherAddOnSelectionEntry[]> =
        liveBooking.otherAddOnSelections && typeof liveBooking.otherAddOnSelections === "object"
          ? (liveBooking.otherAddOnSelections as Record<string, OtherAddOnSelectionEntry[]>)
          : {};

      const entry = (liveSelections[parsedKey.date] || []).find(
        (e) =>
          e &&
          e.addOnId === parsedKey.addOnId &&
          (e.removedAt === null || e.removedAt === undefined) &&
          Math.floor(Number(e.quantity) || 0) > 0
      );

      if (!entry) {
        opCode = "SELECTION_NOT_FOUND";
        return;
      }

      const livePrep: Record<string, OtherAddOnPrepEntry> =
        liveBooking.otherAddOnPrep && typeof liveBooking.otherAddOnPrep === "object"
          ? { ...(liveBooking.otherAddOnPrep as Record<string, OtherAddOnPrepEntry>) }
          : {};
      const liveServed: Record<string, { servedAt: unknown; servedBy: string }> =
        liveBooking.otherAddOnServed && typeof liveBooking.otherAddOnServed === "object"
          ? { ...(liveBooking.otherAddOnServed as Record<string, { servedAt: unknown; servedBy: string }>) }
          : {};

      const previousPrep = livePrep[selectionKey];
      const previousStatus = previousPrep
        ? normalizeOtherAddOnPrepStatus(previousPrep.status)
        : liveServed[selectionKey]
          ? "done"
          : "pending";
      const previousNote = previousPrep?.note ?? null;
      const nextNote = note ?? null;

      const nextPrepEntry: OtherAddOnPrepEntry = {
        status,
        note: nextNote,
        updatedAt: now,
        updatedBy: actorUid,
        updatedByName: actorName
      };
      livePrep[selectionKey] = nextPrepEntry;
      updatedPrepEntry = nextPrepEntry;

      if (status === "done") {
        if (!liveServed[selectionKey]) {
          liveServed[selectionKey] = {
            servedAt: now,
            servedBy: actorUid
          };
        }
      } else {
        delete liveServed[selectionKey];
      }

      transaction.update(bookingRef, {
        otherAddOnPrep: livePrep,
        otherAddOnServed: liveServed,
        updatedAt: now
      });

      auditOtherAddOnOp({
        transaction,
        bookingId,
        selectionKey,
        action: "prep-update",
        addOnSnapshot: {
          addOnId: entry.addOnId,
          name: entry.nameSnapshot,
          price: entry.priceSnapshot,
          quantity: entry.quantity
        },
        actorUid,
        actorRole,
        reasonOrCutoff: {
          reason: `Prep status: ${previousStatus} -> ${status}`,
          occurredAfterCutoff: false
        }
      });

      const changedFields = ["otherAddOnPrep"];
      if (status === "done" || previousStatus === "done") {
        changedFields.push("otherAddOnServed");
      }
      if (nextNote !== previousNote) {
        changedFields.push("otherAddOnPrepNote");
      }

      const auditRow = buildServerAuditEntry({
        actor: { uid: actorUid, name: actorName, role: actorRole },
        action: "bookings.update",
        targetCollection: "bookings",
        targetId: bookingId,
        targetLabel: liveBooking.bookingRef || bookingId,
        before: {
          [`otherAddOnPrep.${selectionKey}.status`]: previousStatus
        },
        after: {
          [`otherAddOnPrep.${selectionKey}.status`]: status
        },
        changedFields,
        timestamp: now
      });
      if (auditRow) {
        stageServerAuditRow(transaction, auditRow);
      }
    });
  } catch (err: any) {
    console.error("[addons-prep-update] Transaction failed:", err?.message || err);
    return res.status(500).json({ success: false, error: "Failed to update add-on prep status." });
  }

  if (opCode === "BOOKING_NOT_FOUND") {
    return res.status(404).json({ success: false, error: "Booking not found." });
  }
  if (opCode === "BOOKING_READ_ONLY") {
    return res.status(400).json({ success: false, error: OTHER_ADD_ON_READ_ONLY_ERROR });
  }
  if (opCode === "SELECTION_NOT_FOUND") {
    return res.status(404).json({ success: false, error: "Active add-on selection not found." });
  }

  const resolvedPrep = updatedPrepEntry as OtherAddOnPrepEntry | null;
  return res.status(200).json({
    success: true,
    data: {
      selectionKey,
      prep: resolvedPrep
        ? {
            ...resolvedPrep,
            updatedAt: now.toDate().toISOString()
          }
        : null
    }
  });
}
