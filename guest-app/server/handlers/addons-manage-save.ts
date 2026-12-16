// Per BR-12 (Phase 14 — Other Add-Ons, decision #245 reserved,
// 2026-10-14): the guest Manage Other Add-Ons save-batch
// endpoint.
//
//   POST /api/bookings/addons/update
//
// Body shape mirrors `handleUpdateBreakfast` but the
// per-day × per-add-on selection map replaces the
// per-day × per-guest slot map. Each op is one of:
//
//   • add:      [{ selectionKey, addOnId, quantity, priceSnapshot, nameSnapshot, unitSnapshot, cutoffHoursBeforeCheckInSnapshot }]
//   • change:   [{ selectionKey, addOnId, quantity, priceSnapshot, nameSnapshot, unitSnapshot }]
//   • remove:   [{ selectionKey }]
//
// Per OCT-C2 (2026-10-20): the `priceSnapshot` / `nameSnapshot` /
// `unitSnapshot` / `cutoffHoursBeforeCheckInSnapshot` fields on
// the wire are ADVISORY ONLY — the server sources every snapshot
// field from the LIVE `addOns` catalog (an `add`) or keeps the
// entry's existing snapshot (a `change`, where only `quantity` is
// guest-editable). They are still accepted so a cached guest
// bundle keeps working. DO NOT reintroduce `op.priceSnapshot ??
// liveAddOn.price` — the client always sends the field, so the
// catalog fallback could never fire and a guest could set their
// own price.
//
// All ops are validated against the live `addOns` catalog
// + the per-add-on cut-off + the per-selection
// `otherAddOnServed` lock inside one Firestore transaction.
// A locked or served selection rejects the whole batch with
// 400 + a human message. On success:
//
//   1. Each op writes an `otherAddOnAudit/{autoId}` entry.
//   2. `remove` of a paid selection also writes a
//      `bookings/{id}/refunds/{refundId}` entry with
//      `category: "otherAddOn"`, status: "pending".
//   3. `otherAddOnTotal` + `hasAnyOtherAddOns` are
//      recomputed via the BR-12 helpers.
//   4. Idempotent on `clientBatchId` (60s window).
//
// Lookup-token gated (same as `handleGetAddOnsManage`).
// Turnstile gated by apiRouter layer.

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Timestamp } from "firebase-admin/firestore";
import { adminDb } from "../lib/firebase-admin";
// Per OCT-M1 (2026-10-20, decision #295): the hotel-wide
// "Add-ons enabled" master switch + the message the guest sees.
import {
  loadOtherAddOnsHotelEnabled,
  OTHER_ADD_ONS_UNAVAILABLE_ERROR
} from "../lib/otherAddOns-settings";
import { writeNotification } from "../lib/notifications";
import {
  OtherAddOnUpdateSchema,
  computeOtherAddOnCutoffState,
  recomputeOtherAddOnTotal,
  hasAnyOtherAddOns,
  normalizeAddOn,
  parseOtherAddOnSelectionKey,
  buildOtherAddOnSelectionKey,
  // Per OCT-M3 (2026-10-20, decision #291): the shared
  // read-only-booking rule.
  isOtherAddOnBookingMutable,
  OTHER_ADD_ON_READ_ONLY_ERROR,
  // Per OCT-M5 (2026-10-20, decision #292): the shared UTC
  // calendar-date key helper (the cut-off anchor).
  toUtcDateKey,
  // Per OCT-L3 (2026-10-20, decision #299): the shared 2dp money
  // rule — the refund amount must match the billed total.
  roundToTwoDecimals,
  // Per MRB-11b (QA pass 2026-10-25): the BR-12 other add-ons sit on
  // top of the room bill (OCT-FOL-01), so the MRB-11 revenue
  // allocation has to be re-derived when they change.
  rebuildBookingRevenueAllocation,
  type AddOn,
  type OtherAddOnSelectionEntry
} from "@spark-inn/shared";
import {
  OTHER_ADDON_OP_ERROR,
  assertAddOnExists,
  assertNotLocked,
  assertSelectionForAdd,
  assertSelectionForChange,
  auditOtherAddOnOp,
  createOtherAddOnRefundLiability
} from "../lib/otherAddOn-selections";

const IDEMPOTENCY_WINDOW_MS = 60_000;

interface SaveOp {
  kind: "add" | "change" | "remove";
  selectionKey: string;
  addOnId: string;
  quantity?: number;
  priceSnapshot?: number;
  nameSnapshot?: string;
  unitSnapshot?: "per-person" | "per-stay";
  cutoffHoursBeforeCheckInSnapshot?: number;
}

function readOps(body: any): {
  add: SaveOp[];
  change: SaveOp[];
  remove: SaveOp[];
} {
  const out = { add: [] as SaveOp[], change: [] as SaveOp[], remove: [] as SaveOp[] };
  const mapOp = (raw: any, kind: SaveOp["kind"]): SaveOp | null => {
    if (!raw || typeof raw !== "object") return null;
    const selectionKey = String(raw.selectionKey || "").trim();
    const addOnId = String(raw.addOnId || "").trim();
    if (!selectionKey || !addOnId) return null;
    const op: SaveOp = { kind, selectionKey, addOnId };
    if (kind !== "remove") {
      op.quantity = Math.max(0, Math.floor(Number(raw.quantity ?? 0)));
      op.priceSnapshot = Math.max(0, Number(raw.priceSnapshot ?? 0));
      op.nameSnapshot = String(raw.nameSnapshot || "").trim().slice(0, 120);
      op.unitSnapshot = raw.unitSnapshot === "per-stay" ? "per-stay" : "per-person";
      op.cutoffHoursBeforeCheckInSnapshot = Math.max(
        0,
        Math.min(168, Math.floor(Number(raw.cutoffHoursBeforeCheckInSnapshot ?? 24)))
      );
    }
    return op;
  };
  if (Array.isArray(body?.add)) for (const r of body.add) { const m = mapOp(r, "add"); if (m) out.add.push(m); }
  if (Array.isArray(body?.change)) for (const r of body.change) { const m = mapOp(r, "change"); if (m) out.change.push(m); }
  if (Array.isArray(body?.remove)) for (const r of body.remove) { const m = mapOp(r, "remove"); if (m) out.remove.push(m); }
  return out;
}

function opErrorToMessage(code: string): string {
  if (code === OTHER_ADDON_OP_ERROR.ADDON_NOT_AVAILABLE) return "That add-on is not available.";
  if (code === OTHER_ADDON_OP_ERROR.SELECTION_ALREADY_ORDERED) return "Add-on already ordered for that day.";
  if (code === OTHER_ADDON_OP_ERROR.SELECTION_NOT_ORDERED) return "Nothing to change — add the add-on first.";
  if (code === OTHER_ADDON_OP_ERROR.INVALID_QUANTITY) return "Quantity must be between 0 and 50.";
  if (code.startsWith(OTHER_ADDON_OP_ERROR.LOCKED_DATE_PREFIX)) {
    const date = code.slice(OTHER_ADDON_OP_ERROR.LOCKED_DATE_PREFIX.length);
    return `Ordering closed for ${date}.`;
  }
  // Per OCT-M5 (2026-10-20, decision #292): the booking has no
  // usable check-in date, so the cut-off anchor cannot be
  // computed. Refuse rather than fall back to the per-service-date
  // anchor (which is the bug this fix removes).
  if (code === "BOOKING_CHECK_IN_MISSING") {
    return "This booking has no check-in date, so the add-on cut-off cannot be applied. Please contact the front desk.";
  }
  return "Could not save the add-on change.";
}

export async function handleUpdateAddOns(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const parsed = OtherAddOnUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: "Invalid other-add-ons update payload." });
  }

  const { bookingRef, lookupToken, clientBatchId } = parsed.data;
  const ops = readOps(req.body || {});
  const totalOps = ops.add.length + ops.change.length + ops.remove.length;
  if (totalOps === 0) {
    return res.status(400).json({ success: false, error: "No add-on changes supplied." });
  }
  if (totalOps > 80) {
    return res.status(400).json({ success: false, error: "Too many add-on changes in one batch." });
  }

  // Idempotency: a 60s cache keyed on `clientBatchId` per
  // booking. Mirrors the BR-04 breakfast idempotency.
  const idempotencyRef = adminDb.collection("idempotencyLog").doc(`addons-update:${bookingRef}:${clientBatchId}`);
  try {
    const existing = await idempotencyRef.get();
    if (existing.exists) {
      const stamp = existing.data() || {};
      const ageMs = Date.now() - Number(stamp.createdAtMs || 0);
      if (ageMs < IDEMPOTENCY_WINDOW_MS) {
        return res.status(200).json({
          success: true,
          idempotent: true,
          otherAddOnTotal: Number(stamp.otherAddOnTotal || 0),
          hasAnyOtherAddOns: Boolean(stamp.hasAnyOtherAddOns),
          pendingRefunds: stamp.pendingRefunds || []
        });
      }
    }
  } catch {
    // Fall through — treat as a fresh request.
  }

  // Look up the booking by ref + token.
  const bookingQ = await adminDb
    .collection("bookings")
    .where("bookingRef", "==", bookingRef)
    .limit(1)
    .get();
  if (bookingQ.empty) {
    return res.status(404).json({ success: false, error: "Booking not found." });
  }
  const bookingDoc = bookingQ.docs[0];
  if (String(bookingDoc.data().lookupToken || "") !== lookupToken) {
    return res.status(404).json({ success: false, error: "Booking not found." });
  }
  const bookingId = bookingDoc.id;
  const bookingData = bookingDoc.data();
  const status = String(bookingData.status || "").trim();
  // Per OCT-M3 (2026-10-20, decision #291): the read-only rule
  // now lives in ONE shared helper (`isOtherAddOnBookingMutable`)
  // so the guest path, the staff update path and the staff
  // mark-served path can never drift apart.
  if (!isOtherAddOnBookingMutable(status)) {
    return res.status(400).json({ success: false, error: OTHER_ADD_ON_READ_ONLY_ERROR });
  }

  // Per OCT-M1 (2026-10-20, decision #295): the hotel-wide
  // "Add-ons enabled" master switch gates the GUEST purchase path.
  //
  // The catalog endpoint already returns an empty catalog when the
  // hotel has taken other add-ons off sale, so the guest UI cannot
  // offer one — but the guest app is not the only way to reach this
  // endpoint. Without this gate a guest could still POST an order
  // for an enabled add-on while the hotel's switch was off, which
  // is exactly the "admin believes add-ons are off, guests keep
  // buying" gap OCT-M1 describes.
  //
  // The STAFF path (`addons-staff-update.ts`) is deliberately NOT
  // gated: the front desk recording an add-on a guest asked for at
  // the desk is an operational override, and the staff drawer gets
  // an empty catalog from the config endpoint anyway.
  const hotelEnabled = await loadOtherAddOnsHotelEnabled();
  if (!hotelEnabled) {
    return res
      .status(400)
      .json({ success: false, error: OTHER_ADD_ONS_UNAVAILABLE_ERROR });
  }

  // Load the add-on catalog inside the transaction's
  // setup phase (read-before-write rule). Defensive: an
  // empty catalog rejects every op with 400.
  const addOnSnap = await adminDb.collection("addOns").get();
  const addOnById = new Map<string, AddOn>();
  for (const d of addOnSnap.docs) {
    const norm = normalizeAddOn({ id: d.id, ...d.data() }, d.id);
    if (norm) addOnById.set(norm.id, norm);
  }

  if (addOnById.size === 0) {
    return res.status(400).json({ success: false, error: "No add-ons available right now." });
  }

  let opCode: string | null = null;
  let pendingRefundKeys: string[] = [];
  let newTotal = 0;
  let newHasAny = false;
  let bookingRoomNumber: string | null = null;
  let arrangedRemovedItems: string[] = [];
  let opSummaryHighlights: string[] = [];

  try {
    await adminDb.runTransaction(async (transaction) => {
      arrangedRemovedItems = [];
      opSummaryHighlights = [];
      pendingRefundKeys = [];
      const bookingRefInTx = adminDb.collection("bookings").doc(bookingId);
      const bookingSnap = await transaction.get(bookingRefInTx);
      if (!bookingSnap.exists) {
        opCode = "BOOKING_NOT_FOUND";
        return;
      }
      const liveBooking = bookingSnap.data() || {};
      bookingRoomNumber = typeof liveBooking.roomNumber === "string" && liveBooking.roomNumber.trim()
        ? liveBooking.roomNumber.trim()
        : null;
      // Per OCT-M5 (2026-10-20, decision #292): the booking's
      // check-in date — the cut-off anchor for every op in this
      // transaction. Derived with the shared helper so the write
      // path, the Manage page and the admin drawer all use the
      // same UTC calendar key.
      const liveCheckInDate = toUtcDateKey(liveBooking.checkIn as any);
      if (!liveCheckInDate) {
        opCode = "BOOKING_CHECK_IN_MISSING";
        return;
      }
      const liveSelections: Record<string, OtherAddOnSelectionEntry[]> =
        liveBooking.otherAddOnSelections && typeof liveBooking.otherAddOnSelections === "object"
          ? { ...liveBooking.otherAddOnSelections }
          : {};
      const liveServed: Record<string, unknown> =
        liveBooking.otherAddOnServed && typeof liveBooking.otherAddOnServed === "object"
          ? liveBooking.otherAddOnServed
          : {};
      const livePrep: Record<string, { status?: string }> =
        liveBooking.otherAddOnPrep && typeof liveBooking.otherAddOnPrep === "object"
          ? (liveBooking.otherAddOnPrep as Record<string, { status?: string }>)
          : {};

      // Build the next state by replaying ops in
      // `add → change → remove` order (so a remove-then-
      // re-add doesn't race).
      const next: Record<string, OtherAddOnSelectionEntry[]> = { ...liveSelections };
      const auditWrites: Array<{
        op: SaveOp;
        addOnSnapshot: { addOnId: string; name: string; price: number; quantity: number } | null;
        actorRole: "guest";
        reason: string | null;
        occurredAfterCutoff: boolean;
      }> = [];
      const refundWrites: Array<{
        selectionKey: string;
        entry: OtherAddOnSelectionEntry;
        amount: number;
      }> = [];
      const now = new Date();
      const nowIso = now.toISOString();
      const livePaidAmount = Number(liveBooking.paidAmount || 0);

      // 1) REMOVEs first.
      for (const op of ops.remove) {
        const parsedKey = parseOtherAddOnSelectionKey(op.selectionKey);
        if (!parsedKey) {
          opCode = OTHER_ADDON_OP_ERROR.ADDON_NOT_AVAILABLE;
          return;
        }
        const liveAddOn = addOnById.get(op.addOnId);
        if (!liveAddOn) {
          opCode = OTHER_ADDON_OP_ERROR.ADDON_NOT_AVAILABLE;
          return;
        }
        try {
          assertNotLocked({
            selectionKey: op.selectionKey,
            serverNow: now,
            addOn: liveAddOn,
            // Per OCT-M5 (2026-10-20, decision #292): the
            // cut-off anchor is the BOOKING's check-in, not the
            // selection's own service date. The parameter is now
            // required, so the compiler enforces it.
            checkInDate: liveCheckInDate
          });
        } catch (err: any) {
          opCode = String(err?.message || OTHER_ADDON_OP_ERROR.LOCKED_DATE_PREFIX);
          return;
        }
        if (liveServed[op.selectionKey]) {
          opCode = `SERVE_BLOCKED:${op.selectionKey}`;
          return;
        }
        // Per OCT-L4 (2026-10-20, decision #299): this call is now
        // WRAPPED, like the change op below and like the staff
        // handler's remove op.
        //
        // `assertSelectionForChange` throws `SELECTION_NOT_ORDERED`
        // when the selection is missing or already removed. Unwrapped,
        // the throw escaped the transaction and the outer catch
        // answered 500 "Failed to save add-on changes." — a client
        // error dressed up as a server fault. The staff handler
        // (`addons-staff-update.ts`) already wrapped the same call
        // and answered 400; the guest path now agrees.
        try {
          assertSelectionForChange(next, op.selectionKey);
        } catch (err: any) {
          opCode = String(err?.message || OTHER_ADDON_OP_ERROR.SELECTION_NOT_ORDERED);
          return;
        }
        const dateKey = parsedKey.date;
        const prior = (next[dateKey] || []).find((e) => e && e.addOnId === parsedKey.addOnId);
        if (!prior) continue;
        if (livePrep[op.selectionKey]?.status === "arranged") {
          arrangedRemovedItems.push(`${prior.nameSnapshot} (${dateKey})`);
        }
        opSummaryHighlights.push(`removed ${prior.nameSnapshot} (${dateKey})`);
        const quantity = Math.max(0, Math.floor(Number(prior.quantity) || 0));
        const price = Math.max(0, Number(prior.priceSnapshot) || 0);
        // Per OCT-L3 (2026-10-20, decision #299): the refund amount
        // uses the shared 2dp money rule, so it matches the billed
        // total exactly.
        const totalAmt = roundToTwoDecimals(price * quantity);
        const marked: OtherAddOnSelectionEntry = {
          ...prior,
          removedAt: nowIso,
          removedBy: "guest",
          lastModifiedAt: nowIso,
          lastModifiedBy: "guest"
        };
        next[dateKey] = (next[dateKey] || []).map((e) =>
          e && e.addOnId === parsedKey.addOnId ? marked : e
        );
        if (totalAmt > 0 && livePaidAmount > 0) {
          refundWrites.push({
            selectionKey: op.selectionKey,
            entry: marked,
            amount: totalAmt
          });
        }
        auditWrites.push({
          op,
          addOnSnapshot: { addOnId: op.addOnId, name: prior.nameSnapshot, price, quantity },
          actorRole: "guest",
          reason: "Guest removed add-on.",
          occurredAfterCutoff: false
        });
      }

      // 2) ADDs.
      for (const op of ops.add) {
        const parsedKey = parseOtherAddOnSelectionKey(op.selectionKey);
        if (!parsedKey) {
          opCode = OTHER_ADDON_OP_ERROR.ADDON_NOT_AVAILABLE;
          return;
        }
        const liveAddOn = addOnById.get(op.addOnId);
        if (!liveAddOn) {
          opCode = OTHER_ADDON_OP_ERROR.ADDON_NOT_AVAILABLE;
          return;
        }
        try {
          assertNotLocked({
            selectionKey: op.selectionKey,
            serverNow: now,
            addOn: liveAddOn,
            // Per OCT-M5 (2026-10-20, decision #292): the
            // cut-off anchor is the BOOKING's check-in, not the
            // selection's own service date. The parameter is now
            // required, so the compiler enforces it.
            checkInDate: liveCheckInDate
          });
        } catch (err: any) {
          opCode = String(err?.message || OTHER_ADDON_OP_ERROR.LOCKED_DATE_PREFIX);
          return;
        }
        if (liveServed[op.selectionKey]) {
          opCode = `SERVE_BLOCKED:${op.selectionKey}`;
          return;
        }
        try {
          assertAddOnExists(addOnById, op.addOnId);
          assertSelectionForAdd(next, op.selectionKey);
        } catch (err: any) {
          opCode = String(err?.message || OTHER_ADDON_OP_ERROR.SELECTION_ALREADY_ORDERED);
          return;
        }
        const dateKey = parsedKey.date;
        // Per OCT-C2 (2026-10-20, audit
        // `plan/project/AUDIT-OCTOBER-2026.md`): the snapshot
        // fields come from the LIVE CATALOG, never from the
        // request. The pre-fix code preferred the client's
        // `op.priceSnapshot` (`op.priceSnapshot ?? liveAddOn.price`
        // — the client always sends it, so the catalog fallback
        // could never fire), which let a guest buy a ₱500
        // airport transfer for ₱1 and permanently snapshot that
        // price onto the booking.
        //
        // The client still sends `priceSnapshot` / `nameSnapshot` /
        // `unitSnapshot` / `cutoffHoursBeforeCheckInSnapshot` (an
        // older guest bundle may be cached) — they are accepted
        // and IGNORED. The catalog price is the only price.
        const entry: OtherAddOnSelectionEntry = {
          addOnId: op.addOnId,
          nameSnapshot: liveAddOn.name,
          priceSnapshot: Math.max(0, Number(liveAddOn.price) || 0),
          quantity: Math.max(0, Math.floor(Number(op.quantity ?? 0) || 0)),
          unitSnapshot: liveAddOn.unit,
          addedAt: nowIso,
          addedBy: "guest",
          lastModifiedAt: nowIso,
          lastModifiedBy: "guest",
          removedAt: null,
          removedBy: null,
          cutoffHoursBeforeCheckInSnapshot: Math.max(
            0,
            Math.min(168, Math.floor(Number(liveAddOn.cutoffHoursBeforeCheckIn) || 24))
          )
        };
        next[dateKey] = [...(next[dateKey] || []), entry];
        auditWrites.push({
          op,
          addOnSnapshot: {
            addOnId: entry.addOnId,
            name: entry.nameSnapshot,
            price: entry.priceSnapshot,
            quantity: entry.quantity
          },
          actorRole: "guest",
          reason: null,
          occurredAfterCutoff: false
        });
      }

      // 3) CHANGEs.
      for (const op of ops.change) {
        const parsedKey = parseOtherAddOnSelectionKey(op.selectionKey);
        if (!parsedKey) {
          opCode = OTHER_ADDON_OP_ERROR.ADDON_NOT_AVAILABLE;
          return;
        }
        const liveAddOn = addOnById.get(op.addOnId);
        if (!liveAddOn) {
          opCode = OTHER_ADDON_OP_ERROR.ADDON_NOT_AVAILABLE;
          return;
        }
        try {
          assertNotLocked({
            selectionKey: op.selectionKey,
            serverNow: now,
            addOn: liveAddOn,
            // Per OCT-M5 (2026-10-20, decision #292): the
            // cut-off anchor is the BOOKING's check-in, not the
            // selection's own service date. The parameter is now
            // required, so the compiler enforces it.
            checkInDate: liveCheckInDate
          });
        } catch (err: any) {
          opCode = String(err?.message || OTHER_ADDON_OP_ERROR.LOCKED_DATE_PREFIX);
          return;
        }
        if (liveServed[op.selectionKey]) {
          opCode = `SERVE_BLOCKED:${op.selectionKey}`;
          return;
        }
        // Per AI-BROWSER-QA (2026-10-25, scenario AO-08): a CHANGE op
        // with a quantity of 0 that lands on a selection this batch
        // ALREADY removed is redundant, not wrong. The removal is the
        // whole story; failing the batch here answered "Nothing to
        // change — add the add-on first." for a change that had in
        // fact been applied. The guest client no longer emits the
        // redundant op (see `buildOtherAddOnManageOps`), and the server
        // no longer misreports one that arrives.
        const changeQuantity = Math.max(0, Math.floor(Number(op.quantity ?? 0) || 0));
        const existingSelection = (next[parsedKey.date] || []).find(
          (e) => e && e.addOnId === parsedKey.addOnId
        );
        if (
          changeQuantity === 0 &&
          existingSelection &&
          existingSelection.removedAt !== null &&
          existingSelection.removedAt !== undefined
        ) {
          continue;
        }
        try {
          assertSelectionForChange(next, op.selectionKey);
        } catch (err: any) {
          opCode = String(err?.message || OTHER_ADDON_OP_ERROR.SELECTION_NOT_ORDERED);
          return;
        }
        const dateKey = parsedKey.date;
        const prior = (next[dateKey] || []).find((e) => e && e.addOnId === parsedKey.addOnId);
        if (!prior) continue;
        const updated: OtherAddOnSelectionEntry = {
          ...prior,
          // Per OCT-C2 (2026-10-20): a CHANGE may only alter the
          // QUANTITY. The name / price / unit are the entry's
          // existing snapshot — the pre-fix code preferred the
          // client's `op.priceSnapshot` here too, so a guest
          // could re-price an existing line item on the way in.
          //
          // The snapshot is intentionally NOT re-read from the
          // catalog on a change: per OTHER-ADD-ONS.md the guest
          // keeps the price they ordered at, even if the admin
          // changes the catalog price afterwards. A NEW order
          // takes the current catalog price (see the add op).
          nameSnapshot: prior.nameSnapshot,
          priceSnapshot: prior.priceSnapshot,
          quantity: Math.max(0, Math.floor(Number(op.quantity ?? prior.quantity) || 0)),
          unitSnapshot: prior.unitSnapshot,
          lastModifiedAt: nowIso,
          lastModifiedBy: "guest"
        };
        next[dateKey] = (next[dateKey] || []).map((e) =>
          e && e.addOnId === parsedKey.addOnId ? updated : e
        );
        auditWrites.push({
          op,
          addOnSnapshot: {
            addOnId: updated.addOnId,
            name: updated.nameSnapshot,
            price: updated.priceSnapshot,
            quantity: updated.quantity
          },
          actorRole: "guest",
          reason: null,
          occurredAfterCutoff: false
        });
        opSummaryHighlights.push(`${updated.nameSnapshot} ×${updated.quantity} (${dateKey})`);
      }

      // Compute the new total + hasAny.
      newTotal = recomputeOtherAddOnTotal(next);
      newHasAny = hasAnyOtherAddOns(next);

      // Per MRB-11b (QA pass 2026-10-25): the BR-12 other add-ons sit
      // on top of the room bill (OCT-FOL-01), so the MRB-11 revenue
      // allocation has to be RE-DERIVED when they change. This path
      // used to write only `otherAddOnTotal`, leaving the stored
      // allocation describing the OLD bill — so every revenue stream
      // that reads it under-reported by exactly this amount (the
      // production book was short by ₱3,950).
      const previousOtherAddOnTotal = recomputeOtherAddOnTotal(
        (liveBooking.otherAddOnSelections || {}) as Record<string, OtherAddOnSelectionEntry[]>
      );
      const revenueAllocation = rebuildBookingRevenueAllocation({
        existingAllocation: liveBooking.revenueAllocation,
        grossSubtotal: Number(liveBooking.originalTotalPrice) || 0,
        totalPrice: Number(liveBooking.totalPrice) || 0,
        otherAddOnTotal: newTotal,
        previousOtherAddOnTotal
      });

      // Write the booking update.
      transaction.update(bookingRefInTx, {
        otherAddOnSelections: next,
        otherAddOnTotal: newTotal,
        hasAnyOtherAddOns: newHasAny,
        revenueAllocation,
        updatedAt: Timestamp.now()
      });

      // Write refund liab + audit.
      for (const r of refundWrites) {
        createOtherAddOnRefundLiability({
          transaction,
          booking: { id: bookingId, bookingRef },
          selectionKey: r.selectionKey,
          addOnEntry: {
            addOnId: r.entry.addOnId,
            nameSnapshot: r.entry.nameSnapshot,
            priceSnapshot: r.entry.priceSnapshot,
            quantity: r.entry.quantity
          },
          amount: r.amount,
          reason: `Guest removed ${r.entry.nameSnapshot} on ${parseOtherAddOnSelectionKey(r.selectionKey)?.date || ""}.`,
          recordedBy: "guest",
          recordedByUid: "guest"
        });
        pendingRefundKeys.push(r.selectionKey);
      }

      for (const a of auditWrites) {
        auditOtherAddOnOp({
          transaction,
          bookingId,
          selectionKey: a.op.selectionKey,
          action:
            a.op.kind === "add"
              ? "add"
              : a.op.kind === "change"
                ? "change"
                : "remove",
          addOnSnapshot: a.addOnSnapshot,
          actorUid: "guest",
          actorRole: a.actorRole,
          // Per OCT-H7 (2026-10-20, decision #286): the object form
          // carries BOTH the free-text reason and the cut-off flag.
          // On the guest surface the flag is always `false` (the
          // guest is blocked once a date locks), but passing it
          // explicitly keeps the intent visible instead of
          // relying on the default.
          reasonOrCutoff: {
            reason: a.reason,
            occurredAfterCutoff: a.occurredAfterCutoff
          }
        });
      }
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: "Failed to save add-on changes."
    });
  }

  if (opCode) {
    return res.status(400).json({
      success: false,
      error: opErrorToMessage(opCode)
    });
  }

  // Write the idempotency stamp.
  try {
    await idempotencyRef.set({
      bookingRef,
      clientBatchId,
      createdAtMs: Date.now(),
      otherAddOnTotal: newTotal,
      hasAnyOtherAddOns: newHasAny,
      pendingRefunds: pendingRefundKeys
    });
  } catch {
    // Non-fatal — the operation already succeeded.
  }

  // Per AOP-03 (decision #348): alert the desk when a guest updates add-ons,
  // escalating to an urgent title if an already-arranged add-on was removed.
  if (arrangedRemovedItems.length > 0 || opSummaryHighlights.length > 0 || ops.add.length > 0) {
    const roomSuffix = bookingRoomNumber ? `, Room ${bookingRoomNumber}` : "";
    let notifTitle: string;
    if (arrangedRemovedItems.length > 0) {
      const more = arrangedRemovedItems.length > 1 ? ` (+${arrangedRemovedItems.length - 1} more)` : "";
      notifTitle = `Arranged add-on removed — ${arrangedRemovedItems[0]}${more} (${bookingRef}${roomSuffix})`;
    } else if (opSummaryHighlights.length > 0) {
      const more = opSummaryHighlights.length > 1 ? ` (+${opSummaryHighlights.length - 1} more)` : "";
      notifTitle = `Add-on updated — ${opSummaryHighlights[0]}${more} (${bookingRef}${roomSuffix})`;
    } else {
      const count = ops.add.length;
      notifTitle = `New add-on added — ${count} item${count > 1 ? "s" : ""} (${bookingRef}${roomSuffix})`;
    }
    await writeNotification({
      type: "addon-prep",
      title: notifTitle,
      entityType: "booking",
      entityId: bookingId,
      roomNumber: bookingRoomNumber,
      bookingRef
    });
  }

  return res.status(200).json({
    success: true,
    otherAddOnTotal: newTotal,
    hasAnyOtherAddOns: newHasAny,
    pendingRefunds: pendingRefundKeys
  });
}