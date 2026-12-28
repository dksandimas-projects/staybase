import { adminAuth, adminDb } from "../lib/firebase-admin";
import { hashToken, resolveActiveTestRun } from "./test-runs";
// In-flow hold (Steps 2 + 3 countdown banner). The consume
// helper is called best-effort AFTER the booking transaction
// commits — the hold is a UX signal, not a hard inventory
// lock, so a failed consume never rolls back the booking.
// See `server/handlers/in-flow-hold.ts` for the full
// lifecycle + the start / read public endpoints.
import { handleConsumeInFlowHold } from "./in-flow-hold";
import { hasActiveStaffInventoryHoldConflict, isActiveStaffInventoryHold } from "./staff-inventory-holds";
import { Timestamp } from "firebase-admin/firestore";
import { sendBookingTrigger, sendBookingConfirmedWithBalanceTrigger, sendStaffNewBookingTrigger, sendStaffNewPaymentTrigger, sendStaffGuestCancellationTrigger, sendEarlyCheckinResolveTrigger, buildReservationEmailView } from "./email";
import { writeNotification } from "../lib/notifications";
// Per NO-ID-A68 (2026-10-27): a validation error raised inside the
// create transaction must keep its own status instead of collapsing to
// a 500. See `../lib/bookingValidationError.ts`.
import { BookingValidationError } from "../lib/bookingValidationError";
// Per ATR-04 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the
// server-side staff display-name resolver. The check-in / check-out /
// walk-in handlers stamp the acting staff member's UID on the booking,
// and a UID tells a front-desk user nothing — so the server resolves
// the NAME from the same `guests` document the admin app's shared
// `staffNameMap` reads.
import { resolveStaffDisplayName } from "../lib/staffNames";
// Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
// server-side forensic audit writer. Every authenticated staff
// mutation records a row through it.
import {
  buildServerAuditEntry,
  resolveServerAuditActor,
  serverAuditActor,
  stageServerAuditRow,
  writeServerAuditRow
} from "../lib/audit-writer";
// Per BR-06 (Phase 13 — Breakfast Redesign, decision
// #235, 2026-10-13): the unified refund-write helper.
// `handleAddRefund` (CRL-01) routes the actual entry
// creation through `markRefundPaid` so the cancellation
// path + the breakfast path + any future refund path
// share one code path.
import { markRefundPaid } from "../lib/refunds";
import { readPromotionReleases, applyPromotionReleases } from "../lib/voucherRelease";
import {
  buildAppliedPromotionSnapshot,
  calculateSeasonalAwareRoomBreakdown,
  calculateVoucherDiscount,
  calculatePercentDiscount,
  calculateVoucherBase,
  calculateDiscountChain,
  evaluateSeniorVsPromoBestOfTwo,
  getDateKeyInTimezone,
  isPromotionActiveForBookingDate,
  isPromotionUsageAvailable,
  normalizeDiscountScope,
  normalizePromotion,
  resolvePromotionIncludedBreakfastQuota,
  toPublicPromotion,
  type AppliedPromotionSnapshot,
  type Promotion,
  type PromotionLike,
  // Per BR-08 (decision #238, 2026-10-14 — close-out):
  // `calculateBreakfastAddOn` import removed — the helper
  // was deleted from `@spark-inn/shared`. The server now
  // reads the snapshotted `booking.breakfastTotal` directly
  // (computed by `calculateBreakfastMealsTotal` from
  // `booking.breakfastSelections` at create time).
  calculateExtraBedAddOn,
  getCheckInReadiness,
  normalizeSeasonalRateOverrides,
  toDateOrNull,
  validateCorporateCode,
  getManilaDateInfo,
  BOOKING_REF_REGEX,
  generateLookupToken,
  getLockedManualNightlyRate,
  WalkinBookingSchema,
  RescheduleBookingSchema,
  AssignRoomSchema,
  AddRoomBookingSchema,
  MAX_ADVANCE_DAYS,
  // Per PEX-02 (2026-08-01, per decision #147): the shared
  // occupancy rule — one place that decides whether a booking
  // holds the room. Uses the snapshotted `holdExpiresAt` so
  // an expired `pending` hold does not block a later booking
  // (the in-transaction retirement at the create / walkin /
  // reschedule sites marks the expired hold `cancelled`).
  BOOKING_OCCUPYING_STATUSES,
  isBookingOccupyingRoom,
  computeHoldExpiresAt,
  normalizePaymentHoldWindowHours,
  EXPIRED_HOLD_CANCELLATION_REASON,
  // Per CRL-02 (2026-08-02): every cancellation writes a
  // `cancellationSource` of "guest" | "staff" | "system" alongside
  // the existing `cancellationReason`. The source is the parallel
  // discriminator — emails + Reports + future refund-liability (CRL-07)
  // can switch on either field. Source list is pinned by the
  // CANCELLATION_SOURCES constant so a typo in any stamping path
  // breaks the type instead of silently corrupting the audit.
  CANCELLATION_SOURCES,
  // Per CRL-03 (2026-08-02): the server-side status matrix that
  // authorises a cancellation. The handler picks the right set
  // from the `isStaffCancellation` boolean and rejects every
  // other status with a 400. The terminal-status set is the
  // universal "no path can cancel" list.
  GUEST_CANCELLABLE_STATUSES,
  STAFF_CANCELLABLE_STATUSES,
  TERMINAL_CANCELLATION_STATUSES,
  // Per MRB-02 (2026-08-02, per decision #159): the
  // reservation header linkage. The client may preallocate
  // a `reservationId` (UUIDv4) to enable idempotency on
  // retry-after-uncertain-response; the server auto-generates
  // one when the field is absent (no retry guarantee, but
  // the legacy null-reservationId path still works). The
  // regex is the same one `RESERVATION_ID_REGEX` pins in
  // `shared/utils/references.ts`; the server validates +
  // auto-mints via the same helpers. The server computes
  // a `requestFingerprint` (SHA-256 of a canonicalized JSON
  // payload, same byte-equivalence rules as the client's
  // preallocation) and uses it for the in-transaction
  // idempotency replay / 409 conflict matrix.
  RESERVATION_ID_REGEX,
  // In-flow hold (Steps 2 + 3 countdown banner) — the
  // UUIDv4 regex the create schema uses to validate the
  // client-preallocated `holdId`. See
  // `shared/utils/bookingInFlowHold.ts`.
  HOLD_ID_REGEX,
  // `isInFlowHoldActive` is the read-time gate the
  // transaction uses to validate a hold before consuming
  // it (the in-transaction call goes through
  // `handleConsumeInFlowHold` which reuses the same
  // helper for the active-now check).
  isInFlowHoldActive,
  generateReservationId,
  computeRequestFingerprint,
  type FingerprintableReservationRequest,
  // Per EXB-03 (2026-08-01, per decision #145): the
  // capacity overflow rule. Replaces the two CHD-04 hard
  // rejects (`numAdults > maxCapacity` +
  // `numChildren > maxChildren`) with one generalized
  // check: extra beds grant additional occupant slots
  // usable by an adult OR a child. Used by
  // handleCreateBooking / handleCreateWalkin /
  // handleRescheduleBooking. See the JSDoc on the
  // function in `shared/utils/roomTypes.ts` for the
  // exact rule + the edge cases the test pins.
  requiredExtraBedsFor,
  checkRoomTotalOccupancy,
  applyRoomTypeDefaults,
  normalizeOnlineBookingEnabled,
  normalizeCorporateBookingEnabled,
  resolveOnlineBookingDisabledMessage,
  // Per EXB-10 (2026-08-01, per decision #157): the
  // hotel-wide rollaway-bed inventory check. The
  // inventory is configured in
  // `settings/hotelConfig.extraBedInventory` (a positive
  // integer = the count of rollaway beds the hotel
  // physically owns; 0 or absent = the historical "any
  // number" behavior, no constraint). The check runs
  // INSIDE the same Firestore transaction that assigns
  // the room — a read-then-write check outside the
  // transaction would race exactly like RTS-01 (two
  // concurrent bookings both see "1 bed free" and both
  // take it). `countExtraBedsInUse` takes a pre-fetched
  // list of candidate bookings (no Firestore dependency)
  // so the helper is unit-testable; the query lives at
  // each of the 3 call sites (handleCreateBooking +
  // handleCreateWalkin + handleRescheduleBooking).
  // `checkExtraBedInventory` is the pure cap check —
  // `0 inventory` short-circuits to `ok: true` so legacy
  // + freshly bootstrapped projects get the historical
  // semantics for free. See the JSDoc on the helpers in
  // `shared/utils/extraBedInventory.ts` for the exact
  // rule + the edge cases the test pins.
  countExtraBedsInUse,
  checkExtraBedInventory,
  // Per MRB-04 Phase 3 (2026-08-02, per decision #159): the
  // N=1 mapping helper that closes the money-state-mirror
  // rule. The reservation header's `paymentStatus` MUST
  // match the per-room money state. The 3 payment write
  // paths (`handleAddPayment` + `handleVerifyAndRecordPayment`
  // + `handleRejectPayment`) call this helper inside the
  // same `runTransaction` as the booking update, so the
  // header's `paymentStatus` is always in sync with the
  // child booking's `status` for new reservations.
  mapBookingStatusToReservationPaymentStatus,
  // Per MRB-05 (2026-08-02, per decision #159): the N>1
  // aggregate reader that computes the reservation
  // header's `paymentStatus` from the N child
  // `Booking.status` values. For N=1 (today's entire
  // active surface — every reservation has exactly one
  // child booking) the aggregate is the same as the
  // single mapped status from
  // `mapBookingStatusToReservationPaymentStatus`. The 5
  // lifecycle handlers (`handleConfirmBooking` +
  // `handleConfirmBookingWithBalance` +
  // `handleCheckinBooking` + `handleCheckoutBooking` +
  // `handleCancelBooking`) call this helper inside the
  // same `runTransaction` as the booking status flip.
  createCancellationPolicySnapshot,
  normalizeGuestCancellationEnabled,
  computeReservationAggregatePaymentStatus,
  // In-flow hold (Steps 2 + 3 countdown banner). The
  // constant is snapshotted onto the booking doc at
  // create time as `inFlowHoldMinutes` so future reports
  // can attribute expired holds to a specific window even
  // if the constant changes. The consume function lives
  // in `guest-app/server/handlers/in-flow-hold.ts` and is
  // called best-effort AFTER the booking transaction
  // commits (a UX signal, not a hard inventory lock).
  IN_FLOW_HOLD_MINUTES,
  // DR-01 (2026-10-14): strict ISO validation for the
  // create-booking date-range guard below. The schema itself only
  // bounded the string LENGTH (`.max(40)`), so an inverted pair
  // parsed cleanly.
  isValidIsoDate,
  diffNightsBetweenIso
} from "@spark-inn/shared";
// Per CRL-06 (2026-08-02): the preview helper
// (per-scope breakdown). The preview
// handler reads the same `ref + (email | token)`
// credential as the destructive cancel, but
// precomputes the financial effect WITHOUT mutating
// anything. The guest + admin modals render the
// breakdown before the user taps confirm. Imports
// live in a separate block (not appended to the
// MRB-05 import list above) so the existing
// `mrb-05-aggregate-and-handler-mirror.test.ts`
// source-text pattern — which asserts the
// `computeReservationAggregatePaymentStatus,?`
// entry is the last in the import block — still
// matches.
import {
  evaluateCancelPreview,
  buildCancellationLiabilitySnapshot,
  assertBookingRevenueAllocationInvariant,
  // Per MRB-11b (QA pass 2026-10-25): the shared 2dp money rule, so
  // the BR-12 other add-ons are folded into the allocation's add-on
  // stream and total with the same rounding the shared helper uses.
  round2,
  // Per the P1 revenue-reporting audit (2026-10-22): the shared
  // helper that REBUILDS a booking's revenue allocation after a
  // post-create money change (a discount / voucher applied, a
  // voucher removed, a government discount rejected). Those paths
  // move `totalPrice` and used to leave the create-time
  // allocation untouched, so the Reports revenue streams read a
  // stale total.
  rebuildBookingRevenueAllocation,
  // Per SR-01..05 (2026-10-12): the server-side
  // arrival-time validator (parses the hotel's
  // `checkInTime` and returns the set of valid
  // HH:MM values for the 24h window — same helper
  // shape the guest dropdown uses so the two can
  // never drift apart).
  buildArrivalTimeOptions,
  // Per MSL-01 (2026-10-15): the stay-length cap is a per-hotel
  // setting, so the server resolves the raw Firestore value through
  // `resolveMaxStayNights` before any clamp arithmetic. Never pass
  // the raw value — `0` means "no limit" and would otherwise
  // collapse every stay to one night.
  resolveMaxStayNights,
  describeMaxStayNights
} from "@spark-inn/shared";
import type { BookingRateBreakdown } from "@spark-inn/shared";

// Per OCT-C5 (2026-10-20, audit
// `plan/project/AUDIT-OCTOBER-2026.md`): the BR-12 other add-on
// helpers, needed by the walk-in path so the desk's selected
// add-ons are VALIDATED against the live catalog and PERSISTED
// (they were previously dropped on the floor by the walk-in
// transaction). Kept in a separate import block so the
// `mrb-05-aggregate-and-handler-mirror.test.ts` source-text
// pattern — which asserts the last entry of the block above —
// still matches.
import {
  normalizeAddOn,
  recomputeOtherAddOnTotal,
  // Per OCT-M4 (2026-10-20, decision #297): the guest create path
  // reads the hotel-wide "Add-ons enabled" master switch (OCT-M1,
  // decision #295) from the `settings/hotelConfig` doc the
  // transaction already loaded, and writes the `hasAnyOtherAddOns`
  // denormalized flag alongside the selections.
  normalizeOtherAddOnsEnabled,
  hasAnyOtherAddOns,
  // Per AO-SKIP-01 (2026-11-18): the "does the payload actually
  // REQUEST an add-on?" rule. The create path used to read the
  // PRESENCE of the `otherAddOnSelections` key as a selection, so
  // the empty map the client always sends (a guest who picked
  // nothing) was treated as a request — and on a hotel with the
  // master switch off that REFUSED the whole booking with "One of
  // the selected add-ons is no longer available." A guest could not
  // complete a booking on a hotel with no add-ons on sale.
  requestsOtherAddOns,
  AIRPORT_TRANSFER_PRESEED,
  type AddOn,
  type OtherAddOnSelectionEntry
} from "@spark-inn/shared";

// Per RPT-03 (QA pass 2026-10-21): the shared resolver for the
// Step 2 "additional preferences" allowed-value catalog. The client
// falls back to the shipped defaults when the hotel has not
// configured the list; the server must resolve the SAME list or it
// rejects every chip the guest could actually tick.
import { resolveBookingPreferenceValues } from "@spark-inn/shared";

// Per RPT-05 (QA pass 2026-10-21): the fallback room-type catalog.
// `handleAddRoomToReservation` falls back to the shipped defaults
// when `hotelConfig.roomTypes` is empty, but the constant was never
// imported — so a hotel without a configured room-type catalog threw
// a ReferenceError instead of using the defaults.
import { DEFAULT_ROOM_TYPES } from "@spark-inn/shared";

// Per OCT-H8 (2026-10-20, decision #288): the re-dating helpers
// the reschedule + cancel paths use to drop the add-on selections
// that fell outside the stay window (and to open the refund
// liabilities the spec requires). Kept in a separate import block
// so the `mbr-05-aggregate-and-handler-mirror.test.ts` source-text
// pattern still matches.
import {
  redateBreakfastSelections,
  redateOtherAddOnSelections
} from "@spark-inn/shared";

// Per PAY-01 (P1 MONEY, 2026-10-22): the booking-scoped
// `paidAmount` arithmetic. The two production payment-record
// paths (`handleAddPayment` + `handleVerifyAndRecordPayment`)
// maintain the booking's `paidAmount` with it — the money
// collected against that booking. Before this fix the field was
// only ever DECREMENTED (by the refund path), so every read fell
// back to 0 and the refund-liability gate never opened.
import {
  computeNextBookingPaidAmount,
  sumAttributedLedgerEntryAmounts,
  sumLedgerEntryAmounts
} from "@spark-inn/shared";

// Per OCT-H8 (2026-10-20, decision #288): the audit + refund
// liability writers the reschedule + cancel paths use for the
// auto-cancelled selections.
import {
  auditBreakfastOp,
  createBreakfastRefundLiability
} from "../lib/breakfast-selections";
import {
  auditOtherAddOnOp,
  createOtherAddOnRefundLiability
} from "../lib/otherAddOn-selections";
import type { BreakfastSelectionEntry } from "@spark-inn/shared";

// Per OCT-C5 (2026-10-20): the error the walk-in path raises when
// the desk selected an add-on that is not in the live catalog (or
// has been disabled). Mapped to a 400 in the walk-in catch block
// so the desk sees a form-level message instead of a 500.
const OTHER_ADDON_NOT_AVAILABLE_ERROR =
  "One of the selected add-ons is no longer available. Please refresh and try again.";

// Per SR-01..05 (2026-10-12): build the Set of
// HH:MM strings the booking-create handler accepts
// for `expectedArrivalTime`. Returns `null` when
// the value is the "I don't know" sentinel (always
// accepted). The `null` value (from the `[I don't
// know, …times]` dropdown) maps to `""` in the
// `Reservation.expectedArrivalTime` field.
function buildValidArrivalTimeOptions(checkInTimeStr: string): Set<string> {
  const valid = new Set<string>();
  for (const option of buildArrivalTimeOptions(checkInTimeStr)) {
    if (option.value !== null) {
      valid.add(option.value);
    }
  }
  return valid;
}
import { DEFAULT_TERMS_VERSION } from "@spark-inn/shared";
// Per ETR-23 (2026-11-19): the explicit "this walk-in is live, do
// not auto-tag it" sentinel. The desk's New Booking modal sends it
// when the operator picks "Live data (not a test)" while a test run
// is active. Every other value (empty / null / absent) means
// "auto — tag me with the active run".
import { TEST_RUN_LIVE_OPT_OUT } from "@spark-inn/shared";
// Per BAR-03 (2026-08-08, per decision #204): the
// shared FOL-05 sibling-flip helper. The pre-BAR-03
// `handleVerifyAndRecordPayment` + `handleAddPayment`
// + `handleRejectPayment` each open-coded the same
// sibling-flip pass. The helper collapses the three
// copies into one; each handler passes a per-handler
// `rule.decide` callback + the shared `now`.
import {
  preReadSiblingChildren,
  applyReservationScopePaymentTransition,
  type SiblingFlipDecision
} from "./reservationScopeTransition";
// Per MRB-11 (2026-08-03, per decision #177): the
// optional revenue allocation input. Per the 2026-08-03
// design call, the server always recomputes this before
// the write — the input is accepted but the server's
// `computeBookingRevenueAllocation` is the only value
// written to the doc. Pre-MRB-11 callers omit it.
import { BookingRevenueAllocationSchema } from "@spark-inn/shared/schemas/booking";
// Per PMH-02 (2026-07-31): the server's inline folio math (used
// by the create / confirm-with-balance / post-checkout transactions)
// now routes through the shared `computeServerFolioTotals` helper
// so MRB-04 edits one function instead of three.
import { computeServerFolioTotals, computeReservationActualDateRange, generateBookingRef, recomputeBreakfastTotal, resolveIncludedBreakfastQuota } from "@spark-inn/shared";
// Per Phase 2 of the Spark Rewards tier system (2026-10-12,
// decision pending): `resolveCurrentLevel` + `calculatePointsWithMultiplier`
// are the canonical tier-derivation + multiplier helpers. Both
// are defensive (null/undefined inputs return safe defaults) so
// they don't crash on legacy `rewardsConfig` docs that pre-date
// the Phase 2 fields.
import { resolveCurrentLevel, calculatePointsWithMultiplier, validatePointsRedemption } from "@spark-inn/shared";
import { z } from "zod";
import config from "../../../hotel.config";
import { buildRateBreakdown, rebuildEarlyCheckoutRateBreakdown, rebuildRateBreakdown } from "../lib/rate-breakdown";
import {
  breakfastSelectionsSchema,
  buildBreakfastRateBreakdownLines,
  validateBreakfastSelections,
  type ValidatedBreakfastSelections
} from "../lib/breakfast-selections";

export function getConfiguredBookingRefPrefix() {
  return config.bookingRefPrefix || "SI";
}

// Per BR-08 (decision #238, 2026-10-14 — close-out): the legacy
// flat-rate `hasBreakfast: boolean` + `breakfastIncludesChildren:
// boolean` pair is deleted from the reservation request
// fingerprint. The shared helper (`computeRequestFingerprint` in
// `shared/utils/reservationFingerprint.ts`) now fingerprints the
// rich `breakfastSelections` map instead — its presence + the
// sorted `key|mealId|price` triples are what make two requests
// "the same breakfast choice".
//
// The shared helper stays deliberately oblivious to the selection
// shape (it normalizes a flat array of `{ key, mealId, price }`).
// The HOST code has to project the request's record into that
// array form — this helper is that projection, shared by the
// public create path and the walk-in path so the two cannot
// drift.
//
// WHY THIS MATTERS: without the projection the fingerprint is
// blind to meal choices. A guest who submits, loses the response,
// goes back to Step 2, changes their meal, and resubmits with the
// same preallocated `reservationId` would get a REPLAY of the
// original booking — their new selection silently dropped and the
// ORIGINAL amount charged. The legacy flat-rate flags used to
// prevent that; BR-08 removed them from the fingerprint, so this
// projection is what restores the guarantee.
//
// The `price` here is the CLIENT-supplied wire value, which the
// catalog-authoritative write path (OCT-C1) later replaces with the
// live catalog price. Hashing the wire value is safe for
// idempotency: the client replays the SAME body, so the fingerprint
// matches. A tampered price can at worst turn a replay into a 409
// conflict — never into a different charge.
function projectBreakfastSelectionsForFingerprint(
  selections: unknown
): Array<{ key: string; mealId: string; price: number }> {
  if (!selections || typeof selections !== "object" || Array.isArray(selections)) return [];
  return Object.entries(selections as Record<string, any>).map(([key, entry]) => ({
    key: String(key || "").trim(),
    mealId: String(entry?.mealId || "").trim(),
    price: Math.max(0, Number(entry?.price) || 0)
  }));
}

// Per CRL-07 (2026-08-03, per decision #173): the
// in-transaction liability snapshot helper. Called by
// both cancel branches (the per-child path and the
// reservation-scope path) inside the same `runTransaction`
// as the status flip, so the snapshot is atomic with
// the audit stamps. Returns `null` when the policy
// refunds nothing (`policyRefund === 0`) — the absence
// of the `cancellationLiability` field on the cancelled
// entity is the "no liability work to do" signal the
// admin UI + Reports use to skip the panel.
//
// The function is read-only within the transaction
// (no writes), so the caller is responsible for
// including the returned snapshot in the appropriate
// `transaction.update` call. The shape matches
// `CancellationLiability` in `shared/types` so the
// server + client + Reports all agree on the same
// Helper: extract the first night's room rate for night-based
// late cancellation penalties (#4). Prefers the snapshotted
// `rateBreakdown.roomLines[0].nightlyRate`, then `ratePerNight`,
// then `totalPrice / numNights`.
function extractFirstNightRate(bookingData: any): number | null {
  const firstLineRate = Number(bookingData?.rateBreakdown?.roomLines?.[0]?.nightlyRate);
  if (Number.isFinite(firstLineRate) && firstLineRate > 0) {
    return firstLineRate;
  }
  const flatRate = Number(bookingData?.ratePerNight);
  if (Number.isFinite(flatRate) && flatRate > 0) {
    return flatRate;
  }
  const total = Number(bookingData?.totalPrice);
  const nights = Number(bookingData?.numNights);
  if (Number.isFinite(total) && total > 0 && Number.isFinite(nights) && nights > 0) {
    return Math.round((total / nights) * 100) / 100;
  }
  return null;
}

function toCheckInDateKey(checkIn: any): string {
  if (typeof checkIn === "string" && /^\d{4}-\d{2}-\d{2}/.test(checkIn.trim())) {
    return checkIn.trim().slice(0, 10);
  }
  const d = checkIn && typeof checkIn.toDate === "function"
    ? checkIn.toDate()
    : (checkIn instanceof Date ? checkIn : (checkIn ? new Date(checkIn) : null));
  if (!d || Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d);
}

// Per Addendum #4 (2026-12): retroactively apply the active live
// Settings cancellation policy to un-cancelled bookings, EXCEPT
// bookings carrying a `corporate-override` snapshot.
function resolveRetroactiveCancellationSnapshot(
  existingSnapshot: any,
  checkIn: any,
  liveWebsiteContent: any,
  liveHotelConfig: any
): any {
  if (existingSnapshot && existingSnapshot.source === "corporate-override") {
    return existingSnapshot;
  }
  const checkInDateKey = toCheckInDateKey(checkIn)
    || (typeof existingSnapshot?.scheduledCheckInTime === "string"
      ? toCheckInDateKey(existingSnapshot.scheduledCheckInTime)
      : "");
  if (!checkInDateKey) {
    return existingSnapshot || null;
  }
  return createCancellationPolicySnapshot({
    websiteContent: liveWebsiteContent || {},
    hotelConfig: liveHotelConfig || {},
    checkInDateKey,
    corporateCodeData: null
  });
}

// field structure.
async function computeCancellationLiabilityInTransaction(
  transaction: FirebaseFirestore.Transaction,
  params: {
    now: Date;
    scope: "room" | "reservation";
    lookedUpBooking: {
      id: string;
      bookingRef: string;
      status: string;
      roomType: string;
      totalPrice: number;
      ratePerNight?: number | null;
      firstNightRate?: number | null;
      numNights?: number | null;
      reservationPosition: number | null;
      cancellationPolicySnapshot: any;
    };
    reservation: {
      id: string;
      reservationRef: string;
      totalPrice: number;
    } | null;
    cancellableChildren: Array<{
      id: string;
      bookingRef: string;
      status: string;
      roomType: string;
      totalPrice: number;
      ratePerNight?: number | null;
      firstNightRate?: number | null;
      numNights?: number | null;
      reservationPosition: number | null;
      cancellationPolicySnapshot: any;
    }>;
  }
): Promise<import("@spark-inn/shared").CancellationLiability | null> {
  // Read the reservation folio (new path) or the
  // legacy booking payments subcollection. The
  // sign-aware sum (refunds are negative per CRL-01)
  // is the same shape the preview handler uses
  // (mirrors `getReservationFolioSummary`'s internal
  // math). For the legacy path the booking's own
  // payments subcollection carries BOTH positive
  // payments + negative refund entries (CRL-01's
  // historical convention).
  let reservationNetCollected = 0;
  if (params.reservation) {
    const reservationRef = adminDb.collection("reservations").doc(params.reservation.id);
    const [reservationPaymentsSnap, reservationRefundsSnap] = await Promise.all([
      transaction.get(reservationRef.collection("payments")),
      transaction.get(reservationRef.collection("refunds"))
    ]);
    reservationNetCollected =
      reservationPaymentsSnap.docs.reduce(
        (sum: number, d: any) => sum + (Number(d.data()?.amount) || 0),
        0
      ) +
      reservationRefundsSnap.docs.reduce(
        (sum: number, d: any) => sum + (Number(d.data()?.amount) || 0),
        0
      );
  } else {
    const legacyFolioSnap = await transaction.get(
      adminDb.collection("bookings").doc(params.lookedUpBooking.id).collection("payments")
    );
    reservationNetCollected = legacyFolioSnap.docs.reduce(
      (sum: number, d: any) => sum + (Number(d.data()?.amount) || 0),
      0
    );
  }
  // The `allocationSubtotal` for the snapshot uses
  // the cancellable subtotal — the same rule CRL-06
  // applies to the preview (a room-scope preview on
  // a multi-room reservation uses every currently
  // cancellable sibling as the denominator, never
  // attributes the whole reservation payment to one
  // room). The cancellation mirrors the preview so
  // the snapshot matches what the user saw on the
  // modal.
  const cancellableSubtotal = params.cancellableChildren.reduce(
    (sum, c) => sum + Math.max(Number(c.totalPrice) || 0, 0),
    0
  );
  const allocationSubtotal = params.scope === "reservation"
    ? cancellableSubtotal
    : Math.max(cancellableSubtotal, Math.max(Number(params.lookedUpBooking.totalPrice) || 0, 0));
  const preview = evaluateCancelPreview({
    scope: params.scope,
    now: params.now,
    lookedUpBooking: params.lookedUpBooking,
    reservation: params.reservation,
    cancellableChildren: params.cancellableChildren,
    reservationNetCollected,
    allocationSubtotal
  });
  // `policyRefund === 0` is the "no liability work to
  // do" exit. The destructive cancel never auto-refunds
  // (CRL-04), so a no-refund cancel doesn't need a
  // snapshot — the absence of the field on the
  // cancelled entity is the same signal a `not-required`
  // state would give the UI.
  if (preview.policyRefund <= 0) {
    return null;
  }
  return buildCancellationLiabilitySnapshot({
    now: params.now,
    policyRefund: preview.policyRefund,
    netCollected: preview.netCollected,
    retainedAmount: preview.retainedAmount,
    refundPct: preview.refundPct,
    cutoffHours: preview.cutoffHours,
    source: preview.policySource
  });
}

// Per MRB-09 (2026-08-02, per decision #168): the
// reservation-scope email view builder. Synthesises
// the reservation header + N child docs from the
// captured create-transaction data and hands them
// to `buildReservationEmailView`. The returned view
// is what the create/confirm/payment-confirmed/
// reschedule/checkin-reminder handlers pass to
// `sendBookingTrigger` instead of the per-first-child
// `computedData` shape the pre-MRB-09 code used.
//
// For N=1 the helper still produces a view with
// `rooms: [{ position: 1, ... }]` — the email
// templates' `bookingRows` recognises the array and
// renders the single-room table shape (visually the
// same as the legacy `bookingRows` output; the
// subject still uses the per-room ref for the N=1
// path, byte-equivalent to pre-MRB-09).
//
// For legacy single-room bookings without a
// `reservationId` (pre-MRB-01), the helper returns
// `null` and the caller falls through to the
// pre-MRB-09 single-room path.
function buildCreateEmailView(args: {
  reservationId: string;
  reservationRef: string;
  finalBookingRefs: string[];
  finalLookupTokens: string[];
  finalRooms: Array<{
    bookingId: string;
    roomId: string;
    roomNumber: string;
    roomType: string;
    reservationPosition: number;
    numAdults: number;
    numChildren: number;
    extraBedCount: number;
    // Per BR-08 (decision #238, 2026-10-14 — close-out):
    // the legacy `hasBreakfast: boolean` is removed from
    // the internal projection. The new per-stay breakfast
    // state lives on `childPricing[].breakfastLines`
    // (computed via `buildBreakfastRateBreakdownLines`).
    totalPrice: number;
  }>;
  childPricing: Array<{
    rateBreakdown: any;
    activeRoomRate: number;
  }>;
  roomTypes: any[];
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  totalPrice: number;
  numNights: number;
  paymentMethod: string;
  paymentStatus: string;
  source: string;
  isCorporate: boolean;
  corporateCode: string;
  companyName: string;
  // ETR-22: test-run banner metadata for the post-commit
  // booking-submitted email. Read from the validated run
  // the create transaction just stamped onto each child.
  isTestData?: boolean;
  testRunId?: string;
  testRunName?: string;
  testRunEnvironment?: "staging" | "production";
}): any | null {
  if (!args.reservationId || !args.reservationRef) return null;
  if (!Array.isArray(args.finalRooms) || args.finalRooms.length === 0) return null;
  // Build the synthetic reservation header (the
  // values the email templates read).
  const reservation = {
    id: args.reservationId,
    reservationRef: args.reservationRef,
    leadGuestName: args.guestName,
    leadGuestEmail: args.guestEmail,
    leadGuestPhone: args.guestPhone,
    checkIn: null,
    checkOut: null,
    numNights: args.numNights,
    totalPrice: args.totalPrice,
    source: args.source,
    isCorporate: args.isCorporate,
    corporateCode: args.corporateCode,
    companyName: args.companyName,
    paymentMethod: args.paymentMethod,
    paymentStatus: args.paymentStatus,
    // ETR-22: stamped onto each child booking doc by the create
    // transaction — surface on the synthetic reservation so the
    // top-level email view (`environmentBanner` reads) carries
    // the same fields without a separate Firestore round-trip.
    isTestData: args.isTestData === true,
    testRunId: String(args.testRunId || ""),
    testRunName: String(args.testRunName || ""),
    testRunEnvironment: args.testRunEnvironment === "staging" || args.testRunEnvironment === "production"
      ? args.testRunEnvironment
      : undefined
    // Per BAR-02 (2026-08-08, per decision #203):
    // the `activeRoomCount` and `cancelledRoomCount`
    // are not stamped onto the synthetic reservation
    // object either. The downstream email view
    // (and the page that renders it) derives
    // the count from the in-memory `children` array.
    // Pre-BAR-02 the synthetic object's
    // `activeRoomCount: args.finalRooms.length` was
    // a stub for the same value the helper now
    // computes directly.
  };
  // Build the synthetic child docs (the values
  // `buildReservationEmailView` reads for each
  // child). The `roomName` is the room type's
  // friendly label (or the type code as a
  // fallback) — matches the legacy single-room
  // `roomName` derivation.
  const children = args.finalRooms.map((room, index) => {
    const typeEntry = args.roomTypes.find((type: any) => type && type.value === room.roomType);
    const roomName = typeEntry?.label || typeEntry?.shortLabel || room.roomType;
    const pricing = args.childPricing[index] || { rateBreakdown: null, activeRoomRate: 0 };
    return {
      id: room.bookingId,
      bookingRef: args.finalBookingRefs[index] || "",
      lookupToken: args.finalLookupTokens[index] || "",
      roomId: room.roomId,
      roomNumber: room.roomNumber,
      roomType: room.roomType,
      roomName,
      numAdults: room.numAdults,
      numChildren: room.numChildren,
      extraBedCount: room.extraBedCount,
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the legacy `hasBreakfast: boolean` flat-rate flag
      // is deleted from the create-write. The new meal-based
      // model writes `breakfastSelections` +
      // `breakfastTotal` directly (the room's per-child
      // breakfast state lives on the snapshot map stamped
      // later in the create transaction).
      ratePerNight: pricing.activeRoomRate,
      totalPrice: room.totalPrice,
      rateBreakdown: pricing.rateBreakdown,
      source: args.source,
      isCorporate: args.isCorporate,
      corporateCode: args.corporateCode,
      companyName: args.companyName,
      paymentMethod: args.paymentMethod,
      status: args.paymentStatus,
      // ETR-22: per-child stamped fields so the email view's
      // `first.isTestData` / `first.testRunName` reads carry
      // the values through `buildReservationEmailView`.
      isTestData: args.isTestData === true,
      testRunId: String(args.testRunId || ""),
      testRunName: String(args.testRunName || ""),
      testRunEnvironment: args.testRunEnvironment === "staging" || args.testRunEnvironment === "production"
        ? args.testRunEnvironment
        : undefined
    };
  });
  return buildReservationEmailView(reservation, children);
}

// Per MRB-09 (2026-08-02, per decision #168): the
// reservation-scope email view loader. Reads a
// single booking doc + (when it has a
// `reservationId`) the reservation header + every
// sibling child, then returns the
// `buildReservationEmailView` view. Returns `null`
// for legacy single-room bookings (pre-MRB-01,
// no `reservationId`) so the caller falls through
// to the pre-MRB-09 single-room path. The caller
// never has to know the difference — it just hands
// the result to `sendBookingTrigger`.
//
// Read in two queries (booking + reservation/siblings)
// because the email path is already off the critical
// write path. The booking doc + the reservation +
// children are read in parallel (one `Promise.all`)
// so the latency is the slower of the two, not the
// sum. The lookup is non-transactional — the email
// is informational, a stale room state on a single
// email is harmless, and the next email picks up the
// latest snapshot.
async function loadReservationEmailView(bookingId: string): Promise<any | null> {
  if (!bookingId) return null;
  const bookingRef = adminDb.collection("bookings").doc(bookingId);
  const bookingSnap = await bookingRef.get();
  if (!bookingSnap.exists) return null;
  const booking = bookingSnap.data() || {};
  const reservationId = String(booking.reservationId || "").trim();
  if (!reservationId) return null;
  const reservationRef = adminDb.collection("reservations").doc(reservationId);
  const [reservationSnap, childrenSnap] = await Promise.all([
    reservationRef.get(),
    adminDb.collection("bookings")
      .where("reservationId", "==", reservationId)
      .get()
  ]);
  if (!reservationSnap.exists) return null;
  const children = childrenSnap.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
  const view = buildReservationEmailView({ id: reservationId, ...reservationSnap.data() }, children);
  if (!view) return null;
  // Per CRL-08 (2026-08-03, per decision #174): the
  // cancellation + refund-processed email templates
  // render the live liability state. Read the
  // stored snapshot + the cumulative
  // `processedAmount` from the refunds subcollection
  // and attach the projection. The view builder
  // itself stays pure (the projection is best-effort
  // and falls through to `null` when the snapshot
  // is absent — a pre-CRL-07 cancel or a no-refund
  // cancel). The dual-source read (reservation
  // header → booking doc fallthrough) is the same
  // shape `handleAddRefund` + the CRL-07
  // `handleGetCancellationLiability` use.
  const { loadLiabilityProjectionForEmail } = await import("./email");
  view.liabilityProjection = await loadLiabilityProjectionForEmail({
    reservationId,
    bookingId
  });
  return view;
}

const ROOM_OCCUPYING_STATUSES = BOOKING_OCCUPYING_STATUSES;
const ROOM_NOT_READY_PREVIOUS_GUEST_ERROR = "Room not ready — previous guest has not checked out yet.";
const PREALLOCATED_BOOKING_ID_REGEX = /^[A-Za-z0-9]{10,32}$/;
const PREALLOCATED_PAYMENT_ID_REGEX = /^[A-Za-z0-9]{10,32}$/;
const RESCHEDULABLE_STATUSES = ["pending", "payment-uploaded", "payment-confirmed", "confirmed", "checked-in"];

// Per PEX-03 (2026-08-01, per decision #147): a `pending` hold is
// "expired" when its snapshotted deadline is in the past. The
// helper is a thin wrapper over `isBookingOccupyingRoom` to keep
// the candidate loop readable. Shared by handleCreateBooking +
// handleCreateWalkin + handleRescheduleBooking.
function isExpiredPendingHold(bookingData: any, now: Date): boolean {
  if (!bookingData) return false;
  if (bookingData.status !== "pending") return false;
  return !isBookingOccupyingRoom({
    status: bookingData.status,
    holdExpiresAt: bookingData.holdExpiresAt
  }, now);
}

function isExpectedBookingUploadPath(path: string | null | undefined, bookingId: string, folder: "payment-proof" | "discount-id") {
  if (!path) return true;
  const prefix = `bookings/${bookingId}/${folder}/`;
  const fileName = path.slice(prefix.length);
  return path.startsWith(prefix) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(fileName);
}

function sumLedgerAmounts(snapshot: any): number {
  return snapshot.docs.reduce((sum: number, docSnap: any) => {
    const data = docSnap.data();
    if (data?.voided === true) return sum;
    return sum + Number(data?.amount || 0);
  }, 0);
}

/**
 * Per FIN-REFUND-LIABILITY (QA pass 2026-10-24): sum a REFUND
 * subcollection, EXCLUDING refunds that have been approved but not paid
 * out.
 *
 * A pending refund is money the hotel still holds and owes back — a
 * LIABILITY, not collected money. Netting it into `collectedTotal` made
 * a fully settled guest read as a debtor:
 *
 *   SI-20261021-00058  collected ₱2,800 · bill ₱2,800 · refund ₱100 PENDING
 *     before: collected ₱2,700 · balance ₱100   ← the guest owes nothing
 *     after:  collected ₱2,800 · balance ₱0     ← and the hotel owes ₱100
 *
 * A refund with NO `status` counts as pending — the same convention the
 * dashboard's pending-refunds counter uses (`data.status || "pending"`)
 * and the same one `isUnpaidRefund` in `@spark-inn/shared` applies.
 */
function sumRefundAmounts(snapshot: any): number {
  return snapshot.docs.reduce((sum: number, docSnap: any) => {
    const data = docSnap.data() || {};
    const amount = Number(data.amount || 0);
    const isRefund = data.type === "refund" || amount < 0;
    const status = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
    const isPendingRefund = isRefund && status !== "paid" && status !== "processed";
    return isPendingRefund ? sum : sum + amount;
  }, 0);
}

// Per NBS-02 (2026-07-31): derive a short, source-accurate note for
// walk-in bookings. The historical shape was the hardcoded
// "Created on-site at Front Desk." which was wrong for any
// non-walk-in source (a phone booking was claiming it was created
// at the desk). The fallback is the historical copy for "walk-in"
// to preserve the existing record shape; everything else gets a
// note that matches the channel.
function deriveSourceNote(source: string): string {
  switch (source) {
    case "walk-in":
      return "Created on-site at Front Desk.";
    case "phone":
      return "Booked via phone call.";
    case "facebook":
      return "Booked via Facebook / Messenger.";
    case "agoda":
      return "Booked via Agoda (OTA).";
    default:
      // Configured sources the server doesn't have a hardcoded
      // note for (admin can add new ones in Settings) get a
      // generic note that still matches the channel.
      return `Booked via ${source}.`;
  }
}

function sumBilledAddToBillOrders(snapshot: any): number {
  return snapshot.docs.reduce((sum: number, docSnap: any) => {
    const order = docSnap.data() || {};
    return order.paymentMethod === "add-to-bill" && order.status === "delivered" && order.isBilled
      ? sum + Number(order.totalAmount || 0)
      : sum;
  }, 0);
}

interface TransactionalFolioSnapshot {
  reservationId: string;
  totalPrice: number;
  /**
   * Per OCT-FOL-01 (2026-10-20, decision #298): the BR-12
   * "other add-ons" total included in the folio. NOT inside
   * `totalPrice` (BR-12 decision 2), but part of the balance.
   */
  otherAddOnTotal: number;
  collectedTotal: number;
  incidentalTotal: number;
  addToBillTotal: number;
  folioTotal: number;
  computedBalance: number;
  source: "reservation-subcollection" | "booking-subcollection-legacy";
}

/**
 * MRB-04 Phase 4: resolve the authoritative folio inside the caller's
 * Firestore transaction.
 *
 * New reservations read the reservation-owned payments/refunds/charges
 * plus every child room's transitional booking-owned ledgers. The latter
 * preserves entries created between MRB-01 and the admin folio migration;
 * no money disappears merely because a reservation header now exists.
 * Add-to-bill store orders retain their room bookingId, so they are summed
 * across every child room. Legacy null-reservationId bookings keep the
 * historical single-booking paths byte-for-byte.
 */
async function readTransactionalFolioSnapshot(input: {
  transaction: any;
  bookingRef: any;
  bookingId: string;
  bookingData: any;
}): Promise<TransactionalFolioSnapshot> {
  const { transaction, bookingRef, bookingId, bookingData } = input;
  const bookingReservationId = String((bookingData as any).reservationId || "").trim();

  if (!bookingReservationId) {
    const paymentsRef = bookingRef.collection("payments");
    const chargesRef = bookingRef.collection("charges");
    const storeOrdersQuery = adminDb.collection("storeOrders").where("bookingId", "==", bookingId);
    const [paymentsSnapshot, chargesSnapshot, storeOrdersSnapshot] = await Promise.all([
      transaction.get(paymentsRef),
      transaction.get(chargesRef),
      transaction.get(storeOrdersQuery)
    ]);
    const collectedTotal = sumLedgerAmounts(paymentsSnapshot);
    const incidentalTotal = sumLedgerAmounts(chargesSnapshot);
    const addToBillTotal = sumBilledAddToBillOrders(storeOrdersSnapshot);
    // Per OCT-FOL-01 (2026-10-20, decision #298): the BR-12 other
    // add-ons are NOT inside `totalPrice` but ARE part of the
    // balance, so they join the folio total here.
    const otherAddOnTotal = Math.max(
      0,
      Number((bookingData as any).otherAddOnTotal) || 0
    );
    const totals = computeServerFolioTotals({
      totalPrice: Number(bookingData.totalPrice) || 0,
      incidentalTotal,
      addToBillTotal,
      collectedTotal,
      otherAddOnTotal
    });
    return {
      reservationId: "",
      totalPrice: Number(bookingData.totalPrice) || 0,
      otherAddOnTotal,
      collectedTotal,
      incidentalTotal,
      addToBillTotal,
      ...totals,
      source: "booking-subcollection-legacy"
    };
  }

  const reservationRef = adminDb.collection("reservations").doc(bookingReservationId);
  const reservationPaymentsRef = reservationRef.collection("payments");
  const reservationRefundsRef = reservationRef.collection("refunds");
  const reservationChargesRef = reservationRef.collection("charges");
  const childBookingsQuery = adminDb.collection("bookings").where("reservationId", "==", bookingReservationId);
  const [
    reservationDoc,
    reservationPaymentsSnapshot,
    reservationRefundsSnapshot,
    reservationChargesSnapshot,
    childBookingsSnapshot
  ] = await Promise.all([
    transaction.get(reservationRef),
    transaction.get(reservationPaymentsRef),
    transaction.get(reservationRefundsRef),
    transaction.get(reservationChargesRef),
    transaction.get(childBookingsQuery)
  ]);

  if (!reservationDoc.exists) {
    throw new Error("RESERVATION_HEADER_WITHOUT_CHILD");
  }

  const childBookingIds = new Set<string>([bookingId]);
  childBookingsSnapshot.docs.forEach((docSnap: any) => childBookingIds.add(String(docSnap.id)));

  // Transitional compatibility: before the admin folio surface moves to
  // reservation-owned charges, reservation-linked child bookings may still
  // carry payment/charge entries. Read them without copying or rewriting.
  const childLedgerSnapshots = await Promise.all(
    Array.from(childBookingIds).map(async (childBookingId) => {
      const childRef = adminDb.collection("bookings").doc(childBookingId);
      const storeOrdersQuery = adminDb.collection("storeOrders").where("bookingId", "==", childBookingId);
      const [paymentsSnapshot, chargesSnapshot, storeOrdersSnapshot] = await Promise.all([
        transaction.get(childRef.collection("payments")),
        transaction.get(childRef.collection("charges")),
        transaction.get(storeOrdersQuery)
      ]);
      return { paymentsSnapshot, chargesSnapshot, storeOrdersSnapshot };
    })
  );

  const transitionalCollectedTotal = childLedgerSnapshots.reduce(
    (sum, snapshots) => sum + sumLedgerAmounts(snapshots.paymentsSnapshot),
    0
  );
  const transitionalIncidentalTotal = childLedgerSnapshots.reduce(
    (sum, snapshots) => sum + sumLedgerAmounts(snapshots.chargesSnapshot),
    0
  );
  const addToBillTotal = childLedgerSnapshots.reduce(
    (sum, snapshots) => sum + sumBilledAddToBillOrders(snapshots.storeOrdersSnapshot),
    0
  );
  const collectedTotal =
    sumLedgerAmounts(reservationPaymentsSnapshot)
    + sumRefundAmounts(reservationRefundsSnapshot)
    + transitionalCollectedTotal;
  const incidentalTotal =
    sumLedgerAmounts(reservationChargesSnapshot)
    + transitionalIncidentalTotal;
  const totalPrice = Number(reservationDoc.data()?.totalPrice) || 0;
  // Per OCT-FOL-01 (2026-10-20, decision #298): the reservation's
  // other add-ons are the SUM of its child bookings' — the same
  // shape as `totalPrice` (the reservation header's total IS the
  // sum of the children's `totalPrice`). The children's
  // `otherAddOnTotal` is NOT inside that total, so without this
  // term a reservation with an unpaid airport transfer showed a
  // ₱0 balance.
  const otherAddOnTotal = childBookingsSnapshot.docs.reduce(
    (sum: number, docSnap: any) =>
      sum + Math.max(0, Number(docSnap.data()?.otherAddOnTotal) || 0),
    0
  );
  const totals = computeServerFolioTotals({
    totalPrice,
    incidentalTotal,
    addToBillTotal,
    collectedTotal,
    otherAddOnTotal
  });

  return {
    reservationId: bookingReservationId,
    totalPrice,
    otherAddOnTotal,
    collectedTotal,
    incidentalTotal,
    addToBillTotal,
    ...totals,
    source: "reservation-subcollection"
  };
}

/**
 * Per FIN-PAID-AMOUNT-SOURCE (QA pass 2026-10-24): resolve the amount
 * the guest has actually PAID, for the "was this meal paid for?" test.
 *
 * `booking.paidAmount` is a denormalized field and it is NOT reliable:
 *
 *   * `SI-20261021-00011` carries **₱−1,000** — the refund path
 *     decremented it from a base that was never seeded (the write path
 *     is fixed by `computeRefundPaidAmountDelta`);
 *   * 14 further production bookings carry ledger entries but NO
 *     `paidAmount` field at all (legacy rows).
 *
 * A negative or absent base reads as "nothing was paid", so a PAID
 * breakfast removed on those bookings opened NO refund liability — a
 * guest who had paid was not owed the money back.
 *
 * So: use the denormalized field when it is a positive number, and
 * otherwise fall back to the LEDGER — the same source the folio and the
 * admin's paid column read, and the same source that excludes pending
 * refunds (FIN-REFUND-LIABILITY).
 */
async function resolvePaidAmountForLiability(input: {
  transaction: any;
  bookingId: string;
  bookingData: any;
}): Promise<number> {
  const { transaction, bookingId, bookingData } = input;
  const seeded = Number(bookingData?.paidAmount);
  if (Number.isFinite(seeded) && seeded > 0) return seeded;

  const folioSnapshot = await readTransactionalFolioSnapshot({
    transaction,
    bookingRef: adminDb.collection("bookings").doc(String(bookingId)),
    bookingId,
    bookingData
  });
  return Math.max(0, Number(folioSnapshot.collectedTotal) || 0);
}

function calculateCheckoutPoints(totalPrice: number, rewardsConfig: any): number {
  if (!rewardsConfig || rewardsConfig.pointsEnabled === false) return 0;
  if ((rewardsConfig.earningMode || "per-spend") === "per-booking") {
    return Math.max(Math.floor(Number(rewardsConfig.pointsPerBooking || 0)), 0);
  }
  const pointsPerHundred = Math.max(Number(rewardsConfig.pointsPerHundred || 0), 0);
  return Math.max(Math.floor((Math.max(totalPrice, 0) / 100) * pointsPerHundred), 0);
}

function rangesOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date) {
  return aStart < bEnd && aEnd > bStart;
}

function dateKeyFromDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

// Per decisions #126 (2026-07-25) + #131 (2026-07-25): the
// multi-booking picker AND the single-booking card both
// surface a masked email instead of the full one. The
// first character of the local part + three asterisks +
// the full domain keeps the row / card readable for the
// legit user ("yes, the search keyed on the email I
// typed") while leaking nothing new — the attacker
// already typed this email.
function maskEmail(email: string): string {
  if (!email) return "";
  const atIndex = email.indexOf("@");
  if (atIndex <= 0) return "***";
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  if (!domain) return "***";
  const first = local.charAt(0) || "";
  return `${first}***@${domain}`;
}

function parseCheckoutTimeToMinutes(timeValue: unknown, fallback = config.checkOutTime || "12:00") {
  const raw = String(timeValue || fallback).trim();
  const match = raw.match(/^(\d{1,2}):(\d{2})(?:\s*([AP]M))?$/i);
  if (!match) {
    return fallback === "12:00" ? 720 : parseCheckoutTimeToMinutes(fallback, "12:00");
  }
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const meridiem = match[3]?.toUpperCase();
  if (Number.isNaN(hours) || Number.isNaN(minutes) || minutes < 0 || minutes > 59) {
    return fallback === "12:00" ? 720 : parseCheckoutTimeToMinutes(fallback, "12:00");
  }
  if (meridiem) {
    if (hours < 1 || hours > 12) return fallback === "12:00" ? 720 : parseCheckoutTimeToMinutes(fallback, "12:00");
    if (meridiem === "PM" && hours !== 12) hours += 12;
    if (meridiem === "AM" && hours === 12) hours = 0;
  }
  if (hours < 0 || hours > 23) return fallback === "12:00" ? 720 : parseCheckoutTimeToMinutes(fallback, "12:00");
  return hours * 60 + minutes;
}

function hasLingeringCheckedInConflict(input: {
  status: unknown;
  existingCheckOut: Date;
  requestedCheckInKey: string;
  todayKey: string;
  currentMinutes: number;
  checkoutMinutes: number;
}) {
  const existingCheckOutKey = dateKeyFromDate(input.existingCheckOut);
  return input.status === "checked-in"
    && input.requestedCheckInKey === input.todayKey
    && (
      existingCheckOutKey < input.todayKey
      || (existingCheckOutKey === input.todayKey && input.currentMinutes >= input.checkoutMinutes)
    );
}

function getOccupancyConflictReason(input: {
  bookingData: any;
  requestedCheckIn: Date;
  requestedCheckOut: Date;
  requestedCheckInKey: string;
  todayKey: string;
  currentMinutes: number;
  checkOutTime: unknown;
  now: Date;
}) {
  // Per PEX-02 (2026-08-01, per decision #147): the shared
  // occupancy rule is the only authority. An expired `pending`
  // hold (or a `pending` hold for which the cron has already
  // retired — should never happen in the same transaction,
  // but the read is cheap) does not block the room. The candidate
  // loop in handleCreateBooking / handleCreateWalkin /
  // handleRescheduleBooking retires these in the same transaction.
  if (!isBookingOccupyingRoom({
    status: input.bookingData.status,
    holdExpiresAt: input.bookingData.holdExpiresAt
  }, input.now)) {
    return null;
  }
  const existingCheckIn = toDateOrNull(input.bookingData.checkIn);
  const existingCheckOut = toDateOrNull(input.bookingData.checkOut);
  if (!existingCheckIn || !existingCheckOut) return null;
  if (rangesOverlap(existingCheckIn, existingCheckOut, input.requestedCheckIn, input.requestedCheckOut)) {
    return "overlap";
  }
  if (hasLingeringCheckedInConflict({
    status: input.bookingData.status,
    existingCheckOut,
    requestedCheckInKey: input.requestedCheckInKey,
    todayKey: input.todayKey,
    currentMinutes: input.currentMinutes,
    checkoutMinutes: parseCheckoutTimeToMinutes(input.checkOutTime)
  })) {
    return "lingering-checked-in";
  }
  return null;
}

async function hasActiveRoomBlockConflict(
  transaction: FirebaseFirestore.Transaction,
  roomId: string,
  checkInDate: Date,
  checkOutDate: Date,
  allowedStaffHoldId?: string
) {
  const blocksQuery = adminDb.collection("roomBlocks")
    .where("roomId", "==", roomId)
    .where("status", "==", "active");
  const blocksSnapshot = await transaction.get(blocksQuery);
  const hasRoomBlock = blocksSnapshot.docs.some((doc) => {
    const data = doc.data();
    const start = toDateOrNull(data.startDate);
    const end = toDateOrNull(data.endDate);
    return Boolean(start && end && rangesOverlap(start, end, checkInDate, checkOutDate));
  });
  if (hasRoomBlock) return true;
  return hasActiveStaffInventoryHoldConflict(
    transaction,
    roomId,
    checkInDate,
    checkOutDate,
    allowedStaffHoldId
  );
}

// Per BF-21 (booking-flow audit 2026-06-26): the public
// self-service endpoints (`/api/bookings/lookup`,
// `/api/bookings/cancel`) accept a bookingRef + guestEmail
// pair to look up and act on a booking without auth. The
// previous validation was just `!bookingRef || !guestEmail`,
// so a 100KB body, `""`, or `"notanemail"` would all hit
// Firestore. These schemas short-circuit malformed input
// with a 400 before the query runs.
//
// Per H2 (hardening batch 2026-06-26): the schemas
// accept either `guestEmail` (legacy) OR `token` (the new
// per-booking `lookupToken` random hex). The token path is
// what the email magic link uses — the URL no longer
// carries the raw `guestEmail`, so PII never lands in
// browser history or Vercel access logs.
//
// Per the feat/relax-booking-lookup change: the lookup
// schema now accepts any ONE of `bookingRef`, `guestEmail`,
// or `token` (not all three required). Ref alone enables
// guests who lost their email; email alone enables guests
// who lost their ref. The endpoint is still Turnstile-gated
// and rate-limited (10/min per IP + 3-failure 1-hour
// backoff), and ref-alone enumeration is bounded by the
// `{prefix}-YYYYMMDD-NNN` namespace + Turnstile cost.
// The handler prioritises the most specific key when
// multiple are present: `ref + token` > `ref + email` >
// `ref` > `email` > `token`.
// Per fix/lookup-empty-string-handling: the client
// always sends every key in the payload, so an "email
// alone" submit still carries `bookingRef: ""` (or
// whitespace) and `token: ""`. `.optional()` only matches
// `undefined`, not `""`, so the per-field regex / .email()
// would reject the empty string and return 400 even when
// the user only filled in a different field. The
// top-level `z.preprocess` strips empty / whitespace-only
// strings from the body before validation runs, so the
// schema always sees clean values. The dispatch's truthy
// checks below skip the empty fields and route to the
// right key. This is also defense in depth for any future
// client that submits the same shape.
const lookupSchema = z.preprocess(
  (body) => {
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const obj: Record<string, unknown> = { ...body };
      for (const key of ["bookingRef", "guestEmail", "token", "reservationRef", "turnstileToken"] as const) {
        const v = obj[key];
        if (typeof v === "string" && v.trim() === "") {
          delete obj[key];
        }
      }
      return obj;
    }
    return body;
  },
  z
    .object({
      bookingRef: z
        .string()
        .trim()
        .max(40)
        .regex(BOOKING_REF_REGEX, "Invalid booking reference format.")
        .optional(),
      // Per MRB-10 (2026-08-02, per decision #169): a
      // direct reservation-scope lookup. The MRB-09
      // reservation-scope emails carry a
      // `reservationRef` link (e.g. `/my-booking?reservationRef=…&email=…`)
      // so the guest can deep-link straight to the
      // reservation without first landing on a
      // per-child booking. The credential is unchanged
      // — `email` is the second factor; the auth gate
      // verifies the reservation's lead guest owns
      // the email.
      reservationRef: z
        .string()
        .trim()
        .max(40)
        .regex(/^R-\d{8}-\d{5}$/, "Invalid reservation reference format.")
        .optional(),
      guestEmail: z.string().trim().toLowerCase().email().max(160).optional(),
      token: z
        .string()
        .trim()
        .max(64)
        .regex(/^[a-f0-9]{32}$/i, "Invalid lookup token format.")
        .optional(),
      turnstileToken: z.string().max(2000).optional()
    })
    .refine(
      (data) => Boolean(data.bookingRef) || Boolean(data.reservationRef) || Boolean(data.guestEmail) || Boolean(data.token),
      "Provide a booking reference, reservation reference, email, or lookup token."
    )
    .refine(
      (data) => !(Boolean(data.guestEmail) && Boolean(data.token)),
      "Provide either an email or a lookup token (not both)."
    )
);

// Per MRB-13 (2026-08-02, per decision #166): the
// guest cancel schema gains an optional `scope`
// (`"room"` | `"reservation"`). Default `"room"`
// preserves byte-compatible single-child behavior —
// every existing caller that omits `scope` lands on
// the legacy per-child branch. The guest lookup page
// (per MRB-10) sends `"reservation"` when the looked-
// up booking is part of a multi-room reservation, and
// the admin BookingsPage cancel modal surfaces a
// `This room` / `All N rooms` selector when the
// selected booking has `reservationRoomCount > 1`.
// When `"reservation"` is set, the server cancels
// every cancellable child in one transaction (see
// `handleCancelBooking`) — the dedup rule (one
// decrement per shared voucher / corporate code) and
// the per-child loyalty clawback (MRB-05) are owned
// by that branch, not by the schema.
const guestCancelSchema = z
  .object({
    bookingRef: z
      .string()
      .trim()
      .max(40)
      .regex(BOOKING_REF_REGEX, "Invalid booking reference format."),
    guestEmail: z.string().trim().toLowerCase().email().max(160).optional(),
    token: z
      .string()
      .trim()
      .max(64)
      .regex(/^[a-f0-9]{32}$/i, "Invalid lookup token format.")
      .optional(),
    reason: z.string().trim().max(500).optional().default(""),
    scope: z.enum(["room", "reservation"]).optional().default("room")
  })
  .refine(
    (data) => Boolean(data.guestEmail) !== Boolean(data.token),
    "Provide either an email or a lookup token (not both)."
  );

// Per CRL-06 (2026-08-02): the cancellation preview
// schema. Same `ref + (email | token)` credential as
// the destructive cancel, plus the optional `scope`
// selector. The schema deliberately has no
// `turnstileToken` requirement (the destructive
// cancel does — H1 hardening); the preview is a
// read-only endpoint gated by the same credential as
// the cancel, and the apiRouter applies a 10/min/IP
// rate limit so a brute-force probe is bounded
// independently of the cancel bucket. The `reason`
// field is intentionally absent — the preview is
// non-mutating, the reason is captured at confirm
// time.
const guestCancelPreviewSchema = z
  .object({
    bookingRef: z
      .string()
      .trim()
      .max(40)
      .regex(BOOKING_REF_REGEX, "Invalid booking reference format."),
    guestEmail: z.string().trim().toLowerCase().email().max(160).optional(),
    token: z
      .string()
      .trim()
      .max(64)
      .regex(/^[a-f0-9]{32}$/i, "Invalid lookup token format.")
      .optional(),
    scope: z.enum(["room", "reservation"]).optional().default("room")
  })
  .refine(
    (data) => Boolean(data.guestEmail) !== Boolean(data.token),
    "Provide either an email or a lookup token (not both)."
  );

interface GuestDetails {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  requests?: string;
  consent: boolean;
  companyName?: string;
  designation?: string;
  companyAddress?: string;
  numRooms?: number;
  purposeOfStay?: string;
  preferredBillingArrangement?: string;
}

// Per BI-11 (booking-intercom audit 2026-07-06): the
// corporate flow collects and requires `designation`,
// `companyAddress`, `purposeOfStay`, and
// `preferredBillingArrangement` at Step 2, plus a
// guest-entered `companyName` on the flat-rate path. The
// `Consent` + base contact fields below are always present
// for every booking; the corporate fields are optional on
// the wire (the Zod schema marks them `.optional()` with
// safe defaults) and persisted on the booking doc only when
// the booking is corporate. Standard online bookings send
// empty strings and the conditional `corporate` block on
// the booking doc is omitted entirely so a non-corporate
// booking never carries spurious `""` fields. The Zod
// treatment also closes BI-16 (input validation) — strings
// are trimmed + length-capped, email is normalized to
// lowercase, and a 100KB `requests` blob can no longer land
// in Firestore.
const guestDetailsSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().toLowerCase().email().max(160),
  phone: z.string().trim().min(7).max(32),
  requests: z.string().trim().max(1000).optional().default(""),
  consent: z.boolean(),
  // Corporate fields — all optional with safe defaults so
  // non-corporate bookings validate cleanly. The handler
  // drops them from the doc unless the booking is
  // corporate.
  companyName: z.string().trim().max(160).optional().default(""),
  designation: z.string().trim().max(120).optional().default(""),
  companyAddress: z.string().trim().max(300).optional().default(""),
  numRooms: z.coerce.number().int().min(1).max(50).optional(),
  purposeOfStay: z.string().trim().max(120).optional().default(""),
  preferredBillingArrangement: z
    .string()
    .trim()
    .max(40)
    .optional()
    .default("")
}).strict();

// G-01 (E2E audit 2026-07-17): validate the complete public request
// before any pricing or Firestore work. In particular, `guests` must
// stay a finite positive integer so it cannot create negative breakfast
// lines or NaN totals. Router-consumed bot fields remain part of the
// strict wire contract even though business logic does not persist them.

const storageBucketUrl = process.env.FIREBASE_STORAGE_BUCKET
  ? `https://firebasestorage.googleapis.com/v0/b/${process.env.FIREBASE_STORAGE_BUCKET}/`
  : null;

const storageUrlRefiner = (val: string | null) => {
  if (val === null) return true;
  if (!storageBucketUrl) return true;
  return val.startsWith(storageBucketUrl);
};

// Exported for the EXB-12 strict-schema regression test
// (see `tests/api/exb-12-strict-schema-acceptance.test.ts`).
// The schema is a pure Zod object — no Firebase dependency at
// parse time — so importing it from a unit test is safe and
// catches the entire class of "client sends a new field but
// the strict server schema rejects it" regressions that the
// regex-only test surface would miss.
export const publicRoomSelectionSchema = z.object({
  bookingId: z.string().trim().regex(PREALLOCATED_BOOKING_ID_REGEX).optional(),
  roomType: z.string().trim().min(1).max(120),
  numAdults: z.coerce.number().int().min(0).max(100),
  numChildren: z.coerce.number().int().min(0).max(100),
  extraBedCount: z.coerce.number().int().min(0).max(20).optional().default(0),
  // Per BR-08 (decision #238, 2026-10-14 — close-out): the
  // legacy flat-rate `hasBreakfast: boolean` +
  // `breakfastIncludesChildren: boolean` +
  // `extraBedBreakfast: boolean` per-room fields are
  // deleted from the public-room-selection schema. The
  // new meal-based model carries breakfast intent in the
  // request body's root-level `breakfastSelections`
  // record (validated by `breakfastSelectionsSchema`)
  // and applies it uniformly to every room in the booking
  // — per-room flags are gone. The `extraBedCount` field
  // stays (it's still a per-room physical-occupancy value,
  // independent of breakfast).
  // Per SR-01..05 (2026-10-12): the per-room
  // bed-set-up choice. Empty string means
  // "no preference" (the guest left the
  // radios untouched). The server validates
  // the value against the room type's
  // `bedSetupValues` subset (empty / missing
  // ⊆ accepted). Optional for back-compat
  // with pre-SR callers — when absent the
  // server writes `null` to the booking doc.
  bedSetup: z.string().trim().max(64).optional().default("")
}).strict().superRefine((selection, ctx) => {
  if (selection.numAdults + selection.numChildren < 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Each room must have at least one guest."
    });
  }
});

function allocateRoundedAmount(total: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const safeTotal = Math.max(0, Math.round(Number(total) || 0));
  const safeWeights = weights.map((weight) => Math.max(0, Number(weight) || 0));
  const weightTotal = safeWeights.reduce((sum, weight) => sum + weight, 0);
  if (weightTotal <= 0) {
    return safeWeights.map((_, index) => index === 0 ? safeTotal : 0);
  }
  const allocations = safeWeights.map((weight) => Math.floor((safeTotal * weight) / weightTotal));
  let remainder = safeTotal - allocations.reduce((sum, amount) => sum + amount, 0);
  for (let index = 0; remainder > 0; index = (index + 1) % allocations.length) {
    allocations[index] += 1;
    remainder -= 1;
  }
  return allocations;
}

// Exported for the EXB-12 strict-schema regression test
// (see `tests/api/exb-12-strict-schema-acceptance.test.ts`).
// The schema is a pure Zod object — no Firebase dependency at
// parse time — so importing it from a unit test is safe and
// catches the entire class of "client sends a new field but
// the strict server schema rejects it" regressions that the
// regex-only test surface would miss.
export const createBookingSchema = z.object({
  bookingId: z.string().trim().regex(PREALLOCATED_BOOKING_ID_REGEX),
  roomType: z.string().trim().min(1).max(120),
  checkIn: z.string().trim().min(1).max(40),
  checkOut: z.string().trim().min(1).max(40),
  guests: z.number().finite().int().min(1).max(100),
  // Per BR-08 (decision #238, 2026-10-14 — close-out): the
  // legacy `hasBreakfast: boolean` +
  // `breakfastIncludesChildren: boolean` pair is deleted
  // from the create-booking schema. The new meal-based
  // model carries breakfast intent in the request body's
  // optional `breakfastSelections` field (validated by
  // `breakfastSelectionsSchema`); the legacy "include
  // children in breakfast" toggle is gone (every guest —
  // adult or child — is an ordinary meal slot in Step 2).
  // Per CHD-01 (2026-08-01, per decision #144): the
  // adults/children split. Both optional — when absent,
  // the server derives `numAdults = guests`, `numChildren
  // = 0` (the historical "all guests are adults" shape,
  // byte-equivalent to pre-CHD-01 read sites). When
  // present, the server validates
  // `numAdults + numChildren === guests` (the spec's
  // "no trusting either value from the client" rule).
  numAdults: z.coerce.number().int().min(0).max(100).optional(),
  numChildren: z.coerce.number().int().min(0).max(100).optional(),
  // Per EXB-01 (2026-07-31): extra-bed count. Optional — when
  // absent, the server treats it as 0. Bounded server-side by the
  // room type's `maxExtraBeds` (a booking with
  // `extraBedCount > maxExtraBeds` is rejected). The server
  // snapshots the room type's `extraBedRate` onto the booking doc
  // alongside this field.
  extraBedCount: z.coerce.number().int().min(0).max(20).optional(),
  // Per BR-08 (decision #238, 2026-10-14 — close-out): the
  // legacy top-level `extraBedBreakfast: boolean` toggle
  // is deleted from the create-booking schema. Extra-bed
  // occupants are ordinary meal slots in Step 2 (the
  // per-meal picker). The room-level `extraBedCount`
  // (line above) stays — it's still a per-room physical
  // occupancy value independent of breakfast.
  guestDetails: guestDetailsSchema,
  discountType: z.enum(["", "senior", "pwd"]),
  // Per X-01 (E2E audit 2026-07-17): the URL is derived server-side
  // for staff; the guest client only sends the path. Allow the URL
  // field to be omitted entirely so the client doesn't have to
  // include a meaningless `null`.
  discountIdPhotoUrl: z.string().url().max(2048).nullable().optional().default(null).refine(storageUrlRefiner, {
    message: "discount ID photo URL must point to the project's Firebase Storage bucket"
  }),
  discountIdPhotoPath: z.string().trim().max(512).nullable().optional().default(null),
  voucherCode: z.string().trim().max(80).optional().default(""),
  // Per PRM-10 (Promotions Phase 2): optional `?promo=<slug>` deep-link slug
  // unlocking a matching `link_only` promotion.
  promoSlug: z.string().trim().max(120).optional().default(""),
  paymentMethod: z.string().trim().min(1).max(80),
  paymentProofUrl: z.string().url().max(2048).nullable().optional().default(null).refine(storageUrlRefiner, {
    message: "payment proof URL must point to the project's Firebase Storage bucket"
  }),
  paymentProofPath: z.string().trim().max(512).nullable().optional().default(null),
  corporateCode: z.string().trim().max(120).optional().default(""),
  corporateFlatRate: z.boolean().optional().default(false),
  linkedInquiryId: z.string().trim().max(160).nullable().optional().default(null),
  // Per PR #9 fix (2026-10-13): the optional points amount a
  // signed-in member wants to apply at booking creation time.
  // The server applies the redemption atomically inside the
  // create transaction via the shared `applyPointsRedemption`
  // helper (passes `skipBookingUpdate: true` so the caller writes
  // the booking with the discounted totalPrice). Default 0 =
  // no points applied. Max bounded to prevent accidental
  // underflow (real-world redemptions are < 100,000 points).
  pointsToRedeem: z.coerce.number().int().min(0).max(1_000_000).optional().default(0),
  // Per MRB-06 (2026-08-02, per decision #159): the N>1
  // generalization. The client requests N rooms of the
  // same `roomType`; the server assigns N DISTINCT
  // physical rooms in one transaction (same-room-twice
  // guard — every assigned room is unique within the
  // reservation). The fingerprint's `roomLines[0].quantity`
  // matches this count so the idempotency check is
  // N-aware. Default 1 (the historical single-room
  // case — byte-equivalent to pre-MRB-06 for callers
  // that don't supply the field). Bounded at 50 to
  // match the existing `guests` upper bound (a 50-room
  // reservation is the largest party size the
  // occupancy check is designed for; larger would
  // stress the transaction's read set).
  roomCount: z.coerce.number().int().min(1).max(50).optional().default(1),
  // MRB-06 Phase 3: the guest cart sends one explicit entry per
  // room stay so mixed room types and uneven guest distribution
  // remain unambiguous. Legacy callers may omit this array and
  // continue using roomType + roomCount + the top-level occupancy.
  roomSelections: z.array(publicRoomSelectionSchema).min(1).max(50).optional(),
  // Per SR-01..05 (2026-10-12): the corporate booking
  // path sends `bedSetup` at the top level (the cart is
  // flat-rate + single-room-group, not the multi-room
  // MRB-06 shape). The server writes the value onto
  // every child booking so the per-room shape is
  // uniform regardless of which client path created the
  // booking.
  bedSetup: z.string().trim().max(64).optional().default(""),
  // Per SR-01..05 (2026-10-12): the reservation-level
  // special-requests fields. The server cross-references
  // each `additionalPreferences` key against
  // `settings/hotelConfig.bookingPreferences[].value` and
  // `expectedArrivalTime` against the catalog generated
  // from `hotelConfig.checkInTime` + ARRIVAL_WINDOW_HOURS.
  // All three are optional for back-compat with callers
  // (admin walk-in, third-party API) that don't carry
  // the SR schema.
  additionalPreferences: z.array(z.string().trim().min(1).max(64)).max(60).optional().default([]),
  additionalRequest: z.string().trim().max(500).optional().default(""),
  // Per the high-level decision ("24h window from
  // checkInTime, times at-or-after checkInTime"):
  // the server validates the HH:MM string against the
  // generated options + `null` (the "I don't know"
  // sentinel). Empty string normalizes to `null`.
  expectedArrivalTime: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
  testToken: z.string().trim().max(512).optional(),
  turnstileToken: z.string().max(4096).optional(),
  // Per MRB-02 (2026-08-02, per decision #159): optional client
  // preallocation of the reservationId. When present, the
  // server's transactional create uses the same room for the
  // idempotency replay / 409 conflict matrix. When absent,
  // the server auto-mints a UUIDv4 (no retry guarantee; the
  // legacy null-reservationId path still works for callers
  // that have not been updated to preallocate). Validated
  // against the same `RESERVATION_ID_REGEX` from
  // `shared/utils/references.ts`.
  reservationId: z.string().trim().regex(RESERVATION_ID_REGEX).optional(),
  // Per MRB-11 (2026-08-03, per decision #177): the
  // optional revenue allocation. Per the 2026-08-03
  // design call, the server always computes this before
  // the write — the input is accepted but the server
  // recomputes via the same pricing chain and asserts
  // the `totalNet === booking.totalPrice` invariant at
  // the write boundary. Pre-MRB-11 callers omit it; the
  // server fills it in.
  revenueAllocation: BookingRevenueAllocationSchema.optional(),
  // In-flow hold (Steps 2 + 3 countdown banner). Optional
  // for back-compat — when present, the create transaction
  // reads the hold, validates it is still "active" + not
  // past `expiresAt`, marks it "consumed", and stores the
  // `holdMinutes` snapshot on the booking doc so future
  // reports can attribute expired holds to a specific
  // window. When absent, the booking still creates
  // normally (legacy pre-hold-banner callers stay green).
  holdId: z.string().trim().regex(HOLD_ID_REGEX).optional(),
  // Per LOW-1 (reports audit 2026-08-10) + DECISIONS-FEATURES.md #99:
  // the LOU (Letter of Undertaking) flag for corporate
  // chargeback bookings. The guest never sets this — the
  // field is staff-toggled post-creation via
  // `/api/bookings/set-lou-received` once the LOU arrives.
  // The schema accepts `true` (the rare case where the
  // corporate client supplied the LOU up-front and the
  // staff walks it in pre-marked) and `false` (the common
  // case — the booking is `pending` until the LOU workflow
  // resolves it). The field defaults to `false` so a
  // missing value matches the "LOU not yet received"
  // state.
  louReceived: z.boolean().optional().default(false),
  // Per BR-03 (2026-10-12, decision #232): the new
  // per-guest × per-date breakfast selections rich
  // shape. Optional — when absent, the create handler
  // falls back to the legacy `hasBreakfast` flat-rate
  // model (per-room + per-occupancy), preserving back-
  // compat for the walkin modal + older clients. When
  // present (even as an empty `{}`), the handler
  // switches to the new path: the `breakfastTotal` is
  // recomputed from the selections, the legacy
  // `hasBreakfast` / `breakfastRate` /
  // `breakfastIncludesChildren` / `extraBedBreakfast`
  // fields are NOT written to the booking doc, and the
  // new `breakfastSelections` map is snapshotted onto
  // the doc. The strict schema validates the entry
  // shape (the per-class fields + the date key); the
  // server-side `validateBreakfastSelections` helper
  // applies the meal-catalog + cutoff gates and throws
  // a 400 with a human message on violation.
  breakfastSelections: breakfastSelectionsSchema.optional(),
  // Per OCT-M4 (2026-10-20, decision #297): the BR-12 other
  // add-ons the guest selected in the Step 2 grid.
  //
  // BR-12 shipped the catalog, the staff walk-in grid and the
  // post-booking "Manage Other Add-Ons" page — but the GUEST
  // booking flow had no grid at all (`BookingPage.tsx` contained
  // ZERO occurrences of "otherAddOn"), so a guest could not order an
  // airport transfer at booking time. Combined with OCT-C5 (the
  // create path never persisted `otherAddOnSelections` even if it
  // did), other add-ons were only purchasable post-booking.
  //
  // The values are ADVISORY: the server rebuilds every entry from
  // the live `addOns` catalog (catalog price + name + unit), so a
  // client-supplied price is never persisted and an add-on that is
  // no longer on sale is refused. Same shape + same rule as the
  // walk-in schema (OCT-C5).
  otherAddOnSelections: z.record(z.string(), z.array(z.unknown())).optional(),
  _hp: z.string().max(200).optional().default("")
}).strict();

// Per BF-42 (booking-flow audit 2026-06-26): the
// `getManilaDateInfo()` helper was duplicated here twice
// (and in `store.ts`, `corporate-inquiries.ts`, `email.ts`,
// `reference.ts`). The shared implementation lives in
// `shared/utils/bookingDates.ts` and is imported as
// `getManilaDateInfo` above. Local definitions removed BF-42.

// Per MSL-01 (2026-10-15): the maximum stay length is a per-hotel
// setting (`settings/hotelConfig.maxStayNights`), not a compile-time
// constant, so the hotel raises or removes the cap from Settings
// without a deploy.
//
// `resolveMaxStayNights` owns the whole raw-value mapping — in
// particular `0` means "no limit" and must NEVER reach the clamp
// arithmetic as a literal, where `Math.max(Math.min(0, horizon), 1)`
// would collapse every stay to one night. Callers pass the RESOLVED
// value only.
//
// Fails SAFE: any read error falls back to the default cap rather than
// to unlimited. A Firestore blip must not open the hotel to unbounded
// bookings, and the historical behavior on this path was "capped at
// 30", so the fallback is also the no-regression choice.
async function loadMaxStayNights(): Promise<number> {
try {
  const snap = await adminDb.collection("settings").doc("hotelConfig").get();
  if (!snap.exists) return resolveMaxStayNights(undefined);
  return resolveMaxStayNights((snap.data() as Record<string, unknown> | undefined)?.maxStayNights);
} catch {
  return resolveMaxStayNights(undefined);
}
}

/**
 * Per Addendum No. 1 (#13, 2026-12): read the public & corporate online
 * booking switches from `settings/hotelConfig`. Fails OPEN on transient
 * read error so a temporary Firestore hiccup never takes booking offline.
 */
async function loadOnlineBookingSwitches(): Promise<{
  onlineBookingEnabled: boolean;
  corporateBookingEnabled: boolean;
  disabledMessage: string;
}> {
  try {
    const snap = await adminDb.collection("settings").doc("hotelConfig").get();
    const data = snap.exists ? ((snap.data() as Record<string, unknown> | undefined) || {}) : {};
    return {
      onlineBookingEnabled: normalizeOnlineBookingEnabled(data.onlineBookingEnabled),
      corporateBookingEnabled: normalizeCorporateBookingEnabled(data.corporateBookingEnabled),
      disabledMessage: resolveOnlineBookingDisabledMessage(data.onlineBookingDisabledMessage)
    };
  } catch {
    return {
      onlineBookingEnabled: true,
      corporateBookingEnabled: true,
      disabledMessage: resolveOnlineBookingDisabledMessage(undefined)
    };
  }
}

/**
 * MSL-01: the shared 400 for an over-cap stay. Kept in one place so
 * the guest booking, walk-in, and reschedule paths refuse identically
 * and quote the SAME live cap the guest's picker enforced — so the
 * error names the number the guest was just shown.
 *
 * Only ever reached when a FINITE cap refused (`n > Infinity` is
 * false), so `describeMaxStayNights` always yields "N nights" here.
 */
function buildMaxStayNightsError(res: any, maxNights: number): void {
res.status(400).json({
  success: false,
  error: `Maximum stay length is ${describeMaxStayNights(maxNights)}. Please shorten your stay.`
});
}

export async function handleCreateBooking(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const parsedBody = createBookingSchema.safeParse(req.body || {});
  if (!parsedBody.success) {
    return res.status(400).json({
      success: false,
      error: "Please check the booking details — a required field is missing or invalid."
    });
  }

  const body = parsedBody.data;

  // DR-01 (2026-10-14): reject an inverted / zero-night range at the
  // boundary. `createBookingSchema` validated these as free-form
  // strings (`.min(1).max(40)`) and the night count was computed as
  // `Math.max(checkOut - checkIn, 0)`, so a client that sent
  // check-out BEFORE check-in produced a real, confirmed **0-night
  // booking** instead of an error. `handleRescheduleBooking` already
  // guarded this correctly; this closes the same hole on create.
  if (!isValidIsoDate(body.checkIn) || !isValidIsoDate(body.checkOut)) {
    return res.status(400).json({
      success: false,
      error: "Invalid check-in or check-out date."
    });
  }
  if (diffNightsBetweenIso(body.checkIn, body.checkOut) < 1) {
    return res.status(400).json({
      success: false,
      error: "Check-out must be at least one night after check-in."
    });
  }

  const {
    bookingId,
    roomType,
    checkIn,
    checkOut,
    guests,
    // Per BR-08 (decision #238, 2026-10-14 — close-out): the
    // legacy `hasBreakfast: boolean` +
    // `breakfastIncludesChildren: boolean` pair is gone
    // from the create handler's body destructure. The new
    // meal-based model carries breakfast intent in the
    // optional `breakfastSelections` field (validated by
    // `breakfastSelectionsSchema`); the create transaction
    // reads it below and stamps `breakfastSelections` +
    // `breakfastTotal` onto the booking doc.
    // Per CHD-01 (2026-08-01, per decision #144): the
    // adults/children split. Both optional — when absent,
    // the server derives `numAdults = guests`, `numChildren
    // = 0` (the historical "all guests are adults" shape,
    // byte-equivalent to pre-CHD-01 read sites). When
    // present, the server validates
    // `numAdults + numChildren === guests` and rejects any
    // client-supplied total that disagrees. The booking doc
    // stores both fields so the rate breakdown + the
    // booking drawer + the receipt PDF can render the split
    // (CHD-07 follow-up).
    numAdults: requestedNumAdults,
    numChildren: requestedNumChildren,
    // Per EXB-01 (2026-07-31): extra-bed count. Optional — when
    // absent, treated as 0. Bounded server-side by the room type's
    // `maxExtraBeds` (a booking with `extraBedCount > maxExtraBeds`
    // is rejected with a 400). The server snapshots the room type's
    // `extraBedRate` onto the booking doc alongside this field.
    extraBedCount: requestedExtraBedCount,
    guestDetails: rawGuestDetails,
    discountType,
    discountIdPhotoUrl,
    discountIdPhotoPath,
    voucherCode,
    paymentMethod,
    paymentProofUrl,
    paymentProofPath,
    corporateCode,
    corporateFlatRate,
    linkedInquiryId,
    // Per MRB-06 (2026-08-02, per decision #159): the N>1
    // generalization. Defaults to 1 (the historical
    // single-room case) so existing callers don't need
    // to send the field.
    roomCount,
    roomSelections: requestedRoomSelections,
    // Per SR-01..05 (2026-10-12): the corporate path
    // sends `bedSetup` at the top level; mirror it
    // onto every room when `roomSelections` is
    // absent (the cart is flat-rate + single-room-
    // group). The schema validates the field as a
    // 64-char string (already trimmed); the room-
    // type-specific check above rejects values that
    // aren't in the type's `bedSetupValues` subset.
    bedSetup,
    additionalPreferences,
    additionalRequest,
    expectedArrivalTime,
    testToken,
    // In-flow hold (Steps 2 + 3 countdown banner). The
    // transaction reads the hold, validates it is still
    // "active" + not past `expiresAt`, marks it "consumed",
    // and snapshots the `holdMinutes` onto the booking doc
    // for analytics. Optional — pre-hold-banner callers
    // omit the field and stay green.
    holdId
  } = body;

  // Per PR #9 fix (2026-10-13): the member's desired points
  // amount to apply at booking creation. Default 0. The actual
  // redemption happens later in the create transaction via the
  // shared `applyPointsRedemption` helper — this is just the
  // validated + coerced value.
  const pointsToRedeem = body.pointsToRedeem || 0;

  const guestDetails: GuestDetails = rawGuestDetails;

  const normalizedRoomSelections = requestedRoomSelections?.length
    ? requestedRoomSelections.map((selection, index) => ({
        bookingId: index === 0
          ? bookingId
          : (selection.bookingId || adminDb.collection("bookings").doc().id),
        roomType: selection.roomType,
        numAdults: selection.numAdults,
        numChildren: selection.numChildren,
        extraBedCount: selection.extraBedCount || 0,
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the legacy per-room `hasBreakfast` +
        // `breakfastIncludesChildren` + `extraBedBreakfast`
        // flags are deleted from the room-selection
        // normalization. The new meal-based model carries
        // breakfast intent in the request body's root-level
        // `breakfastSelections` record (validated by
        // `breakfastSelectionsSchema`); the create
        // transaction reads it below and stamps per-room
        // snapshots via the rate-breakdown builder.
        // Per SR-01..05 (2026-10-12): the per-room
        // bed-set-up choice. Empty string means
        // "no preference" (the guest left the
        // radios untouched). The server validates
        // the value against the room type's
        // `bedSetupValues` subset further down.
        bedSetup: selection.bedSetup || ""
      }))
    : Array.from({ length: roomCount }, (_, index) => ({
        bookingId: index === 0 ? bookingId : adminDb.collection("bookings").doc().id,
        roomType,
        numAdults: Math.max(0, Math.floor(Number(requestedNumAdults ?? guests) || 0)),
        numChildren: Math.max(0, Math.floor(Number(requestedNumChildren ?? 0) || 0)),
        extraBedCount: Math.max(0, Math.floor(Number(requestedExtraBedCount ?? 0) || 0)),
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the legacy `hasBreakfast: boolean` field is
        // deleted from the room-selection normalization.
        // The breakfast data is carried by the root-level
        // `breakfastSelections` record (validated by
        // `breakfastSelectionsSchema`); the create
        // transaction reads it below and stamps per-room
        // snapshots via the rate-breakdown builder.
        // Per SR-01..05 (2026-10-12): the corporate
        // path sends `bedSetup` at the top level;
        // mirror it onto every room (the corporate
        // cart is flat-rate + single-room-group).
        bedSetup: bedSetup || ""
      }));
  const requestedRoomCount = normalizedRoomSelections.length;
  const requestedGuestCount = normalizedRoomSelections.reduce(
    (sum, selection) => sum + selection.numAdults + selection.numChildren,
    0
  );
  if (requestedRoomSelections?.length && requestedGuestCount !== guests) {
    return res.status(400).json({
      success: false,
      error: `Guest distribution mismatch: the room assignments contain ${requestedGuestCount} guests, but the reservation total is ${guests}.`
    });
  }

  if (
    !isExpectedBookingUploadPath(discountIdPhotoPath, bookingId, "discount-id")
    || !isExpectedBookingUploadPath(paymentProofPath, bookingId, "payment-proof")
  ) {
    return res.status(400).json({ success: false, error: "Invalid booking upload path." });
  }

  if (!guestDetails.consent) {
    return res.status(400).json({ success: false, error: "Privacy policy consent is required." });
  }

  const checkInDate = new Date(`${checkIn}T00:00:00Z`);
  const checkOutDate = new Date(`${checkOut}T00:00:00Z`);

  // Per OCT-L7 (2026-10-20, decision #299): strict ISO validation
  // here as well as at the top of the handler. `new Date("2026-02-31
  // T00:00:00Z")` ROLLS OVER to Mar 3 instead of producing an Invalid
  // Date, so the `isNaN(getTime())` guard never fires for a
  // calendar-impossible date — the booking would be stored for a day
  // the caller never sent. `isValidIsoDate` (the shared helper in
  // `shared/utils/stayRange.ts`) rejects it.
  if (!isValidIsoDate(checkIn) || !isValidIsoDate(checkOut)) {
    return res.status(400).json({ success: false, error: "Invalid check-in or check-out date." });
  }

  if (isNaN(checkInDate.getTime()) || isNaN(checkOutDate.getTime()) || checkOutDate <= checkInDate) {
    return res.status(400).json({ success: false, error: "Invalid check-in or check-out date." });
  }

  // Per BI-12 (booking-intercom audit 2026-07-06): reject
  // stays that start in the past (Manila calendar). The
  // client blocks past dates in its date picker, but the
  // corporate page's URL-seeded defaults proved that
  // server-side enforcement is the only reliable guard.
  // Same-day check-in is allowed (a guest checking in today
  // is valid). Walk-ins (`handleCreateWalkin`) are exempt —
  // staff may legitimately backfill past stays for guests
  // who forgot to register.
  const { todayStr: manilaToday, manilaDate: currentManilaDate } = getManilaDateInfo();
  const currentManilaMinutes = currentManilaDate.getHours() * 60 + currentManilaDate.getMinutes();
  if (checkIn < manilaToday) {
    return res.status(400).json({
      success: false,
      error: "Check-in date cannot be in the past. Please choose a new date."
    });
  }

  // Calculate nights
  const startMs = checkInDate.getTime();
  const endMs = checkOutDate.getTime();
  const numNights = Math.max(Math.round((endMs - startMs) / 86400000), 0);
  if (numNights < 1) {
    return res.status(400).json({ success: false, error: "Stay must be at least 1 night." });
  }

  // G-02 (E2E audit 2026-07-17): enforce maximum stay length and
  // advance-booking window server-side before any Firestore work.
  // Permits same-day bookings (checkIn === manilaToday). Walk-ins
  // are exempt from the advance window.
  //
  // MSL-01: the cap itself now comes from
  // `settings/hotelConfig.maxStayNights` (resolved via
  // `loadMaxStayNights`) instead of a constant. `Infinity` = the
  // admin set `0` = no limit, and `numNights > Infinity` is false, so
  // an unlimited hotel skips this branch entirely.
  // Per Addendum No. 1 (#13, 2026-12): enforce the hotel's separate
  // public and corporate online booking switches before any Firestore
  // booking transaction work. Walk-ins (`handleCreateWalkin`) are exempt.
  const isCorporateChannel = Boolean(corporateCode) || corporateFlatRate === true;
  const bookingSwitches = await loadOnlineBookingSwitches();
  if (
    (isCorporateChannel && !bookingSwitches.corporateBookingEnabled)
    || (!isCorporateChannel && !bookingSwitches.onlineBookingEnabled)
  ) {
    return res.status(503).json({
      success: false,
      code: "ONLINE_BOOKING_DISABLED",
      error: bookingSwitches.disabledMessage
    });
  }

  const maxStayNights = await loadMaxStayNights();
  if (numNights > maxStayNights) {
    buildMaxStayNightsError(res, maxStayNights);
    return;
  }

  const advanceDays = Math.round((checkInDate.getTime() - currentManilaDate.getTime()) / 86400000);
  if (advanceDays > MAX_ADVANCE_DAYS) {
    return res.status(400).json({
      success: false,
      error: `Bookings can be made at most ${MAX_ADVANCE_DAYS} days in advance. Please choose a closer check-in date.`
    });
  }

  // ETR-03: validate test token before entering the transaction
  let validatedTestRunId: string | null = null;
  // ETR-22: snapshot the run's name + environment so the
  // create transaction can stamp them onto the booking doc.
  let validatedTestRunName = "";
  let validatedTestRunEnvironment: "staging" | "production" = "production";
  if (testToken) {
    const hashed = hashToken(testToken);
    const activeRuns = await adminDb
      .collection("testRuns")
      .where("tokenHash", "==", hashed)
      .where("status", "==", "active")
      .get();
    if (activeRuns.empty) {
      return res.status(403).json({
        success: false,
        error: "Invalid or expired test token. Please create a new test run from the admin Settings."
      });
    }
    const run = activeRuns.docs[0].data();
    if (run.expiresAt && new Date(run.expiresAt.toDate?.() || run.expiresAt) < new Date()) {
      return res.status(403).json({
        success: false,
        error: "Test token has expired. Please create a new test run from the admin Settings."
      });
    }
    validatedTestRunId = run.id;
    // ETR-22: snapshot the run's display name + environment so
    // the create transaction can stamp them onto the booking doc
    // alongside `isTestData`. The trigger functions read these
    // from the booking view to render the test-run banner — we
    // don't want a per-email Firestore read for the run name, and
    // the booking doc is the canonical record once written.
    validatedTestRunName = typeof run.name === "string" ? run.name.trim().slice(0, 120) : "";
    validatedTestRunEnvironment = run.environment === "staging" || run.environment === "production"
      ? run.environment
      : "production";
  } else {
    // Per ETR-23 (2026-11-19): while a test run is active, EVERY
    // booking created in this deployment is test data.
    //
    // Before this, the ONLY way to tag a guest booking was a
    // secret `testToken` in the body, and the only thing that ever
    // sent one was the Playwright QA harness. A human booking
    // through the public site during a production run came out
    // UNTAGGED — no badge, no manifest entry, no cleanup, and it
    // counted as real money. The run is an admin-opened, time-boxed
    // "this deployment is in test mode" switch, so the SERVER
    // decides, not the client.
    //
    // A guest can never opt out of this (see `TEST_RUN_LIVE_OPT_OUT`
    // — the staff-only escape hatch): a guest must not be able to
    // declare their own booking test data, or untaggable.
    const activeRun = await resolveActiveTestRun();
    if (activeRun) {
      validatedTestRunId = activeRun.id;
      validatedTestRunName = activeRun.name;
      validatedTestRunEnvironment = activeRun.environment;
    }
  }

  // Per MRB-02 (2026-08-02, per decision #159): the
  // reservation header linkage. The client may preallocate a
  // `reservationId` (UUIDv4) to enable idempotency on a
  // retry-after-uncertain-response; the server auto-mints one
  // when the field is absent (no retry guarantee, but the
  // legacy null-reservationId path still works for callers
  // that have not been updated). The `requestFingerprint` is
  // computed from the same canonical payload the client's
  // preallocation helper uses; the in-transaction check is
  // the idempotency replay / 409 conflict matrix. The
  // single-room case is `roomLines: [{ type: roomType,
  // quantity: 1, adults: ..., children: ..., extraBeds: ... }]`
  // — the helper is designed for the N>1 case that MRB-06
  // will exercise.
  //
  // Per MRB-02.x corporate (2026-08-02, per decision #164):
  // the fingerprint's `isCorporate` + `source` + `companyName`
  // must match the server-validated `corporateDetails` the
  // transaction stamps on the booking + reservation header.
  // The server sets `isCorporate: true` for BOTH the
  // "with code" path (validated `corporateCode`) AND the
  // "Continue without code" path (the `corporateFlatRate:
  // true` intent flag). Pre-fix, the fingerprint used
  // `Boolean(corporateCode)` for `isCorporate` + `source`,
  // which gave `false` / `"online"` for the "Continue
  // without code" path -- a mismatch with the stamped
  // `true` / `"corporate"`. The fix threads the intent
  // flag through so the fingerprint's source +
  // isCorporate + companyName match the stamped values
  // for both corporate paths.
  const isCorporateIntent = Boolean(corporateCode) || corporateFlatRate === true;
  const guestNameForFingerprint = `${rawGuestDetails.firstName.trim()} ${rawGuestDetails.lastName.trim()}`;
  // Per BR-08: the fingerprint's per-room lines carry the rich
  // `breakfastSelections` map (projected into the flat array form
  // the shared helper normalizes) so two requests with different
  // meal choices produce different fingerprints. The selections are
  // a ROOT-level field applied uniformly to every room, so every
  // line carries the same projection.
  const fingerprintBreakfastSelections = projectBreakfastSelectionsForFingerprint(
    (body as any).breakfastSelections
  );
  const reservationRequestFingerprint = computeRequestFingerprint({
    reservationId: String(body.reservationId || "").trim(),
    roomLines: normalizedRoomSelections.map((selection) => ({
      type: String(selection.roomType || "").trim(),
      quantity: 1,
      adults: selection.numAdults,
      children: selection.numChildren,
      extraBeds: selection.extraBedCount,
      breakfastSelections: fingerprintBreakfastSelections,
    })),
    checkIn: String(checkIn || "").trim(),
    checkOut: String(checkOut || "").trim(),
    leadGuestName: guestNameForFingerprint,
    leadGuestEmail: String(rawGuestDetails.email || "").trim().toLowerCase(),
    leadGuestPhone: String(rawGuestDetails.phone || "").trim(),
    source: isCorporateIntent ? "corporate" : "online",
    isCorporate: isCorporateIntent,
    corporateCode: String(corporateCode || "").trim().toUpperCase(),
    // `companyName` is the body-entered name (the guest's
    // stated company). For the "Continue without code"
    // path the server stamps this same body-entered
    // name; for the "with code" path the server stamps
    // the doc's `companyName` (the "enforced" name from
    // the corporateCodes doc, which may differ). The
    // fingerprint's purpose is "client intent" -- the
    // guest's stated name IS the intent -- so using the
    // body value here is correct (a retry with a
    // different stated name is a different intent,
    // 409; a retry with the same stated name is the
    // same intent, replay).
    companyName: isCorporateIntent
      ? String(rawGuestDetails.companyName || "").trim()
      : "",
    voucherCode: String(voucherCode || "").trim().toUpperCase(),
    promotionId: String((body as any).promotionId || "").trim() || undefined,
    promoSlug: String((body as any).promoSlug || "").trim().toLowerCase() || undefined,
    memberDiscountPct: 0,  // public path has no member discount; MRB-06's signed-in path resolves this from the verified email token
    discountScope: normalizeDiscountScope(null),  // server-resolved DSC-01 scope lands in MRB-04
    termsVersion: DEFAULT_TERMS_VERSION,
    privacyVersion: DEFAULT_TERMS_VERSION
  });

  try {
    let finalBookingRef = "";
    let createdOtherAddOnSelections: Record<string, OtherAddOnSelectionEntry[]> | null = null;
    let finalTotalPrice = 0;
    let finalRateBreakdown: BookingRateBreakdown | null = null;
    // Per MRB-09 (2026-08-02, per decision #168): the
    // per-room lookup tokens, captured inside the
    // transaction so the post-transaction reservation
    // email view can carry them in `rooms[].lookupToken`.
    // The first room's token equals
    // `finalBookingRef`'s associated token (the legacy
    // single-room `lookupToken` field, which the
    // receipt PDF + email lookup URL still use for the
    // N=1 path). N>1 populates the array with N
    // independent tokens.
    let finalLookupTokens: string[] = [];
    // Per RPT-02 (QA pass 2026-10-21): the post-transaction
    // reservation email view reads these four values, and all four
    // are COMPUTED INSIDE the create transaction's callback — so
    // without an explicit capture they were not in scope at the
    // call site. The email view referenced `childBookingRefs`,
    // `childLookupTokens`, `childPricing`, `resolvedRoomSelections`,
    // `guestName` and `corporateDetails` by name; the first four
    // live in the transaction callback's scope, `guestName` was a
    // transaction-local const, and `corporateDetails` was a
    // transaction-local `let`. The result was a ReferenceError
    // thrown while BUILDING the email view on every guest booking
    // create: the booking committed, the confirmation email never
    // went out.
    //
    // These captures follow the same `finalX` pattern as
    // `finalBookingRef` / `finalTotalPrice` / `finalRateBreakdown` /
    // `finalLookupTokens` / `finalRooms` above.
    let finalBookingRefs: string[] = [];
    let finalChildPricing: any[] = [];
    let finalRoomTypeEntries: any[] = [];
    let finalCorporateDetails: {
      isCorporate: boolean;
      corporateCode: string;
      companyName: string;
    } = { isCorporate: false, corporateCode: "", companyName: "" };
    // Per MRB-02 (2026-08-02, per decision #164): the public
    // reservation ref (e.g. `R-20260802-00001`) is minted inside
    // the transaction (so it shares the same `now` + counter
    // transaction as the booking ref) and read in the
    // post-transaction success response. Same `finalX`
    // capture pattern as `finalBookingRef` /
    // `finalTotalPrice` / `finalRateBreakdown`.
    let finalReservationRef = "";
    let finalRooms: Array<{
      bookingId: string;
      roomId: string;
      roomNumber: string;
      roomType: string;
      reservationPosition: number;
      numAdults: number;
      numChildren: number;
      extraBedCount: number;
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the legacy `hasBreakfast: boolean` flat-rate flag
      // is removed from the internal projection (the email
      // view reads per-stay breakfast lines off
      // `childPricing[].rateBreakdown.breakfastLines`
      // instead).
      totalPrice: number;
    }> = [];
    let computedData: any = {};
    let alreadyExistingBookingResponse: any = null;
    // Public clients cannot read the bookings collection. Keep the creation status in a
    // function-scope value so the persisted document and success response use
    // the same authoritative value.
    const initialBookingStatus = paymentProofPath || paymentProofUrl
      ? "payment-uploaded"
      : "pending";
    // Per PEX-05 (2026-08-01, per decision #147): the snapshotted
    // `holdExpiresAt` is captured inside the transaction (so it
    // matches the `now` used for the retirement pass) and read
    // after the transaction commits for the response payload +
    // the booking-submitted email send. `null` for
    // `payment-uploaded` bookings (no auto-expiry) and for
    // legacy callers that omit `paymentHoldWindowHours`.
    let bookingHoldExpiresAt: Date | null = null;
    // Captured inside the transaction so the response payload
    // can surface the auto-assigned physical room.
    let assignedRoomId = "";
    let assignedRoomNumber = "";
    // Per PEX-03 (2026-08-01, per decision #147): the list of
    // `pending` holds retired by THIS create transaction is
    // collected inside the transaction (so the retirement is
    // atomic with the new booking) and read after the transaction
    // commits (so the per-hold `booking-expired` email is sent
    // from the post-transaction path, never from inside the
    // transaction).
    const expiredHoldRetirements: Array<{ ref: FirebaseFirestore.DocumentReference; previousData: any; bookingRef: string; guestEmail: string; holdExpiresAt: Date | null }> = [];

    // Detect Spark Rewards member via the request's ID token.
    // Per W2.2 / decision #90: server is authoritative for member discount.
    // The client cannot supply a memberDiscount or memberDiscountPct field;
    // we look up the member by authUser.uid and apply the 3rd stacking
    // step (DECISIONS-FEATURES.md #13b). The Authorization header is
    // optional — anonymous bookings get no member discount.
    let detectedMemberId: string | null = null;
    let detectedMemberDoc: any = null;
    let memberTokenError: Error | null = null;
    const authHeader = req.headers?.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const idToken = authHeader.split("Bearer ")[1];
      try {
        const decoded = await adminAuth.verifyIdToken(idToken);
        const memberRef = adminDb.collection("members").doc(decoded.uid);
        const memberSnap = await memberRef.get();
        if (memberSnap.exists) {
          const m = memberSnap.data()!;
          if (m.isMember !== false && m.isActive !== false) {
            detectedMemberId = memberSnap.id;
            detectedMemberDoc = m;
          }
        }
      } catch (err) {
        // Per BF-32 (booking-flow audit 2026-06-26): the previous
        // handler silently swallowed every token-verify error
        // and downgraded to an anonymous booking. A transient
        // Firebase Auth error (quota, network) would silently
        // lose a member's discount. We now:
        //   1. log at warn level so the issue is visible
        //   2. distinguish "infra" errors (Firebase unavailable,
        //      network, quota) from auth-style errors (invalid or
        //      expired token). Infra errors fail the request with
        //      503 so the client can retry. Auth-style errors
        //      fall through to anonymous booking.
        memberTokenError = err as Error;
        const code = (err as any)?.code || "";
        // Only rethrow for known Firebase infra codes. Anything
        // else (including plain `Error` from test mocks or a
        // thrown string from upstream) is an auth-style failure
        // and falls through to anonymous.
        const isInfraError = typeof code === "string" && (
          code.includes("UNAVAILABLE")
          || code.includes("DEADLINE_EXCEEDED")
          || code.includes("RESOURCE_EXHAUSTED")
          || code.includes("INTERNAL")
          || code.includes("ECONNRESET")
          || code.includes("ETIMEDOUT")
        );
        if (isInfraError) {
          throw err;
        }
        // Auth-style error: fall through to anonymous booking.
      }
    }
    if (memberTokenError) {
      console.warn("ID token verify failed; continuing as anonymous booking:", memberTokenError.message);
    }

    // Per MRB-02 (2026-08-02, per decision #164): the canonical
    // reservation id for this create. Client may have
    // preallocated a `reservationId` (UUIDv4); when absent the
    // server auto-mints one (preserves the legacy
    // null-reservationId path for callers that have not been
    // updated). The first read inside the transaction below is
    // the idempotency check: same `reservationId` + same
    // `requestFingerprint` replays the original commit (returns
    // the existing booking's response shape); same
    // `reservationId` + different `requestFingerprint` is a 409
    // conflict. The header is then created (or re-verified)
    // inside the same transaction as the child booking so a
    // partial failure cannot leave a reservation header without
    // its child or vice versa.
    //
    // Declared at function scope (not inside the transaction
    // callback) so the post-transaction success response can
    // echo it back to the client — see the `res.status(200)`
    // payload at the end of the handler.
    const effectiveReservationId: string = (body.reservationId && RESERVATION_ID_REGEX.test(body.reservationId))
      ? body.reservationId
      : generateReservationId();
    const reservationDocRef = adminDb.collection("reservations").doc(effectiveReservationId);

    // Run Firestore Transaction
    await adminDb.runTransaction(async (transaction) => {
      const bookingDocRef = adminDb.collection("bookings").doc(bookingId);
      // Per PEX-01 + PEX-03 (2026-08-01, per decision #147):
      // a single `now` is captured at the top of the transaction
      // and threaded into every occupancy + retirement check so
      // a later Settings change (window length) or a concurrent
      // cron tick cannot race the deadline read. The retirement
      // list collects `pending` holds that have passed their
      // snapshotted deadline AND overlap with this new booking's
      // date range — the spec's "every conflicting expired hold"
      // rule. The retirements are written in this same
      // transaction (no separate write) so a partial failure
      // cannot leave the expired hold in the booking's room.
      const now = new Date();

      // Per MRB-02 (2026-08-02, per decision #164): the
      // idempotency check on the reservation header. Both
      // `effectiveReservationId` + `reservationDocRef` are
      // declared at function scope (just above the
      // `runTransaction` call) so the post-transaction
      // success response can echo the id back to the client.
      // Inside the transaction, the first read is the
      // idempotency check: same `reservationId` + same
      // `requestFingerprint` replays the original commit
      // (returns the existing booking's response shape);
      // same `reservationId` + different `requestFingerprint`
      // is a 409 conflict. The header is then created (or
      // re-verified) inside the same transaction as the child
      // booking so a partial failure cannot leave a
      // reservation header without its child or vice versa.
      const existingReservationSnap = await transaction.get(reservationDocRef);
      if (existingReservationSnap.exists) {
        const existingData = existingReservationSnap.data() || {};
        const sameRequest = String(existingData.requestFingerprint || "") === reservationRequestFingerprint;
        if (!sameRequest) {
          throw new Error("RESERVATION_ID_FINGERPRINT_CONFLICT");
        }
        // Idempotent replay: the existing reservation header
        // already carries the canonical fields; just reuse it.
        // The child booking's `reservationId` /
        // `reservationRef` / `reservationPosition` /
        // `reservationRoomCount` were stamped at the original
        // create, so no per-child recompute is needed. The
        // response is built from the existing reservation +
        // the existing booking doc (re-read below the inner
        // conflict short-circuits if the booking exists). For
        // the public `/api/bookings/create` path the
        // `bookingId` is also client-preallocated, so the
        // same `bookingId` + same `reservationId` is the
        // canonical idempotency key.
        const existingChildSnap = await transaction.get(bookingDocRef);
        if (existingChildSnap.exists) {
          const existingChild = existingChildSnap.data() || {};
          alreadyExistingBookingResponse = {
            success: true,
            idempotentReplay: true,
            bookingId,
            reservationId: String(existingData.id || effectiveReservationId),
            reservationRef: String(existingData.reservationRef || ""),
            roomId: String(existingChild.roomId || ""),
            roomNumber: String(existingChild.roomNumber || ""),
            totalPrice: Number(existingData.totalPrice || existingChild.totalPrice || 0),
            bookingRef: String(existingChild.bookingRef || ""),
            status: String(existingChild.status || ""),
            rateBreakdown: existingChild.rateBreakdown || null,
            holdExpiresAt: (existingChild as any).holdExpiresAt
              ? ((existingChild as any).holdExpiresAt.toDate
                ? (existingChild as any).holdExpiresAt.toDate()
                : (existingChild as any).holdExpiresAt)
              : null
          };
          // Skip the rest of the create transaction — the
          // existing reservation + booking are the
          // canonical answer.
          return;
        }
        // The reservation header exists but the child booking
        // does not — a partially-applied create. Refuse rather
        // than risk a half-stamped booking; the client retries
        // the same `reservationId` and we recover the state.
        throw new Error("RESERVATION_HEADER_WITHOUT_CHILD");
      }
      // Per PEX-01 + PEX-04 (2026-08-01, per decision #147): a
      // late payment proof or a late walk-in with `holdExpiresAt`
      // still in the past must not be allowed to occupy the
      // room. The shared rule is the only authority.

      // Per LCE-01 (decision #137, 2026-07-25): stamp the
      // current Terms of Service version on every booking
      // doc so the audit trail has a reliable consent
      // version. We read the version from
      // `settings/websiteContent.termsVersion` inside the
      // same transaction that creates the booking — a
      // concurrent admin save would land in a different
      // transaction and stamp the booking with whichever
      // version was live at the moment this booking's
      // transaction committed. If the field is missing
      // (e.g. a never-saved hotel that ships with the
      // hardcoded fallback), we use `DEFAULT_TERMS_VERSION`
      // (1.0.0) — the page header still falls back to the
      // hardcoded body, and the booking's consent version
      // is "1.0.0 (fallback)" so the audit is honest.
      const websiteContentRef = adminDb.collection("settings").doc("websiteContent");
      const websiteContentDoc = await transaction.get(websiteContentRef);
      const termsConsentVersion =
        websiteContentDoc.exists && typeof websiteContentDoc.data()?.termsVersion === "string"
          ? String(websiteContentDoc.data()!.termsVersion)
          : DEFAULT_TERMS_VERSION;

      const existingBooking = await transaction.get(bookingDocRef);
      if (existingBooking.exists) {
        const existing = existingBooking.data() || {};
        finalBookingRef = String(existing.bookingRef || "");
        finalTotalPrice = Number(existing.totalPrice || 0);
        finalRateBreakdown = existing.rateBreakdown || null;
        assignedRoomId = String(existing.roomId || "");
        assignedRoomNumber = String(existing.roomNumber || "");
        alreadyExistingBookingResponse = {
          bookingId,
          bookingRef: finalBookingRef,
          // Per MRB-02 (2026-08-02, per decision #164): echo
          // the reservation linkage from the existing booking
          // doc so the client gets a consistent payload shape
          // across the fresh create, the reservation-level
          // replay, and the legacy booking-level replay. The
          // `idempotentReplay` flag discriminates the two
          // replay paths.
          reservationId: String(existing.reservationId || ""),
          reservationRef: String(existing.reservationRef || ""),
          idempotentReplay: true,
          totalPrice: finalTotalPrice,
          roomId: assignedRoomId,
          roomNumber: assignedRoomNumber,
          roomType: String(existing.roomType || roomType),
          status: String(existing.status || ""),
          rateBreakdown: finalRateBreakdown,
          alreadyExists: true
        };
        return;
      }

      // 1. Load the room type entry from `settings/hotelConfig`.
      // Per W3.6 + W3.7, rate matrix + max capacity live on the
      // type, not on individual room docs. Reading the type here
      // is the canonical source for the booking pricing and the
      // candidate-room filter (max capacity, type label).
      const hotelConfigRef = adminDb.collection("settings").doc("hotelConfig");
      const hotelConfigDoc = await transaction.get(hotelConfigRef);
      if (!hotelConfigDoc.exists) {
        throw new Error("Room type catalog is not configured.");
      }
      const hotelConfig = hotelConfigDoc.data()!;

      // Per DSC-01..05 (2026-08-01, per CVQ-06): snapshot the admin's
      // per-class discount scope (`settings/hotelConfig.discountScope`)
      // at booking time so a later scope change never rewrites an
      // existing bill. `normalizeDiscountScope` fills in the broad
      // default for legacy settings without the field. The snapshot
      // is written to `booking.discountScopeSnapshot` and re-read on
      // reschedule / discount rejection so the math always uses the
      // scope that was live at create time.
      const snapshottedDiscountScope = normalizeDiscountScope(hotelConfig.discountScope);

      if ((discountType === "senior" || discountType === "pwd") && hotelConfig.seniorPwdOnlineEnabled === false) {
        throw new Error("Senior/PWD online claims are currently disabled. Please claim the discount at the front desk with a valid ID.");
      }

      // Per 2026-07-24 (refactor/unify-payment-reference-fields):
      // the guest no longer provides a payment reference number at
      // booking time. Staff populates `transactionReference` on
      // the relevant payment ledger entry when they confirm the
      // payment. The `requireReferenceNumber` flag is now enforced
      // only on the staff verify/add-payment endpoints below.

      const roomTypesArr: any[] = Array.isArray(hotelConfig.roomTypes) ? hotelConfig.roomTypes : [];
      const resolvedRoomSelections = normalizedRoomSelections.map((selection) => {
        const rawSelectionType = roomTypesArr.find(
          (entry) => entry && entry.value === selection.roomType
        );
        if (!rawSelectionType) {
          throw new Error(requestedRoomSelections?.length
            ? `Selected room type is not available: ${selection.roomType}.`
            : "Selected room type is not available.");
        }
        // Per SR-01..05 (2026-10-12): validate the
        // per-room bed-set-up choice against the room
        // type's `bedSetupValues` subset. Empty string
        // (no preference) is always accepted. A
        // non-empty value not in the subset is a 400.
        const typeBedSetupSubset: string[] = Array.isArray(rawSelectionType.bedSetupValues)
          ? (rawSelectionType.bedSetupValues as unknown[])
              .filter((v): v is string => typeof v === "string")
          : [];
        if (selection.bedSetup && !typeBedSetupSubset.includes(selection.bedSetup)) {
          throw new Error(
            `Selected bed set-up "${selection.bedSetup}" is not offered for room type ${selection.roomType}.`
          );
        }
        return {
          ...selection,
          typeEntry: applyRoomTypeDefaults(rawSelectionType)
        };
      });
      // Per RPT-02 (QA pass 2026-10-21): capture the resolved room
      // type entries for the post-transaction email view (the email
      // resolves each room's friendly label off the type entry).
      finalRoomTypeEntries = resolvedRoomSelections.map((selection: any) => selection.typeEntry);

      // Per SR-01..05 (2026-10-12): validate the
      // reservation-level special-requests fields
      // against the admin-configured catalogs +
      // arrival-time window. Empty arrays / empty
      // strings / `null` arrival all skip validation
      // (back-compat with callers that don't carry the
      // SR schema — admin walk-in, third-party API).
      // Per RPT-03 (QA pass 2026-10-21): the allowed-value catalog
      // resolves through the SHARED helper, which falls back to the
      // shipped `DEFAULT_BOOKING_PREFERENCES` when the hotel has not
      // configured the list. The guest client already renders those
      // defaults in that state, so without the fallback the server
      // rejected every chip the guest could actually tick and the
      // booking failed with a 500.
      const bookingPreferencesCatalog: string[] = resolveBookingPreferenceValues(
        hotelConfig.bookingPreferences
      );
      const invalidPreferenceKeys = additionalPreferences.filter(
        (key) => !bookingPreferencesCatalog.includes(key)
      );
      if (invalidPreferenceKeys.length > 0) {
        throw new Error(
          `Selected preferences are not configured: ${invalidPreferenceKeys.join(", ")}.`
        );
      }
      // Per the design call (24h window from
      // `checkInTime`, times at-or-after checkInTime):
      // the server validates the HH:MM string against
      // the generated options. The helper is in
      // `shared/utils/bookingPreferences.ts` so the
      // client dropdown + server validation always
      // agree on the option set.
      const checkInTimeStr =
        typeof hotelConfig.checkInTime === "string" && hotelConfig.checkInTime.trim()
          ? hotelConfig.checkInTime
          : "2:00 PM";
      const validArrivalOptions = buildValidArrivalTimeOptions(checkInTimeStr);
      // `null` ("I don't know") is always accepted.
      const normalizedArrivalTime =
        expectedArrivalTime === undefined
          ? null
          : expectedArrivalTime === null
          ? null
          : expectedArrivalTime === ""
          ? null
          : validArrivalOptions.has(expectedArrivalTime)
          ? expectedArrivalTime
          : (() => {
              throw new Error(
                `Expected arrival time "${expectedArrivalTime}" is outside the booking window.`
              );
            })();
      const primaryRoomType = resolvedRoomSelections[0]?.roomType || roomType;
      const rawTypeEntry = roomTypesArr.find((entry) => entry && entry.value === primaryRoomType);
      if (!rawTypeEntry) {
        throw new Error("Selected room type is not available.");
      }
      const typeEntry = applyRoomTypeDefaults(rawTypeEntry);
      const typeMaxCapacity = Number(typeEntry.maxCapacity) || 0;
      const typeBaseRate = Number(typeEntry.pricePerNight) || 0;
      const typeWeekendRate = Number(typeEntry.weekendRate) || 0;
      const typeCorporateRate = Number(typeEntry.corporateRate) || 0;
      const seasonalRateOverrides = normalizeSeasonalRateOverrides(hotelConfig.seasonalRateOverrides);
      const promoTodayIso = getDateKeyInTimezone(String(hotelConfig.timezone || "Asia/Manila"));
      const requestedPromoSlug = String(parsedBody.data.promoSlug || "").trim().toLowerCase();
      const activeAutoPromos: Promotion[] = [];
      if (!isCorporateIntent) {
        const promoSnap = await transaction.get(
          adminDb.collection("promotions").where("status", "==", "active")
        );
        for (const docSnap of promoSnap.docs) {
          const p = normalizePromotion(docSnap.id, docSnap.data());
          if (!p) continue;
          const allowedByMode =
            p.applicationMode === "auto" ||
            (p.applicationMode === "link_only" &&
              requestedPromoSlug.length > 0 &&
              p.slug.toLowerCase() === requestedPromoSlug);
          if (!allowedByMode) continue;
          if (!isPromotionActiveForBookingDate(p, promoTodayIso)) continue;
          if (!isPromotionUsageAvailable(p)) continue;
          activeAutoPromos.push(p);
        }
      }

      // 2. Load the active physical-room candidates for every type
      // represented in the cart. All candidate reads stay inside the
      // create transaction; assignment below consumes each physical
      // room at most once.
      const candidatesByType = new Map<string, Array<{ id: string; data: any }>>();
      for (const typeValue of [...new Set(resolvedRoomSelections.map((selection) => selection.roomType))]) {
        const candidatesQuery = adminDb.collection("rooms")
          .where("type", "==", typeValue)
          .where("isActive", "==", true);
        const candidatesSnapshot = await transaction.get(candidatesQuery);
        const candidates = candidatesSnapshot.docs
          .map((d) => ({ id: d.id, data: d.data() }))
          .filter((candidate) => candidate.data)
          .sort((a, b) => {
            const an = String(a.data.roomNumber || a.id);
            const bn = String(b.data.roomNumber || b.id);
            return an.localeCompare(bn, undefined, { numeric: true });
          });
        candidatesByType.set(typeValue, candidates);
      }

      let sawLingeringCheckedInConflict = false;
      // Per MRB-06 (2026-08-02, per decision #159): the
      // outer loop iterates `roomCount` times to assign
      // N distinct rooms of the requested `roomType`.
      // The inner loop walks the candidates in
      // `roomNumber` order and picks the first
      // non-conflicting one. After each successful
      // assignment the room id is added to
      // `assignedRoomIds` so the next outer iteration
      // skips it (the same-room-twice guard). If the
      // inner loop runs out of non-conflicting
      // candidates before `roomCount` is satisfied,
      // the entire transaction aborts — no partial
      // write. For N=1 (the default) the outer loop
      // runs once, byte-equivalent to the pre-MRB-06
      // behavior.
      const assignedRooms: Array<{
        id: string;
        data: any;
        selection: typeof resolvedRoomSelections[number];
      }> = [];
      const assignedRoomIds: string[] = [];
      for (const selection of resolvedRoomSelections) {
        const candidates = candidatesByType.get(selection.roomType) || [];
        let foundThisRound: { id: string; data: any } | null = null;
        for (const candidate of candidates) {
          if (assignedRoomIds.includes(candidate.id)) {
            continue;  // same-room-twice guard
          }
          const cData = candidate.data;
          // Per-room blocked window check
          if (cData.status === "blocked") {
            const blockedFrom = toDateOrNull(cData.blockedFrom);
            const blockedTo = toDateOrNull(cData.blockedTo);
            const windowActive = blockedFrom && blockedTo
              ? checkInDate < blockedTo && checkOutDate > blockedFrom
              : true;
            if (windowActive) {
              continue;
            }
          }
          // Overlapping booking check for this candidate
          const overlapQuery = adminDb.collection("bookings")
            .where("roomId", "==", candidate.id)
            .where("status", "in", ROOM_OCCUPYING_STATUSES);
          const overlapSnapshot = await transaction.get(overlapQuery);
          // Per PEX-03 (2026-08-01, per decision #147):
          // for each conflicting doc, decide whether
          // it's an active conflict (overlap with a
          // still-occupying booking) or an expired
          // `pending` hold we can retire in this same
          // transaction. A non-overlapping `pending`
          // hold (wrong dates entirely) is also ignored
          // — it does not block this room, and the
          // daily cron (PEX-06) retires it
          // independently.
          let sawOverlap = false;
          for (const doc of overlapSnapshot.docs) {
            const bookingData = doc.data();
            if (isExpiredPendingHold(bookingData)) {
              const existingCheckIn = toDateOrNull(bookingData.checkIn);
              const existingCheckOut = toDateOrNull(bookingData.checkOut);
              const dateOverlaps = existingCheckIn && existingCheckOut
                ? rangesOverlap(existingCheckIn, existingCheckOut, checkInDate, checkOutDate)
                : false;
              if (dateOverlaps) {
                expiredHoldRetirements.push({
                  ref: doc.ref,
                  previousData: bookingData,
                  bookingRef: String(bookingData.bookingRef || doc.id),
                  guestEmail: String(bookingData.guestEmail || ""),
                  holdExpiresAt: toDateOrNull(bookingData.holdExpiresAt)
                });
              }
              // either way: this doc does not block the new booking
              continue;
            }
            const reason = getOccupancyConflictReason({
              bookingData,
              requestedCheckIn: checkInDate,
              requestedCheckOut: checkOutDate,
              requestedCheckInKey: checkIn,
              todayKey: manilaToday,
              currentMinutes: currentManilaMinutes,
              checkOutTime: hotelConfig.checkOutTime,
              now
            });
            if (reason === "overlap" || reason === "lingering-checked-in") {
              if (reason === "lingering-checked-in") {
                sawLingeringCheckedInConflict = true;
              }
              sawOverlap = true;
              break;
            }
          }
          if (sawOverlap) {
            continue;
          }
          const hasBlockConflict = await hasActiveRoomBlockConflict(transaction, candidate.id, checkInDate, checkOutDate);
          if (hasBlockConflict) {
            continue;
          }
          foundThisRound = candidate;
          break;
        }
        if (!foundThisRound) {
          throw new Error(sawLingeringCheckedInConflict ? ROOM_NOT_READY_PREVIOUS_GUEST_ERROR : "Room no longer available");
        }
        assignedRooms.push({ ...foundThisRound, selection });
        assignedRoomIds.push(foundThisRound.id);
      }

      if (assignedRooms.length === 0) {
        throw new Error(sawLingeringCheckedInConflict ? ROOM_NOT_READY_PREVIOUS_GUEST_ERROR : "Room no longer available");
      }

      // For backward compat with the single-room
      // post-transaction code (response payload + the
      // booking-submitted email), expose the FIRST
      // assigned room as `roomId` + `roomData`. The
      // N>1 path writes N booking docs in a loop
      // (below) — each doc carries its own
      // `roomId` + `roomNumber` + `reservationPosition`.
      // The success response echoes the FIRST
      // assignment (the historical shape); MRB-09 +
      // the admin booking drawer follow-up render
      // the group view from the reservation header
      // (which has `roomCount` + `reservationRoomCount`).
      const roomId = assignedRooms[0].id;
      const roomData = assignedRooms[0].data;
      assignedRoomId = roomId;
      assignedRoomNumber = String(roomData.roomNumber || "");

      // 3. Fetch Breakfast Settings
      const breakfastConfigRef = adminDb.collection("settings").doc("breakfastConfig");
      const breakfastConfigDoc = await transaction.get(breakfastConfigRef);
      const breakfastConfig = breakfastConfigDoc.exists ? breakfastConfigDoc.data()! : { isEnabled: false, ratePerPersonPerNight: 0 };
      const actualBreakfastRate = 0;
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the legacy `actualBreakfastRate × numGuests × numNights`
      // derivation is gone. The new per-meal model reads
      // `breakfastSelections` and stamps `breakfastTotal`
      // directly via `calculateBreakfastMealsTotal`. The
      // legacy `breakfastConfig.ratePerPersonPerNight` /
      // `breakfastConfig.breakfastIncludesChildrenDefault`
      // reads are removed (the BR-02 admin schema no longer
      // carries them). The local constants stay as 0 / `true`
      // placeholders so the few downstream reads that still
      // exist (the reschedule + cancellation liability paths)
      // don't fail with a `not defined` error.
      const breakfastIncludesChildrenDefault = true;
  

      // Per BR-03 (2026-10-12, decision #232): validate the
      // new `breakfastSelections` rich shape (when provided).
      // Returns `null` for legacy callers (no field sent),
      // the validated entries + recomputed total for new
      // callers, or throws a `BreakfastSelectionValidationError`
      // (400 with a human message) for a locked date /
      // missing meal / malformed entry. The validation
      // runs INSIDE the same Firestore transaction as the
      // booking write so the catalog + cutoff state are
      // read once and the result is atomic with the
      // snapshot. Per open item #6 (BR-01 / spec): the
      // mealId must exist in the live catalog; per open
      // item #7: the server is authoritative on the
      // cutoff clock (a back-dated client is still
      // rejected).
      // Per Addendum No. 1 (#6, 2026-12): sum each booked room's complimentary
      // breakfast quota (room-type override or hotel default) so the first N
      // ordered meals per morning are priced at ₱0 authoritatively.
      const regularIncludedBreakfastQuotaPerMorning = assignedRooms.reduce((sum, assigned) => {
        const rtName = String(assigned.selection?.roomType || assigned.data?.type || "");
        const matchedRt = roomTypesArr.find((rt: any) => rt?.value === rtName);
        return sum + resolveIncludedBreakfastQuota(
          matchedRt?.includedBreakfastGuestsPerRoom,
          (breakfastConfig as any).defaultIncludedBreakfastGuestsPerRoom
        );
      }, 0);
      const includedBreakfastQuotaPerMorning = assignedRooms.reduce((sum, assigned) => {
        const rtName = String(assigned.selection?.roomType || assigned.data?.type || "");
        const matchedRt = roomTypesArr.find((rt: any) => rt?.value === rtName);
        const promoForQuota = !isCorporateIntent && activeAutoPromos.length > 0
          ? calculateSeasonalAwareRoomBreakdown({
              checkIn: checkInDate,
              checkOut: checkOutDate,
              roomType: rtName,
              baseRate: Number(matchedRt?.pricePerNight) || 0,
              weekendRate: Number(matchedRt?.weekendRate) || 0,
              seasonalRateOverrides,
              promotions: activeAutoPromos,
              todayIso: promoTodayIso,
              promoSlug: requestedPromoSlug || null
            }).winningPromotion
          : null;
        if (promoForQuota) {
          return sum + resolvePromotionIncludedBreakfastQuota(
            promoForQuota.includedBreakfastGuestsPerRoom,
            matchedRt?.includedBreakfastGuestsPerRoom,
            (breakfastConfig as any).defaultIncludedBreakfastGuestsPerRoom
          );
        }
        return sum + resolveIncludedBreakfastQuota(
          matchedRt?.includedBreakfastGuestsPerRoom,
          (breakfastConfig as any).defaultIncludedBreakfastGuestsPerRoom
        );
      }, 0);
      let validatedBreakfastSelections: ValidatedBreakfastSelections | null =
        validateBreakfastSelections({
          selections: (body as any).breakfastSelections,
          breakfastConfig: breakfastConfig as any,
          now,
          includedQuotaPerMorning: includedBreakfastQuotaPerMorning
        });
      const regularValidatedBreakfastSelections: ValidatedBreakfastSelections | null =
        regularIncludedBreakfastQuotaPerMorning !== includedBreakfastQuotaPerMorning
          ? validateBreakfastSelections({
              selections: (body as any).breakfastSelections,
              breakfastConfig: breakfastConfig as any,
              now,
              includedQuotaPerMorning: regularIncludedBreakfastQuotaPerMorning
            })
          : validatedBreakfastSelections;

      // Per OCT-M4 (2026-10-20, decision #297): rebuild the guest's
      // BR-12 other add-ons from the LIVE catalog.
      //
      // BR-12 shipped the catalog, the staff walk-in grid and the
      // post-booking "Manage Other Add-Ons" page — but the GUEST
      // booking flow had no grid at all (`BookingPage.tsx` contained
      // ZERO occurrences of "otherAddOn"), so a guest could not order
      // an airport transfer at booking time. Combined with OCT-C5
      // (the create path never persisted `otherAddOnSelections` even
      // if it did), other add-ons were only purchasable
      // post-booking.
      //
      // The rebuild is the SAME rule the walk-in path uses (OCT-C5,
      // decision #281): the catalog is the price authority, a
      // client-supplied price is never persisted, and an add-on that
      // is not currently on sale is refused with a 400.
      //
      // The hotel-wide master switch (OCT-M1, decision #295) is read
      // from the `settings/hotelConfig` doc the transaction already
      // loaded above — no extra read.
      const rawOtherAddOns = (body as any).otherAddOnSelections;
      let validatedOtherAddOnSelections: Record<string, OtherAddOnSelectionEntry[]> | null = null;
      let validatedOtherAddOnTotal = 0;
      // Per AO-SKIP-01 (2026-11-18): the validation block below runs
      // ONLY when the payload actually REQUESTS an add-on.
      //
      // The old guard was `rawOtherAddOns && typeof rawOtherAddOns
      // === "object"` — the PRESENCE of the key. The client sends
      // the key on every create, with an empty map when the guest
      // picked nothing, so an empty map walked straight into the
      // master-switch check and raised OTHER_ADDON_NOT_AVAILABLE_ERROR
      // on every booking at a hotel with no add-ons on sale ("One of
      // the selected add-ons is no longer available. Please refresh
      // and try again."). The guest could not finish the flow at all.
      //
      // "No add-ons" is a legitimate booking. It must never be
      // refused — only a REAL selection of something that is no
      // longer on sale is.
      if (requestsOtherAddOns(rawOtherAddOns)) {
        if (!normalizeOtherAddOnsEnabled(hotelConfig.otherAddOnsEnabled)) {
          // The hotel took other add-ons off sale between the guest
          // loading Step 2 and submitting. The guest must not get
          // one — and must not be charged for one.
          throw new Error(OTHER_ADDON_NOT_AVAILABLE_ERROR);
        }
        // The catalog is read INSIDE the transaction (read-before-
        // write), so the price the guest is quoted is the price the
        // booking is written with.
        const addOnsCatalogSnap = await transaction.get(adminDb.collection("addOns"));
        const addOnsCatalog = new Map<string, AddOn>();
        for (const d of addOnsCatalogSnap.docs) {
          const norm = normalizeAddOn({ id: d.id, ...d.data() }, d.id);
          if (norm) addOnsCatalog.set(norm.id, norm);
        }
        // Same read-only pre-seed fallback the public catalog
        // endpoint uses (`addons-config.ts`): an empty collection
        // still offers the airport transfer, so the guest grid
        // (which renders from that endpoint) and this validation
        // must agree.
        if (addOnsCatalog.size === 0) {
          const pre = normalizeAddOn(
            { id: "airport-transfer", ...AIRPORT_TRANSFER_PRESEED },
            "airport-transfer"
          );
          if (pre) addOnsCatalog.set(pre.id, pre);
        }
        const rebuilt: Record<string, OtherAddOnSelectionEntry[]> = {};
        for (const [dateKey, rawItems] of Object.entries(
          rawOtherAddOns as Record<string, unknown>
        )) {
          if (!Array.isArray(rawItems)) continue;
          const rows: OtherAddOnSelectionEntry[] = [];
          for (const rawItem of rawItems) {
            if (!rawItem || typeof rawItem !== "object") continue;
            const entry = rawItem as Record<string, unknown>;
            const addOnId = String(entry.addOnId || "").trim();
            if (!addOnId) continue;
            const live = addOnsCatalog.get(addOnId);
            if (!live) {
              throw new Error(OTHER_ADDON_NOT_AVAILABLE_ERROR);
            }
            if (live.isEnabled === false) {
              throw new Error(OTHER_ADDON_NOT_AVAILABLE_ERROR);
            }
            // The quantity is the number of guests using the add-on
            // that day (BR-12 decision 3) — clamped to the booking's
            // guest count so a hostile payload cannot order 50
            // airport transfers for a 2-guest stay.
            const quantity = Math.max(
              0,
              Math.min(
                guests,
                Math.floor(Number(entry.quantity) || 0)
              )
            );
            if (quantity <= 0) continue;
            rows.push({
              ...(entry as unknown as OtherAddOnSelectionEntry),
              addOnId: live.id,
              nameSnapshot: live.name,
              priceSnapshot: Math.max(0, Number(live.price) || 0),
              quantity,
              unitSnapshot: live.unit,
              cutoffHoursBeforeCheckInSnapshot: Math.max(
                0,
                Math.min(168, Math.floor(Number(live.cutoffHoursBeforeCheckIn) || 24))
              )
            });
          }
          if (rows.length > 0) rebuilt[dateKey] = rows;
        }
        if (Object.keys(rebuilt).length > 0) {
          validatedOtherAddOnSelections = rebuilt;
          createdOtherAddOnSelections = rebuilt;
          validatedOtherAddOnTotal = recomputeOtherAddOnTotal(rebuilt);
        }
      }

      // Per CHD-01 + CHD-04 (2026-08-01, per decision #144):
      // validate the adults/children split against the room
      // type's `maxCapacity` (adults) + `maxChildren` (children).
      // The split is optional — absent fields derive to
      // `numAdults = guests`, `numChildren = 0` (the historical
      // "all guests are adults" shape). When present, the
      // server validates `numAdults + numChildren === guests`
      // and rejects any client-supplied total that disagrees
      // (the spec's "no trusting either value from the client"
      // rule). The typeEntry carries `maxCapacity` (adult cap)
      // and `maxChildren` (per-CHD-02, normalized via
      // `normalizeMaxChildren` on the legacy settings path).
      const validatedRoomStays = assignedRooms.map((assignedRoom, index) => {
        const selection = assignedRoom.selection;
        const selectionType = selection.typeEntry;
        const numAdults = selection.numAdults;
        const numChildren = selection.numChildren;
        const extraBedCount = selection.extraBedCount;
        if (
          !requestedRoomSelections?.length
          && index === 0
          && numAdults + numChildren !== guests
        ) {
          throw new Error(
            `Occupancy split mismatch: numAdults (${numAdults}) + numChildren (${numChildren}) must equal guests (${guests}).`
          );
        }
        if (numAdults < 1) {
          throw new Error(`Room ${index + 1} must include at least one adult.`);
        }
        const maxCapacity = Math.max(0, Number(selectionType.maxCapacity) || 0);
        const maxChildren = Math.max(0, Number(selectionType.maxChildren) || 0);
        const maxExtraBeds = Math.max(0, Number(selectionType.maxExtraBeds) || 0);
        // Per Addendum No. 1 (#2, 2026-12): enforce optional per-room hard
        // total occupancy cap (`adults + children <= maxTotalGuests`)
        // alongside the existing extra-bed overflow math.
        const totalOccupancyCheck = checkRoomTotalOccupancy({
          numAdults,
          numChildren,
          maxTotalGuests: selectionType.maxTotalGuests
        });
        if (totalOccupancyCheck.exceedsTotalCap) {
          throw new Error(
            `${selectionType.label || selection.roomType} allows a maximum of ${totalOccupancyCheck.maxTotalGuests} total guest(s) per room (${totalOccupancyCheck.totalGuests} requested).`
          );
        }
        if (extraBedCount > maxExtraBeds) {
          throw new Error(
            `Extra person count (${extraBedCount}) exceeds ${selectionType.label || selection.roomType}'s allowance (${maxExtraBeds}).`
          );
        }
        const overflow = requiredExtraBedsFor({
          numAdults,
          numChildren,
          maxCapacity,
          maxChildren
        });
        if (overflow.requiredExtraBeds > extraBedCount) {
          throw new Error(requestedRoomSelections?.length
            ? `Room ${index + 1} needs ${overflow.requiredExtraBeds} extra person(s), but only ${extraBedCount} selected.`
            : `Not enough extra persons: ${overflow.overflowAdults} overflow adult(s) + ${overflow.overflowChildren} overflow child(ren) = ${overflow.requiredExtraBeds} extra person(s) needed, but only ${extraBedCount} extra person(s) selected. The room type allows up to ${maxExtraBeds} extra person(s).`
          );
        }
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the legacy `extraBedBreakfast: boolean` per-room
        // toggle is removed. Extra-bed occupants are ordinary
        // meal slots in the new `breakfastSelections` map
        // (per-meal picker picks a meal for guest_n+1 when
        // extra beds are present). The validated stay
        // therefore only carries the new-shape fields.
        return {
          ...assignedRoom,
          numAdults,
          numChildren,
          numGuests: numAdults + numChildren,
          extraBedCount,
          extraBedRate: extraBedCount > 0
            ? Math.max(0, Number(selectionType.extraBedRate) || 0)
            : 0
        };
      });
      const numAdults = validatedRoomStays[0].numAdults;
      const numChildren = validatedRoomStays[0].numChildren;
      const extraBedCount = validatedRoomStays[0].extraBedCount;
      const extraBedRate = validatedRoomStays[0].extraBedRate;
      const totalExtraBeds = validatedRoomStays.reduce(
        (sum, stay) => sum + stay.extraBedCount,
        0
      );

      // EXB-10 remains reservation-atomic: the inventory request is
      // the sum of all room stays, not a per-room check that could
      // pass independently and over-consume the hotel's stock.
      if (totalExtraBeds > 0) {
        const extraBedOverlapQuery = adminDb.collection("bookings")
          .where("status", "in", ROOM_OCCUPYING_STATUSES);
        const extraBedOverlapSnapshot = await transaction.get(extraBedOverlapQuery);
        const extraBedInUse = countExtraBedsInUse(
          extraBedOverlapSnapshot.docs.map((d) => ({ id: d.id, ...d.data() })),
          checkInDate,
          checkOutDate
        );
        const inventoryResult = checkExtraBedInventory(
          Math.max(0, Number(hotelConfig.extraBedInventory) || 0),
          extraBedInUse,
          totalExtraBeds
        );
        if (!inventoryResult.ok) {
          throw new Error(
            `Not enough extra persons: ${extraBedInUse} already booked across overlapping stays + ${totalExtraBeds} requested = ${extraBedInUse + totalExtraBeds}, but the hotel only has ${hotelConfig.extraBedInventory} rollaway bed(s) in inventory.`
          );
        }
      }

      // 4. Handle Corporate Code validation. Per W1.3 / decision #79 /
      // audit S1.5: the server is the only source of truth for
      // `isCorporate` and `companyName`. A client posting
      // `isCorporate: true, corporateCode: "INVALID"` no longer
      // gets the corporate rate — the server independently looks
      // up the code, validates it (active + not expired + under
      // cap), and sets these fields from the corporateCodes doc.
      //
      // Per BI-10 (booking-intercom audit 2026-07-06): the previous
      // implementation silently downgraded to the standard rate if
      // the code failed re-validation inside the transaction. The
      // guest confirmed a negotiated total and got charged the
      // full rate with no error and no explanation. The fix:
      //   (a) Add the `code`-field fallback for codes whose doc ID
      //       differs from their `code` field (mirrors
      //       `handleValidateCorporateCode`).
      //   (b) If the code fails re-validation (expired / cap
      //       reached / deactivated between gate and confirm),
      //       abort the transaction with a distinct
      //       `Corporate code no longer valid` error so the client
      //       can send the guest back to the gate.
      //
      // Per BI-07: on a successful re-validation the handler now
      // increments `usageCount` in the same transaction (the
      // voucher branch already does this for `vouchers.usageCount`).
      // Without this write, capped codes never advance and a
      // capped code is effectively unlimited.
      let activeRoomRate = typeBaseRate;
      let corporateDetails: any = { isCorporate: false, corporateCode: "", companyName: "" };
      let corporateCodeRef: any = null;
      let corporateCodeUsageUpdate: { ref: any; data: any } | null = null;
      let corpCodeDoc: any = null;
      // Per MRB-08 (2026-08-02, per decision #167): the
      // negotiated-rate lookup is now per-stay, not
      // per-primary-type. A mixed-type corporate block (e.g.
      // 2× Standard + 1× Deluxe) used to charge every stay
      // the primary type's negotiated rate, silently
      // overcharging a Deluxe stay or undercharging a Standard
      // stay. We precompute a `Record<roomType, number>` from
      // `corpData.ratePerRoomType` so the per-stay branch
      // below can resolve the correct negotiated rate without
      // re-reading the doc.
      let perStayNegotiatedRate: Record<string, number> | null = null;

      if (corporateCode) {
        // (a) `code`-field fallback: try the doc-ID lookup first
        // (the common case), then fall back to a `where("code")`
        // query for codes whose Firestore doc ID differs from
        // their public `code` field. Doing the fallback inside
        // the same transaction means a code that was valid at
        // the gate and is now deactivated between gate and
        // confirm is caught by the re-validation below.
        const formattedCorpCode = String(corporateCode).trim().toUpperCase();
        corporateCodeRef = adminDb.collection("corporateCodes").doc(formattedCorpCode);
        corpCodeDoc = await transaction.get(corporateCodeRef);
        if (!corpCodeDoc.exists) {
          const corpCodeQuery = adminDb
            .collection("corporateCodes")
            .where("code", "==", formattedCorpCode)
            .limit(1);
          const corpCodeQuerySnap = await transaction.get(corpCodeQuery);
          if (!corpCodeQuerySnap.empty) {
            corpCodeDoc = corpCodeQuerySnap.docs[0];
            corporateCodeRef = corpCodeDoc.ref;
          }
        }
        if (corpCodeDoc.exists) {
          const corpData = corpCodeDoc.data()!;
          // Per MRB-08 (2026-08-02, per decision #167): the
          // cap check inside the create transaction must
          // account for the N rooms the reservation will
          // consume in one go. A 5-room block against a cap
          // of 6 with `usageCount: 4` is fine
          // (`4 + 5 ≤ 6`); a 5-room block against the same
          // cap with `usageCount: 2` is not
          // (`2 + 5 > 6`). The pre-MRB-08 cap check
          // (`usageCount >= usageCap`) would have allowed
          // the over-cap reservation to slip through and
          // silently push the cap past its limit.
          const corpValidation = validateCorporateCode({
            isActive: corpData.isActive !== false,
            expiresAt: toDateOrNull(corpData.expiresAt),
            usageCap: corpData.usageCap ?? null,
            usageCount: corpData.usageCount || 0
          }, { requestedUses: assignedRooms.length });
          if (corpValidation.valid) {
            corporateDetails.isCorporate = true;
            corporateDetails.corporateCode = formattedCorpCode;
            // The doc's companyName is the source of truth — the
            // body's guestDetails.companyName is informational only.
            corporateDetails.companyName = corpData.companyName || "";
            // Per MRB-08: capture the entire negotiated
            // `ratePerRoomType` map. The per-stay branch
            // below resolves the rate for each stay's
            // `roomType` from this map (then falls back to
            // the stay type's flat `corporateRate`, then the
            // standard `pricePerNight`). The pre-MRB-08 code
            // resolved only the primary `roomType`'s rate
            // and re-used it for every stay, which priced a
            // mixed-type block incorrectly.
            if (corpData.ratePerRoomType && typeof corpData.ratePerRoomType === "object") {
              perStayNegotiatedRate = { ...corpData.ratePerRoomType };
              // Back-compat: the primary type's rate
              // is still surfaced as `activeRoomRate` so
              // the single-room legacy read sites (the
              // booking doc's top-level `ratePerNight`
              // when N=1) continue to match the per-stay
              // write.
              if (perStayNegotiatedRate[roomType] !== undefined) {
                activeRoomRate = perStayNegotiatedRate[roomType];
              } else if (typeCorporateRate) {
                activeRoomRate = typeCorporateRate;
              }
            } else if (typeCorporateRate) {
              activeRoomRate = typeCorporateRate;
            }
            // BI-07 / BR-01: increment usageCount inside the same
            // transaction, but defer the write until after every
            // transaction read has completed. The Firestore Admin
            // SDK rejects reads after queued writes.
            // Per MRB-08 (2026-08-02, per decision #167):
            // N rooms = N uses. The pre-MRB-08 code added
            // exactly 1, which turned a `usageCap: 5` code
            // into effectively unlimited when each
            // reservation carried 2+ rooms. The
            // `assignedRooms.length` here is the count of
            // rooms the transaction has successfully claimed
            // — at this point it equals
            // `resolvedRoomSelections.length` (the loop
            // aborts the transaction on the first
            // unavailable room) so the increment can never
            // exceed the requested N.
            corporateCodeUsageUpdate = {
              ref: corporateCodeRef,
              data: {
                usageCount: (corpData.usageCount || 0) + assignedRooms.length,
                updatedAt: new Date()
              }
            };
          } else {
            // (b) Failed re-validation inside the transaction
            // (expired / cap reached / deactivated between gate
            // and confirm). The spec requires a clear error,
            // not a silent downgrade. The catch block below
            // maps this message to a 409 with a user-friendly
            // copy.
            throw new Error(
              `Corporate code no longer valid: ${corpValidation.error} Please re-enter your access code or continue without a code.`
            );
          }
        } else {
          // Code not found in DB at all — the gate should have
          // caught this, but defend in depth.
          throw new Error(
            "Corporate code no longer valid: code not recognized. Please re-enter your access code or continue without a code."
          );
        }
      }
      // Per BI-04 (booking-intercom audit 2026-07-06): the
      // "Continue without code" corporate path. Previously the
      // server ignored it entirely: the booking was priced at the
      // standard rate with `isCorporate: false` / `source: "online"`
      // while the corporate UI quoted `roomTypes[].corporateRate`
      // on every step. The flag is client intent only — the rate
      // comes from the server-side type entry (the flat corporate
      // rate is public pricing per CORPORATE-BOOKING.md), and the
      // guest-entered companyName is stored as unverified metadata.
      // A validated corporateCode above always takes precedence.
      // Per the CORPORATE-BOOKING.md edge case, a missing/zero
      // `corporateRate` falls back to the standard rate (never ₱0)
      // — the booking is still flagged corporate.
      if (!corporateDetails.isCorporate && corporateFlatRate === true) {
        corporateDetails.isCorporate = true;
        corporateDetails.corporateCode = "";
        corporateDetails.companyName = String(guestDetails.companyName || "").trim().slice(0, 160);
        activeRoomRate = typeCorporateRate > 0 ? typeCorporateRate : typeBaseRate;
      }
      // No corporateCode and no flat-rate flag → activeRoomRate
      // stays as typeBaseRate, isCorporate stays false.

      // 5. Calculate Nightly Rate Total. Seasonal overrides apply to
      // standard bookings only; negotiated and flat corporate rates
      // intentionally keep their contract pricing.
      const roomStayPricing = validatedRoomStays.map((stay, index) => {
        const stayType = stay.selection.typeEntry;
        const baseRate = Number(stayType.pricePerNight) || 0;
        const stayCorporateRate = Number(stayType.corporateRate) || 0;
        // Per MRB-08 (2026-08-02, per decision #167): the
        // negotiated rate is now resolved PER STAY, not
        // per primary type. The fallback chain is
        //   1. `perStayNegotiatedRate[stay.roomType]`
        //      (the corporateCodes doc's per-type map
        //      entry for THIS stay's type)
        //   2. the stay type's flat `corporateRate`
        //   3. the stay type's standard `pricePerNight`
        // The pre-MRB-08 code (`index === 0 ?
        // activeRoomRate : (stayCorporateRate > 0 ?
        // stayCorporateRate : baseRate)`) priced every
        // non-primary stay with the flat type's
        // corporateRate, silently overcharging a mixed
        // block whose non-primary types lack a flat rate
        // (fell through to the standard rate) and
        // undercharging one whose non-primary types have
        // a higher flat rate than the negotiated rate.
        const negotiatedForThisStay = perStayNegotiatedRate
          ? perStayNegotiatedRate[stayType.value]
          : undefined;
        const stayActiveRate = corporateDetails.isCorporate
          ? (negotiatedForThisStay !== undefined
              ? negotiatedForThisStay
              : (stayCorporateRate > 0 ? stayCorporateRate : baseRate))
          : baseRate;
        const stayRoomBreakdown = corporateDetails.isCorporate
          ? {
              roomSubtotal: stayActiveRate * numNights,
              regularRoomSubtotal: stayActiveRate * numNights,
              winningPromotion: null as PromotionLike | null,
              roomLines: [{
                source: "corporate" as const,
                label: corporateDetails.corporateCode ? "Corporate negotiated rate" : "Corporate flat rate",
                startDate: checkIn,
                endDate: checkOut,
                nights: numNights,
                nightlyRate: stayActiveRate,
                subtotal: stayActiveRate * numNights
              }]
            }
          : calculateSeasonalAwareRoomBreakdown({
              checkIn: checkInDate,
              checkOut: checkOutDate,
              roomType: stay.selection.roomType,
              baseRate: stayActiveRate,
              weekendRate: Number(stayType.weekendRate) || 0,
              seasonalRateOverrides,
              promotions: activeAutoPromos,
              todayIso: promoTodayIso,
              promoSlug: requestedPromoSlug || null
            });
        const stayRegularRoomBreakdown = stayRoomBreakdown.winningPromotion
          ? calculateSeasonalAwareRoomBreakdown({
              checkIn: checkInDate,
              checkOut: checkOutDate,
              roomType: stay.selection.roomType,
              baseRate: stayActiveRate,
              weekendRate: Number(stayType.weekendRate) || 0,
              seasonalRateOverrides
            })
          : stayRoomBreakdown;
        // Per BR-03 (2026-10-12, decision #232): when the
        // guest submitted the new `breakfastSelections` rich
        // shape (any non-`null` value — empty `{}` is the
        // "explicit opt-out" signal), the per-stay breakfast
        // math flips to the selections-driven path. The
        // per-stay total is 0 for every stay except the
        // first (which absorbs the full selections total) so
        // the per-reservation `breakfastTotal` (the sum of
        // per-stay totals, computed below) lands on the
        // selections total. The single-stay case is
        // byte-equivalent to the historical "first stay
        // gets everything" attribution.
        const breakfastSelectionsActive = validatedBreakfastSelections !== null;
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the legacy `selection.hasBreakfast` read from the
        // request body is removed. New requests carry the
        // rich `breakfastSelections` shape; a `null` value
        // means "no breakfast" (the per-stay total is 0).
        const stayHasBreakfast = breakfastSelectionsActive
          ? Boolean(validatedBreakfastSelections?.hasAny)
          : false;
        // Per BR-08 (decision #238, 2026-10-14 — close-out): the
        // per-stay breakfast total is 0 when the new
        // `breakfastSelections` shape is in use (the per-meal
        // picker has already counted everything; the first
        // stay gets the full selections total via the
        // `breakfastSelectionsActive ? validatedBreakfastSelections.total : 0`
        // branch below). When the legacy flat-rate shape
        // is in use (no `breakfastSelections` provided),
        // the total stays at 0 too — the BR-08 close-out
        // removed the flat-rate `breakfastRate × numGuests
        // × numNights` derivation from the server. Future
        // callers (corporate bookings, walk-ins) must send
        // the rich shape to opt in to breakfast.
        const stayBreakfastTotal = 0;
        const stayPromoExtraBedRate =
          stayRoomBreakdown.winningPromotion?.extraBedRateOverride !== undefined &&
          stayRoomBreakdown.winningPromotion?.extraBedRateOverride !== null
            ? Number(stayRoomBreakdown.winningPromotion.extraBedRateOverride)
            : stay.extraBedRate;
        const stayExtraBedTotal = calculateExtraBedAddOn({
          extraBedCount: stay.extraBedCount,
          extraBedRate: stayPromoExtraBedRate,
          numNights
        });
        const stayRegularExtraBedTotal = calculateExtraBedAddOn({
          extraBedCount: stay.extraBedCount,
          extraBedRate: stay.extraBedRate,
          numNights
        });
        return {
          ...stay,
          activeRoomRate: stayActiveRate,
          roomBreakdown: stayRoomBreakdown,
          regularRoomBreakdown: stayRegularRoomBreakdown,
          winningPromotion: stayRoomBreakdown.winningPromotion,
          roomTotal: stayRoomBreakdown.roomSubtotal,
          regularRoomTotal: stayRegularRoomBreakdown.roomSubtotal,
          finalHasBreakfast: stayHasBreakfast,
          breakfastTotal: stayBreakfastTotal,
          extraBedTotal: stayExtraBedTotal,
          regularExtraBedTotal: stayRegularExtraBedTotal,
          promoExtraBedRate: stayPromoExtraBedRate,
          regularExtraBedRate: stay.extraBedRate,
          subtotal: stayRoomBreakdown.roomSubtotal + stayBreakfastTotal + stayExtraBedTotal
        };
      });
      const roomBreakdown = {
        roomSubtotal: roomStayPricing.reduce((sum, stay) => sum + stay.roomTotal, 0),
        roomLines: roomStayPricing.flatMap((stay, index) =>
          stay.roomBreakdown.roomLines.map((line) => ({
            ...line,
            label: requestedRoomCount > 1
              ? `${stay.selection.typeEntry.label || stay.selection.roomType} ${index + 1} — ${line.label}`
              : line.label
          }))
        )
      };
      const roomTotal = roomBreakdown.roomSubtotal;
      // Per BR-03 (2026-10-12, decision #232): when the
      // new `breakfastSelections` shape is active, the
      // per-reservation `breakfastTotal` is the
      // server-recomputed selections total (the sum of
      // every non-cancelled entry's snapshot price, per
      // the BR-01 `recomputeBreakfastTotal` helper). The
      // per-stay totals above are 0 in that case (the
      // override above absorbs the per-stay legacy
      // math), so the per-reservation `reduce` lands at
      // 0; the `breakfastSelectionsActive` ternary here
      // swaps in the validated total. The single-stay
      // case is byte-equivalent; the multi-stay case
      // attributes the full selections total to the
      // reservation (no per-stay split — see open item
      // #1 in the spec).
      let breakfastTotal = validatedBreakfastSelections !== null
        ? validatedBreakfastSelections.total
        : roomStayPricing.reduce((sum, stay) => sum + stay.breakfastTotal, 0);
      const extraBedTotal = roomStayPricing.reduce((sum, stay) => sum + stay.extraBedTotal, 0);
      const subtotal = roomTotal + breakfastTotal + extraBedTotal;
      const finalHasBreakfast = validatedBreakfastSelections !== null
        ? validatedBreakfastSelections.hasAny
        : roomStayPricing[0].finalHasBreakfast;

      // 7a. Government Discount Validation
      // Per X-01 (E2E audit 2026-07-17): anonymous guest uploads must
      // never mint `getDownloadURL` — that would re-open public reads
      // on the private `bookings/{bookingId}/discount-id/` bucket.
      // The client sends only the randomized object path; the
      // URL is derived server-side from the path for staff
      // (`/api/storage/signed-url`, staff-only). The path itself
      // is sufficient evidence the ID was uploaded: it's already
      // matched against the strict `isExpectedBookingUploadPath`
      // regex above (prefix + 120-bit `bookingId` + randomized
      // filename), and `createBookingSchema` rejects non-bucket
      // URLs.
      let discountPct = 0;
      if (discountType === "senior" || discountType === "pwd") {
        discountPct = 20;
        if (!discountIdPhotoPath) {
          throw new Error("Government-mandated discount requires verification ID photo.");
        }
      }

      // 7b. Voucher Validation
      // Per W2.12 / decision #100: corporate bookings never accept
      // promo vouchers. Silently zero out the discount + clear the
      // code so the booking doc reflects `voucherDiscount: 0` even
      // if a guest types a code into the corporate booking form.
      let voucherDiscount = 0;
      let appliedVoucherCode = "";
      let appliedVoucherMeta: { discountType: "percent" | "flat"; discountValue: number } | null = null;
      let voucherUsageUpdate: { ref: any; data: any } | null = null;
      if (voucherCode && !corporateDetails.isCorporate) {
        // Per VOU-01 (2026-08-14, per the canonical spec at
        // `plan/features/VOUCHERS.md:91-93`): the increment
        // is per-child, not per-reservation. The single
        // top-level `voucherCode` field applies to ALL
        // rooms in the booking body (no per-line voucher
        // field exists on `publicRoomSelectionSchema`),
        // so the increment equals the room count.
        // Pre-VOU-01 incremented by `+ 1` regardless of
        // room count — a 3-room reservation consumed 1
        // cap use instead of 3.
        const childrenWithVoucherCount = resolvedRoomSelections.length;
        const formattedCode = voucherCode.trim().toUpperCase();
        // Per BI-10 (booking-intercom audit 2026-07-06): the
        // create-time voucher lookup was `vouchers.doc(code)` only,
        // while `handleValidateVoucher` also falls back to a
        // `where("code", "==", code)` query for docs whose ID
        // differs from their `code` field. A voucher that validated
        // at the gate could therefore silently lose its discount
        // at creation. Apply the same `code`-field fallback here
        // so the create-time lookup matches the validate-time
        // lookup (read inside the transaction so a recently
        // deactivated voucher is caught by the re-validation
        // below).
        let voucherRef = adminDb.collection("vouchers").doc(formattedCode);
        let voucherDoc = await transaction.get(voucherRef);
        if (!voucherDoc.exists) {
          const voucherQuery = adminDb
            .collection("vouchers")
            .where("code", "==", formattedCode)
            .limit(1);
          const voucherQuerySnap = await transaction.get(voucherQuery);
          if (!voucherQuerySnap.empty) {
            voucherDoc = voucherQuerySnap.docs[0];
            voucherRef = voucherDoc.ref;
          }
        }
        if (voucherDoc.exists) {
          const vData = voucherDoc.data()!;
          const now = new Date();
          // Per BF-500: `expiresAt` is not guaranteed to be a Firestore
          // Timestamp — legacy/imported voucher docs can store it as an ISO
          // string or a plain `{_seconds}` shape, so calling `.toDate()`
          // directly threw "vData.expiresAt.toDate is not a function" and
          // 500'd booking creation. Normalize through the same helper the
          // other voucher-validation sites already use.
          const voucherExpiresAt = toDateOrNull(vData.expiresAt);
          // Per BF-18 (booking-flow audit 2026-06-26): the
          // assigned room's `type` should match the room type
          // the guest selected (the body's `roomType`). If they
          // diverge (legacy data drift), skip the voucher — it's
          // safer to under-apply than to apply against a room
          // type the guest never saw.
          const assignedTypesMatchChosen = assignedRooms.every(
            (assignedRoom) => assignedRoom.data.type === assignedRoom.selection.roomType
          );
          const applicableTypes = Array.isArray(vData.applicableRoomTypes)
            ? vData.applicableRoomTypes
            : [];
          const allSelectedTypesApplicable = applicableTypes.length === 0
            || resolvedRoomSelections.every((selection) => applicableTypes.includes(selection.roomType));
          const isValid =
            vData.isActive !== false &&
            (!voucherExpiresAt || voucherExpiresAt >= now) &&
            (vData.usageCap == null || (vData.usageCount || 0) + childrenWithVoucherCount <= vData.usageCap) &&
            // Per BF-19 (booking-flow audit 2026-06-26): the
            // empty-or-undefined case is covered by the optional
            // chaining below; drop the redundant `!vData.applicableRoomTypes`
            // short-circuit. The `length === 0` covers both the
            // "empty array" and "falsy" cases via `?.length ?? 0`.
            allSelectedTypesApplicable &&
            assignedTypesMatchChosen;

          if (isValid) {
            appliedVoucherCode = formattedCode;
            appliedVoucherMeta = {
              discountType: vData.discountType === "percent" ? "percent" : "flat",
              discountValue: Number(vData.discountValue) || 0
            };
            // Per DSC (2026-07-31): the percentage step and the clamped
            // `subtotal − senior` subtraction now route through the shared
            // `calculatePercentDiscount` + `calculateVoucherBase` helpers.
            // Byte-equivalent output: same `Math.round` wrap, same
            // `Math.max(..., 0)` clamp.
            const seniorPwdDiscountForVoucher = Math.round(calculatePercentDiscount(subtotal, discountPct));
            const voucherBase = calculateVoucherBase(subtotal, seniorPwdDiscountForVoucher);
            voucherDiscount = Math.round(calculateVoucherDiscount(appliedVoucherMeta, voucherBase));

            // BR-01: defer the usage write until after the read
            // phase so valid voucher bookings do not trip
            // Firestore's read-after-write transaction guard.
            voucherUsageUpdate = {
              ref: voucherRef,
              data: {
                usageCount: (vData.usageCount || 0) + childrenWithVoucherCount,
                updatedAt: new Date()
              }
            };
          } else {
            throw new Error("Voucher no longer valid");
          }
        } else {
          throw new Error("Voucher no longer valid");
        }
      }

      // 8b. Spark Rewards member discount (3rd stacking step per
      // DECISIONS-FEATURES.md #13b). Read settings/rewardsConfig inside
      // the transaction. Applied to the post-voucher subtotal.
      // Per BF-20 (booking-flow audit 2026-06-26): the local
      // var was named `memberDiscountPct` which collides with
      // the doc field of the same name. Rename to
      // `appliedMemberDiscountPct` so the doc-write is clearly
      // distinct from the in-scope variable.
      let appliedMemberDiscountPct = 0;
      if (detectedMemberId) {
        // Per Phase 4 of the Spark Rewards tier system
        // (2026-10-12): the tier discount takes precedence over
        // the global `memberDiscountPct` for tier-aware members.
        // The tier comes from the member's `currentLevel` cache
        // (refreshed at checkout + register by the handler in
        // Phase 3 PR). The global fallback is the existing legacy
        // path — tier-less members still get the configured
        // `memberDiscountPct`. Both reads happen in this single
        // `get()` block (FOL-03 requires all `get()` calls to
        // complete before any `update()`).
        //
        // Decision (2026-10-12): a tier with `discountPct: 0` does
        // NOT fall back to the global — the admin set 0
        // deliberately. The "tier takes precedence" rule is
        // honored even when the tier's discount is 0 (which means
        // "no member discount for this tier", e.g. a future
        // "Points-only" tier).
        const memberRef = adminDb.doc(`members/${detectedMemberId}`);
        const memberDocInTx = await transaction.get(memberRef);
        const memberTier = memberDocInTx.exists
          ? memberDocInTx.data()?.currentLevel
          : null;
        const tierPct = memberTier && Number.isFinite(Number(memberTier.discountPct))
          ? Math.max(0, Math.floor(Number(memberTier.discountPct)))
          : null;

        const rewardsRef = adminDb.doc("settings/rewardsConfig");
        const rewardsDoc = await transaction.get(rewardsRef);
        if (rewardsDoc.exists) {
          const rc = rewardsDoc.data()!;
          if (tierPct !== null) {
            // Tier-aware member: tier discount wins (even when
            // tier says 0 — admin's deliberate choice).
            appliedMemberDiscountPct = tierPct;
          } else if (rc.memberDiscountEnabled !== false) {
            // Tier-less member: fall back to the global.
            const pct = Number(rc.memberDiscountPct) || 0;
            if (pct > 0) appliedMemberDiscountPct = pct;
          }
        }
      }

      // Stacking order (per DECISIONS-FEATURES.md #13b):
      //   1. Senior/PWD on subtotal
      //   2. Voucher (flat or percent) on post–Senior/PWD subtotal
      //   3. Member discount (percent) on post-voucher subtotal
      // Per DSC-01..05 (2026-08-01, per CVQ-06): the whole chain
      // now routes through the shared `calculateDiscountChain` helper
      // with the snapshotted per-class scope. The chain respects
      // the scope's per-class breakdown (room · breakfast · extra
      // bed) so the senior percentage, voucher cap, and member
      // percentage each see only the components their scope allows.
      // For the broad default scope (all-true) the chain is
      // byte-equivalent to the previous inline math. `round: true`
      // preserves the server's per-step `Math.round(...)` wrap.
      const reservationPromo = roomStayPricing.find((s) => s.winningPromotion)?.winningPromotion ?? null;
      const regularRoomSubtotal = roomStayPricing.reduce((sum, stay) => sum + stay.regularRoomTotal, 0);
      const regularExtraBedTotal = roomStayPricing.reduce((sum, stay) => sum + stay.regularExtraBedTotal, 0);
      const regularBreakfastTotal = regularValidatedBreakfastSelections !== null
        ? regularValidatedBreakfastSelections.total
        : breakfastTotal;
      let effectiveDiscountPct = discountPct;
      let effectiveDiscountType = discountType;
      let effectiveVoucherDiscount = voucherDiscount;
      let effectiveAppliedVoucherCode = appliedVoucherCode;
      let effectiveMemberDiscountPct = appliedMemberDiscountPct;
      let effectiveRoomTotal = roomTotal;
      let effectiveExtraBedTotal = extraBedTotal;
      let effectiveRoomLines = roomBreakdown.roomLines;
      let effectiveSubtotal = subtotal;
      let seniorBestOfTwoWinner: "promo" | "senior" | null = null;
      let appliedPromotionSnapshot: AppliedPromotionSnapshot | null = null;

      if (reservationPromo) {
        const promoSubtotalForVoucher = roomTotal + breakfastTotal + extraBedTotal;
        const regularSubtotalForVoucher = regularRoomSubtotal + regularBreakfastTotal + regularExtraBedTotal;
        const promoVoucherAmount = appliedVoucherMeta
          ? Math.round(calculateVoucherDiscount(appliedVoucherMeta, promoSubtotalForVoucher))
          : voucherDiscount;
        const regularVoucherBase = calculateVoucherBase(
          regularSubtotalForVoucher,
          Math.round(calculatePercentDiscount(regularSubtotalForVoucher, discountPct))
        );
        const regularVoucherAmount = appliedVoucherMeta
          ? Math.round(calculateVoucherDiscount(appliedVoucherMeta, regularVoucherBase))
          : voucherDiscount;

        if (discountPct > 0) {
          const bestOfTwo = evaluateSeniorVsPromoBestOfTwo({
            promoRoomSubtotal: roomTotal,
            regularRoomSubtotal,
            promoExtraBedTotal: extraBedTotal,
            regularExtraBedTotal,
            breakfastTotal,
            promoBreakfastTotal: breakfastTotal,
            regularBreakfastTotal,
            seniorPct: discountPct,
            voucherAmount: voucherDiscount,
            promoVoucherAmount,
            regularVoucherAmount,
            memberPct: appliedMemberDiscountPct,
            allowVoucherStacking: reservationPromo.allowVoucherStacking,
            allowMemberDiscountStacking: reservationPromo.allowMemberDiscountStacking,
            scope: snapshottedDiscountScope
          });
          seniorBestOfTwoWinner = bestOfTwo.winner;
          if (bestOfTwo.winner === "senior") {
            validatedBreakfastSelections = regularValidatedBreakfastSelections;
            breakfastTotal = regularBreakfastTotal;
            effectiveRoomTotal = regularRoomSubtotal;
            effectiveExtraBedTotal = regularExtraBedTotal;
            effectiveSubtotal = effectiveRoomTotal + breakfastTotal + effectiveExtraBedTotal;
            effectiveVoucherDiscount = regularVoucherAmount;
            effectiveRoomLines = roomStayPricing.flatMap((stay, index) =>
              stay.regularRoomBreakdown.roomLines.map((line) => ({
                ...line,
                label: requestedRoomCount > 1
                  ? `${stay.selection.typeEntry.label || stay.selection.roomType} ${index + 1} — ${line.label}`
                  : line.label
              }))
            );
          } else {
            effectiveDiscountPct = 0;
            effectiveDiscountType = "";
            if (!reservationPromo.allowVoucherStacking) {
              effectiveVoucherDiscount = 0;
              effectiveAppliedVoucherCode = "";
              voucherUsageUpdate = null;
            } else {
              effectiveVoucherDiscount = promoVoucherAmount;
            }
            if (!reservationPromo.allowMemberDiscountStacking) {
              effectiveMemberDiscountPct = 0;
            }
          }
        } else {
          if (!reservationPromo.allowVoucherStacking) {
            effectiveVoucherDiscount = 0;
            effectiveAppliedVoucherCode = "";
            voucherUsageUpdate = null;
          } else {
            effectiveVoucherDiscount = promoVoucherAmount;
          }
          if (!reservationPromo.allowMemberDiscountStacking) {
            effectiveMemberDiscountPct = 0;
          }
        }

        if (seniorBestOfTwoWinner !== "senior") {
          appliedPromotionSnapshot = buildAppliedPromotionSnapshot({
            promo: reservationPromo,
            regularRoomSubtotal,
            promoRoomSubtotal: roomTotal,
            seniorBestOfTwoWinner
          });
        }
      }

      const {
        total: totalPrice,
        seniorDeduction: createSeniorDeduction,
        memberDeduction: createMemberDeduction
      } = calculateDiscountChain({
        roomTotal: effectiveRoomTotal,
        breakfastTotal,
        extraBedTotal: effectiveExtraBedTotal,
        seniorPct: effectiveDiscountPct,
        voucherAmount: effectiveVoucherDiscount,
        memberPct: effectiveMemberDiscountPct,
        scope: snapshottedDiscountScope,
        round: true
      });
      if (!Number.isFinite(totalPrice)) {
        throw new Error("Invalid booking total.");
      }

      const originalTotalPrice = effectiveSubtotal;
      const breakfastRateBreakdownLines = validatedBreakfastSelections !== null
        ? buildBreakfastRateBreakdownLines(validatedBreakfastSelections.entries)
        : undefined;
      const rateBreakdown = buildRateBreakdown({
        roomLines: effectiveRoomLines,
        roomSubtotal: effectiveRoomTotal,
        breakfastTotal,
        breakfastLines: breakfastRateBreakdownLines,
        extraBedTotal: effectiveExtraBedTotal,
        extraBedCount: extraBedCount,
        extraBedRate:
          reservationPromo?.extraBedRateOverride !== undefined &&
          reservationPromo?.extraBedRateOverride !== null &&
          seniorBestOfTwoWinner !== "senior"
            ? Number(reservationPromo.extraBedRateOverride)
            : extraBedRate,
        discountType: effectiveDiscountType,
        discountPct: effectiveDiscountPct,
        seniorDiscountAmount: createSeniorDeduction,
        voucherDiscount: effectiveVoucherDiscount,
        memberDiscountPct: effectiveMemberDiscountPct,
        memberDiscountAmount: createMemberDeduction,
        finalTotal: totalPrice
      });
      const roomStayWeights = roomStayPricing.map((stay) =>
        seniorBestOfTwoWinner === "senior"
          ? stay.regularRoomTotal + stay.regularExtraBedTotal
          : stay.subtotal
      );
      const allocatedChildTotals = allocateRoundedAmount(totalPrice, roomStayWeights);
      const allocatedBreakfastTotals = allocateRoundedAmount(breakfastTotal, roomStayWeights);
      const allocatedVoucherDiscounts = allocateRoundedAmount(effectiveVoucherDiscount, roomStayWeights);
      const allocatedDeductions = rateBreakdown.deductions.map((deduction) => ({
        label: deduction.label,
        amounts: allocateRoundedAmount(deduction.amount, roomStayWeights)
      }));
      const childPricing = roomStayPricing.map((stay, index) => {
        const useRegular = seniorBestOfTwoWinner === "senior";
        const childRoomTotal = useRegular ? stay.regularRoomTotal : stay.roomTotal;
        const childRoomLines = useRegular ? stay.regularRoomBreakdown.roomLines : stay.roomBreakdown.roomLines;
        const childExtraBedTotal = useRegular ? stay.regularExtraBedTotal : stay.extraBedTotal;
        const childExtraBedRate = useRegular ? stay.regularExtraBedRate : stay.promoExtraBedRate;
        return {
          ...stay,
          roomTotal: childRoomTotal,
          extraBedTotal: childExtraBedTotal,
          extraBedRate: childExtraBedRate,
          subtotal: childRoomTotal + stay.breakfastTotal + childExtraBedTotal,
          totalPrice: allocatedChildTotals[index],
          voucherDiscount: allocatedVoucherDiscounts[index],
          rateBreakdown: {
            roomSubtotal: childRoomTotal,
            roomLines: childRoomLines,
            addOns: [
              ...(breakfastRateBreakdownLines && breakfastRateBreakdownLines.length > 0
                ? (index === 0 ? breakfastRateBreakdownLines : [])
                : (stay.breakfastTotal > 0
                  ? [{ label: "Breakfast add-on", amount: stay.breakfastTotal }]
                  : [])),
              ...(childExtraBedTotal > 0
                ? [{
                    label: stay.extraBedCount > 1
                      ? `Extra person add-on (${stay.extraBedCount} persons × ${numNights} ${numNights === 1 ? "night" : "nights"})`
                      : "Extra person add-on",
                    amount: childExtraBedTotal
                  }]
                : [])
            ],
            deductions: allocatedDeductions.flatMap((deduction) =>
              deduction.amounts[index] > 0
                ? [{ label: deduction.label, amount: deduction.amounts[index] }]
                : []
            ),
            finalTotal: allocatedChildTotals[index]
          } as BookingRateBreakdown
        };
      });
      // Per RPT-02 (QA pass 2026-10-21): capture the per-room
      // pricing for the post-transaction email view (it renders each
      // room's rate breakdown + nightly rate).
      finalChildPricing = childPricing as any[];

      // 9. Generate Reference Number
      const { todayStr, todayCompact } = getManilaDateInfo();
      const counterRef = adminDb.collection("counters").doc(`bookings-${todayStr}`);
      const counterDoc = await transaction.get(counterRef);
      let sequence = 1;
      if (counterDoc.exists) {
        sequence = (counterDoc.data()?.count || 0) + 1;
      }

      // Per H3 (hardening batch 2026-06-26): sequence
      // width is now 5 digits. Mirrors the shared
      // `generateBookingRef` helper; the inline form is
      // kept here so the counter transaction + the ref
      // share the same scope.
      // Per MRB-06 Phase 2 follow-up (2026-08-02, per decision #159):
      // every room stay is its own booking with its own guest-facing
      // reference, so the reservation consumes N consecutive sequence
      // numbers. Sharing one ref across the N rooms made the ref
      // ambiguous — `plan/features/BOOKING-LOOKUP.md`'s "ref + email"
      // contract assumes a ref identifies exactly one room stay, so a
      // lookup against a shared ref could not say which room it meant.
      // For N=1 this is the single ref the pre-MRB-06 code minted.
      // Mirrors `handleCreateWalkin`'s `walkinBookingRefs`.
      const childBookingRefs = assignedRooms.map(
        (_, roomIdx) => `${config.bookingRefPrefix || "SI"}-${todayCompact}-${String(sequence + roomIdx).padStart(5, "0")}`
      );
      const bookingRef = childBookingRefs[0];
      // Per RPT-02 (QA pass 2026-10-21): capture ALL N refs for the
      // post-transaction email view (the email lists every room when
      // N>1). `finalBookingRef` above holds only the first.
      finalBookingRefs = childBookingRefs;

      // Save output for outer scope
      finalBookingRef = bookingRef;
      finalTotalPrice = totalPrice;
      finalRateBreakdown = rateBreakdown;
      // Per MRB-03 (2026-08-02, per decision #159): the
      // public reservation ref (`R-YYYYMMDD-NNNNN`) uses
      // the SAME counter as the booking refs, taking the
      // FIRST of the N sequence numbers this reservation
      // consumed. Sharing the counter with the booking refs
      // means a reservation and its rooms have adjacent seq
      // numbers (a small "they belong together" affordance
      // for staff skimming the admin list) AND avoids a
      // second counter doc that would need the same
      // atomic-increment machinery. The 5-digit pad matches
      // the booking-ref widening from the H3 hardening
      // batch — same per-day namespace, same brute-force
      // ceiling. Captured at function scope so the
      // post-transaction success response can echo it
      // back. Same `finalReservationRef` pattern as the
      // walk-in path (line 3155) — both surfaces share the
      // counter, both mint in the same transaction, both
      // capture the value for the response.
      finalReservationRef = `R-${todayCompact}-${String(sequence).padStart(5, "0")}`;

      // ── The points-redemption READ phase (per FOL-03) ──────────
      //
      // The member self-service points redemption (PR #9, 2026-10-13)
      // needs two documents: the `settings/rewardsConfig` config and
      // the member's own doc.
      //
      // The pre-FOL-03 code read them HERE — in the redemption
      // block, AFTER the counter write had already been queued.
      // Firestore's `runTransaction` REJECTS a read after a write
      // ("Firestore transactions require all reads to be executed
      // before all writes"), so every booking creation carrying
      // `pointsToRedeem > 0` died with a 500 and the feature was
      // unreachable in production.
      //
      // These reads are hoisted to the READ phase, above every
      // write in this transaction. The validation and the writes
      // stay where they were, so the guest-facing error messages
      // are unchanged — only the TIMING of the two reads moved.
      //
      // The reads are skipped entirely when `pointsToRedeem` is 0,
      // so an ordinary booking pays nothing for this.
      let selfRcData: any = null;
      let selfMemberDoc: any = null;
      let selfMemberRef: any = null;
      if (pointsToRedeem > 0 && detectedMemberId) {
        const selfRcRef = adminDb.collection("settings").doc("rewardsConfig");
        const selfRcSnap = await transaction.get(selfRcRef);
        selfRcData = selfRcSnap.exists ? selfRcSnap.data() : null;
        selfMemberRef = adminDb.collection("members").doc(detectedMemberId);
        selfMemberDoc = await transaction.get(selfMemberRef);
      }

      if (corporateCodeUsageUpdate) {
        transaction.update(corporateCodeUsageUpdate.ref, corporateCodeUsageUpdate.data);
      }
      if (voucherUsageUpdate) {
        transaction.update(voucherUsageUpdate.ref, voucherUsageUpdate.data);
      }
      // Per PRM-11 (Promotions Phase 2): transactionally increment `usageCount`
      // on every applied promotion (safe against concurrency because `promoSnap`
      // was read inside this same transaction).
      if (appliedPromotionSnapshot?.promotionId) {
        const appliedPromoIds = new Set<string>([appliedPromotionSnapshot.promotionId]);
        for (const stay of roomStayPricing) {
          const matchedList = (stay.roomBreakdown as any)?.matchedPromotions as PromotionLike[] | undefined;
          if (Array.isArray(matchedList)) {
            for (const m of matchedList) {
              if (m?.id) appliedPromoIds.add(m.id);
            }
          } else if (stay.winningPromotion?.id) {
            appliedPromoIds.add(stay.winningPromotion.id);
          }
        }
        for (const promoIdToInc of appliedPromoIds) {
          const appliedPromoDoc = activeAutoPromos.find((p) => p.id === promoIdToInc);
          if (appliedPromoDoc) {
            const nextUsageCount = Math.max(0, Math.floor(Number(appliedPromoDoc.usageCount || 0))) + 1;
            transaction.update(
              adminDb.collection("promotions").doc(appliedPromoDoc.id),
              { usageCount: nextUsageCount, updatedAt: now }
            );
          }
        }
      }
      // Per MRB-06 Phase 2 follow-up (2026-08-02, per decision #159):
      // the counter advances past every sequence number this
      // reservation consumed, so the next booking of the day cannot
      // reuse a ref already issued to one of these rooms. For N=1 this
      // is the pre-MRB-06 single increment.
      if (counterDoc.exists) {
        transaction.update(counterRef, { count: sequence + assignedRooms.length - 1 });
      } else {
        transaction.set(counterRef, { count: assignedRooms.length });
      }

      // Per PR #9 fix (2026-10-13): member self-service points
      // redemption applied at booking creation. Universal across
      // N=1 and MRB-06 multi-room bookings — the subtraction
      // applies to the reservation total; per-room subtotals
      // stay per-room (the discount surfaces on the reservation
      // header + the FIRST room's `pointsRedeemed*` fields).
      // The redemption happens atomically inside the create
      // transaction — booking is written with the already-
      // discounted totalPrice, so the member pays the lower
      // amount. No refunds, no credit tracking, no post-payment
      // reconciliation.
      //
      // Why here (before the newReservation + newBooking
      // builds): the reservation header's `totalPrice` reads
      // from `finalTotalPrice` (overridden below), and the
      // per-room writes inherit the redemption metadata via the
      // `newBooking` spread. Running the redemption here means
      // `finalTotalPrice` is discounted before ANY booking doc
      // is constructed — atomic with the existing writes.
      let selfRedeemedPoints = 0;
      let selfRedeemedValue = 0;
      let selfRedeemedBy: string | null = null;
      let selfRedeemedAt: Date | null = null;
      if (pointsToRedeem > 0) {
        if (!detectedMemberId) {
          throw new BookingValidationError("Sign in is required to redeem points at booking creation. Please sign in or remove the points amount.", 401);
        }
        if (selfRcData?.allowMemberPointsRedemption !== true) {
          throw new BookingValidationError("Self-service points redemption is not enabled. Please contact the front desk.", 409);
        }
        if (!selfMemberDoc?.exists) {
          throw new BookingValidationError("Member not found.", 404);
        }
        const selfMemberData = selfMemberDoc.data()!;
        if (selfMemberData.isActive === false || selfMemberData.isMember === false) {
          throw new BookingValidationError("Member account is not active.", 409);
        }
        const pointsRedemptionRate = Number(selfRcData?.pointsRedemptionRate || 0);
        if (pointsRedemptionRate <= 0) {
          throw new Error("Points redemption is not configured.");
        }
        const minPointsToRedeem = Number(selfRcData?.minPointsToRedeem || 0);
        const billPct = Number(selfRcData?.pointsCanPayUpToBillPct ?? 100);
        if (minPointsToRedeem > 0 && pointsToRedeem < minPointsToRedeem) {
          throw new BookingValidationError(`Points redemption requires at least ${minPointsToRedeem} points.`);
        }
        if (Number.isFinite(billPct) && billPct < 100) {
          const reservationTotal = finalTotalPrice;
          const maxRedeemableCurrency = Math.floor((reservationTotal * Math.max(0, billPct)) / 100);
          const maxRedeemablePoints = Math.floor((maxRedeemableCurrency * 100) / pointsRedemptionRate);
          if (pointsToRedeem > maxRedeemablePoints) {
            throw new BookingValidationError(
              `Points redemption exceeds the ${billPct}% bill cap (max ${maxRedeemablePoints} points for this booking).`
            );
          }
        }
        const validation = validatePointsRedemption(
          pointsToRedeem,
          Number(selfMemberData.rewardsPoints || 0),
          pointsRedemptionRate
        );
        if (!validation.valid) {
          throw new BookingValidationError(validation.error);
        }
        const redemptionValue = Math.round(validation.value);
        if (redemptionValue <= 0 || redemptionValue > finalTotalPrice) {
          throw new BookingValidationError("Points redemption value exceeds the booking total.");
        }
        // Discount the reservation total. The newReservation
        // header below reads `finalTotalPrice` (already
        // overridden), and each per-room booking write carries
        // the same discounted total via the `newBooking` spread.
        finalTotalPrice = Math.max(finalTotalPrice - redemptionValue, 0);
        if (rateBreakdown) {
          rateBreakdown.finalTotal = finalTotalPrice;
          (rateBreakdown as any).pointsRedeemedValue = redemptionValue;
        }
        selfRedeemedPoints = pointsToRedeem;
        selfRedeemedValue = redemptionValue;
        selfRedeemedBy = `self:${detectedMemberId}`;
        selfRedeemedAt = now;
        // Update member's `rewardsPoints` + write negative
        // `pointsHistory` row. Both atomic with the booking
        // write — a transaction retry replays both safely.
        transaction.update(selfMemberRef, {
          rewardsPoints: Number(selfMemberData.rewardsPoints || 0) - pointsToRedeem,
          updatedAt: now
        });
        const historyRef = adminDb.collection(`members/${detectedMemberId}/pointsHistory`).doc();
        transaction.set(historyRef, {
          type: "redeem",
          points: -pointsToRedeem,
          description: `Redeemed at booking creation ${bookingId}`,
          reason: "Points redeemed by member at checkout",
          bookingId,
          by: selfRedeemedBy,
          at: now,
          createdAt: now
        });
      }

      // 10. Prepare Document Fields
      const guestName = `${guestDetails.firstName.trim()} ${guestDetails.lastName.trim()}`;

      const newBooking = {
        bookingRef,
        roomId,
        roomNumber: roomData.roomNumber,
        roomType,
        guestName,
        guestEmail: guestDetails.email.trim().toLowerCase(),
        guestPhone: guestDetails.phone.trim(),
        numGuests: guests,
        // Per CHD-01 (2026-08-01, per decision #144):
        // adults/children split. Server-validated
        // `numAdults + numChildren === guests` (CHD-04). The
        // booking stores both fields so the rate breakdown,
        // the booking drawer, the receipt PDF, and the
        // confirmation email can render the split (CHD-07
        // follow-up). `numGuests` is the persisted total
        // and remains the source of truth for every existing
        // read site — adding the split is additive.
        numAdults,
        numChildren,
        checkIn: Timestamp.fromDate(checkInDate),
        checkOut: Timestamp.fromDate(checkOutDate),
        numNights,
        ratePerNight: activeRoomRate,
        // Per H2 (hardening batch 2026-06-26): random
        // 32-char hex token used by the email magic link
        // to authenticate the lookup / cancel endpoints
        // without leaking the raw `guestEmail` in URLs.
        lookupToken: generateLookupToken(),
        totalPrice,
        // Per BR-03 (2026-10-12, decision #232): the
        // denormalized `breakfastTotal` field. The
        // existing `computeServerFolioTotals` reads
        // `totalPrice` (which already includes the new
        // breakfast total via the discount chain), so
        // this field is the future-proof snapshot for
        // the BR-04 Manage Breakfast page +
        // downstream readers (kitchen list per BR-05,
        // reports per BR-08). Always written so a
        // legacy reader can detect the absence of
        // breakfast (`0`) without a special-case.
        breakfastTotal: breakfastTotal,
        rateBreakdown,
        originalTotalPrice,
        discountType: effectiveDiscountType || "",
        discountPct: effectiveDiscountPct,
        discountIdPhotoUrl: discountIdPhotoUrl || null,
        discountIdPhotoPath: discountIdPhotoPath || null,
        discountVerified: false,
        discountVerifiedBy: null,
        discountRejected: false,
        discountRejectedBy: null,
        discountRejectionReason: "",
        voucherCode: effectiveAppliedVoucherCode,
        voucherDiscount: effectiveVoucherDiscount,
        ...(appliedPromotionSnapshot
          ? {
              appliedPromotion: appliedPromotionSnapshot,
              regularRoomSubtotal
            }
          : {}),
        isCorporate: corporateDetails.isCorporate,
        corporateCode: corporateDetails.corporateCode,
        companyName: corporateDetails.companyName,
        // Per feat/special-requests-redirect (2026-08-21):
        // the online /book create no longer writes
        // `specialRequests` on the booking doc. The public
        // form's textarea is gone; the redirect copy is the
        // new surface. In-flight bookings that already carry
        // a value still surface it via the admin intercom
        // amber banner (the gate is
        // `&& bookingSummary.specialRequests`). The walk-in
        // API path keeps its `requests` mapping (see below
        // in the WalkinBookingSchema branch) so the admin
        // walk-in modal's `requests` input still writes
        // through unchanged.
        //
        // Per the intercom-verify-guest permanent fix
        // (2026-08-21): persist the structured `guestDetails`
        // sub-object so the intercom verifier can match against
        // the real `lastName`. The top-level `guestName`
        // (concatenated `${first} ${last}`) remains for every
        // existing reader — drawer, table, PDF, email — and is
        // no longer the source of truth for verification.
        guestDetails: {
          firstName: guestDetails.firstName.trim(),
          lastName: guestDetails.lastName.trim(),
          email: guestDetails.email.trim().toLowerCase(),
          phone: guestDetails.phone.trim()
        },
        status: initialBookingStatus,
        // Per PEX-01 (2026-08-01, per decision #147): the
        // snapshotted deadline. Computed from the admin's
        // `paymentHoldWindowHours` setting at the same `now`
        // captured at the top of the transaction, so the
        // deadline is byte-equivalent to whatever the cron
        // would later compute. `null` for `payment-uploaded`
        // bookings (staff-review state — never auto-expired,
        // per PEX-04) and for legacy callers that omit the
        // config. The cron + the create / walkin / reschedule
        // transactions all read this single field via
        // `isBookingOccupyingRoom`.
        holdExpiresAt: (paymentProofPath || paymentProofUrl)
          ? null
          : (computeHoldExpiresAt(hotelConfig.paymentHoldWindowHours, now)
            ? Timestamp.fromDate(computeHoldExpiresAt(hotelConfig.paymentHoldWindowHours, now) as Date)
            : null),
        // In-flow hold (Steps 2 + 3 countdown banner). The
        // `holdId` is the link back to the `bookingHolds/{id}`
        // doc; the create transaction below reads + consumes
        // it. The `holdMinutes` is a snapshot of the
        // IN_FLOW_HOLD_MINUTES constant at create time so
        // future reports can attribute expired holds to a
        // specific window even if the constant changes. Both
        // fields are null when no hold is present (legacy
        // pre-hold-banner callers).
        inFlowHoldId: holdId || null,
        inFlowHoldMinutes: holdId ? IN_FLOW_HOLD_MINUTES : null,
        paymentMethod,
        // Per BF-45 (booking-flow audit 2026-06-26): write
        // `null` (not `""`) when no payment proof is attached.
        // `|| null` coalesces both `""` and `undefined` to
        // `null` so the canonical "absent" value is consistent.
        paymentProofUrl: paymentProofUrl || null,
        paymentProofPath: paymentProofPath || null,
        source: corporateDetails.isCorporate ? "corporate" : "online",
        notes: "",
        handledBy: "",
        // Per ATR-04 (2026-11-20, `plan/features/AUDIT-TRAIL.md`):
        // the booking's CREATOR stamp — stamped ONCE here and NEVER
        // overwritten by any later write. It answers the owner's
        // first question: "kinsay nag walkin book?".
        //
        // A public online booking has no staff member behind it, so
        // the stamp is the literal `"guest"`. A walk-in is stamped
        // with the staff member's uid in the walk-in create path
        // (`handleCreateWalkin`).
        //
        // NOTE: the RESERVATION HEADER carries its own `createdBy`
        // (`"guest"` / `"staff"`) whose literal shape is pinned by the
        // MRB-14 guard — this is the CHILD booking doc's field, and
        // the two are separate documents.
        createdBy: "guest",
        createdByName: "Guest",
        // Server-detected Spark Rewards member (per W2.2 / decision #90).
        // Set from the Authorization Bearer token detected above.
        memberId: detectedMemberId,
        memberDiscountPct: effectiveMemberDiscountPct,
        pointsRedeemed: selfRedeemedPoints,
        pointsRedeemedValue: selfRedeemedValue,
        pointsRedeemedBy: selfRedeemedBy,
        pointsRedeemedAt: selfRedeemedAt,
        // Per BR-03 (2026-10-12, decision #232): the
        // breakfast-doc fields. Two shapes coexist during
        // the rollout:
        //
        //   - Legacy shape: `hasBreakfast: bool`,
        //     `breakfastRate: number`,
        //     `breakfastIncludesChildren: bool`,
        //     `extraBedBreakfast: bool`. Written for
        //     pre-BR-03 callers (the walkin modal per the
        //     BR-03 plan) and any client that omits
        //     `breakfastSelections`.
        //
        //   - New shape: `breakfastSelections: Record<key,
        //     BreakfastSelectionEntry>` + a single
        //     `hasAnyBreakfast: bool` flag (the
        //     `breakfastTotal` is denormalized separately
        //     below for the folio math). The new shape
        //     REPLACES the legacy fields — the BR-03 spec
        //     pins the create-path cleanup so a future
        //     read site can switch on `breakfastSelections`
        //     being a non-null object. The legacy fields
        //     are NOT written when the new shape is used.
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the legacy `hasBreakfast: boolean` +
        // `breakfastRate: number` +
        // `breakfastIncludesChildren: boolean` pair is gone
        // from the create-write. When the new rich
        // `breakfastSelections` shape is in use, only the
        // new fields are written. When no
        // `breakfastSelections` is provided (no breakfast
        // was selected), no legacy or new fields are
        // written — `breakfastSelections` reads as
        // `undefined` on the doc and `breakfastTotal` is
        // implicitly 0.
        ...(validatedBreakfastSelections !== null
          ? {
              breakfastSelections: validatedBreakfastSelections.entries,
              hasAnyBreakfast: validatedBreakfastSelections.hasAny,
              // The folio math reads `breakfastTotal`
              // (denormalized); expose the same value the
              // chain saw.
              breakfastTotal: validatedBreakfastSelections.total
            }
          : {}),
        // Per OCT-M4 (2026-10-20, decision #297): the BR-12 other
        // add-ons the guest selected in the Step 2 grid.
        //
        // Per `plan/features/OTHER-ADD-ONS.md` decision 2 these are
        // ADDITIVE `Booking` fields and they are NOT inside
        // `totalPrice` — they are "added on top of it for the
        // balance". The same shape the walk-in path writes (OCT-C5,
        // decision #281) and the post-booking guest path writes.
        //
        // The fields are written only when the guest actually
        // selected something, so a booking with no other add-ons
        // carries no `otherAddOnSelections` key at all.
        ...(validatedOtherAddOnSelections !== null
          ? {
              otherAddOnSelections: validatedOtherAddOnSelections,
              otherAddOnTotal: validatedOtherAddOnTotal,
              hasAnyOtherAddOns: hasAnyOtherAddOns(validatedOtherAddOnSelections)
            }
          : {}),
        // Per EXB-01 (2026-07-31): the snapshotted extra-bed
        // count + rate. `extraBedRate` is the room-type rate
        // snapshotted at booking time so a later rate change never
        // rewrites an existing bill. Absent fields normalize to 0
        // on read.
        extraBedCount,
        extraBedRate,
        // Per DSC-01..05 (2026-08-01, per CVQ-06): the snapshotted
        // per-class discount scope at create time. Re-read on
        // reschedule / discount rejection so a later admin scope
        // change never rewrites an existing bill. The scope is
        // always written (the helper fills in the broad default
        // for legacy settings), so the field is never `undefined`
        // for bookings created after this change.
        discountScopeSnapshot: snapshottedDiscountScope,
        guestIdPhotoUrl: null,
        guestRegistration: null,
        // Per BR-03 (2026-10-12, decision #232): the
        // `breakfastSelections` field is now written
        // conditionally above (the legacy flat-rate
        // path writes the legacy fields; the new
        // selections-driven path writes the rich
        // `breakfastSelections` map + `hasAnyBreakfast`).
        // The hard-coded `breakfastSelections: {}`
        // placeholder was removed — leaving it would
        // double-write the field.
        // Per LCE-01 (decision #137, 2026-07-25): stamp the
        // Terms of Service version that was live at
        // booking-create time. The admin's
        // /api/admin/update-terms endpoint auto-bumps the
        // version on save (1.0.0 → 1.0.1), so this field
        // captures the exact version the guest consented
        // to. Bookings created before LCE-01 don't carry
        // the field at all — the per-booking copy on
        // /my-booking renders the fallback gracefully.
        termsConsentVersion,
        cancellationReason: "",
        // Per W2.14 / decision #102: linkedInquiryId is set when a booking
        // is created from a converted corporate inquiry. The body field
        // is null for normal bookings; the convert-to-booking UI (per
        // audit 1.4 SEV-1 #2) will populate it.
        linkedInquiryId: linkedInquiryId || null,
        // Per LOW-1 (reports audit 2026-08-10) + DECISIONS-FEATURES.md #99:
        // the LOU (Letter of Undertaking) flag for corporate
        // chargeback bookings. Stamped from the request body
        // (rare — the LOU usually arrives later and the desk
        // toggles via `/api/bookings/set-lou-received`). Default
        // `false`. The field exists on every booking doc; the
        // `corporate.flat-rate / with-code` paths that arrive
        // via the public flow set it to the body value, the
        // walkin + convert-inquiry paths leave it at `false`
        // (chargeback doesn't apply to those surfaces).
        louReceived: body.louReceived === true,
        // Per BI-11 (booking-intercom audit 2026-07-06): the
        // Per BI-11 (booking-intercom audit 2026-07-06): the
        // corporate flow collects `designation`,
        // `companyAddress`, `purposeOfStay`, and
        // `preferredBillingArrangement` at Step 2, plus the
        // flat-rate `companyName`. None of this was persisted
        // server-side, so staff could not tell a chargeback
        // booking (LOU workflow per `DECISIONS-FEATURES.md #99`)
        // from a personal-pay one and flat-rate bookings had
        // no company at all. Persist the metadata as a nested
        // `corporate` block **only when** the booking is
        // corporate — non-corporate bookings never carry the
        // field so the schema doesn't drift with empty
        // strings. `preferredBillingArrangement` is normalized
        // to `"personal"` or `"chargeback"`; an unrecognized
        // value falls back to `"chargeback"` since
        // `isCorporate: true` defaults to direct-billing
        // semantics and the staff LOU workflow assumes
        // chargeback.
        ...(corporateDetails.isCorporate
          ? {
              corporate: {
                designation: String(guestDetails.designation || "").trim().slice(0, 120),
                companyAddress: String(guestDetails.companyAddress || "").trim().slice(0, 300),
                purposeOfStay: String(guestDetails.purposeOfStay || "").trim().slice(0, 120),
                billingArrangement:
                  guestDetails.preferredBillingArrangement === "personal"
                    ? "personal"
                    : "chargeback"
              }
            }
          : {}),
        ...(validatedTestRunId
          ? { isTestData: true, testRunId: validatedTestRunId, testRunName: validatedTestRunName, testRunEnvironment: validatedTestRunEnvironment }
          : {}),
        // Per MRB-02 (2026-08-02, per decision #159): the
        // reservation header linkage. `reservationId` is
        // the pre-allocated (or server-minted) UUID; the three
        // compatibility copies are denormalized projections
        // for fast admin search/display (per the decision
        // table "Mint one public `reservationRef` per
        // reservation and denormalize it onto child bookings
        // for existing admin search/display compatibility").
        // Per MRB-06 (2026-08-02, per decision #159): the
        // N>1 generalization. `reservationPosition: 1`
        // is this specific room's position in the
        // assigned-rooms list (the first room, 1 of N);
        // `reservationRoomCount` is the total number of
        // rooms in the reservation. The N booking docs
        // are written in a loop below — each carries
        // its own position (1..N). For N=1 (the default)
        // this is byte-equivalent to the pre-MRB-06
        // `reservationRoomCount: 1`.
        reservationId: effectiveReservationId,
        reservationRef: finalReservationRef,
        reservationPosition: 1,
        reservationRoomCount: assignedRooms.length,
        createdAt: new Date(),
        updatedAt: new Date()
      };

      // Per MRB-02 (2026-08-02, per decision #159): create
      // the reservation header in the SAME transaction as the
      // child booking. The header owns the public ref + the
      // lead booker + the source/corporate context + the
      // payment proof/state + the consent + the group totals
      // + the snapshotted discount scope + the unified PEX
      // hold + the canonical request fingerprint. Group
      // totals are populated by the child write below; the
      // MRB-04 folio migration is a follow-up. The header's
      // `paymentStatus` is derived from the child's status
      // ("awaiting-payment" while the child is `pending` or
      // `payment-uploaded`).
      // Per CRL-05 (2026-08-02): compile the cancellation policy snapshot
      const websiteContent = websiteContentDoc.exists ? websiteContentDoc.data()! : {};
      const corpCodeData = corporateDetails.isCorporate && corpCodeDoc && corpCodeDoc.exists
        ? corpCodeDoc.data()
        : null;
      const cancellationPolicySnapshot = createCancellationPolicySnapshot({
        websiteContent,
        hotelConfig,
        checkInDateKey: checkIn,
        corporateCodeData: corpCodeData
      });

      const newReservation = {
        id: effectiveReservationId,
        reservationRef: finalReservationRef,
        leadGuestName: guestName,
        // Per the intercom-verify-guest permanent fix
        // extension (2026-08-21, add-room-to-reservation):
        // the reservation header carries a structured
        // `leadGuestDetails` sub-object alongside the
        // concatenated `leadGuestName` so subsequent
        // `handleAddRoomToReservation` writes can copy the
        // structured first/last name into new booking child
        // docs. Without this, every additional room added
        // to a multi-room reservation would still hit the
        // verify-side fallback path.
        leadGuestDetails: {
          firstName: guestDetails.firstName.trim(),
          lastName: guestDetails.lastName.trim(),
          email: guestDetails.email.trim().toLowerCase(),
          phone: guestDetails.phone.trim()
        },
        cancellationPolicySnapshot,
        leadGuestEmail: guestDetails.email.trim().toLowerCase(),
        leadGuestPhone: guestDetails.phone.trim(),
        memberId: detectedMemberId || null,
        checkIn: Timestamp.fromDate(checkInDate),
        checkOut: Timestamp.fromDate(checkOutDate),
        numNights,
        // Per MRB-06 Phase 2 (2026-08-02, per decision
        // #159): the N>1 group totals. For N=1 (the
        // default) `assignedRooms.length` is 1, so the
        // header's `totalPrice` + `originalSubtotal` +
        // `subtotal` are byte-equivalent to the
        // pre-MRB-06 single-room values. For N>1 the
        // header aggregates the N per-room totals
        // (the per-type math is the same for every
        // room of the same `roomType` + same dates +
        // same guest inputs, so the sum is
        // `roomCount * per-room value`).
        // Per PR #9 fix (2026-10-13): when points are applied
        // at booking creation, `totalPrice` carries the post-
        // redemption amount (the per-room writes below carry
        // the same discounted total). For non-redemption
        // bookings this is byte-equivalent to the previous
        // `totalPrice: totalPrice` reference — `finalTotalPrice`
        // stays equal to `totalPrice` when the redemption block
        // doesn't execute.
        originalSubtotal: subtotal,
        discountScopeSnapshot: snapshottedDiscountScope,
        subtotal,
        totalPrice: finalTotalPrice,
        // Per MRB-11 (2026-08-03, per decision #177):
        // the aggregate of every child booking's
        // `revenueAllocation`. Reports reads this for
        // fast reservation-level revenue stream totals.
        // The invariant
        // `aggregateRoomNet + aggregateBreakfastNet + aggregateAddOnNet - aggregateDeductionNet === aggregateTotalNet`
        // holds by construction (the aggregate is the
        // sum of children, each of which already passes
        // the invariant). The totalPrice match is exact.
        //
        // Per the P1 revenue-reporting audit (2026-10-22):
        // the aggregate's total is the RESERVATION's billed
        // total — `finalTotalPrice`, i.e. the chain total
        // minus the points the member redeemed at creation.
        // The points redemption is a deduction LAYER the
        // chain does not see (it is applied to the
        // reservation total after the chain runs), so it is
        // added to the aggregate's deduction line here;
        // without it the stored aggregate carried the
        // pre-redemption total while the reservation doc
        // carried the post-redemption one.
        aggregateRevenueAllocation: assertBookingRevenueAllocationInvariant(
          {
            roomNet: childPricing.reduce(
              (sum, pricing) => sum + (Number(pricing.roomTotal) || 0),
              0
            ),
            breakfastNet: allocatedBreakfastTotals.reduce((sum, value) => sum + (Number(value) || 0), 0),
            addOnNet: childPricing.reduce(
              (sum, pricing) => sum + (Number(pricing.extraBedTotal) || 0),
              0
            ) + validatedOtherAddOnTotal,
            deductionNet: allocatedDeductions.reduce(
              (sum, deduction) =>
                sum +
                deduction.amounts.reduce(
                  (deductionSum, amount) => deductionSum + (Number(amount) || 0),
                  0
                ),
              0
            ) + (Number(selfRedeemedValue) || 0),
            // Per MRB-11b (QA pass 2026-10-25): the BR-12 other
            // add-ons sit on top of the room bill (OCT-FOL-01), so the
            // aggregate's total is the reservation's WHOLE bill. Before
            // this the allocation described only the room bill and every
            // revenue stream that read it under-reported by exactly this
            // amount.
            totalNet: round2(finalTotalPrice + validatedOtherAddOnTotal)
          },
          round2(finalTotalPrice + validatedOtherAddOnTotal)
        ),
        source: corporateDetails.isCorporate ? "corporate" : "online",
        isCorporate: corporateDetails.isCorporate,
        corporateCode: corporateDetails.corporateCode,
        companyName: corporateDetails.companyName,
        voucherCode: effectiveAppliedVoucherCode,
        memberDiscountPct: effectiveMemberDiscountPct,
        paymentStatus: (paymentProofPath || paymentProofUrl) ? "payment-uploaded" : "awaiting-payment",
        paymentMethod,
        paymentProofUrl: paymentProofUrl || null,
        paymentProofPath: paymentProofPath || null,
        termsAccepted: true,
        termsAcceptedAt: now,
        termsVersion: termsConsentVersion,
        privacyAccepted: true,
        privacyAcceptedAt: now,
        privacyVersion: termsConsentVersion,
        // Per SR-01..05 (2026-10-12): the
        // reservation-level special-requests fields.
        // Snapshotted here so a later admin change to
        // the `bookingPreferences` catalog doesn't
        // rewrite the guest's recorded choices. The
        // per-room `bedSetup` lives on each child
        // booking (different rooms may carry different
        // choices). `additionalPreferences` is deduped
        // + intersected against the live catalog above;
        // `additionalRequest` is capped at
        // `ADDITIONAL_REQUEST_MAX_LENGTH` (500 chars)
        // by the Zod schema; `expectedArrivalTime`
        // is the `HH:MM` snapshot (or `null` for
        // "I don't know").
        additionalPreferences: Array.isArray(additionalPreferences)
          ? Array.from(new Set(additionalPreferences))
          : [],
        additionalRequest: typeof additionalRequest === "string" ? additionalRequest.trim() : "",
        expectedArrivalTime: normalizedArrivalTime,
        // Per BAR-02 (2026-08-08, per decision #203): the
        // five aggregate counter fields are no longer
        // written to the reservation header. Consumers
        // derive them via `deriveReservationCounters` at
        // read time. Pre-BAR-02 these were the
        // create-time init for the header's denormalized
        // counter mirror.
        holdExpiresAt: (newBooking as any).holdExpiresAt
          ? (newBooking as any).holdExpiresAt
          : null,
        requestFingerprint: reservationRequestFingerprint,
        // Per MRB-14 (2026-08-03, per decision #180 —
        // proposed): the actual range snapshot. At create
        // time every child shares the header's dates, so
        // `isDivergent` is `false` by construction. The
        // helper is overkill here; the reschedule +
        // add-room paths use it. Pre-MRB-14 reservations
        // keep `actualDateRange: null` and fall back to
        // reading the children's per-child dates directly.
        actualDateRange: {
          earliestCheckIn: checkInDate,
          latestCheckOut: checkOutDate,
          isDivergent: false
        },
        // Per PR #9 fix (2026-10-13): the reservation-level
        // mirror of the per-room redemption. Both fields are
        // populated ONLY when the member applied points at
        // booking creation (pre-Phase-9 reservations stay
        // byte-equivalent with both fields absent).
        ...(selfRedeemedPoints > 0
          ? {
              pointsRedeemed: selfRedeemedPoints,
              pointsRedeemedValue: selfRedeemedValue,
              pointsRedeemedBy: selfRedeemedBy,
              pointsRedeemedAt: selfRedeemedAt
            }
          : {}),
        createdAt: now,
        updatedAt: now,
        // Per ETR-23 (2026-11-19): the test-run stamp on the
        // RESERVATION HEADER, not just on the child booking docs.
        //
        // The header is the canonical aggregate for the stay, and
        // the run's cleanup deletes the tagged CHILD bookings — so
        // an unstamped header survives the cleanup as an orphan
        // reservation with no children, and its canonical ledger
        // (`reservations/{id}/payments` — where the money actually
        // lives since MRB-01) survives as orphan money records with
        // no booking under them. Stamping the header is what lets
        // the cleanup take the whole reservation with it.
        //
        // NOTE the placement: the stamp sits BEFORE `createdBy`, so
        // the header's literal shape (which the MRB-14 guard pins —
        // `actualDateRange` → `createdBy: "guest"` → `};`) is
        // unchanged. A source-text guard is a contract; move your
        // field, do not loosen the guard.
        ...(validatedTestRunId
          ? { isTestData: true, testRunId: validatedTestRunId, testRunName: validatedTestRunName, testRunEnvironment: validatedTestRunEnvironment }
          : {}),
        createdBy: "guest"
      };
      transaction.set(reservationDocRef, newReservation);
      // Per MRB-06 Phase 2 (2026-08-02, per decision #159):
      // the N>1 booking write loop. For each assigned
      // room, write a `bookings/{id}` doc with per-room
      // `roomId` + `roomNumber` + `reservationPosition`
      // (1..N). The first room uses the client's
      // preallocated `bookingId`; the other N-1 rooms
      // auto-mint fresh ids (the `adminDb.collection("bookings").doc().id`
      // pattern — same shape as the walk-in path's
      // `generateReservationId` auto-mint, but the
      // client doesn't preallocate the booking ids for
      // the additional rooms in this iteration; a
      // follow-up can switch the client to
      // preallocating N ids once the N>1 client
      // surface lands). The per-type fields
      // (totalPrice, rateBreakdown, holdExpiresAt,
      // etc.) are the SAME for all rooms of the
      // same `roomType` + same dates + same guest
      // inputs — the spread of `newBooking` carries
      // the per-type fields, and the per-room fields
      // are overridden in the loop body. For N=1
      // (the default) the loop runs once with
      // `i = 0`, byte-equivalent to the pre-MRB-06
      // single write to `bookingDocRef = newBooking`.
      const bookingWriteRefs: Array<{ ref: FirebaseFirestore.DocumentReference; data: any }> = [];
      for (let bookingIdx = 0; bookingIdx < assignedRooms.length; bookingIdx++) {
        const assignedRoomForBooking = assignedRooms[bookingIdx];
        const pricingForRoom = childPricing[bookingIdx];
        const bookingIdForThisRoom = assignedRoomForBooking.selection.bookingId;
        const perRoomBookingDocRef = adminDb.collection("bookings").doc(bookingIdForThisRoom);
        const {
          appliedPromotion: _resAppliedPromo,
          regularRoomSubtotal: _resRegularSubtotal,
          ...newBookingBase
        } = newBooking as any;
        bookingWriteRefs.push({
          ref: perRoomBookingDocRef,
          data: {
            ...newBookingBase,
            // Per-room fields. `roomId` + `roomNumber`
            // are the assigned room's data; the
            // `reservationPosition` is the 1-indexed
            // position in the assigned-rooms list;
            // `reservationRoomCount` is the total N
            // (same for every booking doc in the
            // reservation — the room count is a
            // reservation-level aggregate, not a
            // per-room field).
            // Per MRB-06 Phase 2 follow-up (2026-08-02, per decision
            // #159): each room stay carries its OWN guest-facing
            // reference. Without this override every room in the
            // reservation inherited the spread `newBooking.bookingRef`,
            // which made a "ref + email" lookup ambiguous across the
            // group.
            bookingRef: childBookingRefs[bookingIdx],
            roomId: assignedRoomForBooking.id,
            roomNumber: String(assignedRoomForBooking.data.roomNumber || ""),
            roomType: assignedRoomForBooking.selection.roomType,
            // Per SR-01..05 (2026-10-12): the per-room
            // bed-set-up snapshot. `null` when the
            // guest left the radios untouched (the
            // empty string from the wire normalizes
            // here). Server-validated against the room
            // type's `bedSetupValues` subset above.
            bedSetup: assignedRoomForBooking.selection.bedSetup || null,
            numGuests: pricingForRoom.numGuests,
            numAdults: pricingForRoom.numAdults,
            numChildren: pricingForRoom.numChildren,
            ratePerNight: pricingForRoom.activeRoomRate,
            totalPrice: pricingForRoom.totalPrice,
            originalTotalPrice: pricingForRoom.subtotal,
            rateBreakdown: pricingForRoom.rateBreakdown,
            voucherDiscount: pricingForRoom.voucherDiscount,
            ...(appliedPromotionSnapshot && roomStayPricing[bookingIdx]?.winningPromotion
              ? {
                  appliedPromotion: buildAppliedPromotionSnapshot({
                    promo: roomStayPricing[bookingIdx].winningPromotion!,
                    regularRoomSubtotal: roomStayPricing[bookingIdx].regularRoomTotal,
                    promoRoomSubtotal: roomStayPricing[bookingIdx].roomTotal,
                    seniorBestOfTwoWinner
                  }),
                  regularRoomSubtotal: roomStayPricing[bookingIdx].regularRoomTotal
                }
              : {}),
            // Per BR-08 (decision #238, 2026-10-14 — close-out):
            // the legacy `hasBreakfast: boolean` +
            // `breakfastRate: number` +
            // `breakfastIncludesChildren: boolean` pair is
            // deleted from the create-write. The per-room
            // breakfast data is carried by the new rich
            // `breakfastSelections` shape stamped onto the
            // doc header (above), or by the `breakfastTotal`
            // denormalized field for folio math. The legacy
            // fallback to "no breakfast" is the empty object
            // (no fields written).
            ...(validatedBreakfastSelections !== null
              ? {
                  breakfastSelections: validatedBreakfastSelections.entries,
                  breakfastTotal: validatedBreakfastSelections.total
                }
              : {}),
            extraBedCount: pricingForRoom.extraBedCount,
            extraBedRate: pricingForRoom.extraBedRate,
            // Per BR-08 (decision #238, 2026-10-14 — close-out):
            // the legacy EXB-12 `extraBedBreakfast: boolean`
            // toggle is deleted from the create-write. Extra-bed
            // occupants are ordinary meal slots in Step 2 (the
            // per-meal picker) — the per-room breakfast intent is
            // carried by `breakfastSelections` (stamped above).
            // The invariant `extraBedCount > 0` (the only check
            // that survives the close-out) is enforced in the
            // validatedRoomStays loop above.
            // Per MRB-11 (2026-08-03, per decision #177):
            // the per-child revenue allocation snapshot.
            // The per-stream values are the GROSS amounts
            // (room rate × nights, breakfast rate × guests ×
            // nights, extra-bed subtotal); `deductionNet` is
            // the sum of the allocated per-deduction amounts
            // for this child. `totalNet` is the allocated
            // child total. The invariant
            // `roomNet + breakfastNet + addOnNet - deductionNet === totalNet`
            // holds by construction (the allocations are
            // derived from the same `calculateDiscountChain`
            // call that produced the aggregate). The assert
            // below catches any rounding drift that would
            // surface to Reports.
            revenueAllocation: assertBookingRevenueAllocationInvariant(
              {
                // Per BR-03 the breakfast is a reservation-level term — the
                // child's share comes from the weighted allocation above.
                roomNet: pricingForRoom.roomTotal,
                breakfastNet: round2(allocatedBreakfastTotals[bookingIdx] ?? 0),
                // Per MRB-11b (QA pass 2026-10-25): the BR-12 other
                // add-ons join the add-on stream. They are attributed
                // to the FIRST child only — the create path spreads
                // them onto every child doc, so attributing them to
                // each would multiply them in the reservation
                // aggregate.
                addOnNet:
                  round2(pricingForRoom.extraBedTotal) +
                  (bookingIdx === 0 ? validatedOtherAddOnTotal : 0),
                deductionNet: allocatedDeductions.reduce(
                  (sum, deduction) => sum + (Number(deduction.amounts[bookingIdx]) || 0),
                  0
                ),
                totalNet:
                  round2(pricingForRoom.totalPrice) +
                  (bookingIdx === 0 ? validatedOtherAddOnTotal : 0)
              },
              round2(pricingForRoom.totalPrice) +
                (bookingIdx === 0 ? validatedOtherAddOnTotal : 0)
            ),
            reservationPosition: bookingIdx + 1,
            reservationRoomCount: assignedRooms.length,
            // Per-booking lookup token. The
            // pre-MRB-02 code generated a single
            // token per booking; for N>1 each
            // booking doc gets its own token (so
            // each magic link works independently).
            // A future MRB-04 follow-up can
            // refactor to a per-reservation token
            // (one magic link for the whole group,
            // resolving to the reservation header
            // first).
            // Per-booking lookup token. The
            // pre-MRB-02 code generated a single
            // token per booking; for N>1 each
            // booking doc gets its own token (so
            // each magic link works independently).
            // A future MRB-04 follow-up can
            // refactor to a per-reservation token
            // (one magic link for the whole group,
            // resolving to the reservation header
            // first).
            //
            // Per MRB-09 (2026-08-02, per decision
            // #168): the token is generated into
            // `finalLookupTokens[bookingIdx]` so
            // the post-transaction reservation
            // email view can carry it in
            // `rooms[].lookupToken` for N>1.
            lookupToken: (finalLookupTokens[bookingIdx] = generateLookupToken())
          }
        });
      }
      for (const { ref: writeRef, data: writeData } of bookingWriteRefs) {
        transaction.set(writeRef, writeData);
      }

      finalRooms = bookingWriteRefs.map((write, index) => {
        const assigned = assignedRooms[index];
        const pricing = childPricing[index];
        return {
          bookingId: write.ref.id,
          roomId: assigned.id,
          roomNumber: String(assigned.data.roomNumber || ""),
          roomType: assigned.selection.roomType,
          reservationPosition: index + 1,
          numAdults: pricing.numAdults,
          numChildren: pricing.numChildren,
          extraBedCount: pricing.extraBedCount,
          totalPrice: pricing.totalPrice
        };
      });
      // Per RPT-02 (QA pass 2026-10-21): capture the corporate
      // attribution for the post-transaction email view. Captured
      // HERE (not where `corporateDetails` is declared) so it
      // reflects every mutation — the corporate-code branch sets it
      // at two separate points in the transaction.
      finalCorporateDetails = {
        isCorporate: corporateDetails.isCorporate === true,
        corporateCode: corporateDetails.corporateCode || "",
        companyName: corporateDetails.companyName || ""
      };
      // Per PEX-05 (2026-08-01, per decision #147): capture
      // the snapshotted deadline for the post-transaction
      // response payload + the booking-submitted email. The
      // field is a Timestamp on the doc; we convert to a Date
      // for the wire (the create handler already does this for
      // `checkIn` / `checkOut`).
      if (newBooking && (newBooking as any).holdExpiresAt) {
        const he = (newBooking as any).holdExpiresAt;
        bookingHoldExpiresAt = he instanceof Date ? he : (he.toDate ? he.toDate() : null);
      }
      // Per PEX-03 (2026-08-01, per decision #147): atomically
      // retire every expired `pending` hold that overlapped with
      // the new booking's date range. The retirement is part of
      // the same Firestore transaction so a partial failure
      // cannot leave an expired hold in the booking's room. The
      // expiry email (PEX-05) is sent from the post-transaction
      // path below — the same loop that writes the success
      // email also queues the per-expired-hold `booking-expired`
      // notification.
      for (const retirement of expiredHoldRetirements) {
        transaction.update(retirement.ref, {
          status: "cancelled",
          cancellationReason: EXPIRED_HOLD_CANCELLATION_REASON,
          // Per CRL-02 (2026-08-02): the in-transaction retirement
          // is a server-initiated cancellation, so the audit
          // metadata is `cancelledBy: "system"` +
          // `cancellationSource: "system"`. The canonical
          // EXPIRED_HOLD_CANCELLATION_REASON stays as the reason
          // string — CRL-02 adds the parallel discriminator, it
          // does not replace the existing one. Reports + emails
          // can switch on either field.
          cancelledBy: "system",
          cancellationSource: "system",
          cancelledAt: now,
          updatedAt: now
        });
      }

      computedData = {
        guestName,
        email: guestDetails.email.trim().toLowerCase(),
        roomName: roomData.name,
        roomNumber: roomData.roomNumber,
        checkIn,
        checkOut,
        numNights,
        totalPrice,
        rateBreakdown,
        source: corporateDetails.isCorporate ? "corporate" : "online"
      };
    });

    // Capture the assigned room outside the transaction scope so
    // the response can hand the roomId/roomNumber to the client for
    // the confirmation page. The booking doc also stores both.
    // (assignedRoomId / assignedRoomNumber were captured inside the
    // transaction above.)
    if (alreadyExistingBookingResponse) {
      // Per the in-flow hold decision: an idempotent
      // replay is by definition the same request firing
      // twice — the first firing already consumed the
      // hold, so the replay must not consume it again
      // (a second consume would 409 because
      // `handleConsumeInFlowHold` rejects an
      // already-consumed hold). Skip the consume on
      // the replay branch.
      return res.status(200).json({
        success: true,
        data: alreadyExistingBookingResponse
      });
    }

    // In-flow hold (Steps 2 + 3 countdown banner) — the
    // consume fires OUTSIDE the booking transaction. The
    // hold is a UX signal, not a hard inventory lock, so
    // a failed consume never rolls back the booking. The
    // consume best-effort pattern mirrors the
    // `sendStaffNewBookingTrigger` call below (the
    // PEX-05 booking-expired emails, etc.). If the
    // consume fails (e.g. the hold lapsed between the
    // booking transaction's success and this call), the
    // booking still exists; the hold's on-disk `status`
    // is now stale but will be cleaned by the future
    // Janitor sweep.
    if (holdId) {
      try {
        const consumeResult = await handleConsumeInFlowHold(
          holdId,
          effectiveReservationId
        );
        if (!consumeResult.ok) {
          // "expired" + "stale-reservation" are the
          // two expected non-fatal outcomes; log
          // "already-consumed" + "not-found" too for
          // the audit trail. The booking is
          // already committed at this point.
          console.warn(
            `In-flow hold consume non-fatal outcome: ${consumeResult.reason} (holdId=${holdId}, reservationId=${effectiveReservationId})`
          );
        }
      } catch (consumeErr) {
        console.error("Failed to consume in-flow hold:", consumeErr);
      }
    }

    // Send acknowledgment email outside the transaction via Resend
    try {
      // Per MRB-09 (2026-08-02, per decision #168): the
      // reservation-scope email view. Build the view
      // from the captured create-transaction data
      // (finalReservationRef, finalRooms, childPricing,
      // etc.) so the email lists every room when N>1
      // and stays byte-equivalent to the single-room
      // path for N=1. The pre-MRB-09 single-room
      // fallback (`computedData` shape) is preserved
      // for legacy callers that pre-date MRB-01
      // (no `reservationId` on the response).
      const emailView = buildCreateEmailView({
        reservationId: effectiveReservationId || "",
        reservationRef: finalReservationRef || "",
        finalBookingRefs,
        finalLookupTokens,
        finalRooms,
        childPricing: finalChildPricing as any,
        roomTypes: finalRoomTypeEntries as any,
        guestName: `${guestDetails.firstName.trim()} ${guestDetails.lastName.trim()}`,
        guestEmail: guestDetails.email.trim().toLowerCase(),
        guestPhone: guestDetails.phone.trim(),
        totalPrice: finalTotalPrice,
        numNights,
        paymentMethod,
        paymentStatus: paymentProofPath || paymentProofUrl ? "payment-uploaded" : "pending",
        source: finalCorporateDetails.isCorporate ? "corporate" : "online",
        isCorporate: finalCorporateDetails.isCorporate === true,
        corporateCode: finalCorporateDetails.corporateCode || "",
        companyName: finalCorporateDetails.companyName || "",
        // ETR-22: thread the test-run banner metadata into the
        // synthetic email view so the booking-submitted template
        // renders the test-run banner above the reservation
        // details card.
        isTestData: validatedTestRunId !== null,
        testRunId: validatedTestRunId || undefined,
        testRunName: validatedTestRunName || undefined,
        testRunEnvironment: validatedTestRunEnvironment
      });
      await sendBookingTrigger("booking-submitted", emailView ?? {
        ...computedData,
        bookingRef: finalBookingRef,
        guestEmail: computedData.email,
        paymentMethod,
        // Per PEX-05 (2026-08-01, per decision #147): the email
        // template renders "Held until X (hotel-local time)" from
        // this field. `null` for `payment-uploaded` bookings
        // (staff-review state — no auto-expiry).
        holdExpiresAt: bookingHoldExpiresAt
      });
    } catch (emailErr) {
      // Log email error, but do not fail the request since booking document is already written successfully
      console.error("Failed to send acknowledgment email:", emailErr);
    }

    // Per W4.4 / decision #104: also notify the staff team of the
    // new booking. Corporate bookings also use this public create path.
    // Persist a timestamp on the booking so a re-fire via the
    // /api/email/staff-new-booking endpoint won't double-send.
    //
    // Per BF-04 (booking-flow audit 2026-06-26): the previous
    // guard read `computedData.emailNotificationsSent?.staffNewBooking`
    // from the in-memory `computedData` object, which is never
    // populated with that field — so the email always fired
    // (and a client retry between send and timestamp write would
    // fire a duplicate). The fix reads the fresh booking doc
    // after commit so the dedup works against real persisted
    // state.
    try {
      const freshBookingSnap = await adminDb.collection("bookings").doc(bookingId).get();
      const alreadySent = freshBookingSnap.exists
        && (freshBookingSnap.data() as any)?.emailNotificationsSent?.staffNewBooking;
      if (!alreadySent) {
        await sendStaffNewBookingTrigger({
          ...computedData,
          bookingRef: finalBookingRef,
          guestEmail: computedData.email,
          paymentMethod,
          source: computedData.source || "online"
        });
        await adminDb.collection("bookings").doc(bookingId).update({
          "emailNotificationsSent.staffNewBooking": new Date()
        });
      }
    } catch (staffEmailErr) {
      console.error("Failed to send staff-new-booking email:", staffEmailErr);
    }

    // Per PEX-05 (2026-08-01, per decision #147): fire a
    // `booking-expired` email for each `pending` hold this
    // create transaction retired in-transaction. Best-effort,
    // outside the transaction (a failed email never rolls back
    // the retirement). The email template reuses the same
    // `booking-cancelled` template the existing
    // `handleCancelBooking` flow uses; the difference is the
    // `cancellationReason` field, which carries the
    // `payment-hold-expired` reason string so the guest sees
    // a rebook path.
    for (const retirement of expiredHoldRetirements) {
      if (!retirement.guestEmail) continue;
      try {
        await sendBookingTrigger("booking-cancelled", {
          bookingRef: retirement.bookingRef,
          guestEmail: retirement.guestEmail,
          // The staff-readable "Expired hold — rebook at /book"
          // copy comes from the email template; the
          // `cancellationReason` is the discriminator the
          // template uses to switch the headline.
          source: "online",
          notes: "Held until " + (retirement.holdExpiresAt ? retirement.holdExpiresAt.toISOString() : "unknown")
            + " — your reservation has been released. Please rebook at /book to choose new dates."
        });
      } catch (expiredEmailErr) {
        console.error("Failed to send booking-expired email for", retirement.bookingRef, expiredEmailErr);
      }
    }

    // Per Phase 12 — Notification Center (decision #120):
    // persist a `notifications` doc for the bell panel. Best-effort;
    // a failure here never fails the booking (the helper swallows
    // its own errors internally). The room number + booking ref
    // are denormalized so the panel can render without a second
    // Firestore round-trip.
    //
    // Per NC-01 (post-ship review 2026-07-15): the write is
    // **awaited** so Vercel does not freeze the serverless
    // instance after `res.json()` flushes and drop the doc.
    // Awaiting is safe — the helper never throws.
    await writeNotification({
      type: "booking",
      title: `New booking — ${finalBookingRef} (Room ${assignedRoomNumber})`,
      entityType: "booking",
      entityId: bookingId,
      roomNumber: assignedRoomNumber,
      bookingRef: finalBookingRef
    });

    // Per AOP-03 (decision #348): alert Front Desk when a new booking carries
    // non-breakfast add-ons requiring advance prep (PII-safe summary).
    const resolvedCreatedAddOns = createdOtherAddOnSelections as Record<string, OtherAddOnSelectionEntry[]> | null;
    if (resolvedCreatedAddOns !== null && hasAnyOtherAddOns(resolvedCreatedAddOns)) {
      const activeItems: Array<{ date: string; name: string; quantity: number }> = [];
      for (const dateKey of Object.keys(resolvedCreatedAddOns).sort()) {
        const entries = resolvedCreatedAddOns[dateKey] || [];
        for (const entry of entries) {
          if (entry && entry.removedAt == null && Math.floor(Number(entry.quantity) || 0) > 0) {
            activeItems.push({
              date: dateKey,
              name: entry.nameSnapshot || entry.addOnId,
              quantity: Math.floor(Number(entry.quantity) || 0)
            });
          }
        }
      }
      if (activeItems.length > 0) {
        const first = activeItems[0];
        const more = activeItems.length > 1 ? ` (+${activeItems.length - 1} more)` : "";
        await writeNotification({
          type: "addon-prep",
          title: `Add-on to prep — ${first.name} ×${first.quantity}${more} on ${first.date} (${finalBookingRef}, Room ${assignedRoomNumber})`,
          entityType: "booking",
          entityId: bookingId,
          roomNumber: assignedRoomNumber,
          bookingRef: finalBookingRef
        });
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        bookingId,
        bookingRef: finalBookingRef,
        // Per MRB-02 (2026-08-02, per decision #164): the
        // canonical reservation id (client-preallocated or
        // auto-minted) and the public reservation ref.
        // Surfaced so the confirmation page can deep-link to
        // `/manage?reservation=<id>` and the corporate
        // confirmation step can render the group ref
        // alongside the child booking ref. The shape mirrors
        // `alreadyExistingBookingResponse` so the client
        // gets the same fields whether the call is a fresh
        // create or a reservation-level replay.
        reservationId: effectiveReservationId,
        reservationRef: finalReservationRef,
        idempotentReplay: false,
        // Per BF-39 (booking-flow audit 2026-06-26): surface the
        // server-computed `totalPrice` so the confirmation page
        // (and the corporate confirmation step) can display what
        // was actually charged, not the client's local
        // `calculateBookingTotal` (which still carries the
        // weekend-rate override but is otherwise prone to drift).
        totalPrice: finalTotalPrice,
        rateBreakdown: finalRateBreakdown,
        roomId: assignedRoomId,
        roomNumber: assignedRoomNumber,
        roomType,
        // Per MRB-06 Phase 2 (2026-08-02, per decision
        // #159): the N>1 response shape. The first
        // room's id + number are echoed in the legacy
        // fields (`roomId` + `roomNumber`) for
        // backward compat with the N=1 confirmation
        // page. The `rooms` array carries ALL N
        // assignments (id + number + position per
        // room) so the N>1 confirmation can render
        // the full group view. For N=1 (the default)
        // `rooms` is a single-element array —
        // byte-equivalent to the pre-MRB-06 single
        // fields.
        rooms: finalRooms,
        // Per PEX-05 (2026-08-01, per decision #147): the
        // snapshotted deadline. `null` for `payment-uploaded`
        // bookings (no auto-expiry, staff-review state). The
        // confirmation page renders "Held until X" so the
        // guest knows the exact local time the hold lapses.
        holdExpiresAt: bookingHoldExpiresAt,
        // Per fix/booking-confirm-status-via-url-param
        // (2026-08-22): the booking status is threaded into
        // the success response so the BookingPage redirect
        // can put it on the /book/confirm URLSearchParams.
        // The BookingConfirmPage client-side gate for the
        // "Request early check-in" widget reads it from
        // searchParams.get("status") on first render —
        // synchronous, no Firestore read needed (guests
        // don't have direct read access on the `bookings`
        // collection per firebase/firestore.rules:43). The
        // status mirrors the value persisted to the booking
        // doc at creation time (line 2833 — `payment-uploaded`
        // if a payment proof was uploaded, `pending`
        // otherwise). For pay-at-hotel this is `pending`;
        // the staff confirm-with-balance path later flips
        // it to `confirmed` server-side. A stale URL param
        // is acceptable here — the server-side gate in the
        // `early-checkin-request` action still protects the
        // actual click via the 3-status allowlist.
        status: initialBookingStatus
      }
    });

  } catch (error: any) {
    console.error("Booking creation failed:", error);
    // Per BF-32 (booking-flow audit 2026-06-26): surface 503
    // for upstream infrastructure errors (Firebase Auth
    // quota, network) so the client can retry, instead of
    // collapsing them into a generic 500.
    const code = (error as any)?.code || "";
    const isInfraError = typeof code === "string" && (
      code.includes("UNAVAILABLE")
      || code.includes("DEADLINE_EXCEEDED")
      || code.includes("RESOURCE_EXHAUSTED")
      || code.includes("INTERNAL")
    );
    let status: number;
    if (error.name === "BookingValidationError") {
      // Per NO-ID-A68 (2026-10-27): a validation error raised INSIDE
      // the transaction carries its own status (400 / 401 / 404 / 409).
      // It used to be a bare `Error`, so it fell through to the 500
      // branch and the guest saw "An unexpected error occurred during
      // booking creation" instead of the reason their request was
      // refused.
      status = (typeof error.status === "number" && error.status >= 400 && error.status < 600)
        ? error.status
        : 400;
    } else if (error.name === "BreakfastSelectionValidationError") {
      // Per BR-03 (2026-10-12, decision #232): the new
      // `breakfastSelections` shape's validation errors
      // (locked date / non-existent meal / malformed
      // entry) are 400s with a human message the Step 2
      // UI surfaces inline. The catch block keeps the
      // status + message intact (no re-mapping).
      status = (typeof error.status === "number" && error.status > 0) ? error.status : 400;
    } else if (error.message === "Room no longer available" || error.message === ROOM_NOT_READY_PREVIOUS_GUEST_ERROR) {
      status = 409;
    } else if (error.message === "Voucher no longer valid") {
      status = 409;
    } else if (error.message === OTHER_ADDON_NOT_AVAILABLE_ERROR) {
      // Per OCT-M4 (2026-10-20, decision #297): the guest selected
      // an other add-on in the Step 2 grid that is no longer on sale
      // (the admin disabled it, or the hotel took other add-ons off
      // sale via the OCT-M1 master switch) between loading the grid
      // and submitting the booking.
      //
      // This is a 400 with a human message — the same treatment the
      // walk-in path gives it (OCT-C5). The guest can go back to
      // Step 2, drop the unavailable add-on and resubmit.
      status = 400;
    } else if (
      // Per MRB-02 (2026-08-02, per decision #164): the client
      // preallocated a `reservationId` that already carries a
      // *different* request fingerprint. The reservation header
      // is canonical for idempotency, so a re-use of the same id
      // with a different request is a conflict — the client
      // surfaces it as "duplicate reservation id with different
      // request, please generate a new one". 409 keeps the
      // booking from being retried with the stale id.
      error.message === "RESERVATION_ID_FINGERPRINT_CONFLICT"
    ) {
      status = 409;
    } else if (
      // Per MRB-02 (2026-08-02, per decision #164): the
      // reservation header exists but the child booking does
      // not — a partially-applied create. We refuse to recover
      // it from this request (a half-stamped booking would
      // break audit invariants). 500 surfaces the bug to staff
      // and signals the client to abandon the reservation id.
      error.message === "RESERVATION_HEADER_WITHOUT_CHILD"
    ) {
      status = 500;
    } else if (
      // Per BI-10 (booking-intercom audit 2026-07-06): a
      // corporate code that failed re-validation between the
      // gate and the create transaction is a 409 — the code
      // was valid when the guest confirmed, but the server
      // cannot honor the negotiated rate anymore. The client
      // shows the error and sends the guest back to the gate.
      typeof error.message === "string"
      && error.message.startsWith("Corporate code no longer valid")
    ) {
      status = 409;
    } else if (isInfraError) {
      status = 503;
    } else {
      status = 500;
    }
    return res.status(status).json({
      success: false,
      error: error.message || "An unexpected error occurred during booking creation."
    });
  }
}

export async function handleCreateWalkin(req: any, res: any) {
  const parsedWalkin = WalkinBookingSchema.safeParse(req.body || {});
  if (!parsedWalkin.success) {
    return res.status(400).json({
      success: false,
      error: "Please check the walk-in details — a required field is missing or invalid."
    });
  }

  const {
    bookingId,
    roomId,
    // Per MRB-07 (2026-08-02, per decision #159): the optional
    // N-room room list. Absent for every pre-MRB-07 caller — the
    // server then derives a single line from the top-level fields,
    // which keeps the single-room walk-in byte-equivalent.
    rooms: requestedRooms,
    promotionId: requestedWalkinPromoIdRaw,
    checkIn,
    checkOut,
    guests,
    // Per OCT-C5 (2026-10-20, audit
    // `plan/project/AUDIT-OCTOBER-2026.md`): the rich per-meal
    // breakfast selections + the BR-12 other add-ons the desk
    // selected. Both were previously dropped on the floor by the
    // walk-in transaction.
    breakfastSelections: requestedBreakfastSelections,
    otherAddOnSelections: requestedOtherAddOnSelections,
    // Per BR-08 (decision #238, 2026-10-14 — close-out):
    // the legacy `hasBreakfast: boolean` flat-rate flag is
    // removed from the walk-in create path. Walk-ins that
    // want breakfast must send the rich `breakfastSelections`
    // shape — the per-meal sum becomes `booking.breakfastTotal`.
    // The variable below (`breakfastTotal: 0`) was the
    // legacy default; now it's the unconditional default
    // when no selections are provided.
    // Per EXB-01: extra-bed count. Optional — walk-in defaults to
    // 0 when absent. Bounded by the room type's `maxExtraBeds`.
    extraBedCount: requestedExtraBedCount,
    // Per CHD-01 (2026-08-01, per decision #144): same
    // adult/child split on the walk-in surface as on the
    // public create. The schema defaults to absent →
    // all adults. Server derives the split + validates the
    // derived total against `guests` (CHD-04).
    numAdults: requestedNumAdults,
    numChildren: requestedNumChildren,
    guestDetails,
    paymentMethod,
    // Per NBS-02 (2026-07-31): the source is now selected by the
    // desk from the configured list. The schema defaults to
    // "walk-in" so every existing caller keeps working; the handler
    // then validates against the configured list and derives the
    // booking `notes` field from it so a phone / Agoda / Facebook
    // booking no longer ships with a note claiming it was created at
    // the desk.
    source: requestedSource,
    status,
    totalPriceOverride,
    discountType: requestedDiscountType,
    voucherCode: requestedVoucherCode,
    linkedInquiryId,
    testRunId: requestedTestRunId,
    // Per MRB-02.x (2026-08-02, per decision #164): the
    // optional client-preallocated `reservationId`. Walk-in
    // callers don't currently preallocate, so the server
    // auto-mints a UUIDv4 via `generateReservationId()` —
    // the same pattern as the public `/api/bookings/create`
    // path. When present, the server uses it as the
    // canonical idempotency key for the create transaction.
    reservationId: requestedReservationId,
    staffHoldId: requestedStaffHoldId
  } = parsedWalkin.data;

  // Per MRB-07 (2026-08-02, per decision #159): resolve the canonical
  // room lines. Absent `rooms` → one line derived from the top-level
  // fields (the historical single-room shape, byte-equivalent). Present
  // `rooms` → the array is canonical, and the top-level `roomId` +
  // `guests` must agree with it. The agreement checks exist because the
  // body carries the same facts in two places; per the "never trust a
  // client-supplied total" rule the server refuses rather than picking
  // a winner.
  const walkinRoomLines: Array<{ roomId: string; numAdults: number; numChildren: number; extraBedCount: number }> =
    Array.isArray(requestedRooms) && requestedRooms.length > 0
      ? requestedRooms.map((line) => ({
          roomId: String(line.roomId).trim(),
          numAdults: Math.max(0, Math.floor(Number(line.numAdults) || 0)),
          numChildren: Math.max(0, Math.floor(Number(line.numChildren) || 0)),
          extraBedCount: Math.max(0, Math.floor(Number(line.extraBedCount) || 0))
        }))
      : [{
          roomId,
          numAdults: Number.isFinite(Number(requestedNumAdults))
            ? Math.max(0, Math.floor(Number(requestedNumAdults)))
            : guests,
          numChildren: Number.isFinite(Number(requestedNumChildren))
            ? Math.max(0, Math.floor(Number(requestedNumChildren)))
            : 0,
          extraBedCount: Math.max(0, Math.floor(Number(requestedExtraBedCount) || 0))
        }];

  if (Array.isArray(requestedRooms) && requestedRooms.length > 0) {
    if (walkinRoomLines[0].roomId !== roomId) {
      return res.status(400).json({
        success: false,
        error: "The first room in the reservation must match the primary room."
      });
    }
    const lineGuestTotal = walkinRoomLines.reduce((sum, line) => sum + line.numAdults + line.numChildren, 0);
    if (lineGuestTotal !== guests) {
      return res.status(400).json({
        success: false,
        error: `Occupancy split mismatch: the rooms hold ${lineGuestTotal} guest(s) but the reservation says ${guests}.`
      });
    }
    if (walkinRoomLines.some((line) => line.numAdults + line.numChildren < 1)) {
      return res.status(400).json({
        success: false,
        error: "Every room in the reservation must have at least one guest."
      });
    }
    // The same room cannot be sold twice inside one reservation.
    // Rejected before the transaction so the desk gets an actionable
    // message instead of an availability conflict against its own
    // booking.
    const distinctWalkinRoomIds = new Set(walkinRoomLines.map((line) => line.roomId));
    if (distinctWalkinRoomIds.size !== walkinRoomLines.length) {
      return res.status(400).json({
        success: false,
        error: "The same room was selected more than once. Each room in a reservation must be distinct."
      });
    }
  }

  const walkinRoomCount = walkinRoomLines.length;

  const checkInDate = new Date(`${checkIn}T00:00:00Z`);
  const checkOutDate = new Date(`${checkOut}T00:00:00Z`);

  // Per OCT-L7 (2026-10-20, decision #299): strict ISO validation.
  // `WalkinBookingSchema` validates the SHAPE (`^\d{4}-\d{2}-\d{2}$`)
  // only, and `new Date("2026-02-31T00:00:00Z")` ROLLS OVER to Mar 3
  // instead of producing an Invalid Date — so the `isNaN(getTime())`
  // guard never fired for a calendar-impossible date and the walk-in
  // was stored for a day the front desk never entered.
  // `isValidIsoDate` (the shared helper) rejects it.
  if (!isValidIsoDate(checkIn) || !isValidIsoDate(checkOut)) {
    return res.status(400).json({ success: false, error: "Invalid check-in or check-out date." });
  }

  if (isNaN(checkInDate.getTime()) || isNaN(checkOutDate.getTime()) || checkOutDate <= checkInDate) {
    return res.status(400).json({ success: false, error: "Invalid check-in or check-out date." });
  }

  const startMs = checkInDate.getTime();
  const endMs = checkOutDate.getTime();
  const numNights = Math.max(Math.round((endMs - startMs) / 86400000), 0);
  if (numNights < 1) {
    return res.status(400).json({ success: false, error: "Stay must be at least 1 night." });
  }

  // G-02 (E2E audit 2026-07-17): enforce maximum stay length for
  // walk-ins. Walk-ins are exempt from the advance-booking window
  // since staff may legitimately backfill past stays.
  //
  // MSL-01: resolved from `settings/hotelConfig.maxStayNights`, same
  // as the guest path. NOTE (MSL-01): walk-ins ARE capped — this
  // guard predates MSL-01. If the hotel needs to register a genuine
  // long-stay relocation it can raise or zero the setting, which is
  // why the cap is admin-editable rather than hardcoded.
  const maxStayNights = await loadMaxStayNights();
  if (numNights > maxStayNights) {
    buildMaxStayNightsError(res, maxStayNights);
    return;
  }

  // Per PEX-01 + PEX-03 (2026-08-01, per decision #147): the
  // same retirement list pattern as handleCreateBooking.
  // Walk-ins are exempt from the guest-side hold window
  // (the staff is creating the booking, not waiting on a
  // guest action), so the new walk-in booking has no
  // `holdExpiresAt` — the only retirements that can happen
  // here are for stale expired holds on the same room
  // (a guest abandoned booking that was never cleaned up
  // by the cron and the front desk now needs the room).
  const expiredHoldRetirements: Array<{ ref: FirebaseFirestore.DocumentReference; previousData: any; bookingRef: string; guestEmail: string; holdExpiresAt: Date | null }> = [];

  const { todayStr: todayKey, manilaDate: currentManilaDate } = getManilaDateInfo();
  const currentManilaMinutes = currentManilaDate.getHours() * 60 + currentManilaDate.getMinutes();

  let validatedTestRunId: string | null = null;
  let validatedTestRunName = "";
  let validatedTestRunEnvironment: "staging" | "production" = "production";
  if (requestedTestRunId === TEST_RUN_LIVE_OPT_OUT) {
    // Per ETR-23 (2026-11-19): the desk explicitly chose "Live data
    // (not a test)" in the New Booking modal. No auto-tag, even
    // though a run is active. This is the ONE escape hatch — it
    // exists for a genuine walk-in guest who arrives while the
    // deployment is in test mode. The guest path has no equivalent
    // (a guest must never be able to choose this).
  } else if (requestedTestRunId) {
    const runDoc = await adminDb.collection("testRuns").doc(requestedTestRunId).get();
    if (!runDoc.exists) {
      return res.status(400).json({
        success: false,
        error: "Selected test run does not exist."
      });
    }
    const run = runDoc.data()!;
    if (run.status !== "active") {
      return res.status(400).json({
        success: false,
        error: "Selected test run is not active."
      });
    }
    if (run.expiresAt && new Date(run.expiresAt.toDate?.() || run.expiresAt) < new Date()) {
      return res.status(400).json({
        success: false,
        error: "Selected test run has expired. Please select an active test run."
      });
    }
    validatedTestRunId = run.id;
    // ETR-22: snapshot the run's display name + environment so
    // the create transaction can stamp them onto the booking
    // doc alongside `isTestData`.
    validatedTestRunName = typeof run.name === "string" ? run.name.trim().slice(0, 120) : "";
    validatedTestRunEnvironment = run.environment === "staging" || run.environment === "production"
      ? run.environment
      : "production";
  } else {
    // Per ETR-23 (2026-11-19): the desk did NOT choose a run, so the
    // server decides — while a test run is active, every new booking
    // is test data. Before this, the dropdown defaulted to "Live
    // data (not a test)", so a walk-in made during a run was
    // untagged unless the operator remembered to change it (in the
    // live production run of 2026-11-19, exactly ONE of eleven
    // bookings carried the badge — the one where the dropdown had
    // been switched).
    const activeRun = await resolveActiveTestRun();
    if (activeRun) {
      validatedTestRunId = activeRun.id;
      validatedTestRunName = activeRun.name;
      validatedTestRunEnvironment = activeRun.environment;
    }
  }

  try {
    let finalBookingRef = "";
    let createdOtherAddOnSelections: Record<string, OtherAddOnSelectionEntry[]> | null = null;
    let finalTotalPrice = 0;
    // Per MRB-02.x (2026-08-02, per decision #164): the
    // canonical reservation id for this walk-in create.
    // The walk-in modal doesn't currently preallocate a
    // `reservationId`, so the server auto-mints one (same
    // pattern as the public `/api/bookings/create` path).
    // The walk-in flow gets the same idempotency matrix
    // (replay / 409 / 500) on the same `reservationId` +
    // `requestFingerprint` anchor; for walk-in the
    // replay is rarely hit (staff re-submits generate a
    // fresh `bookingId`, so the auto-mint `reservationId`
    // also changes), but the contract is symmetric with
    // the public path.
    const effectiveReservationId: string = (requestedReservationId && RESERVATION_ID_REGEX.test(requestedReservationId))
      ? requestedReservationId
      : generateReservationId();
    const reservationDocRef = adminDb.collection("reservations").doc(effectiveReservationId);
    let finalReservationRef = "";
    let newBooking: Record<string, any> | null = null;

    // Per ATR-04 (2026-11-20): the acting staff member's display
    // name. Resolved BEFORE the transaction — a Firestore
    // transaction rejects a read after a write, and this is a read.
    // The UID stamp is the durable attribution; the name is what the
    // desk actually reads.
    const walkinStaffName = await resolveStaffDisplayName(req.staff?.uid);

    await adminDb.runTransaction(async (transaction) => {
      const bookingDocRef = adminDb.collection("bookings").doc(bookingId);
      // 1. Fetch Room Details. Read FIRST (before the
      // reservation read) so the walk-in fingerprint has
      // `roomData.type` available — the fingerprint's
      // `type` field is the room's type label, not the
      // roomId. The room doc also enforces the standard
      // "is active" + "is blocked" gates the public
      // create uses; failures here throw the canonical
      // errors the catch block already maps.
      // Per MRB-07 (2026-08-02, per decision #159): read EVERY room in
      // the reservation, not just the primary one. Each room runs the
      // same "exists / active / not blocked in this window" gates the
      // single-room path ran; a failure on any room aborts the whole
      // transaction, so a multi-room walk-in is all-or-nothing (no
      // partially-created reservation). For a single-line reservation
      // this loop runs once and is byte-equivalent to the pre-MRB-07
      // read.
      const walkinAssignedRooms: Array<{
        roomId: string;
        ref: FirebaseFirestore.DocumentReference;
        data: any;
        numAdults: number;
        numChildren: number;
        extraBedCount: number;
      }> = [];
      for (const line of walkinRoomLines) {
        const lineRoomRef = adminDb.collection("rooms").doc(line.roomId);
        const lineRoomDoc = await transaction.get(lineRoomRef);
        if (!lineRoomDoc.exists) {
          throw new Error("Room not found");
        }
        const lineRoomData = lineRoomDoc.data()!;
        if (!lineRoomData.isActive) {
          throw new Error("Room is inactive");
        }
        if (lineRoomData.status === "blocked") {
          const blockedFrom = toDateOrNull(lineRoomData.blockedFrom);
          const blockedTo = toDateOrNull(lineRoomData.blockedTo);
          const windowActive = blockedFrom && blockedTo
            ? checkInDate < blockedTo && checkOutDate > blockedFrom
            : true;
          if (windowActive) {
            throw new Error("Room no longer available");
          }
        }
        walkinAssignedRooms.push({
          roomId: line.roomId,
          ref: lineRoomRef,
          data: lineRoomData,
          numAdults: line.numAdults,
          numChildren: line.numChildren,
          extraBedCount: line.extraBedCount
        });
      }
      // The primary room stays exposed under the historical names so
      // the downstream single-room code (fingerprint, response payload,
      // confirmation email) keeps reading the first room.
      const roomRef = walkinAssignedRooms[0].ref;
      const roomData = walkinAssignedRooms[0].data;
      let staffHoldRef: FirebaseFirestore.DocumentReference | null = null;
      if (requestedStaffHoldId) {
        staffHoldRef = adminDb.collection("staffInventoryHolds").doc(requestedStaffHoldId);
        const staffHoldSnap = await transaction.get(staffHoldRef);
        if (!staffHoldSnap.exists) throw new Error("Front-desk room hold was not found.");
        const staffHold = staffHoldSnap.data() || {};
        if (String(staffHold.createdBy || "") !== String(req.staff?.uid || "")) {
          throw new Error("This front-desk room hold belongs to another staff member.");
        }
        const consumedBySameReservation = staffHold.status === "consumed"
          && String(staffHold.reservationId || "") === effectiveReservationId;
        if (!isActiveStaffInventoryHold(staffHold) && !consumedBySameReservation) {
          throw new Error("Front-desk room hold has expired. Return to the calendar and hold the rooms again.");
        }
        const heldStart = toDateOrNull(staffHold.startDate);
        const heldEnd = toDateOrNull(staffHold.endDate);
        if (!heldStart || !heldEnd || heldStart.getTime() !== checkInDate.getTime() || heldEnd.getTime() !== checkOutDate.getTime()) {
          throw new Error("Booking dates no longer match the front-desk room hold.");
        }
        const heldRoomIds = Array.isArray(staffHold.roomIds)
          ? staffHold.roomIds.map(String).sort()
          : [];
        const requestedRoomIds = walkinAssignedRooms.map((room) => room.roomId).sort();
        if (heldRoomIds.length !== requestedRoomIds.length || heldRoomIds.some((id, index) => id !== requestedRoomIds[index])) {
          throw new Error("Selected rooms no longer match the front-desk room hold.");
        }
      }
      // 2. Per MRB-02.x (2026-08-02, per decision #164):
      // the reservation-level idempotency check runs
      // after the room read (so the fingerprint has the
      // room type) and before the booking doc read (so
      // the canonical idempotency anchor is the
      // reservation, not the booking). Walk-in callers
      // don't currently preallocate `reservationId`, so
      // the auto-mint means each request gets a fresh
      // id — the conflict path is theoretically
      // unreachable from the desk UI, but the contract
      // is symmetric with the public path so a future
      // walk-in client that does preallocate rides the
      // same idempotency.
      //
      // Per MRB-07 (2026-08-02, per decision #159): the canonical
      // fingerprint room lines are now one entry per room stay
      // (`quantity: 1` each), carrying that room's own type and
      // occupancy. For a single-room walk-in this produces exactly
      // the one-entry array the pre-MRB-07 code built, so an
      // in-flight single-room replay still matches its stored
      // fingerprint. The builder is hoisted here so the idempotency
      // check below and the reservation header write further down
      // cannot drift apart.
      // Per BR-08: same projection as the public create path — the
      // walk-in fingerprint is blind to meal choices without it.
      const walkinFingerprintBreakfastSelections = projectBreakfastSelectionsForFingerprint(
        requestedBreakfastSelections
      );
      const walkinFingerprintRoomLines = walkinAssignedRooms.map((assigned) => ({
        type: String(assigned.data.type || "").trim(),
        quantity: 1,
        adults: assigned.numAdults,
        children: assigned.numChildren,
        extraBeds: assigned.extraBedCount,
        breakfastSelections: walkinFingerprintBreakfastSelections
      }));
      // The walk-in fingerprint is the same canonical shape as the
      // public path — same byte-equivalence rules, same placeholder
      // for `discountScope` (the server-resolved DSC-01 scope is the
      // MRB-04 generalization; the walk-in snapshot reads the same
      // `normalizeDiscountScope(null)` shape so a replay is
      // byte-equivalent).
      const buildWalkinFingerprint = (leadGuestName: string) => computeRequestFingerprint({
        reservationId: effectiveReservationId,
        roomLines: walkinFingerprintRoomLines,
        checkIn: String(checkIn || "").trim(),
        checkOut: String(checkOut || "").trim(),
        leadGuestName,
        leadGuestEmail: String((guestDetails as any).email || "").trim().toLowerCase(),
        leadGuestPhone: String((guestDetails as any).phone || "").trim(),
        source: "walk-in",
        isCorporate: false,
        corporateCode: "",
        companyName: "",
        voucherCode: String(requestedVoucherCode || "").trim().toUpperCase(),
        memberDiscountPct: 0,
        discountScope: normalizeDiscountScope(null),
        termsVersion: DEFAULT_TERMS_VERSION,
        privacyVersion: DEFAULT_TERMS_VERSION
      });

      const existingReservationSnap = await transaction.get(reservationDocRef);
      if (existingReservationSnap.exists) {
        const existingData = existingReservationSnap.data() || {};
        const walkinFingerprint = buildWalkinFingerprint(
          `${String((guestDetails as any).firstName || "").trim()} ${String((guestDetails as any).lastName || "").trim()}`
        );
        const sameRequest = String(existingData.requestFingerprint || "") === walkinFingerprint;
        if (!sameRequest) {
          throw new Error("RESERVATION_ID_FINGERPRINT_CONFLICT");
        }
        // Idempotent replay: same id + same fingerprint +
        // child exists. Build a response shape from the
        // existing docs and short-circuit. The walk-in
        // caller doesn't need the full fresh-create
        // payload (room assignment + rate breakdown); the
        // legacy fields + the reservation linkage are
        // sufficient.
        const existingChildSnap = await transaction.get(bookingDocRef);
        if (existingChildSnap.exists) {
          const existingChild = existingChildSnap.data() || {};
          newBooking = {
            ...(existingChild as any),
            bookingId,
            reservationId: String(existingData.id || effectiveReservationId),
            reservationRef: String(existingData.reservationRef || ""),
            idempotentReplay: true
          };
          finalBookingRef = String(existingChild.bookingRef || "");
          finalTotalPrice = Number(existingChild.totalPrice || 0);
          finalReservationRef = String(existingData.reservationRef || "");
          return;
        }
        throw new Error("RESERVATION_HEADER_WITHOUT_CHILD");
      }
      // 3. Per LR-C1: Firestore requires all transaction
      // reads before writes. The booking doc read is the
      // legacy "Booking already exists" guard — defensive
      // only. Walk-in callers don't currently preallocate
      // `reservationId`, so a collision here is effectively
      // impossible (each request gets a fresh
      // auto-minted id), but the guard stays so a future
      // caller that preallocates a stable `bookingId` AND
      // a fresh `reservationId` doesn't accidentally
      // double-write.
      const existingWalkin = await transaction.get(bookingDocRef);
      if (existingWalkin.exists) {
        throw new Error("Booking already exists");
      }

      // 1b. Per W3.6 + W3.7: pricing + max capacity live on the
      // room type, not on individual room docs. Read the type
      // entry from settings/hotelConfig.roomTypes[] and use those
      // values for the capacity check + pricing. The room-doc
      // fields are no longer authoritative (per TYPES.md §Room).
      const hotelConfigRef = adminDb.collection("settings").doc("hotelConfig");
      const hotelConfigDoc = await transaction.get(hotelConfigRef);
      if (!hotelConfigDoc.exists) {
        throw new Error("Room type catalog is not configured.");
      }
      const hotelConfig = hotelConfigDoc.data()!;
      const websiteContentRef = adminDb.collection("settings").doc("websiteContent");
      const websiteContentDoc = await transaction.get(websiteContentRef);
      const websiteContent = websiteContentDoc.exists ? websiteContentDoc.data()! : {};
      const roomTypesArr: any[] = Array.isArray(hotelConfig.roomTypes) ? hotelConfig.roomTypes : [];
      // Per MRB-07 (2026-08-02, per decision #159): every room in the
      // reservation resolves its OWN type entry, so a reservation can
      // mix room types and each stay is capped and priced against the
      // type it actually is. `typeEntry` below stays the primary room's
      // entry for the downstream single-room code.
      const resolveWalkinTypeEntry = (typeValue: string) => {
        const rawTypeEntry = roomTypesArr.find((entry) => entry && entry.value === typeValue);
        if (!rawTypeEntry) {
          throw new Error("Room type is not available.");
        }
        return applyRoomTypeDefaults(rawTypeEntry);
      };
      const walkinTypeEntries = walkinAssignedRooms.map((assigned) => resolveWalkinTypeEntry(assigned.data.type));
      const typeEntry = walkinTypeEntries[0];

      // Per DSC-01..05 (2026-08-01, per CVQ-06): snapshot the admin's
      // per-class discount scope at booking time (same pattern as
      // `handleCreateBooking`). Legacy settings without the field
      // read as the broad default via `normalizeDiscountScope`.
      const snapshottedDiscountScope = normalizeDiscountScope(hotelConfig.discountScope);
      const typeMaxCapacity = Number(typeEntry.maxCapacity) || 0;
      const typeBaseRate = Number(typeEntry.pricePerNight) || 0;
      const typeWeekendRate = Number(typeEntry.weekendRate) || 0;
      const seasonalRateOverrides = normalizeSeasonalRateOverrides(hotelConfig.seasonalRateOverrides);
      const walkinTodayIso = getDateKeyInTimezone(String(hotelConfig.timezone || "Asia/Manila"));
      const requestedWalkinPromoId = String(requestedWalkinPromoIdRaw || "").trim();
      let selectedWalkinPromo: Promotion | null = null;
      if (requestedWalkinPromoId) {
        const promoDoc = await transaction.get(
          adminDb.collection("promotions").doc(requestedWalkinPromoId)
        );
        const parsedPromo = promoDoc.exists ? normalizePromotion(promoDoc.id, promoDoc.data()) : null;
        if (!parsedPromo || parsedPromo.status !== "active" || !isPromotionActiveForBookingDate(parsedPromo, walkinTodayIso)) {
          throw new Error("Selected promotion is no longer active.");
        }
        if (!parsedPromo.allowWalkIn) {
          throw new Error("Selected promotion is online-only and cannot be applied to walk-in bookings.");
        }
        if (!isPromotionUsageAvailable(parsedPromo)) {
          throw new Error("Selected promotion has reached its booking limit.");
        }
        selectedWalkinPromo = parsedPromo;
      }

      // Per NBS-02 (2026-07-31): the submitted `source` must match
      // a configured entry. The desk can't forge a system-assigned
      // value (online / walk-in / corporate) — but the schema
      // accepts any string up to 80 chars, so the authoritative
      // gate is the configured list. If the configured list is
      // missing or empty, fall back to the historical seed
      // (`walk-in` is always allowed) so a freshly bootstrapped
      // project doesn't break.
      const bookingSourcesArr: any[] = Array.isArray(hotelConfig.bookingSources) ? hotelConfig.bookingSources : [];
      const validSourceKeys = bookingSourcesArr
        .map((s) => (s && typeof s.source === "string" ? s.source.trim() : ""))
        .filter((s) => s.length > 0);
      const resolvedSource = validSourceKeys.includes(requestedSource) ? requestedSource : "walk-in";
      if (resolvedSource !== requestedSource) {
        // Don't reject outright — `walk-in` is the safe default and
        // a stale/typo source should still let a check-in happen.
        // The desk can re-save the booking later with the right
        // source if needed (booking drawer already exposes the
        // field once NBS-04 lands).
        console.warn(`[handleCreateWalkinBooking] unknown source "${requestedSource}" — falling back to "walk-in"`);
      }

      // Per CHD-01 + CHD-04 (2026-08-01, per decision #144):
      // walk-ins are staff-created, so the adult/child split
      // is staff-supplied (or absent → all adults). Same
      // validation as handleCreateBooking: derive
      // `numAdults + numChildren === guests`, then check
      // each against the room type's `maxCapacity` (adult)
      // and `maxChildren` (per-CHD-02). The new walk-in
      // booking stores both fields on the doc.
      // Per MRB-07 (2026-08-02, per decision #159): the split is now
      // validated per room stay. `walkinRoomLines` already agrees with
      // `guests` in aggregate (checked before the transaction); each
      // line's own split is checked against ITS room type below, so a
      // reservation may mix types (2 adults in a suite + 1 adult and 2
      // children in a family room) and each room is capped by its own
      // entry. The primary room's numbers stay exposed under the
      // historical names for the downstream single-room code.
      const walkinNumAdults = walkinRoomLines[0].numAdults;
      const walkinNumChildren = walkinRoomLines[0].numChildren;
      const walkinTotalOccupancy = walkinRoomLines.reduce(
        (sum, line) => sum + line.numAdults + line.numChildren,
        0
      );
      if (walkinTotalOccupancy !== guests) {
        // A single-room reservation keeps the historical wording — the
        // desk sees the same message it has always seen for the common
        // case, and only a genuinely multi-room mismatch gets the
        // reservation-level phrasing.
        throw new Error(
          walkinRoomCount === 1
            ? `Occupancy split mismatch: numAdults (${walkinNumAdults}) + numChildren (${walkinNumChildren}) must equal guests (${guests}).`
            : `Occupancy split mismatch: the room stays hold ${walkinTotalOccupancy} guest(s) but the reservation says ${guests}.`
        );
      }
      const walkinMaxChildren = Math.max(0, Number(typeEntry.maxChildren) || 0);
      // Per EXB-03 (2026-08-01, per decision #145): the
      // two independent hard rejects that CHD-04 wrote
      // (`numChildren > maxChildren` + the implicit
      // `numAdults > maxCapacity`) are subsumed by the
      // single overflow check below. When
      // `walkinExtraBedCount === 0`, the rule naturally
      // enforces both hard caps. When
      // `walkinExtraBedCount > 0`, the rule allows
      // overflow up to the extra bed count (each extra
      // bed can serve 1 extra person — adult or child).
      // The check is hoisted to right after the
      // `walkinExtraBedCount` validation so both reads
      // are in the same scope.

      // 2. Overlapping Booking Check
      // Per MRB-07 (2026-08-02, per decision #159): every room in the
      // reservation is checked, and the first conflict aborts the
      // transaction — a multi-room walk-in never half-commits with one
      // room double-sold. For a single-line reservation this loop runs
      // once and is byte-equivalent to the pre-MRB-07 check.
      const now = new Date();
      for (const assigned of walkinAssignedRooms) {
        const bookingsQuery = adminDb.collection("bookings")
          .where("roomId", "==", assigned.roomId)
          .where("status", "in", ROOM_OCCUPYING_STATUSES);
        const bookingsSnapshot = await transaction.get(bookingsQuery);
        // Per PEX-02 + PEX-03 (2026-08-01, per decision #147):
        // same pattern as handleCreateBooking — split each
        // conflicting doc into "active conflict" vs "expired
        // `pending` hold to retire". A walk-in that displaces a
        // stale expired hold is a real-world case the cron may
        // not have caught yet (e.g. a `payment-hold-expired`
        // hold from yesterday that nobody's cron has processed).
        let sawConflict = false;
        let sawLingering = false;
        for (const doc of bookingsSnapshot.docs) {
          const bookingData = doc.data();
          if (isExpiredPendingHold(bookingData, now)) {
            const existingCheckIn = toDateOrNull(bookingData.checkIn);
            const existingCheckOut = toDateOrNull(bookingData.checkOut);
            const dateOverlaps = existingCheckIn && existingCheckOut
              ? rangesOverlap(existingCheckIn, existingCheckOut, checkInDate, checkOutDate)
              : false;
            if (dateOverlaps) {
              expiredHoldRetirements.push({
                ref: doc.ref,
                previousData: bookingData,
                bookingRef: String(bookingData.bookingRef || doc.id),
                guestEmail: String(bookingData.guestEmail || ""),
                holdExpiresAt: toDateOrNull(bookingData.holdExpiresAt)
              });
            }
            continue;
          }
          const reason = getOccupancyConflictReason({
            bookingData,
            requestedCheckIn: checkInDate,
            requestedCheckOut: checkOutDate,
            requestedCheckInKey: checkIn,
            todayKey,
            currentMinutes: currentManilaMinutes,
            checkOutTime: hotelConfig.checkOutTime,
            now
          });
          if (reason === "overlap" || reason === "lingering-checked-in") {
            if (reason === "lingering-checked-in") sawLingering = true;
            sawConflict = true;
            break;
          }
        }
        if (sawConflict) {
          throw new Error(sawLingering ? ROOM_NOT_READY_PREVIOUS_GUEST_ERROR : "Room no longer available");
        }
        const hasBlockConflict = await hasActiveRoomBlockConflict(
          transaction,
          assigned.roomId,
          checkInDate,
          checkOutDate,
          requestedStaffHoldId
        );
        if (hasBlockConflict) {
          throw new Error("Room no longer available");
        }
      }

      // 3. Fetch Breakfast Settings
      const breakfastConfigRef = adminDb.collection("settings").doc("breakfastConfig");
      const breakfastConfigDoc = await transaction.get(breakfastConfigRef);
      const breakfastConfig = breakfastConfigDoc.exists ? breakfastConfigDoc.data()! : { isEnabled: false, ratePerPersonPerNight: 0 };
      const actualBreakfastRate = 0;
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the legacy `actualBreakfastRate` flat-rate read from
      // `breakfastConfig.ratePerPersonPerNight` is gone.
      // Walk-ins that want breakfast must send the rich
      // `breakfastSelections` shape — the per-meal sum
      // becomes `booking.breakfastTotal`. The two local
      // defaults remain as `true` placeholders so the
      // downstream cancellation-liability + reschedule
      // paths that still reference them don't fail.
      const breakfastIncludesChildrenDefault = true;
      const breakfastIncludesChildren = breakfastIncludesChildrenDefault;

      // Per OCT-C5 (2026-10-20, audit
      // `plan/project/AUDIT-OCTOBER-2026.md`): the walk-in path
      // now VALIDATES + PERSISTS the rich `breakfastSelections`
      // shape the desk already sends
      // (`admin-app/src/pages/BookingsPage.tsx:4654-4660` — the
      // `WalkinBreakfastGrid` output).
      //
      // Before this, the walk-in transaction read the breakfast
      // config and then threw the payload away: it hard-coded
      // `lineBreakfastTotal = 0` and wrote `breakfastSelections:
      // {}` + `breakfastTotal: 0` onto the booking. The desk
      // picked meals, the modal showed a total, the booking was
      // created — and the guest received NO breakfast, the
      // kitchen never saw the meals, and the hotel was NEVER
      // CHARGED for them. The comment above (and BR-08's own
      // note that "the create transaction reads it below and
      // stamps `breakfastTotal`") described behavior the code
      // did not implement.
      //
      // The validation runs inside the same transaction as the
      // booking write (the catalog is read once, the result is
      // atomic with the snapshot) — same as the public create
      // path at :2479. `staffCreated: true` skips the per-date
      // cut-off: a walk-in creates a NEW booking, so there is no
      // prior selection for the cut-off to lock.
      const walkinRegularIncludedBreakfastQuotaPerMorning = walkinAssignedRooms.reduce((sum, assigned) => {
        const matchedRt = roomTypesArr.find((rt: any) => rt?.value === assigned.data?.type);
        return sum + resolveIncludedBreakfastQuota(
          matchedRt?.includedBreakfastGuestsPerRoom,
          (breakfastConfig as any).defaultIncludedBreakfastGuestsPerRoom
        );
      }, 0);
      const walkinIncludedBreakfastQuotaPerMorning = walkinAssignedRooms.reduce((sum, assigned) => {
        const matchedRt = roomTypesArr.find((rt: any) => rt?.value === assigned.data?.type);
        const promoForWalkinQuota = selectedWalkinPromo
          ? calculateSeasonalAwareRoomBreakdown({
              checkIn: checkInDate,
              checkOut: checkOutDate,
              roomType: assigned.data?.type,
              baseRate: Number(matchedRt?.pricePerNight) || 0,
              weekendRate: Number(matchedRt?.weekendRate) || 0,
              seasonalRateOverrides,
              promotions: [selectedWalkinPromo],
              todayIso: walkinTodayIso,
              selectedPromotionId: selectedWalkinPromo.id,
              includeLinkOnly: true
            }).winningPromotion
          : null;
        if (promoForWalkinQuota) {
          return sum + resolvePromotionIncludedBreakfastQuota(
            promoForWalkinQuota.includedBreakfastGuestsPerRoom,
            matchedRt?.includedBreakfastGuestsPerRoom,
            (breakfastConfig as any).defaultIncludedBreakfastGuestsPerRoom
          );
        }
        return sum + resolveIncludedBreakfastQuota(
          matchedRt?.includedBreakfastGuestsPerRoom,
          (breakfastConfig as any).defaultIncludedBreakfastGuestsPerRoom
        );
      }, 0);
      let validatedWalkinBreakfast: ValidatedBreakfastSelections | null =
        validateBreakfastSelections({
          selections: requestedBreakfastSelections,
          breakfastConfig: breakfastConfig as any,
          now,
          staffCreated: true,
          includedQuotaPerMorning: walkinIncludedBreakfastQuotaPerMorning
        });
      const regularValidatedWalkinBreakfast: ValidatedBreakfastSelections | null =
        walkinRegularIncludedBreakfastQuotaPerMorning !== walkinIncludedBreakfastQuotaPerMorning
          ? validateBreakfastSelections({
              selections: requestedBreakfastSelections,
              breakfastConfig: breakfastConfig as any,
              now,
              staffCreated: true,
              includedQuotaPerMorning: walkinRegularIncludedBreakfastQuotaPerMorning
            })
          : validatedWalkinBreakfast;
      const walkinRegularBreakfastTotal = regularValidatedWalkinBreakfast?.total ?? 0;
      // The walk-in selections are keyed by DATE × GUEST SLOT, not
      // by room, so the whole total is attributed to the FIRST
      // room line (mirroring the public create path's
      // "first stay absorbs the full selections total"
      // attribution at :2820-2831). The reservation-level
      // `breakfastTotal` is the sum of the per-line totals, so
      // the two agree by construction.
      const walkinBreakfastTotal = validatedWalkinBreakfast?.total ?? 0;

      // Per OCT-C5 (2026-10-20): the BR-12 other add-ons the
      // desk selected (`admin-app/src/pages/BookingsPage.tsx:4669`
      // — the `WalkinOtherAddOnGrid` output). The walk-in
      // transaction previously ignored them entirely: the string
      // `otherAddOn` appeared ZERO times in this file, the walk-in
      // schema had no field for them (Zod stripped them silently),
      // and the grid's selections were discarded. The desk sold an
      // airport transfer, the modal showed the total, and the
      // booking carried nothing — the guest never got the
      // transfer and the hotel earned ₱0 on every one.
      //
      // The selections are REBUILT from the live catalog here, so
      // the walk-in cannot persist a client-supplied price (the
      // same price-authority rule as OCT-C1 / OCT-C2), and a
      // disabled add-on is refused.
      const rawWalkinOtherAddOns = requestedOtherAddOnSelections;
      let walkinOtherAddOnSelections: Record<string, OtherAddOnSelectionEntry[]> | null = null;
      let walkinOtherAddOnTotal = 0;
      if (rawWalkinOtherAddOns && typeof rawWalkinOtherAddOns === "object") {
        const addOnsCatalogSnap = await transaction.get(adminDb.collection("addOns"));
        const addOnsCatalog = new Map<string, AddOn>();
        for (const d of addOnsCatalogSnap.docs) {
          const norm = normalizeAddOn({ id: d.id, ...d.data() }, d.id);
          if (norm) addOnsCatalog.set(norm.id, norm);
        }
        // Same read-only pre-seed fallback the public catalog
        // endpoint uses (`addons-config.ts`): an empty collection
        // still offers the airport transfer, so the walk-in grid
        // (which renders from that endpoint) and this validation
        // must agree.
        if (addOnsCatalog.size === 0) {
          const pre = normalizeAddOn(
            { id: "airport-transfer", ...AIRPORT_TRANSFER_PRESEED },
            "airport-transfer"
          );
          if (pre) addOnsCatalog.set(pre.id, pre);
        }
        const rebuilt: Record<string, OtherAddOnSelectionEntry[]> = {};
        for (const [dateKey, rawItems] of Object.entries(
          rawWalkinOtherAddOns as Record<string, unknown>
        )) {
          if (!Array.isArray(rawItems)) continue;
          const rows: OtherAddOnSelectionEntry[] = [];
          for (const rawItem of rawItems) {
            if (!rawItem || typeof rawItem !== "object") continue;
            const entry = rawItem as Record<string, unknown>;
            const addOnId = String(entry.addOnId || "").trim();
            if (!addOnId) continue;
            const live = addOnsCatalog.get(addOnId);
            if (!live) {
              throw new Error(OTHER_ADDON_NOT_AVAILABLE_ERROR);
            }
            if (live.isEnabled === false) {
              throw new Error(OTHER_ADDON_NOT_AVAILABLE_ERROR);
            }
            rows.push({
              ...(entry as unknown as OtherAddOnSelectionEntry),
              addOnId: live.id,
              nameSnapshot: live.name,
              priceSnapshot: Math.max(0, Number(live.price) || 0),
              unitSnapshot: live.unit,
              cutoffHoursBeforeCheckInSnapshot: Math.max(
                0,
                Math.min(168, Math.floor(Number(live.cutoffHoursBeforeCheckIn) || 24))
              )
            });
          }
          if (rows.length > 0) rebuilt[dateKey] = rows;
        }
        if (Object.keys(rebuilt).length > 0) {
          walkinOtherAddOnSelections = rebuilt;
          walkinOtherAddOnTotal = recomputeOtherAddOnTotal(rebuilt);
        }
      }

      // Per EXB-01 (2026-07-31): extra-bed count + rate for the
      // walk-in (which also covers the corporate inquiry
      // conversion — same staff surface). Staff-created, so the
      // extra-bed count comes from the body (validated against
      // the room type's `maxExtraBeds`). The rate is snapshotted.
      //
      // Per MRB-07 (2026-08-02, per decision #159): the allowance and
      // the EXB-03 overflow rule are evaluated per room stay, against
      // that stay's OWN type entry. A reservation that mixes types is
      // therefore capped correctly room by room instead of measuring
      // every room against the primary room's type.
      const walkinPerRoomExtraBeds = walkinAssignedRooms.map((assigned, lineIdx) => {
        const lineTypeEntry = walkinTypeEntries[lineIdx];
        const lineExtraBedCount = assigned.extraBedCount;
        const lineMaxExtraBeds = Math.max(0, Number(lineTypeEntry.maxExtraBeds) || 0);
        const lineExtraBedRate = Math.max(0, Number(lineTypeEntry.extraBedRate) || 0);
        // Per Addendum No. 1 (#2, 2026-12): enforce optional per-room hard
        // total occupancy cap on walk-ins as well.
        const lineTotalOccupancyCheck = checkRoomTotalOccupancy({
          numAdults: assigned.numAdults,
          numChildren: assigned.numChildren,
          maxTotalGuests: lineTypeEntry.maxTotalGuests
        });
        if (lineTotalOccupancyCheck.exceedsTotalCap) {
          throw new Error(
            `${lineTypeEntry.label || lineTypeEntry.value || "Selected room type"} allows a maximum of ${lineTotalOccupancyCheck.maxTotalGuests} total guest(s) per room (${lineTotalOccupancyCheck.totalGuests} requested).`
          );
        }
        if (lineExtraBedCount > lineMaxExtraBeds) {
          throw new Error(
            `Extra person count (${lineExtraBedCount}) exceeds the room type's allowance (${lineMaxExtraBeds}).`
          );
        }
        // Per EXB-03 (2026-08-01, per decision #145): the
        // overflow rule. Same shape as handleCreateBooking.
        // `requiredExtraBedsFor` returns the number of
        // extra people beyond the per-type cap, split into
        // adult and child overflows. The check rejects
        // when the required overflow exceeds the selected
        // extra bed count. When the count is 0 the helper
        // reduces to the two hard caps (CHD-04's original
        // shape); when > 0, the rule allows overflow up to
        // the extra bed count. See the JSDoc on
        // `requiredExtraBedsFor` in `shared/utils/roomTypes.ts`.
        const lineOverflow = requiredExtraBedsFor({
          numAdults: assigned.numAdults,
          numChildren: assigned.numChildren,
          maxCapacity: Number(lineTypeEntry.maxCapacity) || 0,
          maxChildren: Math.max(0, Number(lineTypeEntry.maxChildren) || 0)
        });
        if (lineOverflow.requiredExtraBeds > lineExtraBedCount) {
          throw new Error(
            `Not enough extra persons: ${lineOverflow.overflowAdults} overflow adult(s) + ${lineOverflow.overflowChildren} overflow child(ren) = ${lineOverflow.requiredExtraBeds} extra person(s) needed, but only ${lineExtraBedCount} extra person(s) selected. The room type allows up to ${lineMaxExtraBeds} extra person(s).`
          );
        }
        return {
          extraBedCount: lineExtraBedCount,
          extraBedRate: lineExtraBedCount > 0 ? lineExtraBedRate : 0
        };
      });
      // The primary room's snapshot stays under the historical names;
      // the reservation-wide count is what the hotel-wide inventory
      // check below must reserve against.
      const walkinExtraBedRate = walkinPerRoomExtraBeds[0].extraBedRate;
      const walkinExtraBedCount = walkinPerRoomExtraBeds.reduce((sum, line) => sum + line.extraBedCount, 0);

      // Per EXB-10 (2026-08-01, per decision #157): the
      // hotel-wide rollaway-bed inventory check. Same
      // shape as `handleCreateBooking` — the query is a
      // single `where("status", "in", ...)` filtered
      // in-memory by the helper, the cap check is a
      // single `checkExtraBedInventory` call. `0
      // inventory` short-circuits to `ok: true` so
      // legacy + freshly bootstrapped projects get the
      // historical "any number" behavior for free. The
      // query skips the "current booking" exclusion —
      // `handleCreateWalkin` is a new booking, so there
      // is no prior `extraBedCount` to subtract.
      if (walkinExtraBedCount > 0) {
        const walkinExtraBedOverlapQuery = adminDb.collection("bookings")
          .where("status", "in", ROOM_OCCUPYING_STATUSES);
        const walkinExtraBedOverlapSnapshot = await transaction.get(walkinExtraBedOverlapQuery);
        const walkinExtraBedInUse = countExtraBedsInUse(
          walkinExtraBedOverlapSnapshot.docs.map((d) => ({ id: d.id, ...d.data() })),
          checkInDate,
          checkOutDate
        );
        const walkinInventoryResult = checkExtraBedInventory(
          Math.max(0, Number(hotelConfig.extraBedInventory) || 0),
          walkinExtraBedInUse,
          walkinExtraBedCount
        );
        if (!walkinInventoryResult.ok) {
          throw new Error(
            `Not enough extra persons: ${walkinExtraBedInUse} already booked across overlapping stays + ${walkinExtraBedCount} requested = ${walkinExtraBedInUse + walkinExtraBedCount}, but the hotel only has ${hotelConfig.extraBedInventory} rollaway bed(s) in inventory.`
          );
        }
      }

      // 4. + 5. Per-room-stay pricing.
      // Per MRB-07 (2026-08-02, per decision #159): each room stay is
      // priced against its own type (seasonal overrides beat weekend
      // rates, unless staff enters a manual total override below) and
      // its own occupancy. The reservation's room / breakfast /
      // extra-bed terms are the sums of the per-room allocations, so
      // every reservation total can be reconstructed exactly from the
      // stored per-room lines (the MRB-11 reporting requirement) rather
      // than divided back out heuristically. For a single-line
      // reservation each sum has one term and the math is
      // byte-equivalent to the pre-MRB-07 single-room pricing.
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the legacy `finalHasBreakfast` derivation is gone.
      // The per-stay breakfast line is 0 unless the request
      // carried a rich `breakfastSelections` payload (the
      // per-meal sum becomes `booking.breakfastTotal`).
      const walkinRoomStayPricing = walkinAssignedRooms.map((assigned, lineIdx) => {
        const lineTypeEntry = walkinTypeEntries[lineIdx];
        const lineRoomBreakdown = calculateSeasonalAwareRoomBreakdown({
          checkIn: checkInDate,
          checkOut: checkOutDate,
          roomType: assigned.data.type,
          baseRate: Number(lineTypeEntry.pricePerNight) || 0,
          weekendRate: Number(lineTypeEntry.weekendRate) || 0,
          seasonalRateOverrides,
          ...(selectedWalkinPromo
            ? {
                promotions: [selectedWalkinPromo],
                todayIso: walkinTodayIso,
                selectedPromotionId: selectedWalkinPromo.id,
                includeLinkOnly: true
              }
            : {})
        });
        // Per CHD-10 (2026-07-31, per CVQ-01): the inline
        // `actualBreakfastRate * guests * numNights` pattern
        // routes through the shared `calculateBreakfastAddOn`
        // helper. The walk-in path snapshots the admin default
        // (no per-booking override on this surface —
        // staff-created). The guest count is this room's own
        // Per BR-08 (decision #238, 2026-10-14 — close-out): the
        // legacy flat-rate `breakfastRate × numGuests × numNights`
        // derivation is gone. The walk-in / corporate flow must
        // now send the rich `breakfastSelections` shape to opt
        // in to breakfast — the create transaction reads it
        // above and stamps `breakfastTotal` onto the booking
        // doc. The per-stay breakfast line is 0 when no
        // selections are provided (the breakfast math runs
        // elsewhere in the per-meal `breakfastSelections`
        // snapshotted sum).
        //
        // Per OCT-C5 (2026-10-20): the line total is now the
        // VALIDATED selections total, attributed to the FIRST
        // room line (the selections are keyed by date × guest
        // slot, not by room — same attribution as the public
        // create path). The reservation-level `breakfastTotal`
        // below sums these per-line totals, so the two agree.
        const lineBreakfastTotal = lineIdx === 0 ? walkinBreakfastTotal : 0;
        // Per EXB-01 (2026-07-31): the extra-bed add-on term.
        // Same shape as the online-create path.
        const lineRegularExtraBedRate = walkinPerRoomExtraBeds[lineIdx].extraBedRate;
        const lineRegularExtraBedTotal = calculateExtraBedAddOn({
          extraBedCount: walkinPerRoomExtraBeds[lineIdx].extraBedCount,
          extraBedRate: lineRegularExtraBedRate,
          numNights
        });
        const walkinPromoExtraBedRate =
          lineRoomBreakdown.winningPromotion?.extraBedRateOverride !== undefined &&
          lineRoomBreakdown.winningPromotion?.extraBedRateOverride !== null
            ? Number(lineRoomBreakdown.winningPromotion.extraBedRateOverride)
            : lineRegularExtraBedRate;
        const lineExtraBedTotal = calculateExtraBedAddOn({
          extraBedCount: walkinPerRoomExtraBeds[lineIdx].extraBedCount,
          extraBedRate: walkinPromoExtraBedRate,
          numNights
        });
        return {
          roomBreakdown: lineRoomBreakdown,
          roomTotal: lineRoomBreakdown.roomSubtotal,
          breakfastTotal: lineBreakfastTotal,
          extraBedTotal: lineExtraBedTotal,
          regularExtraBedTotal: lineRegularExtraBedTotal,
          extraBedCount: walkinPerRoomExtraBeds[lineIdx].extraBedCount,
          extraBedRate: walkinPromoExtraBedRate,
          regularExtraBedRate: lineRegularExtraBedRate,
          subtotal: lineRoomBreakdown.roomSubtotal + lineBreakfastTotal + lineExtraBedTotal
        };
      });
      const roomBreakdown = walkinRoomStayPricing[0].roomBreakdown;
      const roomTotal = walkinRoomStayPricing.reduce((sum, line) => sum + line.roomTotal, 0);
      const breakfastTotal = walkinRoomStayPricing.reduce((sum, line) => sum + line.breakfastTotal, 0);
      const walkinExtraBedTotal = walkinRoomStayPricing.reduce((sum, line) => sum + line.extraBedTotal, 0);
      const subtotal = roomTotal + breakfastTotal + walkinExtraBedTotal;

      const discountType = requestedDiscountType === "senior" || requestedDiscountType === "pwd"
        ? requestedDiscountType
        : "";
      const discountPct = discountType ? 20 : 0;
      const pricingSubtotal = totalPriceOverride !== undefined && totalPriceOverride !== null
        ? Number(totalPriceOverride)
        : subtotal;
      // Per DSC-01..05 (2026-08-01, per CVQ-06): the voucher's
      // base now routes through the shared `calculateVoucherBase`
      // helper. The chain math (senior + voucher) below also
      // routes through the shared `calculateDiscountChain` helper
      // so the walk-in respects the snapshotted scope. The
      // walk-in has no member step (staff-created, no auth token),
      // so `memberPct: 0` and the chain's `memberDeduction` is
      // always 0 — byte-equivalent to the previous inline `finalTotal
      // = max(voucherBase − voucherDiscount, 0)`. When a manual
      // `totalPriceOverride` is set, the override collapses the
      // room/breakfast/extra-bed breakdown into a single
      // `pricingSubtotal`; the chain treats it as the room term
      // with breakfast + extra-bed = 0, so a broad scope sees
      // the full pricingSubtotal as the discountable base (matching
      // the previous behavior). `round: true` preserves the
      // server's per-step `Math.round(...)` wrap.
      const walkinAnyPromoMatched = walkinRoomStayPricing.some((line) => Boolean(line.roomBreakdown.winningPromotion));
      const walkinRegularExtraBedTotal = walkinRoomStayPricing.reduce((sum, line) => sum + line.regularExtraBedTotal, 0);
      const seniorPwdDiscount = Math.round(calculatePercentDiscount(pricingSubtotal, discountPct));
      const voucherBase = calculateVoucherBase(pricingSubtotal, seniorPwdDiscount);
      let voucherCode = "";
      let voucherDiscount = 0;
      let walkinVoucherMeta: { discountType: "percent" | "flat"; discountValue: number } | null = null;
      let voucherUsageUpdate: { ref: any; data: any } | null = null;

      if (requestedVoucherCode) {
        if (selectedWalkinPromo && walkinAnyPromoMatched && !selectedWalkinPromo.allowVoucherStacking && discountPct === 0) {
          throw new Error("Selected promotion cannot be combined with a voucher code.");
        }
        const formattedCode = String(requestedVoucherCode).trim().toUpperCase();
        let voucherRef = adminDb.collection("vouchers").doc(formattedCode);
        let voucherDoc = await transaction.get(voucherRef);
        if (!voucherDoc.exists) {
          const voucherQuery = adminDb.collection("vouchers").where("code", "==", formattedCode).limit(1);
          const voucherQuerySnap = await transaction.get(voucherQuery);
          if (!voucherQuerySnap.empty) {
            voucherDoc = voucherQuerySnap.docs[0];
            voucherRef = voucherDoc.ref;
          }
        }
        if (!voucherDoc.exists) throw new Error("Voucher is invalid or no longer available.");
        const voucherData = voucherDoc.data()!;
        const expiresAt = toDateOrNull(voucherData.expiresAt);
        const voucherIsValid = voucherData.isActive !== false
          && (!expiresAt || expiresAt >= new Date())
          && (voucherData.usageCap == null || Number(voucherData.usageCount || 0) < Number(voucherData.usageCap))
          // Per MRB-07 (2026-08-02, per decision #159): a
          // room-type-restricted voucher must cover EVERY room type in
          // the reservation. The voucher is applied once at reservation
          // level (per MRB-09), so accepting it while one room is
          // ineligible would silently discount a room the promo never
          // covered. For a single-room reservation this is the same
          // check as before.
          && ((voucherData.applicableRoomTypes?.length ?? 0) === 0
            || walkinAssignedRooms.every((assigned) => voucherData.applicableRoomTypes.includes(assigned.data.type)));
        if (!voucherIsValid) throw new Error("Voucher is invalid or no longer available.");
        voucherCode = formattedCode;
        walkinVoucherMeta = {
          discountType: voucherData.discountType === "percent" ? "percent" : "flat",
          discountValue: Number(voucherData.discountValue) || 0
        };
        voucherDiscount = Math.round(calculateVoucherDiscount(walkinVoucherMeta, voucherBase));
        // Per VOU-01 (2026-08-14, per the canonical spec at
        // `plan/features/VOUCHERS.md:91-93`): the increment
        // is per-child, not per-reservation. The walkin
        // schema has a single top-level `voucherCode`
        // field that applies to ALL walked-in rooms (no
        // per-line field on `WalkinRoomLineSchema`), so
        // the increment equals `walkinRoomCount`. Pre-
        // VOU-01 incremented by `+ 1` regardless of room
        // count — a 3-room walkin consumed 1 cap use
        // instead of 3.
        voucherUsageUpdate = {
          ref: voucherRef,
          data: { usageCount: Number(voucherData.usageCount || 0) + walkinRoomCount, updatedAt: new Date() }
        };
      }

      // Pricing Overrides: Use staff override if provided, otherwise standard computed.
      // Per DSC-01..05 (2026-08-01, per CVQ-06): the walk-in's
      // senior + voucher chain routes through the shared
      // `calculateDiscountChain` helper. For the broad default
      // scope, the helper's `total` is byte-equivalent to
      // `max(voucherBase − voucherDiscount, 0)`. When a manual
      // `totalPriceOverride` is in play, the override is passed
      // as the room term (breakfast + extra-bed = 0) so the
      // chain sees the override as the discountable base.
      const hasManualOverride = totalPriceOverride !== undefined && totalPriceOverride !== null;

      // Per PROMOTIONS.md §Locked Business Rules #2 & #5: never double-stack
      // Senior/PWD (2026) on top of a walk-in promotion — evaluate best-of-two.
      let effectiveWalkinDiscountType = discountType;
      let effectiveWalkinDiscountPct = discountPct;
      let walkinSeniorBeatPromo = false;
      if (selectedWalkinPromo && walkinAnyPromoMatched && !hasManualOverride) {
        const walkinRegularRoomTotal = walkinRoomStayPricing.reduce(
          (sum, line) => sum + (line.roomBreakdown.regularRoomSubtotal ?? line.roomTotal),
          0
        );
        const walkinPromoSubtotal = roomTotal + breakfastTotal + walkinExtraBedTotal;
        const walkinRegularSubtotal = walkinRegularRoomTotal + walkinRegularBreakfastTotal + walkinRegularExtraBedTotal;
        const walkinPromoVoucherAmount = walkinVoucherMeta
          ? Math.round(calculateVoucherDiscount(walkinVoucherMeta, walkinPromoSubtotal))
          : voucherDiscount;
        const walkinRegularVoucherBase = calculateVoucherBase(
          walkinRegularSubtotal,
          Math.round(calculatePercentDiscount(walkinRegularSubtotal, discountPct))
        );
        const walkinRegularVoucherAmount = walkinVoucherMeta
          ? Math.round(calculateVoucherDiscount(walkinVoucherMeta, walkinRegularVoucherBase))
          : voucherDiscount;

        if (discountPct > 0) {
          const walkinBestOfTwo = evaluateSeniorVsPromoBestOfTwo({
            promoRoomSubtotal: roomTotal,
            regularRoomSubtotal: walkinRegularRoomTotal,
            promoExtraBedTotal: walkinExtraBedTotal,
            regularExtraBedTotal: walkinRegularExtraBedTotal,
            breakfastTotal,
            promoBreakfastTotal: breakfastTotal,
            regularBreakfastTotal: walkinRegularBreakfastTotal,
            seniorPct: discountPct,
            voucherAmount: walkinRegularVoucherAmount,
            promoVoucherAmount: walkinPromoVoucherAmount,
            regularVoucherAmount: walkinRegularVoucherAmount,
            memberPct: 0,
            allowVoucherStacking: selectedWalkinPromo.allowVoucherStacking,
            allowMemberDiscountStacking: false,
            scope: snapshottedDiscountScope
          });
          if (walkinBestOfTwo.winner === "promo") {
            effectiveWalkinDiscountPct = 0;
            effectiveWalkinDiscountType = "";
            if (!selectedWalkinPromo.allowVoucherStacking) {
              voucherCode = "";
              voucherDiscount = 0;
              voucherUsageUpdate = null;
            } else {
              voucherDiscount = walkinPromoVoucherAmount;
            }
          } else {
            walkinSeniorBeatPromo = true;
            validatedWalkinBreakfast = regularValidatedWalkinBreakfast;
            voucherDiscount = walkinRegularVoucherAmount;
          }
        } else if (walkinVoucherMeta) {
          voucherDiscount = walkinPromoVoucherAmount;
        }
      }

      const walkinLineEffectiveSubtotals = walkinRoomStayPricing.map((line, idx) =>
        walkinSeniorBeatPromo
          ? (line.roomBreakdown.regularRoomSubtotal ?? line.roomTotal) +
            (idx === 0 ? walkinRegularBreakfastTotal : 0) +
            line.regularExtraBedTotal
          : line.subtotal
      );
      const effectiveWalkinPricingSubtotal = hasManualOverride
        ? pricingSubtotal
        : walkinLineEffectiveSubtotals.reduce((sum, s) => sum + s, 0);
      const walkinAllocationBasis = walkinLineEffectiveSubtotals.reduce((sum, s) => sum + s, 0);
      const allocateAcrossRoomStays = (amount: number): number[] => {
        if (walkinRoomCount === 1) return [amount];
        if (walkinAllocationBasis <= 0) {
          // Degenerate basis (an all-zero reservation): put the whole
          // amount on the first room rather than dividing by zero.
          return walkinRoomStayPricing.map((_, idx) => (idx === 0 ? amount : 0));
        }
        const shares = walkinLineEffectiveSubtotals.map((lineSub) =>
          Math.floor((amount * lineSub) / walkinAllocationBasis)
        );
        const allocated = shares.reduce((sum, share) => sum + share, 0);
        shares[0] += amount - allocated;
        return shares;
      };
      const walkinOverrideShares = hasManualOverride
        ? allocateAcrossRoomStays(Number(totalPriceOverride))
        : null;
      const walkinVoucherShares = allocateAcrossRoomStays(voucherDiscount);

      // Per DSC-01..05 (2026-08-01, per CVQ-06) + EXB-08 (2026-08-01,
      // per decision #156): each room stay runs the same chain and
      // builds the same rate breakdown the single-room walk-in built.
      // When a manual override is in play the room term collapses to
      // the allocated override and the breakfast / extra-bed add-on
      // lines are 0 (the historical manual-rate shape).
      const walkinRoomStayFinancials = walkinRoomStayPricing.map((line, lineIdx) => {
        const effectiveLineRoomTotal = walkinSeniorBeatPromo
          ? (line.roomBreakdown.regularRoomSubtotal ?? line.roomTotal)
          : line.roomTotal;
        const effectiveLineBreakfastTotal = walkinSeniorBeatPromo
          ? (lineIdx === 0 ? walkinRegularBreakfastTotal : 0)
          : line.breakfastTotal;
        const effectiveLineExtraBedTotal = walkinSeniorBeatPromo
          ? line.regularExtraBedTotal
          : line.extraBedTotal;
        const effectiveLineExtraBedRate = walkinSeniorBeatPromo
          ? line.regularExtraBedRate
          : line.extraBedRate;
        const effectiveLineRoomLines = walkinSeniorBeatPromo
          ? calculateSeasonalAwareRoomBreakdown({
              checkIn: checkInDate,
              checkOut: checkOutDate,
              roomType: walkinAssignedRooms[lineIdx].data.type,
              baseRate: Number(walkinTypeEntries[lineIdx].pricePerNight) || 0,
              weekendRate: Number(walkinTypeEntries[lineIdx].weekendRate) || 0,
              seasonalRateOverrides
            }).roomLines
          : line.roomBreakdown.roomLines;
        const linePricingSubtotal = walkinOverrideShares
          ? walkinOverrideShares[lineIdx]
          : effectiveLineRoomTotal + effectiveLineBreakfastTotal + effectiveLineExtraBedTotal;
        const lineVoucherDiscount = walkinVoucherShares[lineIdx];
        const lineChainInput = hasManualOverride
          ? {
              roomTotal: linePricingSubtotal,
              breakfastTotal: 0,
              extraBedTotal: 0,
              seniorPct: effectiveWalkinDiscountPct,
              voucherAmount: lineVoucherDiscount,
              memberPct: 0,
              scope: snapshottedDiscountScope,
              round: true
            }
          : {
              roomTotal: effectiveLineRoomTotal,
              breakfastTotal: effectiveLineBreakfastTotal,
              extraBedTotal: effectiveLineExtraBedTotal,
              seniorPct: effectiveWalkinDiscountPct,
              voucherAmount: lineVoucherDiscount,
              memberPct: 0,
              scope: snapshottedDiscountScope,
              round: true
            };
        const lineChainResult = calculateDiscountChain(lineChainInput);
        const lineTotal = lineChainResult.total;
        return {
          ...line,
          roomTotal: effectiveLineRoomTotal,
          breakfastTotal: effectiveLineBreakfastTotal,
          extraBedTotal: effectiveLineExtraBedTotal,
          extraBedRate: effectiveLineExtraBedRate,
          pricingSubtotal: linePricingSubtotal,
          voucherDiscount: lineVoucherDiscount,
          totalPrice: lineTotal,
          revenueAllocation: assertBookingRevenueAllocationInvariant(
            {
              roomNet: hasManualOverride ? linePricingSubtotal : effectiveLineRoomTotal,
              breakfastNet: hasManualOverride ? 0 : effectiveLineBreakfastTotal,
              addOnNet:
                (hasManualOverride ? 0 : effectiveLineExtraBedTotal) +
                (lineIdx === 0 ? walkinOtherAddOnTotal : 0),
              deductionNet: lineChainResult.seniorDeduction + lineChainResult.voucherDeduction,
              totalNet:
                round2(lineTotal) + (lineIdx === 0 ? walkinOtherAddOnTotal : 0)
            },
            round2(lineTotal) + (lineIdx === 0 ? walkinOtherAddOnTotal : 0)
          ),
          rateBreakdown: buildRateBreakdown({
            roomLines: hasManualOverride
              ? [{
                  source: "manual",
                  label: "Manual front-desk rate",
                  startDate: checkIn,
                  endDate: checkOut,
                  nights: numNights,
                  nightlyRate: numNights > 0 ? Math.round(linePricingSubtotal / numNights) : linePricingSubtotal,
                  subtotal: linePricingSubtotal
                }]
              : effectiveLineRoomLines,
            roomSubtotal: hasManualOverride ? linePricingSubtotal : effectiveLineRoomTotal,
            breakfastTotal: hasManualOverride ? 0 : effectiveLineBreakfastTotal,
            extraBedTotal: hasManualOverride ? 0 : effectiveLineExtraBedTotal,
            extraBedCount: line.extraBedCount,
            extraBedRate: effectiveLineExtraBedRate,
            discountType: effectiveWalkinDiscountType,
            discountPct: effectiveWalkinDiscountPct,
            seniorDiscountAmount: lineChainResult.seniorDeduction,
            voucherDiscount: lineVoucherDiscount,
            memberDiscountPct: 0,
            memberDiscountAmount: lineChainResult.memberDeduction,
            finalTotal: lineTotal
          })
        };
      });

      finalTotalPrice = walkinRoomStayFinancials.reduce((sum, line) => sum + line.totalPrice, 0);
      // The primary room's breakdown stays under the historical name
      // for the downstream single-room code (response payload +
      // confirmation email); the write loop below stamps each room's
      // own breakdown onto its own booking doc.
      const rateBreakdown = walkinRoomStayFinancials[0].rateBreakdown;

      // 6. Generate Reference Number
      const { todayStr, todayCompact } = getManilaDateInfo();
      const counterRef = adminDb.collection("counters").doc(`bookings-${todayStr}`);
      const counterDoc = await transaction.get(counterRef);
      let sequence = 1;
      if (counterDoc.exists) {
        sequence = (counterDoc.data()?.count || 0) + 1;
      }

      // Per H3 (hardening batch 2026-06-26): sequence
      // width is now 5 digits. Mirrors the shared
      // `generateBookingRef` helper; the inline form is
      // kept here so the counter transaction + the ref
      // share the same scope.
      // Per MRB-07 (2026-08-02, per decision #159): every room stay is
      // its own booking with its own guest-facing reference, so the
      // daily counter advances by N and the reservation consumes N
      // consecutive sequence numbers. Reusing one ref across the N
      // rooms would make the guest-facing ref ambiguous and break the
      // "booking ref + email" lookup contract, which assumes a ref
      // identifies exactly one room stay. For N=1 the counter advances
      // by one, byte-equivalent to the pre-MRB-07 behavior.
      const walkinBookingRefs = walkinAssignedRooms.map(
        (_, lineIdx) => `${config.bookingRefPrefix || "SI"}-${todayCompact}-${String(sequence + lineIdx).padStart(5, "0")}`
      );
      const bookingRef = walkinBookingRefs[0];
      finalBookingRef = bookingRef;
      // Per MRB-02.x (2026-08-02, per decision #164): mint
      // the public reservation ref (`R-YYYYMMDD-NNNNN`) in
      // the same transaction so it shares the same `now` +
      // counter transaction as the booking ref. The
      // reservation ref uses the FIRST sequence number the
      // reservation consumed (the counter is global, not
      // per-reservation). Captured at function scope so the
      // post-transaction success response can echo it back.
      finalReservationRef = `R-${todayCompact}-${String(sequence).padStart(5, "0")}`;

      // 7. Prepare Document Fields
      const guestName = `${guestDetails.firstName.trim()} ${guestDetails.lastName.trim()}`;
      
      newBooking = {
        bookingRef,
        roomId,
        roomNumber: roomData.roomNumber,
        roomType: roomData.type,
        guestName,
        guestEmail: guestDetails.email.trim().toLowerCase(),
        guestPhone: guestDetails.phone.trim(),
        numGuests: guests,
        // Per CHD-01 (2026-08-01, per decision #144):
        // walk-in staff-created split. The schema accepts
        // the fields (validated inside the transaction to
        // `numAdults + numChildren === guests`), and the
        // booking doc stores both. The room type's
        // `maxChildren` is enforced inside the transaction
        // (CHD-04).
        numAdults: walkinNumAdults,
        numChildren: walkinNumChildren,
        checkIn: Timestamp.fromDate(checkInDate),
        checkOut: Timestamp.fromDate(checkOutDate),
        numNights,
        ratePerNight: typeBaseRate,
        totalPrice: finalTotalPrice,
        rateBreakdown,
        originalTotalPrice: effectiveWalkinPricingSubtotal,
        // Per H2 (hardening batch 2026-06-26): see the
        // matching field in `handleCreateBooking`. The
        // walkin flow writes a token too so the email
        // magic link works the same way for walkins
        // (reception sends it manually to the guest's
        // email).
        lookupToken: generateLookupToken(),
        discountType: effectiveWalkinDiscountType,
        discountPct: effectiveWalkinDiscountPct,
        discountIdPhotoUrl: null,
        discountVerified: Boolean(effectiveWalkinDiscountType),
        discountVerifiedBy: effectiveWalkinDiscountType ? (req.staff.uid || "staff") : null,
        discountRejected: false,
        discountRejectedBy: null,
        discountRejectionReason: "",
        voucherCode,
        voucherDiscount,
        ...(selectedWalkinPromo && walkinAnyPromoMatched && !walkinSeniorBeatPromo
          ? {
              appliedPromotion: buildAppliedPromotionSnapshot({
                promo: selectedWalkinPromo,
                regularRoomSubtotal: walkinRoomStayPricing.reduce(
                  (s, p) => s + (p.roomBreakdown.regularRoomSubtotal ?? p.roomTotal),
                  0
                ),
                promoRoomSubtotal: walkinRoomStayPricing.reduce((s, p) => s + p.roomTotal, 0)
              }),
              regularRoomSubtotal: walkinRoomStayPricing.reduce(
                (s, p) => s + (p.roomBreakdown.regularRoomSubtotal ?? p.roomTotal),
                0
              )
            }
          : {}),
        isCorporate: false,
        corporateCode: "",
        companyName: "",
        specialRequests: guestDetails.requests || "",
        // Per the intercom-verify-guest permanent fix
        // (2026-08-21): walk-in bookings now persist the same
        // structured `guestDetails` as the online flow so the
        // intercom verifier has a real `lastName` to match
        // against — see the matching block on the online path.
        guestDetails: {
          firstName: guestDetails.firstName.trim(),
          lastName: guestDetails.lastName.trim(),
          email: guestDetails.email.trim().toLowerCase(),
          phone: guestDetails.phone.trim()
        },
        status: status || "confirmed",
        paymentMethod,
        // Per BF-45 (booking-flow audit 2026-06-26): walkin
        // bookings start without a payment proof; write `null`
        // (not `""`) so the canonical "absent" value is
        // consistent with the online flow.
        paymentProofUrl: null,
        // Per NBS-02 (2026-07-31): source is now selected by the
        // desk from the configured list; the note is derived from
        // it so a phone / Agoda / Facebook booking no longer ships
        // with a note claiming it was created at the desk.
        source: resolvedSource,
        notes: deriveSourceNote(resolvedSource),
        handledBy: req.staff.uid || "staff",
        // Per ATR-04 (2026-11-20, `plan/features/AUDIT-TRAIL.md`):
        // the booking's CREATOR stamp — written ONCE here and NEVER
        // overwritten by any later write. It answers the owner's
        // first question: "kinsay nag walkin book?".
        //
        // A walk-in has a staff member behind it, so the stamp is
        // that member's uid (the public online path stamps the
        // literal `"guest"` instead).
        createdBy: req.staff.uid || "staff",
        createdByName: walkinStaffName,
        memberId: null,
        pointsRedeemed: 0,
        pointsRedeemedValue: 0,
        pointsRedeemedBy: null,
        pointsRedeemedAt: null,
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the legacy `breakfastRate: number` write is
        // removed from the walk-in booking doc. Walk-ins
        // that want breakfast must send the rich
        // `breakfastSelections` shape — the per-meal sum
        // becomes `booking.breakfastTotal` via the
        // `calculateBreakfastMealsTotal` helper. The
        // `finalHasBreakfast` derivation above is now
        // dead; the variable is retained only as a
        // type-system placeholder for downstream
        // consumers.
        // Per CHD-10 (2026-07-31, per CVQ-01): the snapshotted
        // "include children in breakfast" flag. Same shape as
        // the online-create path; walk-in + corporate inquiry
        // surfaces don't expose a per-booking override.
        // Per EXB-01 (2026-07-31): the snapshotted extra-bed
        // count + rate for the walk-in (which also covers the
        // corporate inquiry conversion). Same shape as the
        // online-create path.
        extraBedCount: walkinExtraBedCount,
        extraBedRate: walkinExtraBedRate,
        // Per DSC-01..05 (2026-08-01, per CVQ-06): the snapshotted
        // per-class discount scope. Same shape as the online-create
        // path; legacy walk-ins without the field read as the broad
        // default on reschedule / discount rejection.
        discountScopeSnapshot: snapshottedDiscountScope,
        guestIdPhotoUrl: null,
        guestRegistration: null,
        // Per OCT-C5 (2026-10-20, audit
        // `plan/project/AUDIT-OCTOBER-2026.md`): the walk-in now
        // PERSISTS the validated breakfast selections instead of
        // discarding them. The pre-fix code wrote a hard-coded
        // `breakfastSelections: {}` here, so the desk's meals
        // vanished — no breakfast was served, the kitchen list
        // was empty, and the hotel was never charged.
        //
        // `validatedWalkinBreakfast.entries` is the server-
        // validated map (catalog price + name, NOT the client's),
        // so the same price-authority rule as the public create
        // path applies. `null` (the desk picked no meals) writes
        // an empty map, matching the public path's "explicit
        // opt-out" shape.
        breakfastSelections: validatedWalkinBreakfast?.entries ?? {},
        // Per BR-07-P0 (2026-10-22): the denormalized
        // `hasAnyBreakfast` flag. The walk-in path NEVER wrote
        // it, so every walk-in booking shipped without the flag
        // — and the kitchen-list query filtered on
        // `where("hasAnyBreakfast", "==", true)`, so the chef's
        // sheet was empty on every service date (the only
        // bookings in production were walk-ins).
        //
        // The kitchen list no longer reads the flag (the
        // authoritative signal is a non-empty
        // `breakfastSelections` map), but the flag is still
        // written here so the denormalization stops drifting
        // for NEW bookings — the public create path and the
        // reschedule path already write it.
        //
        // `true` when the desk recorded at least one meal;
        // `false` for the explicit "no breakfast" opt-out
        // (same semantics as the public create path's
        // `validatedBreakfastSelections.hasAny`).
        hasAnyBreakfast: Object.keys(validatedWalkinBreakfast?.entries ?? {}).length > 0,
        // Per BR-03 (2026-10-12, decision #232): the denormalized
        // `breakfastTotal` field — the future-proof snapshot for
        // the BR-04 Manage Breakfast page + the kitchen list +
        // reports. The walk-in previously omitted the field
        // entirely, so a reader could not tell "no breakfast"
        // from "breakfast that was never recorded".
        breakfastTotal: breakfastTotal,
        // Per BR-12.1 (2026-10-15, decision #247): the other
        // add-ons the desk selected. See the
        // `otherAddOnSelections` handling above — these were
        // dropped on the floor before this fix.
        ...(walkinOtherAddOnSelections
          ? {
              otherAddOnSelections: walkinOtherAddOnSelections,
              otherAddOnTotal: walkinOtherAddOnTotal,
              hasAnyOtherAddOns: true
            }
          : {}),
        cancellationReason: "",
        linkedInquiryId: linkedInquiryId || null,
        ...(validatedTestRunId
          ? { isTestData: true, testRunId: validatedTestRunId, testRunName: validatedTestRunName, testRunEnvironment: validatedTestRunEnvironment }
          : {}),
        // Per MRB-02.x (2026-08-02, per decision #164): the
        // reservation header linkage. Same shape as the
        // public path — `reservationId` is the
        // (auto-minted or preallocated) UUID, the three
        // compatibility copies are denormalized
        // projections for fast admin search/display. The
        // single-room walk-in case is `position: 1` /
        // `roomCount: 1`; MRB-06's N>1 generalization
        // will assign sequential positions.
        reservationId: effectiveReservationId,
        reservationRef: finalReservationRef,
        reservationPosition: 1,
        reservationRoomCount: 1,
        createdAt: new Date(),
        updatedAt: new Date()
      };

      // Per MRB-02.x (2026-08-02, per decision #164):
      // create the reservation header in the SAME
      // transaction as the child booking. The header owns
      // the public ref + the lead booker + the
      // source / corporate context + the money state (the
      // walk-in has no `pending` → `confirmed` flip — it
      // lands on `confirmed` or `checked-in` directly) +
      // the snapshotted discount scope + the request
      // fingerprint. The header's `paymentStatus`
      // reflects the child status at commit time
      // (`awaiting-payment` for `pending`, the resolved
      // status otherwise). Walk-in callers don't have a
      // member-from-Authorization-token path, so
      // `memberId: null` + `memberDiscountPct: 0` (same
      // shape as the public path's anonymous branch).
      // Per CRL-05 (2026-08-02): compile the cancellation policy snapshot
      const cancellationPolicySnapshot = createCancellationPolicySnapshot({
        websiteContent,
        hotelConfig,
        checkInDateKey: checkIn,
        corporateCodeData: null
      });

      const newReservation = {
        id: effectiveReservationId,
        reservationRef: finalReservationRef,
        leadGuestName: guestName,
        // Per the intercom-verify-guest permanent fix
        // extension (2026-08-21, add-room-to-reservation):
        // mirrors the online reservation header — see the
        // matching block above. The walk-in flow carries
        // the structured name through to subsequent
        // add-room writes the same way.
        leadGuestDetails: {
          firstName: guestDetails.firstName.trim(),
          lastName: guestDetails.lastName.trim(),
          email: guestDetails.email.trim().toLowerCase(),
          phone: guestDetails.phone.trim()
        },
        cancellationPolicySnapshot,
        leadGuestEmail: guestDetails.email.trim().toLowerCase(),
        leadGuestPhone: guestDetails.phone.trim(),
        memberId: null,
        checkIn: Timestamp.fromDate(checkInDate),
        checkOut: Timestamp.fromDate(checkOutDate),
        numNights,
        originalSubtotal: pricingSubtotal,
        discountScopeSnapshot: snapshottedDiscountScope,
        subtotal: pricingSubtotal,
        totalPrice: finalTotalPrice,
        // Per MRB-11 (2026-08-03, per decision #177):
        // the aggregate revenue allocation (sum of
        // the N per-line allocations). Reports reads
        // this for fast reservation-level revenue
        // stream totals; the invariant
        // `aggregateRoomNet + aggregateBreakfastNet + aggregateAddOnNet - aggregateDeductionNet === aggregateTotalNet`
        // holds by construction (each line already
        // passed the invariant at the per-line map).
        aggregateRevenueAllocation: assertBookingRevenueAllocationInvariant(
          {
            roomNet: walkinRoomStayFinancials.reduce(
              (sum, line) =>
                sum +
                (Number((line.revenueAllocation as any)?.roomNet) || 0),
              0
            ),
            breakfastNet: walkinRoomStayFinancials.reduce(
              (sum, line) =>
                sum +
                (Number((line.revenueAllocation as any)?.breakfastNet) || 0),
              0
            ),
            addOnNet: walkinRoomStayFinancials.reduce(
              (sum, line) =>
                sum +
                (Number((line.revenueAllocation as any)?.addOnNet) || 0),
              0
            ),
            deductionNet: walkinRoomStayFinancials.reduce(
              (sum, line) =>
                sum +
                (Number((line.revenueAllocation as any)?.deductionNet) || 0),
              0
            ),
            totalNet: round2(finalTotalPrice + walkinOtherAddOnTotal)
          },
          round2(finalTotalPrice + walkinOtherAddOnTotal)
        ),
        source: "walk-in",
        isCorporate: false,
        corporateCode: "",
        companyName: "",
        voucherCode,
        memberDiscountPct: 0,
        // Walk-in lands on `confirmed` or `checked-in`
        // directly (no `pending` hold). The header
        // mirrors the child's resolved status so a
        // future read doesn't have to fan out to every
        // child to derive the reservation-level money
        // state. `awaiting-payment` is reserved for the
        // `pending` child status the public create uses
        // — the walk-in never lands on that state, so
        // the header carries the resolved label
        // directly.
        paymentStatus: (status === "checked-in" ? "in-house" : "confirmed"),
        paymentMethod,
        paymentProofUrl: null,
        paymentProofPath: null,
        termsAccepted: true,
        termsAcceptedAt: now,
        termsVersion: DEFAULT_TERMS_VERSION,
        privacyAccepted: true,
        privacyAcceptedAt: now,
        privacyVersion: DEFAULT_TERMS_VERSION,
        // Per BAR-02 (2026-08-08, per decision #203): the
        // five aggregate counter fields are no longer
        // written to the reservation header. Consumers
        // derive them via `deriveReservationCounters` at
        // read time. Pre-BAR-02 the walkin path mirrored
        // the public create path's init (the "all
        // checked-in" branch was the historical quirk
        // for instant-walkin check-in).
        // Walk-ins have no auto-expiry hold (the staff is
        // creating the booking, not waiting on a guest
        // action) — `null` mirrors the public path's
        // `payment-uploaded` case.
        holdExpiresAt: null,
        // Per MRB-07 (2026-08-02, per decision #159): the stored
        // fingerprint is built by the same hoisted builder the
        // idempotency check above used, so a replay of an N-room
        // walk-in compares like for like.
        requestFingerprint: buildWalkinFingerprint(guestName),
        // Per MRB-14 (2026-08-03, per decision #180 —
        // proposed): the actual range snapshot. Walk-ins
        // create all N children in the same transaction
        // with the same dates, so `isDivergent` is
        // `false` by construction. The reschedule +
        // add-room paths use `computeReservationActualDateRange`
        // to recompute on every child mutation.
        actualDateRange: {
          earliestCheckIn: checkInDate,
          latestCheckOut: checkOutDate,
          isDivergent: false
        },
        createdAt: now,
        updatedAt: now,
        // Per ETR-23 (2026-11-19): the test-run stamp on the
        // RESERVATION HEADER — same reason as the public create
        // path: the run's cleanup deletes the tagged child bookings,
        // so the header must carry the same classification or it
        // survives as an orphan reservation (with its canonical
        // ledger under it) after the cleanup.
        //
        // Placed BEFORE `createdBy` for the same reason as the
        // public path — the MRB-14 guard pins the header's literal
        // shape, so the new field moves rather than the guard.
        ...(validatedTestRunId
          ? { isTestData: true, testRunId: validatedTestRunId, testRunName: validatedTestRunName, testRunEnvironment: validatedTestRunEnvironment }
          : {}),
        createdBy: "staff"
      };
      transaction.set(reservationDocRef, newReservation);

      // Auto update room status if immediate check-in.
      // Per MRB-07 (2026-08-02, per decision #159): every room in the
      // reservation is occupied by an immediate check-in, not just the
      // primary one.
      if (status === "checked-in") {
        for (const assigned of walkinAssignedRooms) {
          transaction.update(assigned.ref, { status: "occupied" });
        }
      }

      // Per MRB-07 (2026-08-02, per decision #159): the counter
      // advances past every sequence number this reservation consumed.
      if (counterDoc.exists) {
        transaction.update(counterRef, { count: sequence + walkinRoomCount - 1 });
      } else {
        transaction.set(counterRef, { count: walkinRoomCount });
      }
      if (voucherUsageUpdate) transaction.update(voucherUsageUpdate.ref, voucherUsageUpdate.data);
      // Per PRM-11 (Promotions Phase 2): transactionally increment `usageCount`
      // on the applied walk-in promotion (skipped when staff overrode total price).
      if (selectedWalkinPromo && walkinAnyPromoMatched && !walkinSeniorBeatPromo && !hasManualOverride) {
        const nextWalkinPromoUsage =
          Math.max(0, Math.floor(Number(selectedWalkinPromo.usageCount || 0))) + 1;
        transaction.update(
          adminDb.collection("promotions").doc(selectedWalkinPromo.id),
          { usageCount: nextWalkinPromoUsage, updatedAt: Timestamp.now() }
        );
      }
      if (staffHoldRef) {
        transaction.update(staffHoldRef, {
          status: "consumed",
          consumedAt: now,
          updatedAt: now,
          reservationId: effectiveReservationId
        });
      }
      // Per MRB-07 (2026-08-02, per decision #159): write one
      // `bookings/{id}` doc per room stay. The first room uses the
      // client's preallocated `bookingId` (the historical contract);
      // rooms 2..N auto-mint fresh ids. Each doc carries its own room,
      // occupancy, extra-bed snapshot, rate breakdown, money
      // allocation, reference, lookup token, and 1-indexed
      // `reservationPosition`; everything else is shared reservation
      // context spread from `newBooking`. For N=1 the loop runs once
      // and writes exactly the doc the pre-MRB-07 code wrote.
      const {
        appliedPromotion: _walkinAppliedPromo,
        regularRoomSubtotal: _walkinRegularSubtotal,
        ...walkinBookingBase
      } = newBooking as any;
      for (let lineIdx = 0; lineIdx < walkinRoomCount; lineIdx++) {
        const assigned = walkinAssignedRooms[lineIdx];
        const lineFinancials = walkinRoomStayFinancials[lineIdx];
        const lineMatchedPromo = Boolean(walkinRoomStayPricing[lineIdx].roomBreakdown.winningPromotion);
        const perRoomBookingDocRef = lineIdx === 0
          ? bookingDocRef
          : adminDb.collection("bookings").doc();
        transaction.set(perRoomBookingDocRef, {
          ...walkinBookingBase,
          bookingRef: walkinBookingRefs[lineIdx],
          roomId: assigned.roomId,
          roomNumber: assigned.data.roomNumber,
          roomType: assigned.data.type,
          numGuests: assigned.numAdults + assigned.numChildren,
          numAdults: assigned.numAdults,
          numChildren: assigned.numChildren,
          extraBedCount: lineFinancials.extraBedCount,
          extraBedRate: lineFinancials.extraBedRate,
          ratePerNight: Number(walkinTypeEntries[lineIdx].pricePerNight) || 0,
          totalPrice: lineFinancials.totalPrice,
          originalTotalPrice: lineFinancials.pricingSubtotal,
          rateBreakdown: lineFinancials.rateBreakdown,
          ...(selectedWalkinPromo && lineMatchedPromo && !walkinSeniorBeatPromo && !hasManualOverride
            ? {
                appliedPromotion: buildAppliedPromotionSnapshot({
                  promo: selectedWalkinPromo,
                  regularRoomSubtotal:
                    walkinRoomStayPricing[lineIdx].roomBreakdown.regularRoomSubtotal ??
                    walkinRoomStayPricing[lineIdx].roomTotal,
                  promoRoomSubtotal: walkinRoomStayPricing[lineIdx].roomTotal,
                  seniorBestOfTwoWinner: null
                }),
                regularRoomSubtotal:
                  walkinRoomStayPricing[lineIdx].roomBreakdown.regularRoomSubtotal ??
                  walkinRoomStayPricing[lineIdx].roomTotal
              }
            : {}),
          // Per MRB-11 (2026-08-03, per decision #177):
          // the per-line revenue allocation. Computed
          // above in the `walkinRoomStayFinancials` map;
          // the invariant `room + breakfast + addOn - deduction === total`
          // was already asserted when the value was
          // built, so the write here is straight-through.
          revenueAllocation: lineFinancials.revenueAllocation,
          reservationPosition: lineIdx + 1,
          reservationRoomCount: walkinRoomCount,
          // Each room stay gets its own lookup token so its magic link
          // resolves to that room independently.
          lookupToken: lineIdx === 0 ? (newBooking as any).lookupToken : generateLookupToken()
        });

        // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
        // forensic audit row for the walk-in. One row per created
        // child booking — the walk-in creates N children (one per
        // room line) in this transaction, and each is a real booking
        // the trail must point at.
        //
        // The values recorded are stay facts + money only — never the
        // guest's name, email, phone or the `guestDetails` object.
        // (`leadGuestName` / `leadGuestEmail` / `leadGuestPhone` are
        // NOT on the shared redaction list, so a whole-document
        // snapshot would have leaked them. The rows are built from an
        // explicit, minimal field list instead.)
        const walkinAuditEntry = buildServerAuditEntry({
          actor: serverAuditActor(req.staff, walkinStaffName),
          action: "bookings.create-walkin",
          targetId: perRoomBookingDocRef.id,
          targetLabel: `${walkinBookingRefs[lineIdx]}`,
          before: null,
          after: {
            status: newBooking.status,
            roomId: assigned.roomId,
            roomNumber: String(assigned.data.roomNumber || ""),
            roomType: String(assigned.data.type || ""),
            checkIn: checkInDate.toISOString(),
            checkOut: checkOutDate.toISOString(),
            numGuests: assigned.numAdults + assigned.numChildren,
            totalPrice: lineFinancials.totalPrice,
            source: "walk-in"
          },
          changedFields: [
            "status",
            "roomId",
            "roomNumber",
            "roomType",
            "checkIn",
            "checkOut",
            "numGuests",
            "totalPrice",
            "source",
            "createdAt",
            "updatedAt"
          ],
          timestamp: now
        });
        if (walkinAuditEntry) stageServerAuditRow(transaction, walkinAuditEntry);
      }
      // Per PEX-03 (2026-08-01, per decision #147): same
      // in-transaction retirement as handleCreateBooking. The
      // walk-in covers a corner case the cron may not have
      // processed yet (a stale expired hold from yesterday),
      // so the walk-in handler can move first.
      for (const retirement of expiredHoldRetirements) {
        transaction.update(retirement.ref, {
          status: "cancelled",
          cancellationReason: EXPIRED_HOLD_CANCELLATION_REASON,
          // Per CRL-02 (2026-08-02): the in-transaction retirement
          // is a server-initiated cancellation, so the audit
          // metadata is `cancelledBy: "system"` +
          // `cancellationSource: "system"`. The canonical
          // EXPIRED_HOLD_CANCELLATION_REASON stays as the reason
          // string — CRL-02 adds the parallel discriminator, it
          // does not replace the existing one. Reports + emails
          // can switch on either field.
          cancelledBy: "system",
          cancellationSource: "system",
          cancelledAt: now,
          updatedAt: now
        });
      }
    });

    const resolvedStatus = status || "confirmed";
    if (resolvedStatus === "confirmed" && newBooking) {
      try {
        await sendBookingTrigger("booking-confirmed", { ...newBooking, status: "confirmed" });
      } catch (emailErr) {
        console.error("Failed to send walk-in booking confirmation email:", emailErr);
      }
    }

    // Per PEX-05 (2026-08-01, per decision #147): same
    // per-retirement email send as handleCreateBooking. Best-effort,
    // outside the transaction. A walk-in that displaces a stale
    // expired hold should still email the original guest so they
    // know the hold lapsed (the email carries the rebook path).
    for (const retirement of expiredHoldRetirements) {
      if (!retirement.guestEmail) continue;
      try {
        await sendBookingTrigger("booking-cancelled", {
          bookingRef: retirement.bookingRef,
          guestEmail: retirement.guestEmail,
          source: "online",
          notes: "Held until " + (retirement.holdExpiresAt ? retirement.holdExpiresAt.toISOString() : "unknown")
            + " — your reservation has been released. Please rebook at /book to choose new dates."
        });
      } catch (expiredEmailErr) {
        console.error("Failed to send walk-in retired-hold email for", retirement.bookingRef, expiredEmailErr);
      }
    }

    // Per Phase 12 — Notification Center (decision #120):
    // persist a `notifications` doc for the bell panel so
    // the front desk can see the walk-in booking in the
    // persistent event log. The room number + booking ref
    // are denormalized. The notification type is `booking`
    // for both online + walk-in (status here is `confirmed`
    // or `checked-in`, but the bell surfaces both).
    //
    // Per NC-01 (post-ship review 2026-07-15): awaited
    // before `res.json()` so Vercel does not freeze the
    // instance and drop the doc. Safe — the helper never
    // throws.
    if (newBooking) {
      await writeNotification({
        type: "booking",
        title: `New walk-in booking — ${finalBookingRef} (Room ${newBooking.roomNumber})`,
        entityType: "booking",
        entityId: bookingId,
        roomNumber: newBooking.roomNumber,
        bookingRef: finalBookingRef
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        bookingId,
        bookingRef: finalBookingRef,
        // Per MRB-02.x (2026-08-02, per decision #164):
        // echo the reservation linkage in the walk-in
        // success payload. Symmetric with the public
        // path so a future walk-in modal that wants to
        // display the group ref / open the booking in
        // the admin view can deep-link to
        // `/manage?reservation=<id>`. The replay path
        // (set inside the transaction) carries
        // `idempotentReplay: true`; the fresh create
        // path stamps `false`.
        reservationId: effectiveReservationId,
        reservationRef: finalReservationRef,
        idempotentReplay: Boolean((newBooking as any)?.idempotentReplay),
        totalPrice: finalTotalPrice,
        rateBreakdown: newBooking?.rateBreakdown ?? null
      }
    });

  } catch (error: any) {
    console.error("Walk-in booking creation failed:", error);
    // Per MRB-02.x (2026-08-02, per decision #164):
    // symmetric with `handleCreateBooking` — the same
    // reservation-level error mappings. The walk-in's
    // conflict path is theoretically unreachable from
    // the desk UI (walk-in callers don't currently
    // preallocate `reservationId`, so each request
    // auto-mints a fresh id), but the contract is
    // symmetric with the public path so a future
    // walk-in client that does preallocate rides the
    // same idempotency.
    const errorMessage = typeof error?.message === "string" ? error.message : "";
    let status: number;
    if (
      errorMessage === "Room no longer available"
      || errorMessage === ROOM_NOT_READY_PREVIOUS_GUEST_ERROR
    ) {
      status = 409;
    } else if (errorMessage === "RESERVATION_ID_FINGERPRINT_CONFLICT") {
      status = 409;
    } else if (errorMessage === "RESERVATION_HEADER_WITHOUT_CHILD") {
      status = 500;
    } else if (
      // Per OCT-C5 (2026-10-20): the walk-in now validates the
      // desk's breakfast selections + other add-ons, so its
      // validation failures must reach the desk as 400s with a
      // human message — not 500s. Symmetric with the public
      // create path's `BreakfastSelectionValidationError`
      // mapping at :4373.
      error.name === "BreakfastSelectionValidationError"
      || errorMessage === OTHER_ADDON_NOT_AVAILABLE_ERROR
    ) {
      status = (typeof error.status === "number" && error.status > 0) ? error.status : 400;
    } else {
      status = 500;
    }
    return res.status(status).json({
      success: false,
      error: errorMessage || "An unexpected error occurred during walk-in booking creation."
    });
  }
}

export async function handleApplyBookingDiscount(req: any, res: any) {
  const bookingId = String(req.body?.bookingId || "").trim();
  const requestedDiscountType = req.body?.discountType;
  const requestedVoucherCode = String(req.body?.voucherCode || "").trim().toUpperCase();
  if (!bookingId || !requestedDiscountType && !requestedVoucherCode) {
    return res.status(400).json({ success: false, error: "Choose a government discount or enter a voucher code." });
  }
  if (requestedDiscountType && requestedDiscountType !== "senior" && requestedDiscountType !== "pwd") {
    return res.status(400).json({ success: false, error: "Invalid government discount type." });
  }

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);
  // Captured BEFORE the transaction so the row and the booking's
  // `updatedAt` agree to the millisecond, and so a transaction
  // retry does not move the clock.
  const now = new Date();

  try {
    let result: Record<string, any> = {};
    await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(bookingId);
      const bookingSnap = await transaction.get(bookingRef);
      if (!bookingSnap.exists) throw new Error("Booking not found.");
      const booking = bookingSnap.data()!;
      if (!["pending", "payment-uploaded", "payment-confirmed", "confirmed", "checked-in"].includes(booking.status)) {
        throw new Error("Discounts and vouchers cannot be applied after checkout or cancellation.");
      }
      if (booking.discountType || booking.voucherCode) {
        throw new Error("This booking already has a discount or voucher. Existing grants cannot be replaced from this action.");
      }

      const breakdown = booking.rateBreakdown as BookingRateBreakdown | undefined;
      const storedOriginalTotal = Number(booking.originalTotalPrice);
      const breakdownSubtotal = Number(breakdown?.roomSubtotal || 0)
        + (breakdown?.addOns || []).reduce((sum, line) => sum + Number(line.amount || 0), 0);
      const storedTotalPrice = Number(booking.totalPrice);
      const subtotal = booking.originalTotalPrice !== null
        && booking.originalTotalPrice !== undefined
        && Number.isFinite(storedOriginalTotal)
        && storedOriginalTotal >= 0
        ? storedOriginalTotal
        : breakdown && Number.isFinite(breakdownSubtotal) && breakdownSubtotal > 0
          ? breakdownSubtotal
          : storedTotalPrice;
      if (!Number.isFinite(subtotal) || subtotal < 0) throw new Error("Booking pricing data is incomplete.");

      const discountType = requestedDiscountType === "senior" || requestedDiscountType === "pwd" ? requestedDiscountType : "";
      const discountPct = discountType ? 20 : 0;
      // Per DSC (2026-07-31): the percentage step and the clamped
      // `subtotal − senior` subtraction now route through the shared
      // `calculatePercentDiscount` + `calculateVoucherBase` helpers.
      // Byte-equivalent output: same `Math.round` wrap, same clamp.
      const seniorPwdDiscount = Math.round(calculatePercentDiscount(subtotal, discountPct));
      const voucherBase = calculateVoucherBase(subtotal, seniorPwdDiscount);
      let voucherDiscount = 0;
      let voucherCode = "";
      let voucherRef: FirebaseFirestore.DocumentReference | null = null;
      let voucherUsageCount = 0;

      if (requestedVoucherCode) {
        voucherRef = adminDb.collection("vouchers").doc(requestedVoucherCode);
        let voucherSnap = await transaction.get(voucherRef);
        if (!voucherSnap.exists) {
          const querySnap = await transaction.get(adminDb.collection("vouchers").where("code", "==", requestedVoucherCode).limit(1));
          if (!querySnap.empty) {
            voucherSnap = querySnap.docs[0];
            voucherRef = voucherSnap.ref;
          }
        }
        if (!voucherSnap.exists) throw new Error("Voucher is invalid or no longer available.");
        const voucher = voucherSnap.data()!;
        const expiresAt = toDateOrNull(voucher.expiresAt);
        const valid = voucher.isActive !== false
          && (!expiresAt || expiresAt >= new Date())
          && (voucher.usageCap == null || Number(voucher.usageCount || 0) < Number(voucher.usageCap))
          && ((voucher.applicableRoomTypes?.length ?? 0) === 0 || voucher.applicableRoomTypes.includes(booking.roomType));
        if (!valid) throw new Error("Voucher is invalid or no longer available.");
        voucherCode = requestedVoucherCode;
        voucherUsageCount = Number(voucher.usageCount || 0) + 1;
        voucherDiscount = Math.round(calculateVoucherDiscount({
          discountType: voucher.discountType === "percent" ? "percent" : "flat",
          discountValue: Number(voucher.discountValue) || 0
        }, voucherBase));
      }

      // Per DSC (2026-07-31): the post-voucher clamp and the member-step
      // percentage now route through the shared `calculateVoucherBase` +
      // `calculatePercentDiscount` helpers. Byte-equivalent output: same
      // `Math.max(..., 0)` clamp, same `Math.round` wrap.
      const afterVoucher = calculateVoucherBase(voucherBase, voucherDiscount);
      const memberDiscountPct = Number(booking.memberDiscountPct || 0);
      const memberDiscount = Math.round(calculatePercentDiscount(afterVoucher, memberDiscountPct));
      const pointsValue = Number(booking.pointsRedeemedValue || 0);
      const totalPrice = Math.max(afterVoucher - memberDiscount - pointsValue, 0);
      const rateBreakdown = buildRateBreakdown({
        roomLines: breakdown?.roomLines || [],
        roomSubtotal: Number(breakdown?.roomSubtotal || subtotal),
        breakfastTotal: (breakdown?.addOns || []).reduce((sum, line) => sum + Number(line.amount || 0), 0),
        discountType,
        discountPct,
        voucherDiscount,
        memberDiscountPct,
        pointsRedeemedValue: pointsValue,
        finalTotal: totalPrice
      });
      const staffUid = req.staff?.uid || "staff";
      const updates = {
        originalTotalPrice: subtotal,
        discountType,
        discountPct,
        discountVerified: Boolean(discountType),
        discountVerifiedBy: discountType ? staffUid : null,
        discountRejected: false,
        discountRejectedBy: null,
        discountRejectionReason: "",
        voucherCode,
        voucherDiscount,
        totalPrice,
        rateBreakdown,
        // Per the P1 revenue-reporting audit (2026-10-22): the
        // MRB-11 revenue allocation is RE-SNAPSHOTTED. This path
        // moves the bill (`totalPrice`) but used to leave the
        // create-time allocation untouched — so the Reports
        // revenue streams kept reading the pre-discount total
        // while the guest was billed the discounted one. The
        // shared helper re-derives the deduction from the same
        // figures the new bill was computed from, so the
        // allocation's total IS the new bill.
        revenueAllocation: rebuildBookingRevenueAllocation({
          existingAllocation: booking.revenueAllocation,
          grossSubtotal: subtotal,
          totalPrice,
          // Per MRB-11b (QA pass 2026-10-25): the BR-12 other add-ons
          // sit on top of the room bill, so the allocation's total is
          // the booking's WHOLE bill. This path does not touch the
          // add-ons, so the previous amount is the same one.
          otherAddOnTotal: Number(booking.otherAddOnTotal) || 0,
          previousOtherAddOnTotal: Number(booking.otherAddOnTotal) || 0
        }),
        updatedAt: now
      };

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the discount / voucher grant. Built
      // after the reads (so `before` / `after` carry the REAL values)
      // and staged in this transaction, so the row commits atomically
      // with the price change. The values recorded here are money
      // and grant facts only — no guest personal data.
      const auditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.discount-verify",
        targetId: bookingId,
        targetLabel: `${booking.bookingRef || bookingId}`,
        before: {
          discountType: String(booking.discountType || ""),
          discountPct: Number(booking.discountPct || 0),
          discountVerified: Boolean(booking.discountVerified),
          voucherCode: String(booking.voucherCode || ""),
          voucherDiscount: Number(booking.voucherDiscount || 0),
          totalPrice: Number(booking.totalPrice || 0)
        },
        after: {
          discountType,
          discountPct,
          discountVerified: Boolean(discountType),
          voucherCode,
          voucherDiscount,
          totalPrice
        },
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      if (voucherRef) transaction.update(voucherRef, { usageCount: voucherUsageCount, updatedAt: now });
      transaction.update(bookingRef, updates);
      result = updates;
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error: any) {
    const message = error.message || "Unable to apply the discount or voucher.";
    const status = message === "Booking not found." ? 404 : 400;
    return res.status(status).json({ success: false, error: message });
  }
}

// Per DSC-04 (2026-08-15, found during the discount-flow
// review that followed VOU-02, per owner decision option (a)):
// the per-room `handleApplyBookingDiscount` is already atomic
// per-booking (runTransaction at line 4963), but the admin
// client's reservation-scope apply loops `for (const targetId
// of targetIds) { fetch(...apply-discount ... bookingId:
// targetId) }` over each room. If room 1 succeeds and room 2
// fails, the desk sees an error but room 1 is already
// discounted — partial-failure UX + manual correction needed.
//
// This handler is the atomic sibling: it accepts a
// `reservationId`, discovers every child booking via the
// pre-transaction `bookings.where("reservationId", "==", ...)`
// pattern used at line 471, opens ONE runTransaction, re-reads
// every child with `transaction.get` (FOL-03 reads-before-writes),
// validates the voucher cap ONCE against the SUM of planned
// writes (`usageCount + eligibleChildrenCount <= usageCap`),
// and writes the discount to every child + the voucher
// increment in the same transaction. Any failure aborts the
// whole transaction — no partial state.
//
// Three behaviors that close the original gap:
//   (a) Voucher cap validation happens once against the SUM,
//       so a 3-child reservation with 1 cap slot left fails
//       cleanly with 400 (no over-increment + no partial
//       writes) instead of the current behavior where 1 child
//       succeeds + the cap check rejects the 2nd child mid-loop
//   (b) Each child is re-read inside the transaction (FOL-03),
//       so a concurrent modification to one child between
//       discovery and write is caught
//   (c) The response shape (`{ appliedTo: [...], skipped: [...] }`)
//       tells the desk exactly which rooms got the discount
//       and which were skipped (already discounted, ineligible
//       status, room-type mismatch) — replaces the current
//       ambiguous "X of Y rooms failed" error
//
// Scope decision: this is staff-only. The admin client's
// reservation-scope path (`BookingsPage.tsx:7874-7908`)
// switches from looping `/api/bookings/apply-discount` to a
// single `/api/bookings/apply-reservation-discount` call.
// Single-room bookings still go through `apply-discount` —
// the two endpoints coexist (N=1 reservation is byte-equivalent
// either way; the per-child handler is faster for that case).
//
// Idempotency: matches `handleApplyBookingDiscount` (line
// 4971). A retry with the same `reservationId` + same
// `discountType`/`voucherCode` is a no-op — all eligible
// children already have `discountType`/`voucherCode` set, so
// they go into `skipped` and the cap is not re-incremented.
export async function handleApplyReservationDiscount(req: any, res: any) {
  const reservationId = String(req.body?.reservationId || "").trim();
  const requestedDiscountType = req.body?.discountType;
  const requestedVoucherCode = String(req.body?.voucherCode || "").trim().toUpperCase();
  if (!reservationId) {
    return res.status(400).json({ success: false, error: "Reservation ID is required." });
  }
  if (!requestedDiscountType && !requestedVoucherCode) {
    return res.status(400).json({ success: false, error: "Choose a government discount or enter a voucher code." });
  }
  if (requestedDiscountType && requestedDiscountType !== "senior" && requestedDiscountType !== "pwd") {
    return res.status(400).json({ success: false, error: "Invalid government discount type." });
  }

  // Staff-auth gate — same posture as the per-room handler; the
  // router enforces it before invoking the handler.
  const staffUid = String(req.staff?.uid || "staff");

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);
  const now = new Date();

  // Pre-transaction: discover every child booking. Firestore
  // transactions don't support `.where().get()`, so the child IDs are
  // gathered outside; each is re-read with `transaction.get` inside
  // (FOL-03 reads-before-writes).
  let childRefs: FirebaseFirestore.DocumentReference[] = [];
  try {
    const childSnap = await adminDb.collection("bookings")
      .where("reservationId", "==", reservationId)
      .get();
    childRefs = childSnap.docs.map((doc) => doc.ref);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message || "Unable to query children." });
  }
  if (childRefs.length === 0) {
    return res.status(404).json({ success: false, error: "Reservation has no bookings." });
  }

  try {
    let result: { appliedTo: string[]; skipped: string[]; voucherUsageCount?: number } = { appliedTo: [], skipped: [] };
    await adminDb.runTransaction(async (transaction) => {
      // Read the reservation header (audit trail) + every
      // child + the voucher (if any). ALL reads complete
      // BEFORE any write (FOL-03).
      const reservationRef = adminDb.collection("reservations").doc(reservationId);
      const reservationSnap = await transaction.get(reservationRef);
      if (!reservationSnap.exists) throw new Error("Reservation not found.");

      const childSnapshots: { id: string; ref: FirebaseFirestore.DocumentReference; data: any }[] = [];
      for (const ref of childRefs) {
        const snap = await transaction.get(ref);
        if (!snap.exists) {
          throw new Error(`Booking ${ref.id} not found.`);
        }
        childSnapshots.push({ id: ref.id, ref, data: snap.data()! });
      }

      // Discover eligibility: each child must be in a status
      // that allows discount + must not already have a
      // discount or voucher applied. Eligible children are
      // updated in this transaction; skipped children go into
      // the response but get no write.
      const eligibleStatuses = ["pending", "payment-uploaded", "payment-confirmed", "confirmed", "checked-in"];
      const eligible: typeof childSnapshots = [];
      const skipped: string[] = [];
      for (const child of childSnapshots) {
        if (!eligibleStatuses.includes(child.data.status)) {
          skipped.push(child.id);
          continue;
        }
        if (child.data.discountType || child.data.voucherCode) {
          skipped.push(child.id);
          continue;
        }
        eligible.push(child);
      }
      if (eligible.length === 0) {
        throw new Error("No eligible bookings in this reservation (all already have a discount or voucher, or are checked-out/cancelled).");
      }

      // Voucher lookup + cap validation against the SUM of
      // planned writes. The cap check happens ONCE here — if
      // usageCount + eligibleChildrenCount > usageCap, the
      // entire transaction aborts.
      let voucherRef: FirebaseFirestore.DocumentReference | null = null;
      let voucherData: any = null;
      if (requestedVoucherCode) {
        voucherRef = adminDb.collection("vouchers").doc(requestedVoucherCode);
        let snap: any = await transaction.get(voucherRef);
        if (!snap.exists) {
          const querySnap = await transaction.get(
            adminDb.collection("vouchers").where("code", "==", requestedVoucherCode).limit(1)
          );
          if (!querySnap.empty) {
            snap = querySnap.docs[0];
            voucherRef = snap.ref;
          }
        }
        if (!snap.exists) throw new Error("Voucher is invalid or no longer available.");
        voucherData = snap.data();
        const expiresAt = toDateOrNull(voucherData.expiresAt);
        const applicableRoomTypes = voucherData.applicableRoomTypes || [];
        const capAllows = voucherData.usageCap == null
          || Number(voucherData.usageCount || 0) + eligible.length <= Number(voucherData.usageCap);
        const roomsApply = applicableRoomTypes.length === 0
          || eligible.every((c) => applicableRoomTypes.includes(c.data.roomType));
        const valid = voucherData.isActive !== false
          && (!expiresAt || expiresAt >= new Date())
          && capAllows
          && roomsApply;
        if (!valid) throw new Error("Voucher is invalid or no longer available.");
      }

      // Compute + write per-child updates. The discount math
      // is the per-child shape from `handleApplyBookingDiscount`
      // (line 4990-5064); we hoist the constants out of the
      // loop so they're computed once per transaction.
      const discountType = requestedDiscountType === "senior" || requestedDiscountType === "pwd" ? requestedDiscountType : "";
      const discountPct = discountType ? 20 : 0;

      for (const child of eligible) {
        const booking = child.data;
        const breakdown = booking.rateBreakdown as BookingRateBreakdown | undefined;
        const storedOriginalTotal = Number(booking.originalTotalPrice);
        const breakdownSubtotal = Number(breakdown?.roomSubtotal || 0)
          + (breakdown?.addOns || []).reduce((sum, line) => sum + Number(line.amount || 0), 0);
        const storedTotalPrice = Number(booking.totalPrice);
        const subtotal = booking.originalTotalPrice !== null
          && booking.originalTotalPrice !== undefined
          && Number.isFinite(storedOriginalTotal)
          && storedOriginalTotal >= 0
          ? storedOriginalTotal
          : breakdown && Number.isFinite(breakdownSubtotal) && breakdownSubtotal > 0
            ? breakdownSubtotal
            : storedTotalPrice;
        if (!Number.isFinite(subtotal) || subtotal < 0) throw new Error("Booking pricing data is incomplete.");

        const seniorPwdDiscount = Math.round(calculatePercentDiscount(subtotal, discountPct));
        const voucherBase = calculateVoucherBase(subtotal, seniorPwdDiscount);
        let voucherDiscount = 0;
        let voucherCode = "";
        if (requestedVoucherCode && voucherData) {
          voucherCode = requestedVoucherCode;
          voucherDiscount = Math.round(calculateVoucherDiscount({
            discountType: voucherData.discountType === "percent" ? "percent" : "flat",
            discountValue: Number(voucherData.discountValue) || 0
          }, voucherBase));
        }
        const afterVoucher = calculateVoucherBase(voucherBase, voucherDiscount);
        const memberDiscountPct = Number(booking.memberDiscountPct || 0);
        const memberDiscount = Math.round(calculatePercentDiscount(afterVoucher, memberDiscountPct));
        const pointsValue = Number(booking.pointsRedeemedValue || 0);
        const totalPrice = Math.max(afterVoucher - memberDiscount - pointsValue, 0);
        const rateBreakdown = buildRateBreakdown({
          roomLines: breakdown?.roomLines || [],
          roomSubtotal: Number(breakdown?.roomSubtotal || subtotal),
          breakfastTotal: (breakdown?.addOns || []).reduce((sum, line) => sum + Number(line.amount || 0), 0),
          discountType,
          discountPct,
          voucherDiscount,
          memberDiscountPct,
          pointsRedeemedValue: pointsValue,
          finalTotal: totalPrice
        });
        const updates = {
          originalTotalPrice: subtotal,
          discountType,
          discountPct,
          discountVerified: Boolean(discountType),
          discountVerifiedBy: discountType ? staffUid : null,
          discountRejected: false,
          discountRejectedBy: null,
          discountRejectionReason: "",
          voucherCode,
          voucherDiscount,
          totalPrice,
          rateBreakdown,
          // Per the P1 revenue-reporting audit (2026-10-22): the
          // MRB-11 revenue allocation is RE-SNAPSHOTTED per child.
          // This path moves each child's bill (`totalPrice`) but
          // used to leave the create-time allocation untouched — so
          // the Reports revenue streams kept reading the
          // pre-discount total while the guest was billed the
          // discounted one.
          revenueAllocation: rebuildBookingRevenueAllocation({
            existingAllocation: booking.revenueAllocation,
            grossSubtotal: subtotal,
            totalPrice,
            // Per MRB-11b (QA pass 2026-10-25) — the BR-12 other
            // add-ons sit on top of the room bill. This path does not
            // touch the add-ons, so the previous amount is the same one.
            otherAddOnTotal: Number(booking.otherAddOnTotal) || 0,
            previousOtherAddOnTotal: Number(booking.otherAddOnTotal) || 0
          }),
          updatedAt: now
        };

        transaction.update(child.ref, updates);

        // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
        // the forensic audit row for this child's discount /
        // voucher grant. One row per child, staged in this
        // transaction, so each row commits atomically with its
        // own price change. Money and grant facts only — no
        // guest personal data.
        const childAuditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.discount-verify",
          targetId: child.id,
          targetLabel: `${booking.bookingRef || child.id}`,
          before: {
            discountType: String(booking.discountType || ""),
            discountPct: Number(booking.discountPct || 0),
            discountVerified: Boolean(booking.discountVerified),
            voucherCode: String(booking.voucherCode || ""),
            voucherDiscount: Number(booking.voucherDiscount || 0),
            totalPrice: Number(booking.totalPrice || 0)
          },
          after: {
            discountType,
            discountPct,
            discountVerified: Boolean(discountType),
            voucherCode,
            voucherDiscount,
            totalPrice
          },
          timestamp: now
        });
        if (childAuditEntry) stageServerAuditRow(transaction, childAuditEntry);
      }

      // Single voucher write — the per-child increment
      // (`eligible.length`) matches VOU-01's per-child
      // semantics: a 3-child reservation with a voucher
      // applied to all 3 children increments usageCount by 3.
      let voucherUsageCount: number | undefined;
      if (voucherRef && voucherData) {
        voucherUsageCount = Number(voucherData.usageCount || 0) + eligible.length;
        transaction.update(voucherRef, { usageCount: voucherUsageCount, updatedAt: now });
      }

      result = {
        appliedTo: eligible.map((c) => c.id).sort(),
        skipped: skipped.sort(),
        voucherUsageCount
      };
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error: any) {
    const message = error.message || "Unable to apply the discount or voucher.";
    let status = 400;
    if (message === "Reservation not found." || message.startsWith("Booking ") && message.endsWith(" not found.")) {
      status = 404;
    } else if (message === "Reservation has no bookings.") {
      status = 404;
    }
    return res.status(status).json({ success: false, error: message });
  }
}

// Per VOU-02 (2026-08-14, found during the discount-flow
// review that followed STR-01): the spec at
// plan/features/VOUCHERS.md:44 promises a "Remove applied
// voucher option" but there was no server endpoint to
// remove a voucher without canceling the booking. The
// asymmetry the audit caught: handleRejectDiscount
// exists for senior/PWD but there's no equivalent for
// vouchers. The cancel-handler decrements usageCount on
// cancel, but staff can't correct a mistaken apply
// without canceling the booking (which is destructive
// for the guest — they lose their reservation).
//
// This handler is the mirror of handleApplyBookingDiscount's
// voucher branch:
//   - reads the booking + voucher in one transaction (FOL-03)
//   - clears voucherCode + voucherDiscount
//   - rebuilds rateBreakdown via the shared
//     calculateDiscountChain helper (same shape as
//     handleRejectDiscount at line 5124) with
//     voucherAmount: 0 (the chain sees no voucher
//     discount on the rebuild)
//   - decrements vouchers.usageCount by 1 (mirror of
//     apply at line 5022), clamped at 0 — the cancel
//     handler at store.ts:490 uses the same clamp shape
//   - idempotent: returns success if no voucherCode is
//     set (the "already removed" no-op + the "cancel
//     cleared it" no-op compose cleanly)
//   - stamps staffRejectedBy + rejectReason on the
//     booking doc for audit trail (mirror of
//     handleRejectDiscount at line 5152)
//
// Scope decision: this is a staff operation only. The
// guest-facing "Remove" link in VOUCHERS.md:44 implies
// a separate endpoint (the bookingId + guestEmail + token
// auth pattern, mirroring /api/bookings/lookup). Building
// the guest path is out of scope for VOU-02 — staff can
// correct mistakes via this endpoint, and a future
// guest-side remove endpoint would compose with this one
// (idempotency holds).
export async function handleRemoveVoucher(req: any, res: any) {
  const bookingId = String(req.body?.bookingId || "").trim();
  const reason = String(req.body?.reason || "").trim();
  if (!bookingId) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }
  if (bookingId.length > 64) {
    return res.status(400).json({ success: false, error: "Invalid booking id." });
  }

  // Mirror of handleApplyBookingDiscount line ~4967:
  // staff-authenticated, router sets `req.staff`.
  const staffUid = String(req.staff?.uid || "staff");

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);
  // Captured BEFORE the transaction so the row and the booking's
  // `updatedAt` agree to the millisecond, and so a transaction
  // retry does not move the clock.
  const now = new Date();

  try {
    let result: Record<string, any> = {};
    await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(bookingId);
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) throw new Error("Booking not found.");

      const bookingData = bookingDoc.data()!;

      // Idempotency: if no voucher is currently
      // applied, the call is a no-op (the "already
      // removed" case + the "cancel cleared it"
      // case compose cleanly). Mirror of the
      // apply-discount idempotency check at line 4971.
      const existingVoucherCode = String(bookingData.voucherCode || "").trim();
      if (!existingVoucherCode) {
        result = { idempotentReplay: true, bookingId };
        return;
      }

      // Per FOL-03 reads-before-writes: read the booking
      // doc + the voucher doc BEFORE any writes. The
      // booking-doc update + the voucher-doc update
      // go in one contiguous write block after the reads.
      const voucherRef = adminDb.collection("vouchers").doc(existingVoucherCode);
      const voucherDoc = await transaction.get(voucherRef);

      // Mirror of handleRejectDiscount at line 5124:
      // rebuild the discount chain with voucherAmount: 0
      // (we just removed the voucher, so the chain sees
      // no voucher discount). The originalTotalPrice +
      // snapshotted discountScope + member/points chain
      // recompute the correct post-removal totalPrice.
      const originalTotalPrice = bookingData.originalTotalPrice;
      if (originalTotalPrice === null || originalTotalPrice === undefined) {
        throw new Error("Original total price not stored on booking.");
      }
      const memberDiscountPct = Number(bookingData.memberDiscountPct || 0);
      const rawPointsRedeemedValue = Number(bookingData.pointsRedeemedValue || 0);
      const pointsRedeemedValue = Number.isFinite(rawPointsRedeemedValue)
        ? Math.max(rawPointsRedeemedValue, 0)
        : 0;
      const removeChain = calculateDiscountChain({
        roomTotal: Number(originalTotalPrice) || 0,
        breakfastTotal: 0,
        extraBedTotal: 0,
        seniorPct: 0,
        // Per the VOU-02 fix: voucher is being removed,
        // so the chain sees voucherAmount: 0. The
        // member-discount base widens to include the
        // voucher-amount range (the guest pays more
        // after removal, member discount applies to
        // the larger pre-voucher base).
        voucherAmount: 0,
        memberPct: memberDiscountPct,
        scope: normalizeDiscountScope(bookingData.discountScopeSnapshot),
        round: true
      });
      const restoredTotalPrice = Math.max(removeChain.total - pointsRedeemedValue, 0);
      const rateBreakdown = rebuildRateBreakdown({
        // Strip `voucherCode` before spreading — it's
        // not part of the `RebuildableBooking` type
        // (the type only carries `voucherDiscount`).
        // The clear is intentional (we're removing
        // the voucher) so a stray `voucherCode`
        // leaking through the spread would be
        // semantically wrong.
        ...((): any => {
          const { voucherCode: _omit, ...rest } = bookingData;
          return rest;
        })(),
        voucherCode: "",
        voucherDiscount: 0,
        pointsRedeemedValue,
        totalPrice: restoredTotalPrice
      }, {
        pointsRedeemedValue,
        finalTotal: restoredTotalPrice
      });

      // Per BF-15 (booking-flow audit 2026-06-26):
      // `staffRejectedBy` is a staff UID per the BACKEND.md
      // schema. Use the auth result, not the email.
      // Per VOU-02: stamp a `staffRemovedVoucherBy` field
      // (mirror of `discountRejectedBy`) so the audit
      // trail distinguishes "voucher was removed by staff"
      // from "voucher was cleared on cancel".
      const updates = {
        voucherCode: "",
        voucherDiscount: 0,
        staffRemovedVoucherBy: staffUid,
        staffRemovedVoucherReason: reason,
        staffRemovedVoucherAt: now,
        totalPrice: restoredTotalPrice,
        ...(rateBreakdown ? { rateBreakdown } : {}),
        // Per the P1 revenue-reporting audit (2026-10-22): the
        // MRB-11 revenue allocation is RE-SNAPSHOTTED. Removing a
        // voucher moves the bill back up; the create-time
        // allocation (which still carried the voucher deduction)
        // used to stay behind, so the Reports revenue streams read
        // a total the guest was no longer billed.
        revenueAllocation: rebuildBookingRevenueAllocation({
          existingAllocation: bookingData.revenueAllocation,
          grossSubtotal: Number(originalTotalPrice) || 0,
          totalPrice: restoredTotalPrice,
          // Per MRB-11b (QA pass 2026-10-25) — the BR-12 other
          // add-ons sit on top of the room bill. This path does not
          // touch the add-ons, so the previous amount is the same one.
          otherAddOnTotal: Number(bookingData.otherAddOnTotal) || 0,
          previousOtherAddOnTotal: Number(bookingData.otherAddOnTotal) || 0
        }),
        updatedAt: now
      };

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the voucher removal. Removing an
      // applied entitlement is the same desk act as rejecting a
      // government discount, so it shares the `discount-reject`
      // action. The staff member's explanation is free text — it
      // rides the row's `reason` channel, and the field is recorded
      // BY NAME only.
      const auditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.discount-reject",
        targetId: bookingId,
        targetLabel: `${bookingData.bookingRef || bookingId}`,
        before: {
          voucherCode: existingVoucherCode,
          voucherDiscount: Number(bookingData.voucherDiscount || 0),
          totalPrice: Number(bookingData.totalPrice || 0)
        },
        after: {
          voucherCode: "",
          voucherDiscount: 0,
          totalPrice: restoredTotalPrice
        },
        changedFields: [
          "voucherCode",
          "voucherDiscount",
          "staffRemovedVoucherBy",
          "staffRemovedVoucherReason",
          "staffRemovedVoucherAt",
          "totalPrice",
          "rateBreakdown",
          "revenueAllocation"
        ],
        reason: typeof reason === "string" ? reason.slice(0, 500) : null,
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      // Per the VOU-02 contract: decrement usageCount
      // by 1, clamped at 0. Mirror of the cancel-handler
      // decrement shape at store.ts:490. The apply
      // handler at line 5022 increments by 1 (no clamp
      // — usageCount is always 0+ when apply runs); the
      // remove handler mirrors that direction in reverse.
      if (voucherDoc.exists) {
        const voucherData = voucherDoc.data() || {};
        transaction.update(voucherRef, {
          usageCount: Math.max((Number(voucherData.usageCount) || 0) - 1, 0),
          updatedAt: now
        });
      }
      transaction.update(bookingRef, updates);
      result = updates;
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error: any) {
    const message = error.message || "Unable to remove the voucher.";
    const status = message === "Booking not found." ? 404 : 400;
    return res.status(status).json({ success: false, error: message });
  }
}

export async function handleRejectDiscount(req: any, res: any) {
  const { bookingId, reason } = req.body;
  if (!bookingId) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);
  // Captured BEFORE the write so the row and the booking's
  // `updatedAt` agree to the millisecond.
  const now = new Date();

  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);
    const bookingDoc = await bookingRef.get();
    if (!bookingDoc.exists) {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }

    const bookingData = bookingDoc.data()!;
    if (!bookingData.discountType) {
      return res.status(400).json({ success: false, error: "Booking does not have an active government discount request." });
    }

    const originalTotalPrice = bookingData.originalTotalPrice;
    if (originalTotalPrice === null || originalTotalPrice === undefined) {
      return res.status(500).json({ success: false, error: "Original total price not stored on booking." });
    }

    // Per LR-L2: preserve the booking's existing workflow status
    // and re-apply the Spark Rewards member discount after removing
    // only the rejected Senior/PWD discount. Stacking remains:
    // subtotal -> voucher -> member discount -> redeemed points.
    // Per DSC-01..05 (2026-08-01, per CVQ-06): the post-senior
    // chain (voucher + member) now routes through the shared
    // `calculateDiscountChain` helper with `seniorPct: 0` so the
    // rejection re-applies the chain with the snapshotted scope.
    // Legacy bookings without the snapshot read as the broad
    // default via `normalizeDiscountScope`. The originalTotalPrice
    // (the pre-senior subtotal) is the only component available
    // here, so we pass it as the room term; with a broad scope
    // this collapses to the previous `subtotal → voucher → member`
    // math. For narrow scopes (e.g. voucher scoped to room only)
    // the chain applies the scope to the voucher's base and the
    // member's base. The points-redemption deduction is applied
    // separately below (preserved as-is). `round: true` keeps
    // the per-step `Math.round(...)` wrap.
    const voucherDiscount = Number(bookingData.voucherDiscount || 0);
    const memberDiscountPct = Number(bookingData.memberDiscountPct || 0);
    const rawPointsRedeemedValue = Number(bookingData.pointsRedeemedValue || 0);
    const pointsRedeemedValue = Number.isFinite(rawPointsRedeemedValue)
      ? Math.max(rawPointsRedeemedValue, 0)
      : 0;
    const rejectChain = calculateDiscountChain({
      roomTotal: Number(originalTotalPrice) || 0,
      breakfastTotal: 0,
      extraBedTotal: 0,
      seniorPct: 0,
      voucherAmount: voucherDiscount,
      memberPct: memberDiscountPct,
      scope: normalizeDiscountScope(bookingData.discountScopeSnapshot),
      round: true
    });
    const restoredTotalPrice = Math.max(rejectChain.total - pointsRedeemedValue, 0);
    const rateBreakdown = rebuildRateBreakdown({
      ...bookingData,
      discountType: "",
      discountPct: 0,
      pointsRedeemedValue,
      totalPrice: restoredTotalPrice
    }, {
      pointsRedeemedValue,
      finalTotal: restoredTotalPrice
    });

    // Per BF-15 (booking-flow audit 2026-06-26): the
    // `discountRejectedBy` field is a staff UID per the
    // BACKEND.md schema, not the staff email. Audit logs flow
    // through the `bookings/audit/records` collection which is
    // PII-sensitive; writing the email leaks the staff member's
    // contact info. Use the UID from the auth result.
    const discountRejectedBy = req.staff?.uid || "staff";

    const updates = {
      discountRejected: true,
      discountRejectedBy,
      discountRejectionReason: reason || "",
      discountPct: 0,
      totalPrice: restoredTotalPrice,
      ...(rateBreakdown ? { rateBreakdown } : {}),
      // Per the P1 revenue-reporting audit (2026-10-22): the
      // MRB-11 revenue allocation is RE-SNAPSHOTTED. Rejecting a
      // government discount moves the bill back up; the
      // create-time allocation (which still carried the senior
      // deduction) used to stay behind, so the Reports revenue
      // streams read a total the guest was no longer billed.
      revenueAllocation: rebuildBookingRevenueAllocation({
        existingAllocation: bookingData.revenueAllocation,
        grossSubtotal: Number(originalTotalPrice) || 0,
        totalPrice: restoredTotalPrice,
        // Per MRB-11b (QA pass 2026-10-25) — the BR-12 other add-ons
        // sit on top of the room bill. This path does not touch the
        // add-ons, so the previous amount is the same one.
        otherAddOnTotal: Number(bookingData.otherAddOnTotal) || 0,
        previousOtherAddOnTotal: Number(bookingData.otherAddOnTotal) || 0
      }),
      updatedAt: now
    };

    // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
    // forensic audit row for the discount rejection. This handler has
    // no transaction of its own, so the row is written with the
    // awaited (non-transactional) writer AFTER the booking write
    // succeeds — a failed row is logged and swallowed, never rolled
    // back onto the desk's work. The rejection reason is free text:
    // it rides the row's `reason` channel, and the field is recorded
    // BY NAME only.
    const auditEntry = buildServerAuditEntry({
      actor: auditActor,
      action: "bookings.discount-reject",
      targetId: String(bookingId),
      targetLabel: `${bookingData.bookingRef || bookingId}`,
      before: {
        discountPct: Number(bookingData.discountPct || 0),
        discountRejected: Boolean(bookingData.discountRejected),
        totalPrice: Number(bookingData.totalPrice || 0)
      },
      after: {
        discountPct: 0,
        discountRejected: true,
        totalPrice: restoredTotalPrice
      },
      changedFields: [
        "discountPct",
        "discountRejected",
        "discountRejectedBy",
        "discountRejectionReason",
        "totalPrice",
        "rateBreakdown",
        "revenueAllocation"
      ],
      reason: typeof reason === "string" ? String(reason).slice(0, 500) : null,
      timestamp: now
    });

    await bookingRef.update(updates);
    await writeServerAuditRow(auditEntry);

    try {
      await sendBookingTrigger("discount-rejected", {
        ...bookingData,
        discountRejectionReason: reason || "",
        totalPrice: restoredTotalPrice
      });
    } catch (emailErr) {
      console.error("Failed to send discount rejection email:", emailErr);
    }

    return res.status(200).json({ success: true, data: updates });
  } catch (error: any) {
    console.error("Discount rejection handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }
}

// Per LOW-1 (reports audit 2026-08-10) +
// `DECISIONS-FEATURES.md #99` (LOU workflow):
// the staff-toggled LOU (Letter of Undertaking) flag
// for corporate chargeback bookings. A corporate
// chargeback lands as `status: "pending" +
// paymentMethod: "pay-at-hotel" + isCorporate: true`
// and stays pending until the company's LOU arrives
// by email (per `plan/features/CORPORATE-BOOKING.md`
// §LOU). The desk previously had no way to mark the
// LOU as received — `louReceived` was declared in
// `TYPES.md` but never written or read by any code
// path, so the receivables widget's "Corporate AR"
// card was perpetually inflated by chargeback rows
// that had already been resolved out-of-band.
//
// The toggle is a strict staff-only mutation (matches
// the auth posture of `apply-discount` +
// `reject-discount` + `reject-payment`): the
// `authenticateStaff` middleware at the apiRouter
// level gates the call. The `louReceivedAt` +
// `louReceivedBy` companion fields are stamped on
// the same write so the audit trail matches the
// existing staff-mutation fields (`handledBy`,
// `discountVerifiedBy`, `cancelledBy`, etc.).
//
// The endpoint accepts the same `true` / `false`
// payload as the schema; a `null` / missing value is
// rejected at the schema level (the desk must be
// explicit). To UN-mark an LOU (the rare "we marked
// it received but the company withdrew" case), the
// desk can call this endpoint with `louReceived:
// false`; the `louReceivedAt` / `louReceivedBy`
// companions are cleared in the same write.
export async function handleSetLouReceived(req: any, res: any) {
  const { bookingId, louReceived } = req.body || {};
  if (!bookingId) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }
  if (typeof louReceived !== "boolean") {
    return res.status(400).json({ success: false, error: "louReceived must be a boolean (true or false)." });
  }

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);

  try {
    let result: Record<string, any> = {};
    await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(String(bookingId).trim());
      const bookingSnap = await transaction.get(bookingRef);
      if (!bookingSnap.exists) {
        throw new Error("Booking not found.");
      }
      const booking = bookingSnap.data()!;
      // Per DECISIONS-FEATURES.md #99: LOU only applies
      // to corporate chargeback bookings. A non-corporate
      // booking (personal pay, walk-in, online) cannot
      // have a chargeback. The guard prevents the desk
      // from accidentally toggling the flag on the
      // wrong booking shape.
      if (booking.isCorporate !== true) {
        throw new Error("LOU flag only applies to corporate chargeback bookings (isCorporate: true).");
      }
      // Per DECISIONS-FEATURES.md #99: the LOU is the
      // settlement trigger for chargebacks
      // (`paymentMethod === "pay-at-hotel"`). A corporate
      // personal-pay booking never has an LOU — even if
      // the desk toggles the flag, the math consumers
      // (Reports) only use it on chargeback rows. We
      // allow the toggle here for forward-compat but the
      // guard above is the corporate-true check.
      if (booking.paymentMethod !== "pay-at-hotel") {
        throw new Error("LOU flag only applies to chargeback bookings (paymentMethod: 'pay-at-hotel').");
      }
      const staffUid = req.staff?.uid || "staff";
      const now = new Date();
      // Per the unwired-spec fix: the LOU toggle is a
      // single-stamp field write. We do NOT change
      // `status` here — the booking stays `pending`
      // (or whatever status the desk has flipped it to)
      // and the LOU flag is a parallel signal. The
      // receivables widget's filter (per MED-1) now
      // reads the LOU flag AND the status to decide
      // whether to count a chargeback row; the
      // combined rule is: `isCorporate + paymentMethod
      // === 'pay-at-hotel' + louReceived !== true` is
      // still AR (LOU not yet received). Once
      // `louReceived === true` the row is excluded
      // from the corporate AR widget (the receivable
      // was settled via LOU, not a payment).
      //
      // Wait — looking at the MED-1 fix above, the
      // receivables filter does NOT check
      // `louReceived`. So a "LOU received" row is
      // STILL in the receivables list (status is
      // still `pending`, the desk hasn't flipped the
      // status). That's by-design for now: the LOU
      // is "we have the paperwork" but the actual
      // payment is still pending. A future fix can
      // also auto-flip the status to `confirmed` when
      // the LOU arrives (the staff has accepted the
      // chargeback terms). For this round the LOU
      // field is a signal + audit stamp; the status
      // stays in the desk's hands.
      const updates: Record<string, any> = {
        louReceived,
        ...(louReceived
          ? {
              louReceivedAt: now,
              louReceivedBy: staffUid
            }
          : {
              louReceivedAt: null,
              louReceivedBy: null
            }),
        updatedAt: now
      };

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the LOU toggle. Staged in this
      // transaction, so the row commits atomically with the flag
      // flip.
      const auditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.update",
        targetId: String(bookingId).trim(),
        targetLabel: `${booking.bookingRef || bookingId}`,
        before: { louReceived: Boolean(booking.louReceived) },
        after: { louReceived },
        changedFields: ["louReceived", "louReceivedAt", "louReceivedBy", "updatedAt"],
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      transaction.update(bookingRef, updates);
      result = updates;
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error: any) {
    const message = error.message || "An unexpected error occurred while updating the LOU flag.";
    const status = message === "Booking not found." ? 404 : 400;
    console.error("Set LOU handler error:", error);
    return res.status(status).json({ success: false, error: message });
  }
}

// Per Phase 12 — Dashboard Payment Rejection & Reference
// Verification (2026-07-15). Staff reject a pending
// payment proof from the dashboard; the booking is
// bounced back to `pending` (room stays held — see
// AVAILABILITY-LOCKING.md, only `cancelled` frees the
// room), `paymentRejectionReason` + `paymentRejectedAt`
// + `paymentRejectedBy` are stamped on the booking, and
// a `payment-rejected` email goes to the guest so they
// can re-upload a corrected proof from the existing
// `pending` UI. Stale `paymentProofUrl` is **kept** for
// audit per the implementation plan. The previous
// `paymentReferenceNumber` field was retired 2026-07-24 —
// its audit value lives in the screenshot itself, and any
// reference staff recorded before rejection still lives on
// the corresponding payment ledger entry's
// `transactionReference`.
// Per feat/staff-special-requests-capture (2026-08-21):
// the staff-only closed-loop field on the booking doc.
// The public /book form no longer collects a free-text
// `requests` value (see feat/special-requests-redirect,
// commit 78a79f7); requests arrive via email or phone and
// the front desk types them into the booking from the
// drawer editor, the walk-in modal, or the calendar-create
// modal. This handler stamps the value + last-edit metadata
// in a single transaction; the cap matches the historical
// `WalkinGuestDetailsSchema.requests` cap (1000 chars).
const MAX_SPECIAL_REQUESTS_LENGTH = 1000;

export async function handleSetSpecialRequests(req: any, res: any) {
  const { bookingId, value } = req.body || {};
  if (!bookingId || typeof bookingId !== "string" || bookingId.length > 64) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }
  if (typeof value !== "string") {
    return res.status(400).json({ success: false, error: "Special requests must be a string." });
  }
  // Server-side cap is the authoritative gate; the client
  // UI also caps at 1000 (see `maxLength={1000}` on the
  // drawer + walk-in + calendar modals) so a runaway
  // paste is rejected on the first keystroke. The trim
  // normalizes whitespace; an empty result is allowed and
  // clears the field + the metadata stamps.
  const trimmedValue = value.trim();
  if (trimmedValue.length > MAX_SPECIAL_REQUESTS_LENGTH) {
    return res.status(400).json({
      success: false,
      error: `Special requests must be ${MAX_SPECIAL_REQUESTS_LENGTH} characters or fewer.`
    });
  }

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);

  try {
    let result: Record<string, any> = {};
    await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(bookingId.trim());
      const bookingSnap = await transaction.get(bookingRef);
      if (!bookingSnap.exists) {
        throw new Error("Booking not found.");
      }
      const staffUid = req.staff?.uid || "staff";
      const now = new Date();
      // The two metadata fields are stamped on every write
      // — even when clearing the field — so the drawer's
      // "last edited by" line stays in sync with the latest
      // intent. The empty-string clear case still records
      // who/when (the staff actively cleared it, which is
      // itself an audit-relevant event).
      const updates: Record<string, any> = {
        specialRequests: trimmedValue,
        specialRequestsUpdatedAt: now,
        specialRequestsUpdatedBy: staffUid,
        updatedAt: now
      };

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the special-requests edit.
      //
      // `specialRequests` is FREE TEXT the desk types from a phone
      // call — it can quote the guest, so it is recorded BY NAME
      // ONLY: the field appears in `changedFields`, and neither
      // `before` nor `after` carries its value. The row therefore
      // answers "who changed the guest's requests, and when" without
      // copying the guest's words into a second collection.
      const auditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.update",
        targetId: bookingId.trim(),
        targetLabel: `${bookingSnap.data()?.bookingRef || bookingId}`,
        before: null,
        after: null,
        changedFields: [
          "specialRequests",
          "specialRequestsUpdatedAt",
          "specialRequestsUpdatedBy"
        ],
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      transaction.update(bookingRef, updates);
      result = updates;
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error: any) {
    const message = error.message || "An unexpected error occurred while updating special requests.";
    const status = message === "Booking not found." ? 404 : 400;
    console.error("Set special requests handler error:", error);
    return res.status(status).json({ success: false, error: message });
  }
}

const MAX_PAYMENT_REJECTION_REASON_LENGTH = 500;

export async function handleRejectPayment(req: any, res: any) {
  const { bookingId, reason } = req.body || {};
  if (!bookingId || typeof bookingId !== "string" || bookingId.length > 64) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }
  const safeReason = typeof reason === "string"
    ? reason.trim().slice(0, MAX_PAYMENT_REJECTION_REASON_LENGTH)
    : "";
  if (!safeReason) {
    return res.status(400).json({ success: false, error: "A rejection reason is required so the guest can fix the issue." });
  }

  // Staff UID per the audit-collection PII convention
  // (BF-15). `req.staff.uid` is guaranteed by the
  // dispatcher's `authenticateStaff` guard.
  const paymentRejectedBy = req.staff?.uid || "staff";

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);

  let bookingData: any = null;
  // Per FOL-05 (2026-08-07, per decision #201): the
  // count of sibling children that just transitioned
  // from `payment-uploaded` back to `pending` inside
  // this reject transaction. Symmetric with
  // `handleVerifyAndRecordPayment`'s `siblingFlippedCount`
  // — the staff sees "X rooms rejected" in the bell
  // panel + the response. Zero for the N=1 case
  // (no siblings) or for legacy null-`reservationId`
  // bookings.
  let siblingRejectedCount = 0;
  // Per XCC-05 (AI-BROWSER-QA 2026-10-25): whether THIS transaction
  // actually flipped a booking out of `payment-uploaded`. The email and
  // the staff notification are fired from inside the handler, gated on
  // this flag — the router used to decide from a PRE-READ of the status,
  // which is a read-then-write race: two rejections of the same proof
  // (or a retry after a dropped response) both read `payment-uploaded`,
  // and the losing call still emailed the guest. The provider's log
  // caught it — two "payment proof rejected" emails for SI-20261021-00046,
  // 1.25 s apart, for ONE rejection.
  let transitioned = false;
  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);
    // Per PEX-04 (2026-08-01, per decision #147): stamping a
    // fresh `holdExpiresAt` from `paymentRejectedAt` requires
    // reading `settings/hotelConfig.paymentHoldWindowHours` in
    // the same write. The previous non-transactional read+update
    // would have raced the Settings change (a parallel admin
    // shortening the window could land between the read and
    // the update). The transaction guarantees the window we
    // read is the window we snapshot. Same shape as
    // handleCreateBooking's read of `paymentHoldWindowHours`.
    const updatedAt = new Date();
    let paymentRejectionReason: string | null = null;
    let paymentRejectedAt: Date | null = null;
    let paymentRejectedBy: string | null = null;
    let freshHoldExpiresAt: Date | null = null;
    await adminDb.runTransaction(async (transaction) => {
      // ---- READS — all reads first, per FOL-03 ----
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) {
        throw new Error("Booking not found.");
      }
      const data = bookingDoc.data()!;
      // Per FOL-05 (2026-08-07, per decision #201):
      // relaxed target check. The pre-FOL-05 handler
      // threw INVALID_STATUS when the target was not
      // `payment-uploaded`. For N>1 we want to allow
      // a reservation-scope reject even when the lead
      // booking is already `payment-confirmed` (e.g. a
      // partial-verify edge case the staff wants to
      // walk back) — the lead's own status update is
      // skipped, but the still-`payment-uploaded`
      // siblings flip back to `pending`. The
      // `hasRejectableSiblings` pre-read below is the
      // decision input. checked-in / checked-out /
      // cancelled remain rejected.
      const isTargetInPaymentUploaded = data.status === "payment-uploaded";
      const bookingReservationId = String((data as any).reservationId || "").trim();

      // Per FOL-05 (2026-08-07, per decision #201):
      // pre-read sibling children for the sibling-flip
      // pass. Same pattern as
      // `handleVerifyAndRecordPayment` + `handleAddPayment`.
      //
      // Per BAR-03 (2026-08-08, per decision #204):
      // the pre-read is the shared
      // `preReadSiblingChildren` helper. The
      // `bookingReservationId.length === 0` guard
      // (inside the helper) skips the pre-read for
      // legacy null-`reservationId` bookings — the
      // pre-FOL-05 single-child-only path stays
      // byte-equivalent.
      const siblingChildBookings = await preReadSiblingChildren(
        transaction,
        adminDb,
        bookingReservationId,
        (d) => ({
          id: d.id,
          status: String((d.data() || {}).status || "")
        })
      );
      const hasRejectableSiblings = siblingChildBookings.some(
        (c) => c.id !== bookingId && c.status === "payment-uploaded"
      );

      if (!isTargetInPaymentUploaded && !hasRejectableSiblings) {
        throw new Error(`Only a booking in 'payment-uploaded' status can be rejected (current: ${data.status}).`);
      }

      bookingData = data;
      // The transition flag is read INSIDE the transaction, so it is the
      // committed truth: a racing second call re-reads the doc after the
      // first commits, sees `pending`, and does not transition.
      transitioned = isTargetInPaymentUploaded;

      const hotelConfigDoc = await transaction.get(adminDb.collection("settings").doc("hotelConfig"));
      const hotelConfig = hotelConfigDoc.exists ? hotelConfigDoc.data()! : {};
      // `normalizePaymentHoldWindowHours` clamps legacy or
      // out-of-range values to the safe default (24h) so the
      // fresh deadline is never shorter than the documented
      // minimum and never longer than the documented maximum.
      const holdWindowHours = normalizePaymentHoldWindowHours(
        (hotelConfig as any).paymentHoldWindowHours
      );
      const newDeadline = computeHoldExpiresAt(holdWindowHours, updatedAt);

      paymentRejectionReason = safeReason;
      paymentRejectedAt = updatedAt;
      paymentRejectedBy = paymentRejectedBy;
      freshHoldExpiresAt = newDeadline;

      // Per FOL-05 (2026-08-07, per decision #201):
      // compute the post-update child statuses. Every
      // child currently in `payment-uploaded` flips to
      // `pending` (the lead + every rejectable sibling).
      // For legacy N=1 the array has one element (the
      // target) and the rule is byte-equivalent to the
      // pre-FOL-05 single-child update.
      //
      // Per BAR-03 (2026-08-08, per decision #204): the
      // sibling-flip pass is the shared
      // `applyReservationScopePaymentTransition` helper.
      // The handler passes a per-handler `rule.decide`
      // callback (the per-child rejection rule + the
      // write payload); the helper handles the
      // per-sibling `transaction.update` + the
      // post-update statuses array + the reservation
      // header heartbeat.
      const { postUpdateChildStatuses, siblingFlippedCount: helperSiblingRejectedCount } =
        applyReservationScopePaymentTransition(
          transaction,
          adminDb,
          bookingReservationId,
          bookingId,
          siblingChildBookings,
          (child) => {
            if (child.status === "payment-uploaded") {
              const decision: SiblingFlipDecision = {
                write: {
                  status: "pending",
                  paymentRejectionReason: safeReason,
                  paymentRejectedAt: updatedAt,
                  paymentRejectedBy,
                  holdExpiresAt: newDeadline ? Timestamp.fromDate(newDeadline) : null,
                  updatedAt
                },
                newStatus: "pending"
              };
              return decision;
            }
            return null;
          },
          updatedAt
        );
      siblingRejectedCount = helperSiblingRejectedCount;

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit rows for the rejection. One row per booking
      // that actually flips back to `pending` — the target plus
      // every sibling the reservation-scope rule flipped — so each
      // row commits atomically with its own status change.
      //
      // The rejection reason is the desk's free text (it goes to the
      // guest by email), so it rides the row's `reason` channel and
      // the field is recorded BY NAME only.
      const rejectionAuditRows: Array<{ id: string; fromStatus: string }> = [];
      if (isTargetInPaymentUploaded) {
        rejectionAuditRows.push({ id: bookingId, fromStatus: data.status });
      }
      for (const sibling of siblingChildBookings) {
        if (sibling.id === bookingId) continue;
        if (sibling.status !== "payment-uploaded") continue;
        rejectionAuditRows.push({ id: sibling.id, fromStatus: sibling.status });
      }
      for (const row of rejectionAuditRows) {
        const auditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.payment-reject",
          targetId: row.id,
          targetLabel: row.id === bookingId ? `${data.bookingRef || bookingId}` : row.id,
          before: { status: row.fromStatus },
          after: { status: "pending" },
          changedFields: [
            "status",
            "paymentRejectionReason",
            "paymentRejectedAt",
            "paymentRejectedBy",
            "holdExpiresAt",
            "updatedAt"
          ],
          reason: safeReason,
          timestamp: updatedAt
        });
        if (auditEntry) stageServerAuditRow(transaction, auditEntry);
      }

      // ---- WRITES — all writes after every `get()`, per FOL-03 ----

      // 1. Update the target booking (only if it was
      // actually in `payment-uploaded`).
      if (isTargetInPaymentUploaded) {
        transaction.update(bookingRef, {
          status: "pending",
          paymentRejectionReason: safeReason,
          paymentRejectedAt: updatedAt,
          paymentRejectedBy,
          // Per PEX-04 (2026-08-01, per decision #147): a fresh
          // snapshotted deadline. The retained `paymentProofPath` /
          // legacy `paymentProofUrl` are audit evidence only and
          // do NOT exempt this booking — the `holdExpiresAt` is
          // the only expiry authority. If the guest does not
          // re-upload, the daily cron (PEX-06) retires the booking
          // at this deadline.
          holdExpiresAt: newDeadline ? Timestamp.fromDate(newDeadline) : null,
          // Per the implementation plan: stale proof state is
          // kept for audit. The re-upload is guest-driven via
          // the existing `pending` UI on the lookup page.
          updatedAt
        });
      }

      // 2. Per BAR-03 (2026-08-08, per decision #204):
      // the per-sibling `transaction.update` calls + the
      // reservation header heartbeat are queued by the
      // shared `applyReservationScopePaymentTransition`
      // helper above (called from the post-update status
      // computation step). The target's own status
      // update was already queued at step 1.
    });

    // Per XCC-05 (AI-BROWSER-QA 2026-10-25): the side effects fire
    // HERE, gated on the transaction's own transition flag — never on a
    // pre-read of the status. A racing or retried rejection therefore
    // cannot email the guest twice. The email view is the pre-update
    // snapshot with the rejection reason stamped on it, exactly as the
    // router used to build it.
    if (transitioned || siblingRejectedCount > 0) {
      try {
        await sendBookingTrigger("payment-rejected", {
          ...bookingData,
          status: "pending",
          paymentRejectionReason
        });
      } catch (emailErr) {
        console.error("Failed to send payment-rejected email:", emailErr);
      }
      try {
        await writeNotification({
          type: "payment",
          title: `Payment proof rejected — ${bookingData?.bookingRef || bookingId} (Room ${bookingData?.roomNumber || ""})`.trim(),
          entityType: "booking",
          entityId: bookingId,
          roomNumber: bookingData?.roomNumber || null,
          bookingRef: bookingData?.bookingRef || null
        });
      } catch (notifErr) {
        console.error("Failed to write payment-rejection notification:", notifErr);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        status: "pending",
        paymentRejectionReason,
        paymentRejectedAt,
        paymentRejectedBy,
        holdExpiresAt: freshHoldExpiresAt,
        // Per FOL-05 (2026-08-07, per decision #201):
        // the sibling-rejection count for symmetry with
        // `handleVerifyAndRecordPayment`. Zero for the
        // N=1 case or when no flippable siblings.
        siblingRejectedCount,
        // Per XCC-05: whether this call performed the transition. The
        // caller (and the test suite) can assert on it.
        transitioned
      }
    });
  } catch (error: any) {
    console.error("Payment rejection handler error:", error);
    const message = error.message || "An unexpected error occurred.";
    // The transaction's `throw new Error(...)` for status
    // mismatches is a 400, not a 500.
    if (message.startsWith("Only a booking in 'payment-uploaded' status")) {
      return res.status(400).json({ success: false, error: message });
    }
    return res.status(500).json({ success: false, error: message });
  }
}

// Per OCT-H8 (2026-10-20, decision #288): the cancel path's
// add-on re-dating.
//
// Per `plan/features/BREAKFAST.md` §Edge cases 3: "any unpaid
// `breakfastSelections` for future dates is dropped; any paid
// selections for future dates generate refund liabilities with
// `category: "breakfast"`. Past-date selections are not refunded."
//
// THE DOUBLE-REFUND GUARD
//
// The CRL-07 policy refund is a PERCENTAGE OF THE COLLECTED
// MONEY (`policyRefund = netCollected × refundPct / 100`), and
// `netCollected` covers the whole bill — the room AND the
// add-ons. So when the cancellation policy refunds money, the
// breakfast the guest paid for is ALREADY inside that refund.
//
// Opening a second `category: "breakfast"` liability on top would
// refund the same meal twice. So the add-on liabilities are opened
// ONLY when the cancellation produced NO policy refund — which is
// exactly the case the spec's rule exists for: a late cancel
// (0% policy) where the guest keeps nothing back, yet they had
// already paid for breakfasts for nights that will never happen.
//
// The selections themselves are ALWAYS dropped (marked removed) and
// audited, regardless of the policy outcome — the booking is
// cancelled, so the doc must not keep carrying meals for dates
// that will not occur. `breakfastTotal` is recomputed over the
// survivors (the BR-01 invariant holds); `totalPrice` is NOT
// rewritten, because the cancel path never rewrote it and the
// policy liability is computed from the collected amount.
//
// The `paidAmount` test ("was this meal paid for?") is the same
// heuristic the BR-04 / BR-05 / BR-12 remove paths use.
async function redateAddOnsForCancel(input: {
  transaction: FirebaseFirestore.Transaction;
  bookingId: string;
  bookingRef: string;
  booking: any;
  today: string;
  actorUid: string;
  actorRole: "guest" | "front-desk" | "admin";
  // `true` when the cancellation policy already refunds the collected money.
  policyRefunded: boolean;
  // Per FOL-03: the collected amount, RESOLVED BY THE CALLER.
  //
  // This parameter is REQUIRED, and it is required precisely so this
  // helper can never read from the transaction. The collected amount
  // comes from the ledger when the booking's denormalized `paidAmount`
  // is not a positive number, and the ledger lives in Firestore — so
  // resolving it is a READ.
  //
  // The reservation-scope cancel used to resolve it INSIDE this
  // helper, which that branch calls AFTER the per-child status
  // writes. The read therefore landed after a write, and Firestore's
  // `runTransaction` rejected the whole transaction ("Firestore
  // transactions require all reads to be executed before all writes")
  // — the cancel died with a 500 and the status flip rolled back.
  //
  // Both callers now resolve the amount in their transaction's READ
  // phase and pass it in, so this helper performs NO read at all and
  // its position in the transaction stops mattering.
  paidAmount: number;
}): {
  breakfastSelections: Record<string, BreakfastSelectionEntry>;
  breakfastTotal: number;
  hasAnyBreakfast: boolean;
  otherAddOnSelections: Record<string, OtherAddOnSelectionEntry[]>;
  otherAddOnTotal: number;
  hasAnyOtherAddOns: boolean;
} {
  const { transaction, bookingId, bookingRef, booking, today, actorUid, actorRole, paidAmount } = input;

  const redatedBreakfast = redateBreakfastSelections({
    mode: "cancel",
    window: { checkIn: String(booking.checkIn || ""), checkOut: String(booking.checkOut || "") },
    today,
    selections: booking.breakfastSelections as Record<string, BreakfastSelectionEntry>,
    paidAmount
  });
  const redatedOtherAddOns = redateOtherAddOnSelections({
    mode: "cancel",
    window: { checkIn: String(booking.checkIn || ""), checkOut: String(booking.checkOut || "") },
    today,
    selections: booking.otherAddOnSelections as Record<string, OtherAddOnSelectionEntry[]>,
    paidAmount
  });

  const reason = "Booking cancelled — the meal date is in the future and will not be served.";

  for (const removed of redatedBreakfast.removed) {
    auditBreakfastOp({
      transaction,
      bookingId,
      slotKey: removed.key,
      action: "remove",
      mealSnapshot: {
        mealId: String(removed.entry.mealId || ""),
        mealName: String(removed.entry.mealName || ""),
        price: removed.amount
      },
      actorUid,
      actorRole,
      reasonOrCutoff: { reason, occurredAfterCutoff: false }
    });
    if (removed.wasPaid && !input.policyRefunded) {
      createBreakfastRefundLiability({
        transaction,
        booking: { id: bookingId, bookingRef },
        slotKey: removed.key,
        mealEntry: {
          mealId: String(removed.entry.mealId || ""),
          mealName: String(removed.entry.mealName || ""),
          price: removed.amount
        },
        amount: removed.amount,
        reason,
        recordedBy: actorRole,
        recordedByUid: actorUid
      });
    }
  }

  for (const removed of redatedOtherAddOns.removed) {
    auditOtherAddOnOp({
      transaction,
      bookingId,
      selectionKey: removed.selectionKey,
      action: "remove",
      addOnSnapshot: {
        addOnId: removed.addOnId,
        name: String(removed.entry.nameSnapshot || ""),
        price: Number(removed.entry.priceSnapshot) || 0,
        quantity: Math.max(0, Math.floor(Number(removed.entry.quantity) || 0))
      },
      actorUid,
      actorRole,
      reasonOrCutoff: { reason, occurredAfterCutoff: false }
    });
    if (removed.wasPaid && !input.policyRefunded) {
      createOtherAddOnRefundLiability({
        transaction,
        booking: { id: bookingId, bookingRef },
        selectionKey: removed.selectionKey,
        addOnEntry: {
          addOnId: removed.addOnId,
          nameSnapshot: String(removed.entry.nameSnapshot || ""),
          priceSnapshot: Number(removed.entry.priceSnapshot) || 0,
          quantity: Math.max(0, Math.floor(Number(removed.entry.quantity) || 0))
        },
        amount: removed.amount,
        reason,
        recordedBy: actorRole,
        recordedByUid: actorUid
      });
    }
  }

  return {
    breakfastSelections: redatedBreakfast.selections,
    breakfastTotal: redatedBreakfast.total,
    hasAnyBreakfast: redatedBreakfast.total > 0,
    otherAddOnSelections: redatedOtherAddOns.selections,
    otherAddOnTotal: redatedOtherAddOns.total,
    hasAnyOtherAddOns: redatedOtherAddOns.total > 0
  };
}

export async function handleCancelBooking(req: any, res: any) {
  const { bookingId, bookingRef, guestEmail, reason } = req.body;

  // Per BF-21 (booking-flow audit 2026-06-26): normalise
  // `reason` once here so the staff + guest paths share the
  // same downstream binding. Staff passes a free-form string;
  // guests go through `guestCancelSchema` which trims +
  // caps to 500 chars.
  let validReason = typeof reason === "string" ? reason.slice(0, 500) : "";

  // Per CRL-02 (2026-08-02): derive the audit metadata at
  // the entry point so every downstream branch (the staff
  // and the guest paths) shares the same contract. The
  // apiRouter only sets `req.staff` when `authenticateStaff`
  // succeeds, so the boolean check is the source-of-truth
  // (no client-supplied `source` field — the server is
  // authoritative). `cancelledBy` for the guest path is the
  // literal `"guest"` (no PII — the lookupToken / email are
  // not stored on the booking); for the staff path it is
  // the staff UID so the audit row is traceable to the
  // operator who performed the action.
  const isStaffCancellation = Boolean(req.staff?.uid);
  const cancellationSource: typeof CANCELLATION_SOURCES[number] = isStaffCancellation ? "staff" : "guest";
  const cancelledBy = isStaffCancellation
    ? String(req.staff.uid)
    : "guest";

  // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
  // forensic audit row's actor name. Resolved ONCE, before the
  // transaction — a Firestore transaction rejects a read after a
  // write, and this is a read. The guest path records no audit row
  // (it is not a staff mutation); the guest's cancellation is already
  // visible through the booking's `cancelledBy` / `cancelledAt`
  // milestone stamps.
  const cancelledByName = isStaffCancellation
    ? await resolveStaffDisplayName(req.staff?.uid)
    : "";

  // Per OCT-H8 (2026-10-20, decision #288): today's date in the
  // hotel timezone, captured ONCE at the entry point so every
  // transaction retry sees the same "future date" boundary (the
  // cancel path's auto-cancel rule is "service date >= today").
  const { todayStr: todayKey } = getManilaDateInfo();

  // Per BK-05 / decision #221 (2026-08-19): staff cancellations
  // require a non-empty reason. Mirrors the UCO pattern at the
  // checkout handler (`UNPAID_REASON_REQUIRED` — `bookings.ts:9643`)
  // which CLS-01 surfaced. The admin client (`BookingsPage.tsx`)
  // also gates the UI with `reasonRequired={true}` on all three
  // cancel `ConfirmForm`s (booking + 2 store-order call sites).
  // Guest cancellations are NOT gated here — they go through
  // `guestCancelSchema` in `apiRouter.ts` with their own
  // min-length validation. Defense-in-depth: even if a future
  // client refactor drops the prop, the server still rejects
  // empty-reason staff cancels with a 400 + the canonical
  // `CANCELLATION_REASON_REQUIRED` code.
  if (isStaffCancellation && !validReason.trim()) {
    return res.status(400).json({
      success: false,
      error: "CANCELLATION_REASON_REQUIRED",
      message:
        "A non-empty cancellation reason is required for staff cancellations."
    });
  }

  try {
    let bookingDocumentRef: any;
    let bookingData: any;
    // Per RPT-05 (QA pass 2026-10-21): the guest scope selector.
    // `parsed` is declared INSIDE the guest branch below, so reading
    // `parsed.data.scope` further down (outside that branch) was a
    // ReferenceError — the guest self-service cancel threw before it
    // could dispatch, so the "cancel my whole reservation" path was
    // dead. The schema already defaults `scope` to "room", so the
    // hoisted default matches the schema's own default.
    let guestRequestedScope: "room" | "reservation" = "room";

    // Per MRB-05 (2026-08-02, per decision #159): the
    // canonical `now` for the cancellation write + the
    // reservation header mirror. Captured at the top
    // of the try block (BEFORE the runTransaction) so
    // it's stable across transaction retries. The two
    // existing `new Date()` calls (one in `cancelledAt`,
    // one in `updatedAt`) are replaced with references
    // to this single `now` — no clock skew between
    // the cancellation stamp and the reservation
    // mirror. The voucher + corporate code `updatedAt`
    // writes also use this `now`.
    const now = new Date();

    // Per Addendum #4: load live policy settings once before the
    // transaction so we can (a) enforce the guest self-cancellation
    // toggle and (b) retroactively apply the active cancellation
    // policy to un-cancelled non-corporate-override bookings.
    const [liveWebsiteContentSnap, liveHotelConfigSnap] = await Promise.all([
      adminDb.collection("settings").doc("websiteContent").get(),
      adminDb.collection("settings").doc("hotelConfig").get()
    ]);
    const liveWebsiteContent = liveWebsiteContentSnap.exists ? (liveWebsiteContentSnap.data() || {}) : {};
    const liveHotelConfig = liveHotelConfigSnap.exists ? (liveHotelConfigSnap.data() || {}) : {};

    if (!isStaffCancellation && !normalizeGuestCancellationEnabled(liveHotelConfig.guestCancellationEnabled)) {
      return res.status(403).json({
        success: false,
        code: "GUEST_CANCELLATION_DISABLED",
        error: "Online self-cancellation is currently disabled. Please contact our front desk for assistance."
      });
    }

    if (req.staff) {
      if (bookingId) {
        bookingDocumentRef = adminDb.collection("bookings").doc(bookingId);
      } else if (bookingRef) {
        const query = adminDb.collection("bookings").where("bookingRef", "==", bookingRef).limit(1);
        const snapshot = await query.get();
        if (snapshot.empty) {
          return res.status(404).json({ success: false, error: "Booking not found." });
        }
        bookingDocumentRef = snapshot.docs[0].ref;
      } else {
        return res.status(400).json({ success: false, error: "Booking ID or Reference is required." });
      }

      const doc = await bookingDocumentRef.get();
      if (!doc.exists) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }
      bookingData = doc.data();
    } else {
      // Per BF-21 (booking-flow audit 2026-06-26): validate
      // the guest-self-service cancel input with the same
      // schema as lookup so a 100KB body / malformed email
      // never reaches Firestore.
      //
      // Per H2 (hardening batch 2026-06-26): the schema
      // accepts either `guestEmail` (legacy) OR `token`
      // (the per-booking `lookupToken`). The query below
      // branches on which was supplied.
      const parsed = guestCancelSchema.safeParse(req.body || {});
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          error: "Please provide a valid booking reference and email or lookup token."
        });
      }
      validReason = parsed.data.reason;
      // Per RPT-05 (QA pass 2026-10-21): hoist the parsed scope out
      // of this branch so the dispatch below can read it.
      guestRequestedScope = parsed.data.scope;

      const compositeFilter = parsed.data.token
        ? { field: "lookupToken", value: String(parsed.data.token).toLowerCase() }
        : { field: "guestEmail", value: parsed.data.guestEmail };

      const query = adminDb.collection("bookings")
        .where("bookingRef", "==", parsed.data.bookingRef)
        .where(compositeFilter.field, "==", compositeFilter.value)
        .limit(1);

      const snapshot = await query.get();
      if (snapshot.empty) {
        return res.status(404).json({
          success: false,
          error: parsed.data.token
            ? "Booking not found with matching token."
            : "Booking not found with matching email."
        });
      }

      bookingDocumentRef = snapshot.docs[0].ref;
      bookingData = snapshot.docs[0].data();
    }

    // Per CRL-03 (2026-08-02): the server-side status matrix
    // replaces the BF-16 "block terminal, allow everything else"
    // approach. Two checks in order:
    //
    //   (a) Universal terminal-status reject — no path can cancel
    //       a checked-in, checked-out, or already-cancelled
    //       booking. Cancellation is irreversible, so once the
    //       guest is on-property or past checkout, the status
    //       cannot flip back. Same 400 the BF-16 block produced.
    //
    //   (b) Source-specific authorisation — CRL-06 expands guest
    //       self-service to every pre-arrival status after adding
    //       the policy-derived financial preview. The staff path
    //       also covers every pre-arrival status. The split is enforced
    //       server-side so a client cannot POST a crafted body to
    //       bypass the guest restriction; the apiRouter's
    //       `authenticateStaff` check is the source of truth for
    //       the boolean.
    //
    //   Paid guest cancellations remain non-automatic financially:
    //   the cancellation commits, while any policy refund is left
    //   for staff processing (CRL-04/06).
    if (
      // Per MRB-05 PR #2 (2026-08-02, per decision #159):
      // the terminal-status reject now excludes
      // `checked-out`. The MRB-05 spec body says
      // "A production cancellation never deletes the
      // reservation; an all-cancelled reservation
      // remains the audit/financial record." The
      // post-settlement cancellation path (cancel a
      // stayed booking) is the clawback scenario for
      // the loyalty points — the reservation is the
      // audit record, not deleted; the booking's
      // `status` flips to `cancelled` and a negative
      // `pointsHistory` entry is recorded (the
      // `rewardsPoints` field is unchanged, the
      // invariant `rewardsPoints == sum(pointsHistory.points)`
      // is preserved). The `checked-in` and
      // `cancelled` cases remain rejected (in-house
      // cancellation is a separate flow; idempotent
      // rejection of an already-cancelled booking).
      bookingData.status === "checked-in"
      || bookingData.status === "cancelled"
    ) {
      return res.status(400).json({
        success: false,
        error: `Booking cannot be cancelled because its status is already ${bookingData.status}. Please contact the front desk.`
      });
    }
    if (
      !isStaffCancellation
      && !(GUEST_CANCELLABLE_STATUSES as readonly string[]).includes(String(bookingData.status || ""))
    ) {
      return res.status(400).json({
        success: false,
        error: "Your booking is past the self-service cancellation window. Please contact the front desk so a staff member can assist you with cancellation and any applicable refund."
      });
    }

    // Per MRB-13 (2026-08-02, per decision #166): the
    // scope selector. The schema default (`"room"`)
    // preserves byte-compatible single-child behavior for
    // every existing caller. The admin BookingsPage cancel
    // modal passes `scope` via `updateBookingStatus`; the
    // guest `/my-booking` page (per MRB-10) sends
    // `"reservation"` when the looked-up booking is part of
    // a multi-room reservation. The dispatch below honours
    // `scope === "reservation"` only when the looked-up
    // booking has a `reservationId` — a legacy pre-MRB-01
    // booking (no `reservationId`) carrying
    // `scope === "reservation"` silently falls back to the
    // per-child branch (a "reservation" of size 1 is
    // byte-equivalent to the per-child cancel).
    const requestedScope: "room" | "reservation" = isStaffCancellation
      ? (String((req.body || {}).scope || "").trim().toLowerCase() === "reservation"
        ? "reservation"
        : "room")
      : guestRequestedScope;
    const lookedUpReservationId = String(bookingData.reservationId || "").trim();
    const isReservationScope = requestedScope === "reservation" && lookedUpReservationId.length > 0;
    // Per MRB-13: the post-transaction email action depends
    // on the branch. The reservation-scope path fires the
    // `booking-cancelled-reservation` action (the
    // multi-room template added in MRB-09). The per-child
    // path keeps the legacy `booking-cancelled` action
    // (which MRB-09 already taught to render the full
    // reservation view when the booking has a
    // `reservationId`).
    const postTransactionAction: "booking-cancelled" | "booking-cancelled-reservation" = isReservationScope
      ? "booking-cancelled-reservation"
      : "booking-cancelled";
    let actualCancelledRoomCount = 1;

    if (isReservationScope) {
      // Per MRB-13 (2026-08-02, per decision #166):
      // the reservation-scope cancel. One transaction
      // cancels every cancellable child of the
      // reservation, decrements voucher + corporate
      // code `usageCount` exactly once per shared code
      // (deduped by the number of children that use
      // each code), runs the per-child MRB-05 loyalty
      // clawback for each cancelled child, and updates
      // the reservation header
      // (`cancelledRoomCount`, `activeRoomCount`, and
      // `paymentStatus` from the post-cancellation
      // state of every child). Children that are
      // already terminal (`checked-in` /
      // `cancelled`) or that fall outside the source-
      // specific cancellable set (guest path) are
      // skipped — "cancels every cancellable child"
      // per the spec body. The first-created child has
      // no special financial consequence because the
      // reservation folio (`reservations/{id}/payments`
      // and `refunds/`) is the source of truth, not
      // any individual booking doc.
      await adminDb.runTransaction(async (transaction) => {
        const reservationRef = adminDb.collection("reservations").doc(lookedUpReservationId);
        const reservationDoc = await transaction.get(reservationRef);
        if (!reservationDoc.exists) {
          throw new Error("Reservation not found.");
        }
        const reservationData = reservationDoc.data() || {};

        // Per MRB-13: read every child of the
        // reservation in one query. The query is
        // ordered by `reservationPosition` (the 1-
        // indexed position the create handler stamps
        // per MRB-01) so the surviving order matches
        // the on-reservation layout. Same shape as the
        // MRB-10 lookup child read.
        const childrenSnap = await transaction.get(
          adminDb.collection("bookings").where("reservationId", "==", lookedUpReservationId)
        );
        const children: Array<{ id: string; ref: any; data: any }> = childrenSnap.docs.map((d: any) => ({
          id: d.id,
          ref: d.ref,
          data: d.data() || {}
        }));

        // Per MRB-13: split the children into
        // cancellable + skipped. The terminal-status
        // set is universal; the source-specific
        // cancellable set mirrors the per-child
        // pre-transaction reject above. The same
        // `checked-out` exclusion that MRB-05 PR #2
        // added to the per-child path applies here
        // — a settled stay is still cancellable for
        // the clawback scenario, the reservation
        // remains the audit/financial record.
        const cancellableIds = new Set<string>();
        for (const child of children) {
          const status = String(child.data.status || "");
          if (status === "checked-in" || status === "cancelled") continue;
          if (
            !isStaffCancellation
            && !(GUEST_CANCELLABLE_STATUSES as readonly string[]).includes(status)
          ) {
            continue;
          }
          cancellableIds.add(child.id);
        }
        const cancelledCount = cancellableIds.size;
        actualCancelledRoomCount = cancelledCount;

        // Per CRL-07 (2026-08-03, per decision #173):
        // the reservation-scope liability snapshot.
        // Computed in the same transaction as the
        // status flip so the snapshot is atomic with
        // the audit stamps. The helper reads the
        // reservation folio (the same dual-read
        // pattern the cancel-preview uses — sign-aware
        // sum of `payments/` + `refunds/`) + runs
        // `evaluateCancelPreview` with the
        // cancellable-children set. The returned
        // snapshot is `null` when `policyRefund === 0`
        // (no liability work to do) and the field is
        // simply absent from the header update.
        // Per CRL-07 fix (2026-08-11, decision #184): the
        // snapshot fallback chain — child booking's own
        // snapshot, then the reservation header's. Without
        // the reservation fallback, every child whose
        // booking doc has no snapshot (the current state
        // — snapshots are written to the reservation
        // header at create time, not the child) produces
        // `policyRefund: 0` for any beyond-cutoff cancel,
        // silently swallowing the guest's refund. The
        // header's snapshot is the canonical source for
        // the whole reservation, so we use it here. Same
        // fix lives in `handleCancelPreview`.
        const reservationCancellationPolicySnapshotForLiability =
          (reservationData && reservationData.cancellationPolicySnapshot) || null;
        const cancellableChildren = children
          .filter((c) => cancellableIds.has(c.id))
          .map((c) => ({
            id: c.id,
            bookingRef: String(c.data.bookingRef || ""),
            status: String(c.data.status || ""),
            roomType: String(c.data.roomType || ""),
            totalPrice: Number(c.data.totalPrice) || 0,
            ratePerNight: Number(c.data.ratePerNight) || null,
            firstNightRate: extractFirstNightRate(c.data),
            numNights: Number(c.data.numNights) || null,
            reservationPosition: Number(c.data.reservationPosition) || null,
            cancellationPolicySnapshot: resolveRetroactiveCancellationSnapshot(
              c.data.cancellationPolicySnapshot || reservationCancellationPolicySnapshotForLiability,
              c.data.checkIn,
              liveWebsiteContent,
              liveHotelConfig
            )
          }));
        const liabilitySnapshot = await computeCancellationLiabilityInTransaction(
          transaction,
          {
            now,
            scope: "reservation",
            lookedUpBooking: cancellableChildren[0] || {
              id: bookingDocumentRef.id,
              bookingRef: String(bookingData.bookingRef || ""),
              status: String(bookingData.status || ""),
              roomType: String(bookingData.roomType || ""),
              totalPrice: Number(bookingData.totalPrice) || 0,
              ratePerNight: Number(bookingData.ratePerNight) || null,
              firstNightRate: extractFirstNightRate(bookingData),
              numNights: Number(bookingData.numNights) || null,
              reservationPosition: Number(bookingData.reservationPosition) || null,
              cancellationPolicySnapshot: resolveRetroactiveCancellationSnapshot(
                bookingData.cancellationPolicySnapshot || reservationCancellationPolicySnapshotForLiability,
                bookingData.checkIn,
                liveWebsiteContent,
                liveHotelConfig
              )
            },
            reservation: {
              id: lookedUpReservationId,
              reservationRef: String(reservationData.reservationRef || ""),
              totalPrice: Number(reservationData.totalPrice) || 0
            },
            cancellableChildren
          }
        );

        // Per MRB-13: dedup the voucher + corporate
        // code decrements. Each cancelled child
        // contributes its `voucherCode` (if any) and
        // `corporateCode` (if any). A code shared
        // across N children decrements `usageCount`
        // by N (the per-child `usageCount` was
        // incremented by N at create per MRB-08
        // decision #167). The dedup map's count is
        // the number of cancelled children using
        // that code, not 1. Same shape as the per-
        // child decrement (lines ~5240) but
        // deduped + scaled.
        const voucherCounts = new Map<string, number>();
        const corporateCounts = new Map<string, number>();
        const cancelledPromoIds = new Set<string>();
        const survivingPromoIds = new Set<string>();
        for (const child of children) {
          const childPromoId = String((child.data as any).appliedPromotion?.promotionId || "").trim();
          if (cancellableIds.has(child.id)) {
            const v = String(child.data.voucherCode || "").trim().toUpperCase();
            if (v) voucherCounts.set(v, (voucherCounts.get(v) || 0) + 1);
            const cp = String(child.data.corporateCode || "").trim().toUpperCase();
            if (cp) corporateCounts.set(cp, (corporateCounts.get(cp) || 0) + 1);
            if (childPromoId) cancelledPromoIds.add(childPromoId);
          } else if (String(child.data.status || "") !== "cancelled" && childPromoId) {
            survivingPromoIds.add(childPromoId);
          }
        }
        const promotionReleaseRequests = Array.from(cancelledPromoIds)
          .filter((promoId) => !survivingPromoIds.has(promoId))
          .map((promotionId) => ({ promotionId, count: 1, now }));

        // ── The cancellation READ phase (per FOL-03) ──────────────
        //
        // The voucher documents, the corporate-code documents, and the
        // members whose loyalty must be clawed back are all READ
        // here — above the per-child status writes below.
        //
        // The pre-FOL-03 code read them in the WRITE phase, after the
        // per-child `transaction.update(child.ref, ...)` had been
        // queued. Firestore's `runTransaction` rejects a read after a
        // write ("Firestore transactions require all reads to be
        // executed before all writes"), so the whole cancellation
        // died with a 500: the status flip rolled back, the voucher's
        // use was NOT released, and the guest's points were NOT
        // clawed back. Every one of those reads now happens before
        // the first write.
        const voucherDocs = new Map<string, any>();
        for (const code of voucherCounts.keys()) {
          voucherDocs.set(code, await transaction.get(adminDb.collection("vouchers").doc(code)));
        }
        const corporateDocs = new Map<string, any>();
        for (const code of corporateCounts.keys()) {
          corporateDocs.set(code, await transaction.get(adminDb.collection("corporateCodes").doc(code)));
        }
        const reservationPromotionRelease = await readPromotionReleases(
          transaction,
          promotionReleaseRequests
        );
        const clawbackMemberDocs = new Map<string, any>();
        for (const child of children) {
          if (!cancellableIds.has(child.id)) continue;
          const hasAwardedPoints =
            child.data.loyaltyAwardStatus === "awarded" && Number(child.data.pointsAwarded || 0) > 0;
          const hasRedeemedPoints = Number(child.data.pointsRedeemed || 0) > 0;
          if (!hasAwardedPoints && !hasRedeemedPoints) continue;
          const memberId = String(child.data.memberId || "").trim();
          if (!memberId || clawbackMemberDocs.has(memberId)) continue;
          clawbackMemberDocs.set(memberId, await transaction.get(adminDb.collection("members").doc(memberId)));
        }
        // ── The collected-amount READ (per FOL-03) ─────────────────
        //
        // `redateAddOnsForCancel` needs each child's collected amount
        // to decide which add-ons were paid for and therefore
        // refundable. When the booking's denormalized `paidAmount` is
        // not a positive number, that amount comes from the LEDGER —
        // and the ledger lives in Firestore, so resolving it is a READ.
        //
        // The pre-FOL-03 code resolved it INSIDE the helper, which the
        // reservation-scope cancel calls AFTER the per-child status
        // writes. The read therefore landed after a write, and
        // Firestore's `runTransaction` rejected the whole transaction
        // ("Firestore transactions require all reads to be executed
        // before all writes") — the cancel died with a 500 and the
        // status flip rolled back.
        //
        // The amounts are resolved HERE, in the read phase, and handed
        // to the helper so it performs no read of its own.
        const paidAmountsByChild = new Map<string, number>();
        for (const child of children) {
          if (!cancellableIds.has(child.id)) continue;
          if (paidAmountsByChild.has(child.id)) continue;
          paidAmountsByChild.set(
            child.id,
            await resolvePaidAmountForLiability({
              transaction,
              bookingId: child.id,
              bookingData: child.data
            })
          );
        }

        // Per MRB-13: per-child status flip + audit
        // stamps + loyalty clawback. The audit
        // metadata is the same shape the per-child
        // branch stamps (CRL-02 decision #159):
        // `cancelledAt`, `cancelledBy`,
        // `cancellationSource`, and `updatedAt`
        // share the `now` value captured at the
        // top of the handler. The loyalty clawback
        // mirrors MRB-05's per-child pattern: a
        // negative `pointsHistory` entry keyed
        // `clawback-${bookingId}` for each cancelled
        // child with `loyaltyAwardStatus ===
        // "awarded"` and a positive `pointsAwarded`.
        // The `rewardsPoints` field is NOT
        // decremented in place; the negative ledger
        // entry preserves the invariant
        // `rewardsPoints == sum(pointsHistory.points)`.
        for (const child of children) {
          if (!cancellableIds.has(child.id)) continue;

          // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
          // one forensic audit row per cancelled child, staged in
          // this transaction so each row commits atomically with its
          // own status change. The cancellation reason is the staff
          // member's free text — it rides the row's `reason` channel
          // (the deliberate channel for operational prose), never as
          // a changed VALUE.
          if (isStaffCancellation) {
            const childAudit = buildServerAuditEntry({
              actor: serverAuditActor(req.staff, cancelledByName),
              action: "bookings.cancel",
              targetId: child.id,
              targetLabel: `${child.data.bookingRef || child.id}`,
              before: { status: child.data.status },
              after: { status: "cancelled" },
              reason: validReason,
              timestamp: now
            });
            if (childAudit) stageServerAuditRow(transaction, childAudit);
          }

          transaction.update(child.ref, {
            status: "cancelled",
            cancellationReason: validReason,
            cancelledAt: now,
            cancelledBy,
            cancellationSource,
            updatedAt: now
          });
        }
        const memberPointsDelta = new Map<string, number>();
        let reservationSelfRedeemRefunded = false;
        for (const child of children) {
          if (!cancellableIds.has(child.id)) continue;
          const memberId = String(child.data.memberId || "").trim();
          if (!memberId) continue;
          const memberRef = adminDb.collection("members").doc(memberId);
          const memberDoc = clawbackMemberDocs.get(memberId);
          if (!memberDoc?.exists) continue;

          if (
            child.data.loyaltyAwardStatus === "awarded"
            && Number(child.data.pointsAwarded || 0) > 0
          ) {
            const clawbackPoints = -Number(child.data.pointsAwarded || 0);
            const clawbackHistoryRef = memberRef.collection("pointsHistory").doc(`clawback-${child.id}`);
            transaction.set(clawbackHistoryRef, {
              type: "clawback",
              points: clawbackPoints,
              bookingId: child.id,
              bookingRef: child.data.bookingRef,
              description: `Cancellation clawback for cancelled stay (${child.data.bookingRef})`,
              by: cancelledBy,
              createdAt: now,
              at: now
            });
            memberPointsDelta.set(memberId, (memberPointsDelta.get(memberId) || 0) + clawbackPoints);
            transaction.update(child.ref, {
              pointsAwarded: 0,
              loyaltyAwardStatus: "clawback-recorded",
              pointsAwardedAt: null
            });
          }

          const redeemedPts = Number(child.data.pointsRedeemed || 0);
          if (redeemedPts > 0) {
            const isSelfRedeem = String(child.data.pointsRedeemedBy || "").startsWith("self:");
            if (!isSelfRedeem || !reservationSelfRedeemRefunded) {
              if (isSelfRedeem) reservationSelfRedeemRefunded = true;
              const refundDocId = isSelfRedeem
                ? `refund-redeem-${lookedUpReservationId}`
                : `refund-redeem-${child.id}`;
              const refundHistoryRef = memberRef.collection("pointsHistory").doc(refundDocId);
              transaction.set(refundHistoryRef, {
                type: "manual",
                points: redeemedPts,
                bookingId: child.id,
                bookingRef: child.data.bookingRef,
                description: `Refunded redeemed points for cancelled booking (${child.data.bookingRef})`,
                reason: "Booking cancelled",
                by: cancelledBy,
                createdAt: now,
                at: now
              });
              memberPointsDelta.set(memberId, (memberPointsDelta.get(memberId) || 0) + redeemedPts);
            }
            transaction.update(child.ref, {
              pointsRedeemed: 0,
              pointsRedeemedValue: 0
            });
          }
        }
        for (const [memberId, delta] of memberPointsDelta.entries()) {
          if (delta === 0) continue;
          const memberDoc = clawbackMemberDocs.get(memberId);
          if (!memberDoc?.exists) continue;
          const currentBalance = Number(memberDoc.data()?.rewardsPoints || 0);
          transaction.update(adminDb.collection("members").doc(memberId), {
            rewardsPoints: Math.max(currentBalance + delta, 0),
            updatedAt: now
          });
        }

        // Per MRB-13: deduped voucher decrements.
        // One `transaction.update` per unique
        // voucher code, decremented by the count
        // of cancelled children that used it.
        //
        // Per FOL-03: the voucher / corporate-code documents are READ
        // in the read phase (above the per-child status writes) and
        // only WRITTEN here. The pre-FOL-03 code read them here,
        // after the status write had been queued — and Firestore's
        // `runTransaction` rejects a read after a write, so
        // cancelling a reservation whose child used a voucher died
        // with a 500 and the voucher's use was never released.
        for (const [code, count] of voucherCounts.entries()) {
          const vRef = adminDb.collection("vouchers").doc(code);
          const vDoc = voucherDocs.get(code);
          if (vDoc?.exists) {
            const vData = vDoc.data() || {};
            transaction.update(vRef, {
              usageCount: Math.max((Number(vData.usageCount) || 0) - count, 0),
              updatedAt: now
            });
          }
        }
        for (const [code, count] of corporateCounts.entries()) {
          const cpRef = adminDb.collection("corporateCodes").doc(code);
          const cpDoc = corporateDocs.get(code);
          if (cpDoc?.exists) {
            const cpData = cpDoc.data() || {};
            transaction.update(cpRef, {
              usageCount: Math.max((Number(cpData.usageCount) || 0) - count, 0),
              updatedAt: now
            });
          }
        }
        applyPromotionReleases(transaction, reservationPromotionRelease);

        // Per OCT-H8 (2026-10-20, decision #288): the add-on
        // re-dating for each cancelled child.
        //
        // Placed at the END of the transaction so every
        // `transaction.get` in this branch (the children read, the
        // member read, the voucher / corporate-code reads) has
        // already happened — the repo's FOL-03 "all reads before
        // any write" rule.
        //
        // `policyRefunded` is `true` when the CRL-07 policy
        // snapshot refunds money: the policy refund is a
        // PERCENTAGE OF THE COLLECTED AMOUNT, and the collected
        // amount already includes the add-ons — so a second
        // `category: "breakfast"` liability would refund the same
        // meal twice. See the helper's comment.
        const cancelPolicyRefunded = Boolean(
          liabilitySnapshot && Number(liabilitySnapshot.policyResult?.policyRefund) > 0
        );
        for (const child of children) {
          if (!cancellableIds.has(child.id)) continue;
          const redated = await redateAddOnsForCancel({
            transaction,
            bookingId: child.id,
            bookingRef: String(child.data.bookingRef || ""),
            booking: child.data,
            today: todayKey,
            actorUid: cancelledBy,
            actorRole: isStaffCancellation ? "front-desk" : "guest",
            policyRefunded: cancelPolicyRefunded,
            // Per FOL-03: resolved in the read phase (above), so the
            // helper performs no read after the per-child writes.
            paidAmount: paidAmountsByChild.get(child.id) ?? 0
          });
          transaction.update(child.ref, {
            breakfastSelections: redated.breakfastSelections,
            breakfastTotal: redated.breakfastTotal,
            hasAnyBreakfast: redated.hasAnyBreakfast,
            otherAddOnSelections: redated.otherAddOnSelections,
            otherAddOnTotal: redated.otherAddOnTotal,
            hasAnyOtherAddOns: redated.hasAnyOtherAddOns,
            updatedAt: now
          });
        }

        // Per BAR-02 (2026-08-08, per decision #203):
        // the five aggregate counter fields +
        // `paymentStatus` are no longer written to the
        // reservation header on cancel. Consumers
        // derive them via `deriveReservationCounters` +
        // `computeReservationAggregatePaymentStatus`
        // over the children at read time. The
        // per-child cancellation stamps (CRL-02) and
        // the liability snapshot (CRL-07) are still
        // written — those are real denormalized
        // values, not pure projections.
        // Per CRL-07 (2026-08-03, per decision #173):
        // the liability snapshot is stamped onto the
        // reservation header (the source of truth for
        // the reservation-scope cancel) only when
        // `policyRefund > 0` (the helper returns `null`
        // for no-refund cancels). The header field
        // shares the same `now` as the cancellation
        // stamp — no clock skew between the two.
        const reservationHeaderUpdate: Record<string, any> = {
          updatedAt: now
        };
        if (liabilitySnapshot) {
          reservationHeaderUpdate.cancellationLiability = liabilitySnapshot;
        }
        transaction.update(reservationRef, reservationHeaderUpdate);
      });
    } else {
      await adminDb.runTransaction(async (transaction) => {
      const freshBookingDoc = await transaction.get(bookingDocumentRef);
      if (!freshBookingDoc.exists) {
        throw new Error("Booking not found.");
      }
      const freshBooking = freshBookingDoc.data() || {};
      // Per CRL-03: mirror the pre-transaction check inside the
      // transaction so a concurrent status flip between the two
      // reads is caught. The terminal-status reject is universal;
      // the source-specific authorisation uses the same boolean
      // the handler captured at entry (req.staff) — a `req.staff`
      // value cannot change mid-handler, so capturing once is safe.
      if (
        // Per MRB-05 PR #2 (2026-08-02, per decision #159):
        // the in-transaction terminal-status reject
        // mirrors the pre-transaction check above —
        // excludes `checked-out` (allowed for the
        // clawback scenario) and still rejects
        // `checked-in` (in-house cancellation is a
        // separate flow) + `cancelled` (idempotent
        // rejection).
        freshBooking.status === "checked-in"
        || freshBooking.status === "cancelled"
      ) {
        throw new Error(`Booking cannot be cancelled because its status is already ${freshBooking.status}. Please contact the front desk.`);
      }
      if (
        !isStaffCancellation
        && !(GUEST_CANCELLABLE_STATUSES as readonly string[]).includes(String(freshBooking.status || ""))
      ) {
        throw new Error("GUEST_PAST_SELF_SERVICE_WINDOW");
      }

      const appliedVoucherCode = String(freshBooking.voucherCode || "").trim().toUpperCase();
      const appliedCorporateCode = String(freshBooking.corporateCode || "").trim().toUpperCase();
      let voucherRef: any = null;
      let voucherDoc: any = null;
      if (appliedVoucherCode) {
        voucherRef = adminDb.collection("vouchers").doc(appliedVoucherCode);
        voucherDoc = await transaction.get(voucherRef);
        if (!voucherDoc.exists) {
          const voucherQuery = adminDb.collection("vouchers")
            .where("code", "==", appliedVoucherCode)
            .limit(1);
          const voucherQuerySnap = await transaction.get(voucherQuery);
          if (!voucherQuerySnap.empty) {
            voucherDoc = voucherQuerySnap.docs[0];
            voucherRef = voucherDoc.ref;
          }
        }
      }
      let corporateCodeRef: any = null;
      let corporateCodeDoc: any = null;
      if (appliedCorporateCode) {
        corporateCodeRef = adminDb.collection("corporateCodes").doc(appliedCorporateCode);
        corporateCodeDoc = await transaction.get(corporateCodeRef);
        if (!corporateCodeDoc.exists) {
          const corporateCodeQuery = adminDb.collection("corporateCodes")
            .where("code", "==", appliedCorporateCode)
            .limit(1);
          const corporateCodeQuerySnap = await transaction.get(corporateCodeQuery);
          if (!corporateCodeQuerySnap.empty) {
            corporateCodeDoc = corporateCodeQuerySnap.docs[0];
            corporateCodeRef = corporateCodeDoc.ref;
          }
        }
      }
      const singleCancelledPromoId =
        Number((freshBooking as any).reservationRoomCount || 1) <= 1
          ? String((freshBooking as any).appliedPromotion?.promotionId || "").trim()
          : "";
      const singlePromotionRelease = await readPromotionReleases(
        transaction,
        singleCancelledPromoId ? [{ promotionId: singleCancelledPromoId, count: 1, now }] : []
      );

      // ── The loyalty-clawback READ (per FOL-03) ───────────────
      //
      // The member document whose earned points must be clawed back
      // is READ here — in the READ phase, above every write in this
      // transaction.
      //
      // The pre-FOL-03 code read it in the WRITE phase, after the
      // booking + reservation updates had been queued. Firestore's
      // `runTransaction` rejects a read after a write ("Firestore
      // transactions require all reads to be executed before all
      // writes"), so cancelling a single booking that had earned
      // loyalty died with a 500 and the points were never clawed
      // back.
      //
      // (The reservation-scope branch reads the SAME document through
      // its own `clawbackMemberDocs` map — one read per distinct
      // member, hoisted above that branch's per-child writes.)
      const memberIdForClawbackRead = String(freshBooking.memberId || "").trim();
      const clawbackMemberSnapshot =
        memberIdForClawbackRead
          ? await transaction.get(adminDb.collection("members").doc(memberIdForClawbackRead))
          : null;
      // Per CRL-07 (2026-08-03, per decision #173):
      // the per-child liability snapshot. Computed in
      // the same transaction as the status flip so
      // the snapshot is atomic with the audit
      // stamps. The helper is the same
      // `computeCancellationLiabilityInTransaction`
      // the reservation-scope branch uses — the only
      // difference is the `scope: "room"` flag and
      // the cancellable-children set is just this one
      // booking (per-child path). For new
      // reservations the snapshot lives on the
      // booking doc; for legacy null-`reservationId`
      // bookings the booking IS the reservation and
      // the snapshot lives here too. The header
      // mirror below (per MRB-05) updates the
      // reservation's `paymentStatus` but does NOT
      // touch the header's `cancellationLiability`
      // (the header has no liability field on a
      // per-child cancel — the cancelled child
      // carries the snapshot).
      // Per CRL-07 fix (2026-08-11, decision #184): the
      // per-child branch also needs the reservation
      // header snapshot as a fallback. The booking's
      // own `cancellationPolicySnapshot` is null in the
      // current write shape (the snapshot lives on the
      // reservation), so we read the header here. If
      // the header exists, use its snapshot; otherwise
      // (legacy null-`reservationId`) synthesize a
      // legacy-default snapshot from the booking's own
      // `checkIn` field — same fix as in
      // `handleCancelPreview`.
      const bookingReservationIdForLiability = String(freshBooking.reservationId || "").trim();
      let perChildReservationCancellationPolicySnapshot: any = null;
      if (bookingReservationIdForLiability.length > 0) {
        const perChildReservationRef = adminDb.collection("reservations").doc(bookingReservationIdForLiability);
        const perChildReservationDoc = await transaction.get(perChildReservationRef);
        if (perChildReservationDoc.exists) {
          perChildReservationCancellationPolicySnapshot =
            (perChildReservationDoc.data() || {}).cancellationPolicySnapshot || null;
        }
      }
      const perChildLegacyFallbackSnapshot = !bookingReservationIdForLiability && freshBooking.checkIn
        ? {
            cutoffHours: 48,
            refundPctBefore: 100,
            refundPctAfter: 0,
            policyText: "Cancellations made 48 hours or more before check-in are eligible for a full refund. Cancellations within 48 hours of check-in are non-refundable. No-shows will be charged the full booking amount.",
            scheduledCheckInTime: (freshBooking.checkIn.toDate
              ? freshBooking.checkIn.toDate()
              : new Date(freshBooking.checkIn)).toISOString(),
            source: "legacy-fallback" as const
          }
        : null;
      const perChildEffectiveSnapshot = resolveRetroactiveCancellationSnapshot(
        freshBooking.cancellationPolicySnapshot
          || perChildReservationCancellationPolicySnapshot
          || perChildLegacyFallbackSnapshot,
        freshBooking.checkIn,
        liveWebsiteContent,
        liveHotelConfig
      );
      const liabilitySnapshot = await computeCancellationLiabilityInTransaction(
        transaction,
        {
          now,
          scope: "room",
          lookedUpBooking: {
            id: bookingDocumentRef.id,
            bookingRef: String(freshBooking.bookingRef || ""),
            status: String(freshBooking.status || ""),
            roomType: String(freshBooking.roomType || ""),
            totalPrice: Number(freshBooking.totalPrice) || 0,
            ratePerNight: Number(freshBooking.ratePerNight) || null,
            firstNightRate: extractFirstNightRate(freshBooking),
            numNights: Number(freshBooking.numNights) || null,
            reservationPosition: Number(freshBooking.reservationPosition) || null,
            cancellationPolicySnapshot: perChildEffectiveSnapshot
          },
          // For per-child cancel, the helper needs
          // the reservation context (the folio read
          // uses the new subcollections when a
          // reservationId is present). For legacy
          // null-`reservationId` bookings the helper
          // falls through to the legacy per-booking
          // payments read.
          reservation: bookingReservationIdForLiability.length > 0
            ? {
              id: bookingReservationIdForLiability,
              reservationRef: String((freshBooking as any).reservationRef || ""),
              totalPrice: Number(freshBooking.totalPrice) || 0
            }
            : null,
          cancellableChildren: [{
            id: bookingDocumentRef.id,
            bookingRef: String(freshBooking.bookingRef || ""),
            status: String(freshBooking.status || ""),
            roomType: String(freshBooking.roomType || ""),
            totalPrice: Number(freshBooking.totalPrice) || 0,
            ratePerNight: Number(freshBooking.ratePerNight) || null,
            firstNightRate: extractFirstNightRate(freshBooking),
            numNights: Number(freshBooking.numNights) || null,
            reservationPosition: Number(freshBooking.reservationPosition) || null,
            cancellationPolicySnapshot: perChildEffectiveSnapshot
          }]
        }
      );

      // Per CRL-07: the booking doc update now also
      // carries the liability snapshot (when one was
      // produced). The status flip + audit stamps +
      // snapshot share a single `transaction.update`
      // call so a partial failure cannot leave a
      // half-stamped cancellation.
      const bookingUpdate: Record<string, any> = {
        status: "cancelled",
        cancellationReason: validReason,
        // Per CRL-02 (2026-08-02): the audit metadata is
        // stamped in the same transaction as the status
        // flip. `cancelledAt` uses the same `now` value
        // the `now` constant at the top of the try block
        // captured (BEFORE the runTransaction so it's
        // stable across transaction retries). A
        // sub-millisecond skew between `cancelledAt` and
        // `updatedAt` is acceptable for an audit field.
        // `cancelledBy` is the staff UID or the literal
        // "guest"; `cancellationSource` is the parallel
        // discriminator (one of CANCELLATION_SOURCES). A
        // partial failure cannot leave a half-stamped
        // cancellation — the four writes share a single
        // `transaction.update` call.
        cancelledAt: now,
        cancelledBy,
        cancellationSource,
        updatedAt: now
      };
      if (liabilitySnapshot) {
        bookingUpdate.cancellationLiability = liabilitySnapshot;
      }

      // Per OCT-H8 (2026-10-20, decision #288): the add-on
      // re-dating for the cancelled booking.
      //
      // Per `plan/features/BREAKFAST.md` §Edge cases 3, the
      // future-date selections are dropped and the PAID ones
      // generate a `category: "breakfast"` refund liability.
      //
      // The liability is opened ONLY when the cancellation policy
      // refunded nothing: the CRL-07 policy refund is a
      // PERCENTAGE OF THE COLLECTED MONEY, and the collected
      // money already includes the breakfast — a second
      // liability would refund the same meal twice. (A late
      // cancel refunds 0% of the policy, and that is exactly the
      // case the spec's rule exists for.)
      //
      // The re-dating runs AFTER the `liabilitySnapshot` (which
      // performs its own reads) and BEFORE the booking update, so
      // every read in this transaction precedes every write.
      //
      // Per FOL-03: the collected amount is resolved HERE, in the read
      // phase, and handed to the helper — so the helper performs no
      // read of its own and its position stops mattering.
      const perChildCancelPolicyRefunded = Boolean(
        liabilitySnapshot && Number(liabilitySnapshot.policyResult?.policyRefund) > 0
      );
      const perChildPaidAmount = await resolvePaidAmountForLiability({
        transaction,
        bookingId: bookingDocumentRef.id,
        bookingData: freshBooking
      });
      const perChildRedated = await redateAddOnsForCancel({
        transaction,
        bookingId: bookingDocumentRef.id,
        bookingRef: String(freshBooking.bookingRef || ""),
        booking: freshBooking,
        today: todayKey,
        actorUid: cancelledBy,
        actorRole: isStaffCancellation ? "front-desk" : "guest",
        policyRefunded: perChildCancelPolicyRefunded,
        paidAmount: perChildPaidAmount
      });
      bookingUpdate.breakfastSelections = perChildRedated.breakfastSelections;
      bookingUpdate.breakfastTotal = perChildRedated.breakfastTotal;
      bookingUpdate.hasAnyBreakfast = perChildRedated.hasAnyBreakfast;
      bookingUpdate.otherAddOnSelections = perChildRedated.otherAddOnSelections;
      bookingUpdate.otherAddOnTotal = perChildRedated.otherAddOnTotal;
      bookingUpdate.hasAnyOtherAddOns = perChildRedated.hasAnyOtherAddOns;

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
      // the forensic audit row for the single-booking staff
      // cancellation. Staged in this transaction, so the row commits
      // atomically with the status flip. The guest path records no
      // row (it is not a staff mutation) — the booking's
      // `cancelledBy` / `cancelledAt` stamps already carry it.
      if (isStaffCancellation) {
        const auditEntry = buildServerAuditEntry({
          actor: serverAuditActor(req.staff, cancelledByName),
          action: "bookings.cancel",
          targetId: bookingDocumentRef.id,
          targetLabel: `${freshBooking.bookingRef || bookingDocumentRef.id}`,
          before: { status: freshBooking.status },
          after: { status: "cancelled" },
          reason: validReason,
          timestamp: now
        });
        if (auditEntry) stageServerAuditRow(transaction, auditEntry);
      }

      transaction.update(bookingDocumentRef, bookingUpdate);

      // Per MRB-05 (2026-08-02, per decision #159):
      // the canonical `reservationId` derivation for
      // the reservation header mirror. Same
      // defensive coercion as the other Phase 3/5
      // handlers. The mirror is intentionally the
      // SAME `now` used for the cancellation stamp
      // (no clock skew between the two).
      const bookingReservationId = String((freshBooking as any).reservationId || "").trim();

      // Per MRB-05 (2026-08-02, per decision #159):
      // the reservation header's `paymentStatus`
      // mirror. The booking just transitioned to
      // `cancelled` (the only possible new status for
      // this handler — the terminal-status reject
      // guarantees the prior status was anything
      // but `checked-in` / `checked-out` /
      // `cancelled`). The mirror value comes from
      // the N>1 aggregate helper. The
      // `bookingReservationId.length > 0` guard skips
      // the write for legacy null-`reservationId`
      // bookings (pre-MRB-01) — byte-equivalent to
      // pre-Phase 5 behavior for legacy records.
      //
      // Note: the loyalty clawback (MRB open-question
      // Q1) — recompute the points the new settled
      // total would have earned + record a negative
      // `pointsHistory` entry when a room is cancelled
      // post-settlement — ships in THIS PR
      // (MRB-05 PR #2). The clawback code is below
      // (after the reservation header mirror). The
      // terminal-status reject above was also updated
      // Per BAR-02 (2026-08-08, per decision #203):
      // the `paymentStatus` mirror is no longer
      // written to the reservation header on a
      // single-cancel. Consumers derive it at read
      // time (an all-cancelled N=1 reservation
      // surfaces the `"cancelled"` aggregate
      // automatically). The per-child cancellation
      // stamps (CRL-02) + the liability snapshot
      // (CRL-07) on the booking doc are unchanged —
      // those are real denormalized values.
      if (bookingReservationId.length > 0) {
        const reservationRef = adminDb.collection("reservations").doc(bookingReservationId);
        transaction.update(reservationRef, {
          updatedAt: now
        });
      }

      // Per MRB-05 PR #2 (2026-08-02, per decision
      // #159, MRB open-question Q1): the loyalty
      // clawback. When a `checked-out` booking with
      // `loyaltyAwardStatus === "awarded"` and a
      // positive `pointsAwarded` is cancelled, the
      // member's `pointsHistory` receives a new
      // negative entry of `-(pointsAwarded)` (the
      // booking's settled total is now 0, so the
      // recomputed eligible points are 0, the delta
      // is the full awarded amount). The
      // `rewardsPoints` field is NOT decremented in
      // place — the negative ledger entry offsets
      // the original award so the invariant
      // `rewardsPoints == sum(pointsHistory.points)`
      // is preserved (a future change to the rewards
      // invariant that DECREMENTED the field would
      // be a silent corruption; the negative ledger
      // entry is the only correct mechanism). The
      // `pointsHistory` doc id uses the same
      // `clawback-${bookingId}` shape as the existing
      // `earn-${bookingId}` so the two entries are
      // paired + auditable. The transaction's read
      // happened BEFORE the booking's status flip,
      // so `freshBooking.loyaltyAwardStatus` and
      // `freshBooking.pointsAwarded` are the
      // pre-cancellation values.
      //
      // For the N=1 case (today's entire active
      // surface) the clawback zeroes the
      // `pointsAwarded`. For the N>1 case (future,
      // when MRB-06 lands + the per-reservation award
      // refactor lands) the recompute reads the
      // reservation's net settled total (NOT the
      // cancelled booking's) and computes the
      // delta against the per-reservation award. PR
      // #2 ships only the N=1 case — the N>1 case
      // is the same shape, scaled to read N child
      // bookings' settled totals instead of 1.
      if (
        freshBooking.loyaltyAwardStatus === "awarded"
        && Number(freshBooking.pointsAwarded || 0) > 0
      ) {
        const memberIdForClawback = String(freshBooking.memberId || "").trim();
        if (memberIdForClawback) {
          const clawbackMemberRef = adminDb.collection("members").doc(memberIdForClawback);
          // Per FOL-03: the member document is READ in the read phase
          // (see `clawbackMemberDoc` above), not here. The pre-FOL-03
          // code read it after the booking + reservation writes had
          // been queued — Firestore's `runTransaction` rejects a read
          // after a write, so cancelling a single booking that had
          // earned loyalty died with a 500 and the points were never
          // clawed back.
          const clawbackMemberDoc = clawbackMemberSnapshot;
          if (clawbackMemberDoc?.exists) {
            const clawbackPoints = -Number(freshBooking.pointsAwarded || 0);
            const clawbackBookingDocumentId = bookingDocumentRef.id;
            const clawbackHistoryRef = clawbackMemberRef.collection("pointsHistory").doc(`clawback-${clawbackBookingDocumentId}`);
            transaction.set(clawbackHistoryRef, {
              type: "clawback",
              points: clawbackPoints,
              bookingId: clawbackBookingDocumentId,
              bookingRef: freshBooking.bookingRef,
              description: `Cancellation clawback for cancelled stay (${freshBooking.bookingRef})`,
              by: cancelledBy,
              createdAt: now,
              at: now
            });
            const currentMemberPoints = Number(clawbackMemberDoc.data()?.rewardsPoints || 0);
            transaction.update(clawbackMemberRef, {
              rewardsPoints: Math.max(currentMemberPoints + clawbackPoints, 0),
              updatedAt: now
            });
            bookingUpdate.pointsAwarded = 0;
            bookingUpdate.loyaltyAwardStatus = "clawback-recorded";
            bookingUpdate.pointsAwardedAt = null;
            transaction.update(bookingDocumentRef, {
              pointsAwarded: 0,
              loyaltyAwardStatus: "clawback-recorded",
              pointsAwardedAt: null
            });
          }
        }
      }

      // Refund redeemed loyalty points on cancellation if the booking had an active redemption
      const singleRedeemedPoints = Number(freshBooking.pointsRedeemed || 0);
      if (singleRedeemedPoints > 0 && memberIdForClawbackRead && clawbackMemberSnapshot?.exists) {
        const refundMemberRef = adminDb.collection("members").doc(memberIdForClawbackRead);
        const refundHistoryRef = refundMemberRef.collection("pointsHistory").doc(`refund-redeem-${bookingDocumentRef.id}`);
        transaction.set(refundHistoryRef, {
          type: "manual",
          points: singleRedeemedPoints,
          bookingId: bookingDocumentRef.id,
          bookingRef: freshBooking.bookingRef,
          description: `Refunded redeemed points for cancelled booking (${freshBooking.bookingRef})`,
          reason: "Booking cancelled",
          by: cancelledBy,
          createdAt: now,
          at: now
        });
        const baseMemberPoints = Number(clawbackMemberSnapshot.data()?.rewardsPoints || 0);
        const alreadyClawedBack =
          freshBooking.loyaltyAwardStatus === "awarded" && Number(freshBooking.pointsAwarded || 0) > 0
            ? -Number(freshBooking.pointsAwarded || 0)
            : 0;
        transaction.update(refundMemberRef, {
          rewardsPoints: Math.max(baseMemberPoints + alreadyClawedBack + singleRedeemedPoints, 0),
          updatedAt: now
        });
        bookingUpdate.pointsRedeemed = 0;
        bookingUpdate.pointsRedeemedValue = 0;
        transaction.update(bookingDocumentRef, {
          pointsRedeemed: 0,
          pointsRedeemedValue: 0
        });
      }

      if (voucherDoc?.exists && voucherRef) {
        const voucherData = voucherDoc.data() || {};
        transaction.update(voucherRef, {
          usageCount: Math.max((Number(voucherData.usageCount) || 0) - 1, 0),
          updatedAt: now
        });
      }
      if (corporateCodeDoc?.exists && corporateCodeRef) {
        const corporateCodeData = corporateCodeDoc.data() || {};
        transaction.update(corporateCodeRef, {
          usageCount: Math.max((Number(corporateCodeData.usageCount) || 0) - 1, 0),
          updatedAt: now
        });
      }
      applyPromotionReleases(transaction, singlePromotionRelease);
    });
    }

    // The booking's DOCUMENT id, not the `bookingId` from the request
    // body. A cancel may identify the booking by `bookingRef` (the
    // guest's lookup token) instead of by id, and in that case the
    // body's `bookingId` is undefined — so the email view, the
    // liability projection and the notification were all addressed to
    // `undefined` and silently lost (they run inside a best-effort
    // try/catch, so the cancel still succeeded but the guest got no
    // email and the desk got no notification).
    const cancelledBookingDocumentId = bookingDocumentRef.id;

    try {
      // Per MRB-09 (2026-08-02, per decision #168) +
      // MRB-13 (2026-08-02, per decision #166): the
      // reservation-scope email view. The pre-MRB-09
      // per-child path stayed correct (one email per
      // cancelled child), but the body rendered only
      // the single room. The view loader reads the
      // reservation header + sibling children and
      // hands the multi-room view to the template.
      // The reservation-scope path fires
      // `booking-cancelled-reservation` (the
      // `rooms[]`-aware template added in MRB-09);
      // the per-child path keeps `booking-cancelled`
      // (which MRB-09 already taught to render the
      // full reservation view when the booking has a
      // `reservationId`).
      //
      // Per CRL-08 (2026-08-03, per decision #174):
      // the cancellation template renders the
      // financial breakdown. The projection comes
      // from `loadLiabilityProjectionForEmail`
      // (the same shape `handleAddRefund` + the
      // CRL-07 projection endpoint use). The
      // reservation-scope path's projection is
      // already attached by `loadReservationEmailView`
      // (which calls the helper internally); the
      // legacy null-`reservationId` path loads it
      // here so the bare-booking view also carries
      // the breakdown. The projection is `null`
      // when no liability was stamped (a pre-CRL-07
      // cancel or a no-refund cancel) — the template
      // falls through to the legacy
      // "no refund is issued automatically" copy.
      const { loadLiabilityProjectionForEmail } = await import("./email");
      const reservationView = await loadReservationEmailView(cancelledBookingDocumentId);
      const liabilityProjection = reservationView
        ? reservationView.liabilityProjection
        : await loadLiabilityProjectionForEmail({ bookingId: cancelledBookingDocumentId });
      const cancellationSourceForEmail: "guest" | "staff" | "system" = cancelledBy === "guest"
        ? "guest"
        : (cancelledBy === "system" ? "system" : "staff");
      await sendBookingTrigger(
        postTransactionAction,
        reservationView
          ? {
              ...reservationView,
              cancellationReason: validReason,
              cancellationSource: cancellationSourceForEmail,
              liabilityProjection
            }
          : { ...bookingData, cancellationReason: validReason, liabilityProjection }
      );
    } catch (emailErr) {
      console.error("Failed to send cancellation email:", emailErr);
    }

    // Per CRL-08 (2026-08-03, per decision #174):
    // the staff notification. Fires when the
    // destructive cancel stamps a non-null
    // `cancellationLiability` (the desk sees a
    // "money to process" alert in the bell
    // panel). For a no-refund cancel the
    // snapshot is `null` and the notification is
    // skipped (the absence means "no liability
    // work to do" per CRL-07). The title
    // includes the policy refund + the new state
    // so the desk knows the magnitude + the
    // lifecycle position without opening the
    // booking drawer. Best-effort (the
    // best-effort pattern #120 establishes — a
    // failed notification must never fail the
    // cancel it describes).
    try {
      const { writeNotification } = await import("../lib/notifications");
      // The snapshot the cancel just stamped
      // lives on the reservation header (for
      // reservation-scope cancels + new-path N=1)
      // OR the booking doc (per-child + legacy
      // null-`reservationId`). Read the
      // post-cancel snapshot from the same
      // location the cancel wrote to.
      const liabilityTargetRef = lookedUpReservationId
        ? adminDb.collection("reservations").doc(lookedUpReservationId)
        : adminDb.collection("bookings").doc(bookingDocumentRef.id);
      const liabilityDoc = await liabilityTargetRef.get();
      const liability = liabilityDoc.exists
        ? (liabilityDoc.data() as any)?.cancellationLiability
        : null;
      const policyRefund = Number(liability?.policyResult?.policyRefund || 0);
      const netCollected = Number(liability?.policyResult?.netCollected || 0);
      const retainedAmount = Number(liability?.policyResult?.retainedAmount || 0);
      if (liability && liability.policyResult) {
        const { computeCancellationLiabilityState } = await import("@spark-inn/shared");
        const projection = computeCancellationLiabilityState({ liability, processedAmount: 0 });
        const stateLabel = projection.stateLabel || "Pending refund";
        const notifTitle = policyRefund > 0
          ? `Cancellation refund pending — ${bookingData.bookingRef || cancelledBookingDocumentId} (${stateLabel}, ₱${policyRefund.toLocaleString("en-PH")})`
          : `Cancellation recorded — ${bookingData.bookingRef || cancelledBookingDocumentId} (no refund owed)`;
        await writeNotification({
          type: "cancellation-refund",
          title: notifTitle,
          entityType: "booking",
          entityId: cancelledBookingDocumentId,
          roomNumber: bookingData.roomNumber || null,
          bookingRef: bookingData.bookingRef || null
        });
      } else if (!isStaffCancellation) {
        // Per Addendum #4: every guest self-cancellation (even unpaid /
        // ₱0 refund) alerts the desk via the Admin Bell.
        await writeNotification({
          type: "cancellation-refund",
          title: `Guest self-cancelled — ${bookingData.bookingRef || cancelledBookingDocumentId} (₱0 refund)`,
          entityType: "booking",
          entityId: cancelledBookingDocumentId,
          roomNumber: bookingData.roomNumber || null,
          bookingRef: bookingData.bookingRef || null
        });
      }

      // Per AOP-03 (decision #348): if the cancelled booking had any active
      // add-on already marked `arranged`, alert Front Desk urgently so they
      // can cancel with the vendor/driver.
      const prepMap =
        bookingData.otherAddOnPrep && typeof bookingData.otherAddOnPrep === "object"
          ? (bookingData.otherAddOnPrep as Record<string, { status?: string }>)
          : {};
      const selMap =
        bookingData.otherAddOnSelections && typeof bookingData.otherAddOnSelections === "object"
          ? (bookingData.otherAddOnSelections as Record<string, Array<{ addOnId?: string; nameSnapshot?: string; quantity?: number; removedAt?: unknown }>>)
          : {};
      const arrangedCancelled: string[] = [];
      for (const [dateKey, entries] of Object.entries(selMap)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (!entry || entry.removedAt != null || (Number(entry.quantity) || 0) <= 0 || !entry.addOnId) {
            continue;
          }
          const key = `${dateKey}-${entry.addOnId}`;
          if (prepMap[key]?.status === "arranged") {
            arrangedCancelled.push(`${entry.nameSnapshot || entry.addOnId} (${dateKey})`);
          }
        }
      }
      if (arrangedCancelled.length > 0) {
        const more = arrangedCancelled.length > 1 ? ` (+${arrangedCancelled.length - 1} more)` : "";
        const roomSuffix = bookingData.roomNumber ? `, Room ${bookingData.roomNumber}` : "";
        await writeNotification({
          type: "addon-prep",
          title: `Arranged add-on cancelled — ${arrangedCancelled[0]}${more} (${bookingData.bookingRef || cancelledBookingDocumentId}${roomSuffix})`,
          entityType: "booking",
          entityId: cancelledBookingDocumentId,
          roomNumber: bookingData.roomNumber || null,
          bookingRef: bookingData.bookingRef || null
        });
      }

      // Per Addendum #4: every guest self-cancellation also sends a
      // staff email alert to RESEND_ADMIN_EMAIL.
      if (!isStaffCancellation) {
        try {
          await sendStaffGuestCancellationTrigger({
            booking: bookingData,
            scope: guestRequestedScope,
            cancelledCount: actualCancelledRoomCount,
            netCollected,
            retainedAmount,
            policyRefund,
            reason: validReason
          });
        } catch (staffEmailErr) {
          console.error("[cancel-booking] Staff cancellation email failed; continuing:", staffEmailErr);
        }
      }
    } catch (notifErr) {
      console.error("[cancel-booking] Staff notification failed; continuing:", notifErr);
    }

    return res.status(200).json({ success: true });
  } catch (error: any) {
    // Per CRL-03: the in-transaction check raises
    // `GUEST_PAST_SELF_SERVICE_WINDOW` when a concurrent status
    // flip moved the booking past the guest-cancellable set
    // between the handler's pre-transaction read and the
    // transaction's re-read. Map to a 400 with the same message
    // the pre-transaction check surfaces so the client UX is
    // consistent regardless of which check caught it.
    if (error?.message === "GUEST_PAST_SELF_SERVICE_WINDOW") {
      return res.status(400).json({
        success: false,
        error: "Your booking is past the self-service cancellation window. Please contact the front desk so a staff member can assist you with cancellation and any applicable refund."
      });
    }
    console.error("Booking cancellation handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }
}

// Per CRL-06 (2026-08-02): the cancellation preview
// handler. Returns the financial effect of a cancel
// WITHOUT mutating anything — the guest + admin
// modals call this on open (and on scope flip in the
// admin modal) and render the breakdown before the
// user taps confirm. The destructive cancel never
// auto-refunds (CRL-04); the preview makes that
// explicit by surfacing `staffProcessingRequired`
// when the policy refunds money AND the guest has
// paid.
//
// Auth is the same as the destructive cancel: staff
// requests bypass the body schema and look up by
// `bookingId` / `bookingRef`; guest requests go
// through `guestCancelPreviewSchema` and require the
// `bookingRef + (email | token)` credential. The
// apiRouter applies a 10/min/IP rate limit so a
// flood of previews is bounded independently of the
// cancel bucket. The handler is read-only — no
// `runTransaction`, no writes to Firestore.
export async function handleCancelPreview(req: any, res: any) {
  const { bookingId, bookingRef } = req.body || {};

  // Derive the scope selector the same way the cancel
  // handler does (see `handleCancelBooking`): the staff
  // path reads `req.body.scope` directly (no schema
  // gate on the staff body), the guest path uses the
  // schema-validated value. Default `"room"` keeps
  // the legacy single-child behavior for every
  // existing caller that omits the field.
  let requestedScope: "room" | "reservation" = req.staff
    ? (String((req.body || {}).scope || "").trim().toLowerCase() === "reservation"
      ? "reservation"
      : "room")
    : "room";

  try {
    let bookingDocumentRef: any;
    let bookingData: any;

    const [previewWebsiteContentSnap, previewHotelConfigSnap] = await Promise.all([
      adminDb.collection("settings").doc("websiteContent").get(),
      adminDb.collection("settings").doc("hotelConfig").get()
    ]);
    const previewWebsiteContent = previewWebsiteContentSnap.exists ? (previewWebsiteContentSnap.data() || {}) : {};
    const previewHotelConfig = previewHotelConfigSnap.exists ? (previewHotelConfigSnap.data() || {}) : {};

    if (req.staff) {
      // Per CRL-06: staff preview bypasses the
      // guest credential (the staff is already
      // authenticated). Same resolution shape as
      // the cancel handler — `bookingId` preferred,
      // `bookingRef` as a fallback.
      if (bookingId) {
        bookingDocumentRef = adminDb.collection("bookings").doc(bookingId);
      } else if (bookingRef) {
        const query = adminDb.collection("bookings").where("bookingRef", "==", bookingRef).limit(1);
        const snapshot = await query.get();
        if (snapshot.empty) {
          return res.status(404).json({ success: false, error: "Booking not found." });
        }
        bookingDocumentRef = snapshot.docs[0].ref;
      } else {
        return res.status(400).json({ success: false, error: "Booking ID or Reference is required." });
      }

      const doc = await bookingDocumentRef.get();
      if (!doc.exists) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }
      bookingData = doc.data();
    } else {
      // Per CRL-06: the guest preview goes through
      // `guestCancelPreviewSchema` (the credential
      // gate) and reads the booking the same way the
      // cancel handler does. No Turnstile (the
      // preview is read-only, the credential is the
      // gate, the apiRouter rate limit is the
      // secondary defence).
      const parsed = guestCancelPreviewSchema.safeParse(req.body || {});
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          error: "Please provide a valid booking reference and email or lookup token."
        });
      }
      requestedScope = parsed.data.scope;
      const compositeFilter = parsed.data.token
        ? { field: "lookupToken", value: String(parsed.data.token).toLowerCase() }
        : { field: "guestEmail", value: parsed.data.guestEmail };

      const query = adminDb.collection("bookings")
        .where("bookingRef", "==", parsed.data.bookingRef)
        .where(compositeFilter.field, "==", compositeFilter.value)
        .limit(1);
      const snapshot = await query.get();
      if (snapshot.empty) {
        return res.status(404).json({
          success: false,
          error: parsed.data.token
            ? "Booking not found with matching token."
            : "Booking not found with matching email."
        });
      }
      bookingDocumentRef = snapshot.docs[0].ref;
      bookingData = snapshot.docs[0].data();
    }

    // The reservation-scope path needs the looked-up
    // booking's `reservationId` to read the siblings
    // + the reservation header. The per-child path
    // (scope === "room" OR legacy null-
    // `reservationId`) skips the sibling read.
    const lookedUpReservationId = String(bookingData.reservationId || "").trim();
    const hasReservation = lookedUpReservationId.length > 0;
    const isReservationScope = requestedScope === "reservation" && lookedUpReservationId.length > 0;

    // Per CRL-06: the canonical `now` for the
    // policy evaluation. Captured here (not inside
    // the helper) so the previews triggered by the
    // same modal open stay consistent — a re-render
    // on scope flip uses a fresh `now` (the policy
    // cutoff can move between renders).
    const now = new Date();

    // Per CRL-06: read the reservation header + N
    // children (when reservation-scope) or the single
    // looked-up booking (per-child). The same shape
    // the cancel handler uses for the reservation-
    // scope branch.
    let reservation: { id: string; reservationRef: string; totalPrice: number } | null = null;
    let cancellableChildren: Array<{
      id: string;
      bookingRef: string;
      status: string;
      roomType: string;
      totalPrice: number;
      ratePerNight?: number | null;
      firstNightRate?: number | null;
      numNights?: number | null;
      reservationPosition: number | null;
      cancellationPolicySnapshot: any;
    }> = [];
    let allocationSubtotal = Math.max(Number(bookingData.totalPrice) || 0, 0);
    // Per CRL-06 fix (2026-08-11, decision #184): the
    // reservation header's snapshot. Hoisted to the
    // outer `try` scope because the anchor's snapshot
    // fallback chain (just below the `if`/`else`,
    // `lookedUpBookingForHelper.cancellationPolicySnapshot`)
    // references it. Keeping the declaration inside
    // `if (hasReservation) { ... }` put the binding
    // in the inner block scope, so the outer reference
    // threw `ReferenceError: reservationCancellationPolicySnapshot
    // is not defined` and surfaced as a 500 on every
    // cancel-preview for a booking that has a
    // `reservationId` (the common modern path). The
    // legacy `!hasReservation` branch never assigns it
    // (it stays `null`) and the anchor's ternary gates
    // the use to the reservation case — same fallback
    // semantics, just declared where it's read.
    let reservationCancellationPolicySnapshot: any = null;

    if (hasReservation) {
      const reservationRef = adminDb.collection("reservations").doc(lookedUpReservationId);
      const [reservationDoc, childrenSnap] = await Promise.all([
        reservationRef.get(),
        adminDb.collection("bookings")
          .where("reservationId", "==", lookedUpReservationId)
          .get()
      ]);
      if (!reservationDoc.exists) {
        return res.status(404).json({ success: false, error: "Reservation not found." });
      }
      const reservationSnapshot = reservationDoc.data() || {};
      reservation = {
        id: lookedUpReservationId,
        reservationRef: String(reservationSnapshot.reservationRef || ""),
        totalPrice: Number(reservationSnapshot.totalPrice) || 0
      };
      // Per CRL-06 fix (2026-08-11, decision #184): at
      // booking creation the snapshot is written to the
      // RESERVATION header (`reservations/{id}.cancellationPolicySnapshot`),
      // not to the child booking. The cancel-preview
      // helper (`evaluateCancelPreview`) reads the
      // snapshot off each child; without this fallback,
      // a null child snapshot falls through to
      // `checkInMs = Date.now()` (the helper's
      // `fallbackContext.checkInDateKey` is empty
      // string) and the time math silently reads
      // "0.0 hours before check-in" — every
      // beyond-cutoff cancel reports the wrong refund
      // even though the guest's actual check-in is days
      // away. The reservation header is the canonical
      // source (every child under it was stamped with
      // the same policy at create time, per CRL-05), so
      // we fall back to it here. Same fix lives in
      // `handleCancelBooking` (the destructive-cancel
      // liability computation uses the same shape).
      reservationCancellationPolicySnapshot =
        reservationSnapshot.cancellationPolicySnapshot || null;
      const eligibleChildren = childrenSnap.docs
        .map((d: any) => {
          const data = d.data() || {};
          // The preview's cancellable set mirrors the
          // cancel handler's filter: terminal
          // (`checked-in` / `cancelled`) + source-
          // mismatched statuses are skipped. The
          // guest preview is always the guest path
          // (the staff preview uses the staff
          // source). For the source-specific filter:
          // - guest path: only `GUEST_CANCELLABLE_STATUSES`
          //   (per CRL-03)
          // - staff path: every pre-arrival status
          //   (the cancel handler covers all of them)
          const status = String(data.status || "");
          if (status === "checked-in" || status === "cancelled") return null;
          if (
            !req.staff
            && !(GUEST_CANCELLABLE_STATUSES as readonly string[]).includes(status)
          ) {
            return null;
          }
          return {
            id: d.id,
            bookingRef: String(data.bookingRef || ""),
            status,
            roomType: String(data.roomType || ""),
            totalPrice: Number(data.totalPrice) || 0,
            ratePerNight: Number(data.ratePerNight) || null,
            firstNightRate: extractFirstNightRate(data),
            numNights: Number(data.numNights) || null,
            reservationPosition: Number(data.reservationPosition) || null,
            cancellationPolicySnapshot: resolveRetroactiveCancellationSnapshot(
              data.cancellationPolicySnapshot || reservationCancellationPolicySnapshot,
              data.checkIn,
              previewWebsiteContent,
              previewHotelConfig
            )
          };
        })
        .filter(Boolean) as typeof cancellableChildren;
      allocationSubtotal = eligibleChildren.reduce(
        (sum, child) => sum + Math.max(Number(child.totalPrice) || 0, 0),
        0
      );
      cancellableChildren = isReservationScope
        ? eligibleChildren
        : eligibleChildren.filter((child) => child.id === bookingDocumentRef.id);
    } else {
      // The per-child path is byte-equivalent to the
      // destructive cancel's per-child branch — a
      // single child with the looked-up booking's
      // own snapshot. The legacy null-`reservationId`
      // path is the same shape (no sibling read).
      // Per CRL-06 fix (2026-08-11, decision #184):
      // pre-MRB-01 bookings have no reservation
      // header to fall back to + the booking doc itself
      // has no snapshotted policy. Without this
      // constructor, the helper's `fallbackContext`
      // has `checkInDateKey: ""` and falls through to
      // `checkInMs = Date.now()` (same 0h-readout bug
      // as the reservation case). We synthesize a
      // legacy-default snapshot from the booking's own
      // `checkIn` field so the time math uses the
      // real check-in date.
      const legacyFallbackSnapshot = bookingData.checkIn
        ? {
            cutoffHours: 48,
            refundPctBefore: 100,
            refundPctAfter: 0,
            policyText: "Cancellations made 48 hours or more before check-in are eligible for a full refund. Cancellations within 48 hours of check-in are non-refundable. No-shows will be charged the full booking amount.",
            scheduledCheckInTime: (bookingData.checkIn.toDate
              ? bookingData.checkIn.toDate()
              : new Date(bookingData.checkIn)).toISOString(),
            source: "legacy-fallback" as const
          }
        : null;
      cancellableChildren = [{
        id: bookingDocumentRef.id,
        bookingRef: String(bookingData.bookingRef || ""),
        status: String(bookingData.status || ""),
        roomType: String(bookingData.roomType || ""),
        totalPrice: Number(bookingData.totalPrice) || 0,
        ratePerNight: Number(bookingData.ratePerNight) || null,
        firstNightRate: extractFirstNightRate(bookingData),
        numNights: Number(bookingData.numNights) || null,
        reservationPosition: Number(bookingData.reservationPosition) || null,
        cancellationPolicySnapshot: resolveRetroactiveCancellationSnapshot(
          bookingData.cancellationPolicySnapshot || legacyFallbackSnapshot,
          bookingData.checkIn,
          previewWebsiteContent,
          previewHotelConfig
        )
      }];
    }

    // Per CRL-06: read the reservation folio (or
    // the legacy per-booking folio) to compute the
    // net-collected total. The reservation case
    // reads `reservations/{id}/payments` +
    // `reservations/{id}/refunds`; the legacy case
    // reads `bookings/{id}/payments` +
    // `bookings/{id}/refunds`. The sign-aware sum
    // (refunds are negative on the wire, per CRL-01)
    // is the same shape `getReservationFolioSummary`
    // uses internally — we inline the math here so
    // the preview stays a single read pass with no
    // extra helper overhead.
    let reservationNetCollected = 0;
    if (hasReservation && reservation) {
      const [reservationPaymentsSnap, reservationRefundsSnap] = await Promise.all([
        adminDb.collection("reservations").doc(reservation.id).collection("payments").get(),
        adminDb.collection("reservations").doc(reservation.id).collection("refunds").get()
      ]);
      reservationNetCollected =
        reservationPaymentsSnap.docs.reduce((sum: number, d: any) => {
          const data = d.data();
          if (data?.voided === true) return sum;
          return sum + (Number(data?.amount) || 0);
        }, 0) +
        reservationRefundsSnap.docs.reduce((sum: number, d: any) => {
          const data = d.data();
          if (data?.voided === true) return sum;
          return sum + (Number(data?.amount) || 0);
        }, 0);
    } else {
      // Legacy per-booking path. The bookings/{id}/
      // payments subcollection carries both payments
      // (positive) and refunds (negative, per CRL-01)
      // in the legacy adapter — the sign-aware sum
      // gives the net collected.
      const legacyFolioSnap = await adminDb.collection("bookings")
        .doc(bookingDocumentRef.id)
        .collection("payments")
        .get();
      reservationNetCollected = legacyFolioSnap.docs.reduce((sum: number, d: any) => {
        const data = d.data();
        if (data?.voided === true) return sum;
        return sum + (Number(data?.amount) || 0);
      }, 0);
    }

    // Per CRL-06: shape the looked-up booking for the
    // helper. The `lookedUpBooking` is the room the
    // guest opened the preview on (the anchor); the
    // `cancellableChildren` is the full set the
    // policy applies to (a single child for `"room"`
    // scope, N children for `"reservation"` scope).
    // Per CRL-06 fix (2026-08-11, decision #184): the
    // snapshot fallback chain — child booking's own
    // snapshot, then the reservation header's, then
    // (for legacy no-`reservationId` bookings) a
    // synthesized legacy snapshot from the booking's
    // `checkIn` field. The chain is in `cancellableChildren`
    // already; we mirror it here for the anchor so the
    // helper's policy text + cutoff source match.
    const legacyFallbackSnapshotForAnchor = !hasReservation && bookingData.checkIn
      ? {
          cutoffHours: 48,
          refundPctBefore: 100,
          refundPctAfter: 0,
          policyText: "Cancellations made 48 hours or more before check-in are eligible for a full refund. Cancellations within 48 hours of check-in are non-refundable. No-shows will be charged the full booking amount.",
          scheduledCheckInTime: (bookingData.checkIn.toDate
            ? bookingData.checkIn.toDate()
            : new Date(bookingData.checkIn)).toISOString(),
          source: "legacy-fallback" as const
        }
      : null;
    const lookedUpBookingForHelper = {
      id: bookingDocumentRef.id,
      bookingRef: String(bookingData.bookingRef || ""),
      status: String(bookingData.status || ""),
      roomType: String(bookingData.roomType || ""),
      totalPrice: Number(bookingData.totalPrice) || 0,
      ratePerNight: Number(bookingData.ratePerNight) || null,
      firstNightRate: extractFirstNightRate(bookingData),
      numNights: Number(bookingData.numNights) || null,
      reservationPosition: Number(bookingData.reservationPosition) || null,
      cancellationPolicySnapshot: resolveRetroactiveCancellationSnapshot(
        bookingData.cancellationPolicySnapshot
          || (hasReservation ? reservationCancellationPolicySnapshot : legacyFallbackSnapshotForAnchor),
        bookingData.checkIn,
        previewWebsiteContent,
        previewHotelConfig
      )
    };

    const preview = evaluateCancelPreview({
      scope: requestedScope,
      now,
      lookedUpBooking: lookedUpBookingForHelper,
      reservation,
      cancellableChildren,
      reservationNetCollected,
      allocationSubtotal
    });

    return res.status(200).json({ success: true, preview });
  } catch (error: any) {
    console.error("Booking cancellation preview error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }
}

export async function handleAddPayment(req: any, res: any) {
  const { bookingId, paymentId, amount, method, note, transactionReference } = req.body || {};
  if (!bookingId || !paymentId || amount === undefined || !method) {
    return res.status(400).json({ success: false, error: "Booking ID, payment ID, amount, and payment method are required." });
  }
  if (!PREALLOCATED_PAYMENT_ID_REGEX.test(String(paymentId))) {
    return res.status(400).json({ success: false, error: "Invalid payment ID format." });
  }

  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return res.status(400).json({ success: false, error: "Payment amount must be a positive number." });
  }

  // Per S4 (soft batch 2026-06-26): a 1B-peso typo would
  // otherwise land in the payments subcollection + inflate
  // the running total past `totalPrice` and skew the audit
  // trail. Cap at 1,000,000 PHP — the largest realistic
  // single payment for a hotel room.
  if (numericAmount > 1_000_000) {
    return res.status(400).json({ success: false, error: "Payment amount exceeds the 1,000,000 per-transaction limit." });
  }

  // Trim + cap the free-form note. A 100KB note used to
  // land in the payments subcollection as-is.
  const safeNote = typeof note === "string" ? note.trim().slice(0, 500) : "";

  // Per PRC-07: method-aware transaction reference validation.
  // Resolve the requirement from server-side config, never from the client.
  const safeTransactionReference = typeof transactionReference === "string"
    ? transactionReference.trim().slice(0, 200) || null
    : null;

  // Per BF-14 (booking-flow audit 2026-06-26): the previous
  // implementation wrote the new payment, then re-read the
  // entire `bookings/{id}/payments` subcollection to compute
  // the running total. Two staff adding payments in parallel
  // could each see the other's write missing and either
  // (a) both decide `fullyPaid === false` and miss the
  // `payment-confirmed` trigger, or (b) both decide
  // `fullyPaid === true` and send duplicate `payment-confirmed`
  // emails. The fix appends the payment + re-sums + decides
  // the staff-new-payment dedup inside a Firestore transaction,
  // then defers the email sends to a single follow-up read.
  const staffUid = req.staff?.uid || "staff";

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);

  const paymentRecord: Record<string, any> = {
    type: "payment",
    amount: numericAmount,
    method,
    note: safeNote,
    transactionReference: safeTransactionReference,
    reason: null,
    approvedBy: null,
    recordedBy: staffUid,
    recordedAt: new Date()
  };
  if (!safeTransactionReference) delete paymentRecord.transactionReference;

  // Result of the transaction — used to decide which emails to
  // fire after the transaction commits.
  let totalPaid = 0;
  let totalPrice = 0;
  let isConfirmableStatus = false;
  let fullyPaid = false;
  let transitionedToPaymentConfirmed = false;
  let hadPaymentProof = false;
  let staffPaymentMarkerMissing = true;
  let bookingDataSnapshot: any = null;
  let loyaltyPointsAwarded = 0;
  let idempotentReplay = false;
  // Per FOL-05 (2026-08-07, per decision #201): the
  // count of sibling children that just transitioned to
  // `payment-confirmed` inside this add-payment
  // transaction. Surfaced in the post-transaction response
  // for symmetry with `handleVerifyAndRecordPayment`'s
  // `siblingFlippedCount`. Zero for the N=1 case.
  let siblingFlippedCount = 0;

  // Per MRB-04 Phase 3 (2026-08-02, per decision #159): the
  // canonical `now` for both the booking update AND the
  // reservation header mirror. Captured OUTSIDE the
  // `runTransaction` so it's stable across transaction
  // retries (Firestore may re-run a transaction up to a few
  // times; capturing `now` inside the closure would produce a
  // new Date on every retry and skew the `updatedAt` audit
  // trail). Used in the booking update + the reservation
  // header mirror — one Date per request, no second `new Date()`
  // call inside the transaction.
  const now = new Date();

  try {
    await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(bookingId);
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) {
        throw new Error("Booking not found");
      }
      const bookingData = bookingDoc.data()!;
      bookingDataSnapshot = bookingData;
      transitionedToPaymentConfirmed = false;

      // Per PRC-07: method-aware transaction reference requirement.
      // Resolve from server-side config, never trust the client.
      if (method !== "pay-at-hotel" && method !== "add-to-bill") {
        const hotelConfigDoc = await transaction.get(adminDb.collection("settings").doc("hotelConfig"));
        const hotelConfig = hotelConfigDoc.exists ? hotelConfigDoc.data()! : {};
        const paymentMethodsArr: any[] = Array.isArray(hotelConfig.paymentMethods) ? hotelConfig.paymentMethods : [];
        const pmConfig = paymentMethodsArr.find((p: any) => p && p.method === method);
        const isRefRequired = pmConfig ? pmConfig.requireReferenceNumber !== false : true;
        if (isRefRequired && !safeTransactionReference) {
          throw new Error("Transaction reference is required for this payment method.");
        }
      }

      // Per MRB-04 Phase 2 (2026-08-02, per decision
      // #159): the reservation-owned payment subcollection
      // path. For new reservations (post-MRB-01, i.e.
      // `bookingData.reservationId` is non-null), the
      // payment record lives at
      // `reservations/{reservationId}/payments/{paymentId}`
      // (the reservation header is the canonical money
      // source). For legacy null-`reservationId` bookings
      // (pre-MRB-01), the payment record stays at
      // `bookings/{bookingId}/payments/{paymentId}` (the
      // historical contract). The status transitions on the
      // booking doc (`payment-confirmed` + the loyalty
      // award) stay the same for both paths — only the
      // payment RECORD moves to the new subcollection.
      const bookingReservationId = String((bookingData as any).reservationId || "").trim();
      const paymentsRef = bookingReservationId.length > 0
        ? adminDb.collection("reservations").doc(bookingReservationId).collection("payments")
        : bookingRef.collection("payments");
      // Read existing payments before queuing writes. Firestore
      // transactions reject reads after writes, and the final
      // total is the current sum plus this new payment.
      const paymentsSnapshot = await transaction.get(paymentsRef);
      const existingPaid = paymentsSnapshot.docs.reduce((sum, docSnap) => {
        const data = docSnap.data() as { amount?: number; voided?: boolean };
        if (data.voided === true) return sum;
        return sum + Number(data.amount || 0);
      }, 0);
      const existingPayment = paymentsSnapshot.docs.find((docSnap: any) => docSnap.id === paymentId);
      if (existingPayment) {
        const existingData = existingPayment.data();
        const sameRequest = Number(existingData.amount) === numericAmount
          && String(existingData.method) === String(method)
          && String(existingData.note || "") === safeNote
          && String(existingData.transactionReference || "") === (safeTransactionReference || "");
        if (!sameRequest) throw new Error("Payment ID has already been used for a different payment.");
        idempotentReplay = true;
        totalPaid = existingPaid;
        totalPrice = Number(bookingData.totalPrice || 0);
        fullyPaid = totalPrice > 0 && totalPaid >= totalPrice;
        staffPaymentMarkerMissing = false;
        return;
      }
      totalPaid = existingPaid + numericAmount;

      // Per FOL-05 (2026-08-07, per decision #201): the
      // Per FOL-05 (2026-08-07, per decision #201):
      // sibling-flip pre-read. Same pattern as
      // `handleVerifyAndRecordPayment` — pre-read every
      // child of the reservation BEFORE any writes
      // (FOL-03 "reads before writes") so the
      // sibling-flip pass can compute the post-update
      // child statuses in a single deterministic array.
      //
      // Per BAR-03 (2026-08-08, per decision #204):
      // the pre-read is the shared
      // `preReadSiblingChildren` helper. The
      // `bookingReservationId.length === 0` guard
      // (inside the helper) skips the pre-read for
      // legacy null-`reservationId` bookings — the
      // pre-FOL-05 single-child-only path stays
      // byte-equivalent.
      const siblingChildBookings = await preReadSiblingChildren(
        transaction,
        adminDb,
        bookingReservationId,
        (d) => {
          const childData = d.data() || {};
          return {
            id: d.id,
            status: String(childData.status || ""),
            totalPrice: Number(childData.totalPrice || 0)
          };
        }
      );

      totalPrice = Number(bookingData.totalPrice || 0);
      fullyPaid = totalPrice > 0 && totalPaid >= totalPrice;
      isConfirmableStatus = bookingData.status === "pending"
        || bookingData.status === "payment-uploaded";
      hadPaymentProof = !!(bookingData.paymentProofPath || bookingData.paymentProofUrl);
      staffPaymentMarkerMissing = !bookingData.emailNotificationsSent?.staffNewPayment;

      // Per FOL-05 (2026-08-07, per decision #201): the
      // post-update child status computation. Same rule
      // as `handleVerifyAndRecordPayment` — for each
      // child, the post-update status is
      // `payment-confirmed` if the new cumulative
      // reservation payments cover that child's
      // `totalPrice` AND the child's current status is
      // `pending` or `payment-uploaded`. Otherwise no
      // change. For legacy N=1 the array has one
      // element and the rule is byte-equivalent to the
      // pre-FOL-05 `fullyPaid` flag.
      //
      // Per BAR-03 (2026-08-08, per decision #204): the
      // sibling-flip pass is the shared
      // `applyReservationScopePaymentTransition` helper.
      // The handler passes a per-handler `rule.decide`
      // callback (the per-child coverage check + the
      // write payload); the helper handles the
      // per-sibling `transaction.update` + the
      // post-update statuses array + the reservation
      // header heartbeat.
      const { siblingFlippedCount: helperSiblingFlippedCount } =
        applyReservationScopePaymentTransition(
          transaction,
          adminDb,
          bookingReservationId,
          bookingId,
          siblingChildBookings,
          (child) => {
            const coversChild = child.totalPrice > 0 && totalPaid >= child.totalPrice;
            const isFlippableStatus = child.status === "pending" || child.status === "payment-uploaded";
            if (isFlippableStatus && coversChild) {
              const decision: SiblingFlipDecision = {
                write: {
                  status: "payment-confirmed",
                  paymentConfirmedAt: now,
                  handledBy: staffUid,
                  updatedAt: now,
                  // Per ATR-09 (2026-11-21): the verifier's stamp.
                  // Written in the SAME write as `paymentConfirmedAt`
                  // — and never overwritten, because
                  // `paymentConfirmedAt` is only ever written on the
                  // transition. `handledBy` cannot answer this: it is
                  // overwritten by every later staff action, so the
                  // desk's history tab could not say WHO verified the
                  // money.
                  //
                  // It sits AFTER `updatedAt` on purpose: the FOL-05
                  // guard pins the literal adjacency of the payload's
                  // first four fields. A source-text guard is a
                  // contract — move your field, do not loosen it.
                  paymentConfirmedBy: staffUid,
                  paymentConfirmedByName: auditActor.name || null
                },
                newStatus: "payment-confirmed"
              };
              return decision;
            }
            return null;
          },
          now
        );
      siblingFlippedCount = helperSiblingFlippedCount;

      const pendingLoyaltyPoints = Math.max(Number(bookingData.pendingLoyaltyPoints || 0), 0);
      const settlesCheckedOutFolio = bookingData.status === "checked-out"
        && bookingData.loyaltyAwardStatus === "pending-payment"
        && pendingLoyaltyPoints > 0
        && totalPaid >= Number(bookingData.checkedOutFolioTotal || 0);
      const loyaltyMemberRef = settlesCheckedOutFolio && bookingData.memberId
        ? adminDb.collection("members").doc(String(bookingData.memberId))
        : null;
      const loyaltyMemberDoc = loyaltyMemberRef
        ? await transaction.get(loyaltyMemberRef)
        : null;

      const bookingUpdates: Record<string, any> = {};

      // Per PAY-01 (P1 MONEY, 2026-10-22): the payment write ALSO
      // maintains the booking's `paidAmount` — the money collected
      // AGAINST that booking.
      //
      // THE DEFECT: `paidAmount` had no production writer at all.
      // The only writer was the refund path (`server/lib/refunds.ts`),
      // which DECREMENTS it. A booking with money collected against it
      // therefore carried no `paidAmount`, and every read fell back to
      // 0 — including the refund-liability gate
      // (`redateBreakfastSelections`), whose "was this meal paid
      // for?" test (`remainingPaid >= amount`) could never be true.
      // Cancelling a booking with a paid breakfast opened ZERO refund
      // rows: the hotel collected the money and never refunded it.
      //
      // THE BASE:
      //   • the booking doc's current `paidAmount` when it has one
      //     (the normal case — the refund paths decrement this same
      //     value, so it must stay INCREMENTAL and must not be
      //     recomputed from the ledger); or
      //   • the ledger seed when the booking predates this fix and
      //     carries no `paidAmount` at all, so the first post-fix
      //     payment lands on the right running total instead of
      //     restarting from zero.
      //
      // The seed is scope-aware: the legacy `bookings/{id}/payments`
      // subcollection holds THIS booking's payments only; the
      // reservation-scope `reservations/{rid}/payments` subcollection
      // holds EVERY room's, so only the entries the record attributes
      // to this booking (`bookingId`) count — the same attribution the
      // admin app's canonical payment ledger uses (RPT-01).
      //
      // A store-order tender (`storeOrders/{id}/payments/delivery-tender`)
      // is NEVER counted: it is not a room-folio payment, and the
      // folio already adds a billed add-to-bill order to the grand
      // total via `storeTotal`.
      const legacyCollectedAmount = bookingReservationId.length > 0
        ? sumAttributedLedgerEntryAmounts(
          paymentsSnapshot.docs.map((docSnap: any) => ({
            amount: docSnap.data()?.amount,
            bookingId: docSnap.data()?.bookingId,
            voided: docSnap.data()?.voided === true
          })),
          bookingId
        )
        : sumLedgerEntryAmounts(
          paymentsSnapshot.docs.map((docSnap: any) => ({
            amount: docSnap.data()?.amount,
            voided: docSnap.data()?.voided === true
          }))
        );
      bookingUpdates.paidAmount = computeNextBookingPaidAmount({
        currentPaidAmount: (bookingData as any).paidAmount,
        recordedAmount: numericAmount,
        legacyCollectedAmount
      });

      // Mark the staff-new-payment dedup inside the transaction so a
      // concurrent addPayment call doesn't re-fire the staff alert.
      if (hadPaymentProof && staffPaymentMarkerMissing) {
        bookingUpdates["emailNotificationsSent.staffNewPayment"] = new Date();
      }

      // Per Decision #77 / FL-04, reaching the locked booking total is the
      // authoritative transition to payment-confirmed. Keeping this write in
      // the same transaction as the payment append makes the status itself
      // the guest-email idempotency guard under concurrent submissions.
      if (fullyPaid && isConfirmableStatus) {
        // Per MRB-04 Phase 3 (2026-08-02, per decision #159):
        // the same `now` is used for the booking update +
        // the reservation header mirror (no second `new Date()`
        // call inside the transaction — captured at the top
        // of the try block, stable across transaction retries).
        const updatedAt = now;
        Object.assign(bookingUpdates, {
          status: "payment-confirmed",
          handledBy: staffUid,
          paymentConfirmedAt: now,
          // Per ATR-09 (2026-11-21): the verifier's stamp, written in
          // the SAME write as `paymentConfirmedAt` and never
          // overwritten. `handledBy` cannot answer this — it is
          // overwritten by every later staff action, so the desk's
          // history tab could not say WHO verified the money.
          paymentConfirmedBy: staffUid,
          paymentConfirmedByName: auditActor.name || null,
          updatedAt
        });
        transitionedToPaymentConfirmed = true;
        bookingDataSnapshot = {
          ...bookingData,
          ...bookingUpdates
        };
      }

      if (settlesCheckedOutFolio && loyaltyMemberRef && loyaltyMemberDoc?.exists) {
        loyaltyPointsAwarded = pendingLoyaltyPoints;
        const awardedAt = new Date();
        Object.assign(bookingUpdates, {
          pointsAwarded: loyaltyPointsAwarded,
          pendingLoyaltyPoints: 0,
          loyaltyAwardStatus: "awarded",
          pointsAwardedAt: awardedAt,
          updatedAt: awardedAt
        });
        transaction.update(loyaltyMemberRef, {
          rewardsPoints: Number(loyaltyMemberDoc.data()?.rewardsPoints || 0) + loyaltyPointsAwarded,
          updatedAt: awardedAt
        });
        const historyRef = loyaltyMemberRef.collection("pointsHistory").doc(`earn-${bookingId}`);
        transaction.set(historyRef, {
          type: "earn",
          points: loyaltyPointsAwarded,
          bookingId,
          bookingRef: bookingData.bookingRef,
          description: `Settled Stay Earnings (${bookingData.bookingRef})`,
          by: staffUid,
          createdAt: awardedAt,
          at: awardedAt
        });
      }

      // ---- ALL WRITES BELOW — no `transaction.get()` calls from this
      // point forward. Per FOL-03. ----

      if (Object.keys(bookingUpdates).length > 0) {
        transaction.update(bookingRef, bookingUpdates);
      }

      // Per BAR-03 (2026-08-08, per decision #204):
      // the per-sibling `transaction.update` calls + the
      // reservation header heartbeat are queued by the
      // shared `applyReservationScopePaymentTransition`
      // helper above (called from the post-update status
      // computation step). The target's own status
      // update was already queued by the
      // `transitionedToPaymentConfirmed` block above.

      // Append the payment record inside the transaction after
      // all reads have completed. Per MRB-04 Phase 2: for
      // new reservations the record carries `reservationId`
      // (canonical linkage to the parent reservation) +
      // `bookingId` (per-room attribution — `null` for
      // reservation-level payments; non-null when the staff
      // ties a payment to a specific room's add-on). For
      // legacy null-`reservationId` bookings the record
      // shape is byte-equivalent to the historical
      // `OnsitePayment` shape (no `reservationId` field).
      const newPaymentRef = paymentsRef.doc(paymentId);
      const recordWithReservation = bookingReservationId.length > 0
        ? { ...paymentRecord, reservationId: bookingReservationId, bookingId: bookingId }
        : paymentRecord;
      transaction.create(newPaymentRef, recordWithReservation);

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the payment.
      //
      // The payment record itself lives in a payments SUBCOLLECTION,
      // which is not an auditable target collection — so the row
      // targets the BOOKING and carries the money facts (amount +
      // method) the trail needs.
      //
      // The payment's `note` is the desk's free text and its
      // `transactionReference` is an opaque external string that may
      // embed an account number: both are recorded BY NAME only.
      const paymentAuditChangedFields = [
        "paidAmount",
        "totalPaid",
        "paymentAmount",
        "paymentMethod",
        "note",
        "transactionReference"
      ];
      if (bookingUpdates.status) {
        paymentAuditChangedFields.push(
          "status",
          "paymentConfirmedAt",
          "handledBy",
          "updatedAt"
        );
      }
      const paymentAuditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.payment-add",
        targetId: bookingId,
        targetLabel: `${bookingData.bookingRef || bookingId}`,
        before: {
          status: bookingData.status,
          paidAmount: Number((bookingData as any).paidAmount || 0),
          totalPaid: existingPaid,
          paymentAmount: 0,
          paymentMethod: ""
        },
        after: {
          status: bookingUpdates.status || bookingData.status,
          paidAmount: Number(bookingUpdates.paidAmount || 0),
          totalPaid,
          paymentAmount: numericAmount,
          paymentMethod: method
        },
        changedFields: paymentAuditChangedFields,
        timestamp: now
      });
      if (paymentAuditEntry) stageServerAuditRow(transaction, paymentAuditEntry);

      // Per ATR-02: the sibling rooms whose payment coverage was
      // completed by this same payment. Each flipped sibling is a
      // real booking whose status changed, so it gets its own row —
      // the sibling's payment became VERIFIED (covered), which is
      // what actually happened to it.
      for (const sibling of siblingChildBookings) {
        if (sibling.id === bookingId) continue;
        const coversChild = sibling.totalPrice > 0 && totalPaid >= sibling.totalPrice;
        const isFlippableStatus =
          sibling.status === "pending" || sibling.status === "payment-uploaded";
        if (!isFlippableStatus || !coversChild) continue;
        const siblingAuditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.payment-verify",
          targetId: sibling.id,
          targetLabel: sibling.id,
          before: { status: sibling.status },
          after: { status: "payment-confirmed" },
          changedFields: ["status", "paymentConfirmedAt", "handledBy", "updatedAt"],
          timestamp: now
        });
        if (siblingAuditEntry) stageServerAuditRow(transaction, siblingAuditEntry);
      }
    });
  } catch (error: any) {
    if (error.message === "Booking not found") {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }
    if (error.message === "Payment ID has already been used for a different payment.") {
      return res.status(409).json({ success: false, error: error.message });
    }
    if (error.message === "Transaction reference is required for this payment method.") {
      return res.status(400).json({ success: false, error: error.message });
    }
    console.error("Add payment handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }

  // Email sends stay outside the transaction (Resend calls are
  // external and slow) but the dedup marker is now written
  // transactionally so the duplicate-fire race is closed.
  try {
    if (transitionedToPaymentConfirmed) {
      await sendBookingTrigger("payment-confirmed", bookingDataSnapshot);
    }
    // Per W4.4 / decision #104: notify staff when a guest
    // uploads a payment proof. Idempotent via the
    // `emailNotificationsSent.staffNewPayment` timestamp.
    if (hadPaymentProof && staffPaymentMarkerMissing) {
      await sendStaffNewPaymentTrigger(
        { ...bookingDataSnapshot, bookingRef: bookingDataSnapshot.bookingRef },
        {
          ...paymentRecord,
          paymentProofUrl: bookingDataSnapshot.paymentProofUrl || null,
          paymentProofPath: bookingDataSnapshot.paymentProofPath || null
        }
      );
    }
  } catch (emailErr) {
    console.error("Failed to send payment confirmation email:", emailErr);
  }

  // Per Phase 12 — Notification Center (decision #120):
  // persist a `notifications` doc for the bell panel so the
  // front desk can see the payment + the
  // `payment-confirmed` transition in the persistent log.
  // Best-effort: never fails the call. The
  // `idempotentReplay` short-circuit avoids writing
  // duplicate notifications when the same payment is
  // re-sent with the same id.
  //
  // Per NC-01 (post-ship review 2026-07-15): awaited
  // before `res.json()` so Vercel does not freeze the
  // instance and drop the doc. Safe — the helper never
  // throws.
  if (!idempotentReplay && bookingDataSnapshot) {
    const notifTitle = transitionedToPaymentConfirmed
      ? `Payment received — ${bookingDataSnapshot.bookingRef || bookingId} (full)`
      : `Payment added — ${bookingDataSnapshot.bookingRef || bookingId} (${numericAmount})`;
    await writeNotification({
      type: "payment",
      title: notifTitle,
      entityType: "booking",
      entityId: bookingId,
      roomNumber: bookingDataSnapshot.roomNumber || null,
      bookingRef: bookingDataSnapshot.bookingRef || null
    });
    // Per FOL-05 (2026-08-07, per decision #201): the
    // sibling-flip bell notification. Same shape as
    // `handleVerifyAndRecordPayment`'s sibling-flips
    // notification. Fires only when the add-payment
    // pass cleared at least one sibling room (zero
    // for the N=1 case). The notification is keyed
    // to the target booking (the lead) so the bell
    // panel surfaces it under the same reservation
    // row the staff added the payment against.
    if (siblingFlippedCount > 0) {
      await writeNotification({
        type: "payment",
        title: `${siblingFlippedCount} more room${siblingFlippedCount === 1 ? "" : "s"} cleared — ${bookingDataSnapshot.bookingRef || bookingId}`,
        entityType: "booking",
        entityId: bookingId,
        roomNumber: bookingDataSnapshot.roomNumber || null,
        bookingRef: bookingDataSnapshot.bookingRef || null
      });
    }
  }

  return res.status(200).json({
    success: true,
    data: {
      ...paymentRecord,
      totalPaid,
      status: bookingDataSnapshot?.status || null,
      loyaltyPointsAwarded,
      idempotentReplay,
      // Per FOL-05 (2026-08-07, per decision #201):
      // the sibling-flip count for symmetry with
      // `handleVerifyAndRecordPayment`. Zero for the
      // N=1 case.
      siblingFlippedCount
    }
  });
}

// Per CRL-08 (2026-08-03, per decision #174): the
// post-commit side effect for a successful refund
// that changed the liability state. The helper
// fires the refund-state email + writes a
// persistent staff notification (the bell panel
// trail). Best-effort: errors are logged +
// swallowed — a failed side effect must never
// fail the refund it describes. Mirrors the
// best-effort pattern `writeNotification` + the
// email-send helpers follow.
async function fireRefundStateEmailAndNotification(params: {
  targetBookingId: string;
  targetReservationId: string | null;
  priorState: string;
  newState: string;
  refundRecord: Record<string, any>;
  numericAmount: number;
  safeMethod: string;
  safeReason: string;
  safeTransactionReference: string | null;
  liability: any;
}) {
  // Load the booking doc the email needs
  // (`guestEmail` + `guestName` + `reservationRef`).
  // Non-fatal if the read fails (the email handler
  // throws on a missing email, the staff
  // notification falls back to a generic title).
  const bookingDoc = await adminDb.collection("bookings").doc(params.targetBookingId).get();
  const bookingData = bookingDoc.exists ? (bookingDoc.data() || {}) : {};
  const guestEmail = String(bookingData.guestEmail || "").trim();
  // The liability projection for the email. The
  // refund subcollection is now `prior
  // processedAmount + numericAmount`; the state
  // was just computed inside the transaction
  // (closed over `newStateRef`). The projection
  // is the full breakdown the template renders.
  let liabilityProjection: any = null;
  try {
    const { loadLiabilityProjectionForEmail } = await import("./email");
    liabilityProjection = await loadLiabilityProjectionForEmail({
      reservationId: params.targetReservationId,
      bookingId: params.targetBookingId
    });
  } catch (projErr) {
    console.warn("[add-refund] Liability projection failed; email fires with the basic breakdown:", projErr);
  }
  // The "latest refund" view the email renders
  // in the dedicated card. The just-committed
  // entry's amount is negative on the wire
  // (CRL-01 negative-amount convention); the
  // template reads the absolute value.
  const latestRefund = {
    amount: -Math.abs(params.numericAmount),
    method: params.safeMethod,
    reason: params.safeReason,
    transactionReference: params.safeTransactionReference,
    recordedAt: params.refundRecord?.recordedAt || new Date()
  };
  // Fire the refund-state email. The subject
  // and body are template-driven (per
  // `bookingRefundProcessedEmail`); the handler
  // is the source of truth for the gate. The
  // email is only sent when the guest email
  // exists (defensive guard — a missing email
  // is not a refund-blocker).
  if (guestEmail) {
    try {
      const { sendBookingTrigger } = await import("./email");
      const emailView: any = {
        ...bookingData,
        id: params.targetBookingId,
        reservationId: params.targetReservationId,
        liabilityProjection,
        latestRefund
      };
      await sendBookingTrigger("booking-refund-processed", emailView);
    } catch (emailErr) {
      console.error("[add-refund] Refund-state email failed; continuing:", emailErr);
    }
  }
  // The persistent staff notification. Title
  // tells the desk which booking + which state
  // transition (e.g. "Refund processed —
  // SI-…: pending → partial"). The bell panel
  // picks it up via the existing `onSnapshot`
  // listener (decision #120).
  const stateLabel = liabilityProjection?.stateLabel || params.newState;
  const bookingRefForTitle = String(bookingData.bookingRef || params.targetBookingId).trim();
  const notifTitle = `Refund ${stateLabel.toLowerCase()} — ${bookingRefForTitle} (${params.priorState} → ${params.newState})`;
  try {
    const { writeNotification } = await import("../lib/notifications");
    await writeNotification({
      type: "cancellation-refund",
      title: notifTitle,
      entityType: "booking",
      entityId: params.targetBookingId,
      roomNumber: bookingData.roomNumber || null,
      bookingRef: bookingData.bookingRef || null
    });
  } catch (notifErr) {
    console.error("[add-refund] Staff notification failed; continuing:", notifErr);
  }
}

export async function handleAddRefund(req: any, res: any) {
  if (req.staff?.role !== "admin") {
    return res.status(403).json({ success: false, error: "Only an administrator can approve refunds." });
  }
  // Per CRL-01 (Cancellation & Refund Lifecycle, 2026-08-01):
  // the client preallocates the refundId so a retry-after-uncertain-response
  // (network blip, the staff tab being closed mid-submit) cannot append a
  // second refund entry. Mirrors the handleAddPayment contract (refundId
  // validated against the same preallocated-ID regex). Exact replay with the
  // same amount/method/reason/reference returns the existing record; same
  // ID with different fields is a 409 conflict. The append-only ledger is
  // preserved (server-authoritative create, no client-side rules allowlist).
  const { bookingId, refundId, amount, method, reason, transactionReference } = req.body || {};
  if (!bookingId || typeof bookingId !== "string" || bookingId.length > 64) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }
  if (!refundId || !PREALLOCATED_PAYMENT_ID_REGEX.test(String(refundId))) {
    return res.status(400).json({ success: false, error: "A valid refund ID is required." });
  }
  const numericAmount = Number(amount);
  const safeReason = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
  const safeMethod = typeof method === "string" ? method.trim().slice(0, 80) : "";
  if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 1_000_000) {
    return res.status(400).json({ success: false, error: "Refund amount must be between 0.01 and 1,000,000." });
  }
  if (!safeMethod || !safeReason) {
    return res.status(400).json({ success: false, error: "Refund method and reason are required." });
  }
  // Optional per-tender reference (mirrors the handleAddPayment shape; the
  // current UI does not collect one but the field is reserved for CRL-07's
  // "Record processed refund" rename). Null/empty coerces to absent so the
  // conflict check stays byte-equivalent to a UI that does not send it.
  const safeTransactionReference = typeof transactionReference === "string"
    ? transactionReference.trim().slice(0, 200) || null
    : null;

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);
  // Captured BEFORE the transaction so the row and the refund write
  // agree to the millisecond, and so a transaction retry does not
  // move the clock.
  const now = new Date();

  try {
    let refundRecord: Record<string, any> = {};
    let netCollected = 0;
    let idempotentReplay = false;
    // Per CRL-08 (2026-08-03, per decision #174):
    // the state-change gate. The transaction
    // closure sets these when a liability exists;
    // the post-commit side-effect reads them.
    // Closure-scoped locals (not a return value)
    // keep the existing transaction shape
    // unchanged.
    let priorStateRef: string | null = null;
    let newStateRef: string | null = null;
    let priorLiabilityRef: any = null;
    // Per RPT-05 (QA pass 2026-10-21): the target booking's
    // reservation id. It is read INSIDE the transaction (where the
    // booking doc is loaded), but the post-commit refund email +
    // notification block runs OUTSIDE it — reading the transaction
    // local there was a ReferenceError, so the refund state-change
    // email never went out.
    let refundBookingReservationId = "";
    await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(bookingId);
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) throw new Error("Booking not found");
      const bookingData = bookingDoc.data()!;

      // Per MRB-04 Phase 2.x (2026-08-02, per decision #159):
      // the canonical refund source moves to the reservation
      // subcollection for new reservations. The dual-read
      // pattern (Belt-and-suspenders): for new reservations
      // (post-MRB-01, `bookingData.reservationId` is non-null),
      // the refund record lives at
      // `reservations/{reservationId}/refunds/{refundId}` (the
      // canonical source). Net collected is computed from the
      // reservation's `payments/` (positive) + `refunds/`
      // (negative) subcollections — the same sign-aware sum
      // the helper `getReservationFolioSummary` uses. For
      // legacy null-`reservationId` bookings (pre-MRB-01), the
      // refund record stays at
      // `bookings/{bookingId}/payments/{refundId}` (the
      // historical CRL-01 contract — refunds are
      // negative-amount entries on the booking's payments
      // subcollection). Net collected is the historical sum
      // of the booking's payments (which includes the
      // negative-amount refund entries for legacy).
      const bookingReservationId = String((bookingData as any).reservationId || "").trim();
      // Per RPT-05 (QA pass 2026-10-21): hoist it out of the
      // transaction for the post-commit refund email + notification.
      refundBookingReservationId = bookingReservationId;
      const refundsRef = bookingReservationId.length > 0
        ? adminDb.collection("reservations").doc(bookingReservationId).collection("refunds")
        : bookingRef.collection("payments");
      // Read existing refunds (new path) or payments (legacy
      // path) before queuing writes. Firestore transactions
      // reject reads after writes, and the net collected is
      // the current sum plus this new refund. The new path
      // also reads the reservation's payments subcollection
      // so the net collected reflects BOTH `payments/` and
      // `refunds/` (the dual-read pattern).
      const refundsSnapshot = await transaction.get(refundsRef);
      let netPositivePayments = 0;
      if (bookingReservationId.length > 0) {
        const paymentsRef = adminDb.collection("reservations").doc(bookingReservationId).collection("payments");
        const paymentsSnapshot = await transaction.get(paymentsRef);
        netPositivePayments = paymentsSnapshot.docs.reduce((sum, paymentDoc) => {
          const paymentData = paymentDoc.data();
          if (paymentData?.voided === true) return sum;
          return sum + Number(paymentData?.amount || 0);
        }, 0);
      }
      const netRefunds = refundsSnapshot.docs.reduce((sum, refundDoc) => {
        const refundData = refundDoc.data();
        if (refundData?.voided === true) return sum;
        return sum + Number(refundData?.amount || 0);
      }, 0);
      // For new reservations, the "refunds" subcollection
      // contains only negative-amount entries (per the
      // writer's contract); for legacy, the "refunds" alias
      // is the booking's payments subcollection which mixes
      // positive payments + negative refunds. Either way,
      // the sum is the net collected — sign-aware.
      netCollected = netPositivePayments + netRefunds;

      // Per CRL-08 (2026-08-03, per decision #174):
      // the state-change gate for the refund-state
      // email. The handler computes the prior state
      // from the stored liability + the CURRENT
      // `processedAmount` (BEFORE this refund), then
      // re-computes the new state after the commit
      // (with the new `processedAmount = prior +
      // numericAmount`). A state change is the
      // trigger — an idempotent replay or a
      // sub-state partial does not re-send. The
      // fields are read in the same transaction so
      // the gate is atomic with the refund write.
      //
      // The `cancellationLiability` lives on the
      // cancelled entity (reservation header for
      // new reservations, booking doc for legacy
      // null-`reservationId` bookings + per-child
      // cancels in a multi-room reservation). The
      // refund writer reads from the same location
      // the snapshot was stamped on (the dual-source
      // read MRB-04 Phase 2.x established).
      const liabilityDoc = bookingReservationId.length > 0
        ? adminDb.collection("reservations").doc(bookingReservationId)
        : bookingRef;
      const liabilityData = (await transaction.get(liabilityDoc)).data() || {};
      const liability = (liabilityData as any).cancellationLiability || null;
      priorLiabilityRef = liability;
      if (liability && liability.policyResult) {
        const { computeCancellationLiabilityState } = await import("@spark-inn/shared");
        // The `processedAmount` for the prior
        // state is the absolute sum of existing
        // refund entries (refunds are negative on
        // the wire, per CRL-01).
        const priorProcessedAmount = refundsSnapshot.docs.reduce(
          (sum, d) => sum + Math.abs(Number(d.data()?.amount || 0)),
          0
        );
        const priorProjection = computeCancellationLiabilityState({
          liability,
          processedAmount: priorProcessedAmount
        });
        // Capture the prior state + the new state in
        // closure-scoped locals (the post-commit
        // side-effect reads them after the
        // transaction returns).
        priorStateRef = priorProjection.state;
        // The new state uses the same liability
        // (the writer does not mutate
        // `cancellationLiability`; only the
        // refunds subcollection grows) with the
        // new `processedAmount`.
        const newProjection = computeCancellationLiabilityState({
          liability,
          processedAmount: priorProcessedAmount + numericAmount
        });
        newStateRef = newProjection.state;
      }

      // Per BR-06 (#235, 2026-10-13): refund-write
      // consolidated into `markRefundPaid`. The handler
      // still owns the validation (net-collected gate,
      // 409 conflict translation) — the helper owns the
      // entry creation + the booking `paidAmount`
      // mutation + idempotency. Pre-read the refund
      // doc as a `DocumentSnapshot` so the helper can
      // do idempotency + path resolution synchronously
      // inside the caller's transaction.
      const refundDocRef = refundsRef.doc(refundId);
      const refundDocSnap = await transaction.get(refundDocRef);
      const helperResult = markRefundPaid({
        category: "cancellation",
        bookingId,
        refundId,
        amount: numericAmount,
        method: safeMethod,
        transactionReference: safeTransactionReference,
        reason: safeReason,
        note: safeReason,
        actor: { uid: String(req.staff.uid || "admin"), role: "admin" },
        transaction,

        db: adminDb,
        existingDoc: refundDocSnap,
        currentPaidAmount: Number((bookingData as any).paidAmount || 0),
        reservationId: bookingReservationId.length > 0 ? bookingReservationId : null
      });
      if (helperResult.conflict) {
        // CRL-01's contract: a different field shape on
        // an existing refundId is a 409, not a silent
        // overwrite. The helper surfaces the conflict
        // flag; the handler translates it to the same
        // 409 error the pre-BR-06 code did.
        throw new Error("Refund ID has already been used for a different refund.");
      }
      if (helperResult.alreadyPaid) {
        // Idempotent replay — re-read the cumulative
        // net so the response reflects the post-refund
        // balance (unchanged from the original commit
        // but the most truthful figure to surface).
        refundRecord = helperResult.refundEntry;
        idempotentReplay = true;
        netCollected = netCollected;
        return;
      }
      // Helper wrote the refund entry + decremented
      // paidAmount. Validate the net-collected gate
      // AFTER the helper's pre-read — the helper's
      // idempotency check + 409 conflict check ran
      // first (the existingRefund lookup is done inside
      // the helper via the pre-read snapshot).
      // The pre-BR-06 net-collected check stays in the
      // handler so the validation message + the 400
      // status translate identically. The check now
      // happens AFTER the helper writes (the helper
      // does its own pre-write internal reads so we
      // know the entry didn't exist). If the check
      // fails, the helper's writes roll back when the
      // transaction throws.
      if (numericAmount > netCollected) {
        throw new Error(`Refund exceeds the net collected amount of ${netCollected}.`);
      }
      // Per MRB-04 Phase 2.x: for new reservations,
      // stamp the `reservationId` + `bookingId` on the
      // record so the new subcollection is self-
      // describing (per-room attribution possible via
      // `bookingId`; canonical reservation linkage via
      // `reservationId`). The helper already stamps
      // both fields when `reservationId` is non-null
      // on the input — see `markRefundPaid` in
      // `server/lib/refunds.ts`.
      refundRecord = helperResult.refundEntry;

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
      // the forensic audit row for the refund.
      //
      // The refund record itself lives in a refunds SUBCOLLECTION,
      // which is not an auditable target collection — so the row
      // targets the BOOKING and carries the money facts (amount +
      // method) the trail needs.
      //
      // The refund's `reason` is the desk's free text and its
      // `transactionReference` is an opaque external string that may
      // embed an account number: the reason rides the row's
      // deliberate `reason` channel and both fields are recorded BY
      // NAME only.
      const refundAuditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.refund",
        targetId: bookingId,
        targetLabel: `${bookingData.bookingRef || bookingId}`,
        before: {
          paidAmount: Number((bookingData as any).paidAmount || 0),
          netCollected,
          refundAmount: 0,
          refundMethod: ""
        },
        after: {
          paidAmount: Number(helperResult.newBookingPaidAmount || 0),
          netCollected: netCollected - numericAmount,
          refundAmount: numericAmount,
          refundMethod: safeMethod
        },
        changedFields: [
          "paidAmount",
          "netCollected",
          "refundAmount",
          "refundMethod",
          "reason",
          "note",
          "transactionReference",
          "lastRefundClearedAt"
        ],
        reason: safeReason,
        timestamp: now
      });
      if (refundAuditEntry) stageServerAuditRow(transaction, refundAuditEntry);
    });
    // Per CRL-08 (2026-08-03, per decision #174):
    // post-commit side effects. The refund-state
    // email fires when the state actually
    // changed; the staff notification fires for
    // the same gate (the persistent bell trail).
    // Both are best-effort (the same pattern the
    // email + notification helpers follow — a
    // failed side effect must never fail the
    // refund). The idempotent-replay path skips
    // both (no state change, no notification, no
    // email). When `priorState` is `null` (no
    // liability exists — a pre-CRL-07 cancel, or
    // a refund on a non-cancelled booking), the
    // gate is also off.
    if (
      !idempotentReplay
      && priorStateRef
      && newStateRef
      && priorStateRef !== newStateRef
      && priorLiabilityRef
    ) {
      try {
        await fireRefundStateEmailAndNotification({
          targetBookingId: bookingId,
          targetReservationId: refundBookingReservationId.length > 0 ? refundBookingReservationId : null,
          priorState: priorStateRef,
          newState: newStateRef,
          refundRecord,
          numericAmount,
          safeMethod,
          safeReason,
          safeTransactionReference,
          liability: priorLiabilityRef
        });
      } catch (sideEffectErr) {
        // Per the best-effort pattern (decision
        // #120): log + swallow. A failed
        // email/notification must never fail the
        // refund it describes.
        console.error("[add-refund] Post-commit side effect failed:", sideEffectErr);
      }
    }
    return res.status(200).json({
      success: true,
      data: {
        ...refundRecord,
        netCollected: netCollected - numericAmount,
        idempotentReplay,
        // Echo the prior + new state so the
        // client UI can update the panel without
        // a re-fetch (the read-only projection
        // endpoint stays the source of truth).
        stateTransition: priorStateRef && newStateRef && priorStateRef !== newStateRef
          ? { from: priorStateRef, to: newStateRef }
          : null
      }
    });
  } catch (error: any) {
    if (error.message === "Booking not found") return res.status(404).json({ success: false, error: "Booking not found." });
    if (error.message === "Refund ID has already been used for a different refund.") {
      return res.status(409).json({ success: false, error: error.message });
    }
    const status = String(error.message || "").startsWith("Refund exceeds") ? 400 : 500;
    return res.status(status).json({ success: false, error: error.message || "Unable to record refund." });
  }
}

// Per CRL-07 (2026-08-03, per decision #173): the
// admin-only endpoint to apply a discretionary
// exception to a cancelled booking's (or
// reservation's) refund liability. The exception
// reduces `approvedAmount` below the policy
// result's `policyRefund`; it NEVER increases it
// (the "exception can only retain, never refund
// more than the policy says" invariant). The
// policy result itself is read-only — the
// endpoint mutates `approvedAmount` + the
// `exception` audit field only.
//
// Auth is admin-only (mirroring `handleAddRefund`);
// front-desk staff cannot record exceptions. The
// caller must supply a non-empty `reason` (capped
// at 500 chars to match CRL-02's `cancellationReason`
// cap + the existing free-form string cap) and an
// `approvedAmount` that is `0 ≤ amount ≤
// liability.policyResult.policyRefund`. The
// endpoint reads the `cancellationLiability` field
// in the same transaction that writes the new
// value, so a concurrent refund write cannot
// race the exception read (Firestore transactions
// serialise reads + writes atomically).
//
// Idempotency: the same `approvedAmount` + `reason`
// from a retry-after-uncertain-response replays
// the original commit (returns 200 with the
// current snapshot, no double-write). A different
// `approvedAmount` or `reason` with the same
// booking/reservation ID is a fresh mutation
// (the previous `exception` field is overwritten
// in the new audit row).
//
// Lives at:
//   - `reservations/{id}.cancellationLiability` when
//     the booking has a `reservationId` AND the
//     reservation was cancelled reservation-scope
//     (CRL-07 stamps the header for reservation-
//     scope cancels).
//   - `bookings/{id}.cancellationLiability` for
//     per-child cancels + legacy null-`reservationId`
//     bookings.
export async function handleRecordCancellationException(req: any, res: any) {
  // Per CRL-07: the spec body says "only Admin may
  // approve an exception" — admin-only. The check
  // mirrors `handleAddRefund`'s gate. A non-admin
  // staff role is rejected with 403 (a different
  // 401/403 mix from the credential gate, but the
  // apiRouter's `authenticateStaff` already returned
  // 401/403 for unauthenticated requests, so the
  // 403 here is the "authenticated, but not
  // allowed" signal).
  if (req.staff?.role !== "admin") {
    return res.status(403).json({ success: false, error: "Only an administrator can approve a cancellation exception." });
  }
  // The body accepts either a `reservationId` (for
  // reservation-scope cancels) or a `bookingId`
  // (for per-child cancels + legacy bookings). One
  // is required; the server picks the right
  // document based on which is present. A body
  // with both is rejected (the storage path is
  // unambiguous on the cancellation type, not a
  // client choice).
  const { reservationId, bookingId, approvedAmount, reason } = req.body || {};
  const safeReservationId = typeof reservationId === "string" ? reservationId.trim() : "";
  const safeBookingId = typeof bookingId === "string" ? bookingId.trim() : "";
  if (!safeReservationId && !safeBookingId) {
    return res.status(400).json({ success: false, error: "Either reservationId or bookingId is required." });
  }
  if (safeReservationId && safeBookingId) {
    return res.status(400).json({ success: false, error: "Provide exactly one of reservationId or bookingId, not both." });
  }
  const numericApproved = Number(approvedAmount);
  if (!Number.isFinite(numericApproved) || numericApproved < 0 || numericApproved > 1_000_000) {
    return res.status(400).json({ success: false, error: "Approved amount must be between 0 and 1,000,000." });
  }
  const safeReason = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
  if (!safeReason) {
    return res.status(400).json({ success: false, error: "A reason is required for a cancellation exception." });
  }
  // The admin's UID is the audit's `approvedBy`.
  // Same pattern as `handleAddRefund.approvedBy` —
  // the staff UID is the source of truth (no
  // client-supplied UID).
  const adminUid = req.staff.uid || "admin";

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);

  try {
    let liabilityFieldPath: "cancellationLiability" = "cancellationLiability";
    let snapshotAfter: any = null;
    let idempotentReplay = false;
    await adminDb.runTransaction(async (transaction) => {
      // Pick the right document. The reservation path owns
      // reservation-scope cancels; the booking path owns per-child
      // + legacy cancels. The endpoint never "promotes" a per-child
      // liability to the header.
      const targetRef = safeReservationId
        ? adminDb.collection("reservations").doc(safeReservationId)
        : adminDb.collection("bookings").doc(safeBookingId);
      const targetDoc = await transaction.get(targetRef);
      if (!targetDoc.exists) {
        throw new Error("Target not found");
      }
      const targetData = targetDoc.data() || {};
      const liability = (targetData as any)[liabilityFieldPath];
      if (!liability || !liability.policyResult) {
        throw new Error("No cancellation liability recorded for this target.");
      }
      const policyRefund = Math.max(Number(liability.policyResult.policyRefund) || 0, 0);
      // The exception can only reduce. A client-
      // supplied `approvedAmount` that exceeds the
      // policy result is rejected (400) — the UI
      // should never let this happen, but the
      // server is the source of truth. The
      // exception endpoint never increases the
      // approved refund.
      if (numericApproved > policyRefund) {
        throw new Error("Approved amount cannot exceed the policy refund.");
      }
      const approvedRounded = Math.round(numericApproved * 100) / 100;
      // Per ATR-02: one clock for the exception stamp, the audit row
      // and the target's `updatedAt`.
      const now = new Date();
      // Idempotency check: a re-submit with the
      // same `approvedAmount` + `reason` replays
      // the original commit. A different value
      // overwrites the `exception` field (the
      // audit row is the latest — the historical
      // trail is the admin notifications
      // collection CRL-08 adds). The numeric
      // `approvedAmount` on the liability is
      // updated to match the latest exception —
      // the field is the current snapshot, not a
      // history array.
      const existingException = liability.exception;
      if (
        existingException
        && Math.abs(Number(existingException.approvedAmount) || 0) === approvedRounded
        && String(existingException.reason || "") === safeReason
      ) {
        snapshotAfter = liability;
        idempotentReplay = true;
        return;
      }
      const newException = {
        approvedAmount: approvedRounded,
        reason: safeReason,
        approvedBy: adminUid,
        approvedAt: now
      };
      const newLiability = {
        ...liability,
        approvedAmount: approvedRounded,
        exception: newException
      };

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the cancellation exception.
      //
      // The closed `AUDIT_TARGET_COLLECTIONS` set has no
      // `reservations` entry, so a reservation-scope exception cannot
      // point at the reservation header. It follows the SAME
      // precedent as the reservation-scope cancel (one row per
      // cancelled child): the row is written against each booking of
      // the reservation, so every booking in it carries the trail.
      //
      // The exception's `reason` is the admin's free text — it rides
      // the row's `reason` channel, and the field is recorded BY NAME
      // only.
      const exceptionAuditTargets: Array<{ id: string; label: string }> = [];
      if (safeBookingId) {
        exceptionAuditTargets.push({
          id: safeBookingId,
          label: `${targetData.bookingRef || safeBookingId}`
        });
      } else {
        // Per FOL-03: the children read completes BEFORE any write.
        const childSnap = await transaction.get(
          adminDb.collection("bookings").where("reservationId", "==", safeReservationId)
        );
        for (const childDoc of childSnap.docs) {
          const childData = childDoc.data() || {};
          exceptionAuditTargets.push({
            id: childDoc.id,
            label: `${childData.bookingRef || childDoc.id}`
          });
        }
      }
      for (const auditTarget of exceptionAuditTargets) {
        const auditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.update",
          targetId: auditTarget.id,
          targetLabel: auditTarget.label,
          before: {
            approvedAmount: Number(liability.approvedAmount || 0),
            policyRefund
          },
          after: {
            approvedAmount: approvedRounded,
            policyRefund
          },
          changedFields: [
            "cancellationLiability.approvedAmount",
            "cancellationLiability.exception",
            "cancellationLiability.exception.approvedAmount",
            "cancellationLiability.exception.reason",
            "cancellationLiability.exception.approvedBy",
            "cancellationLiability.exception.approvedAt",
            "updatedAt"
          ],
          reason: safeReason,
          timestamp: now
        });
        if (auditEntry) stageServerAuditRow(transaction, auditEntry);
      }

      transaction.update(targetRef, {
        [liabilityFieldPath]: newLiability,
        updatedAt: now
      });
      snapshotAfter = newLiability;
    });
    return res.status(200).json({
      success: true,
      data: {
        cancellationLiability: snapshotAfter,
        idempotentReplay
      }
    });
  } catch (error: any) {
    if (error.message === "Target not found") {
      return res.status(404).json({ success: false, error: safeReservationId ? "Reservation not found." : "Booking not found." });
    }
    if (error.message === "No cancellation liability recorded for this target.") {
      return res.status(400).json({ success: false, error: "This booking or reservation has no cancellation liability to apply an exception to." });
    }
    if (String(error.message || "").startsWith("Approved amount cannot exceed")) {
      return res.status(400).json({ success: false, error: error.message });
    }
    console.error("Record cancellation exception handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "Unable to record cancellation exception." });
  }
}

// Per CRL-07 (2026-08-03, per decision #173): the
// read-only helper the admin UI + Reports call to
// project the live liability state for a
// reservation or booking. Pure function that
// reads the stored liability + the current
// `processedAmount` (sum of the refunds
// subcollection) and returns the
// `CancellationLiabilityStateOutput` the UI
// renders. The reservation path reads
// `reservations/{id}/refunds/` (the canonical
// source for new reservations per MRB-04 Phase
// 2.x); the legacy path reads
// `bookings/{id}/payments/` filtered for
// negative-amount entries (the CRL-01 historical
// convention).
export async function handleGetCancellationLiability(req: any, res: any) {
  const { reservationId, bookingId } = req.body || {};
  const safeReservationId = typeof reservationId === "string" ? reservationId.trim() : "";
  const safeBookingId = typeof bookingId === "string" ? bookingId.trim() : "";
  if (!safeReservationId && !safeBookingId) {
    return res.status(400).json({ success: false, error: "Either reservationId or bookingId is required." });
  }
  if (safeReservationId && safeBookingId) {
    return res.status(400).json({ success: false, error: "Provide exactly one of reservationId or bookingId, not both." });
  }
  try {
    const isReservation = safeReservationId.length > 0;
    const targetId = isReservation ? safeReservationId : safeBookingId;
    const targetCollection = isReservation ? "reservations" : "bookings";
    const targetRef = adminDb.collection(targetCollection).doc(targetId);
    const targetDoc = await targetRef.get();
    if (!targetDoc.exists) {
      return res.status(404).json({ success: false, error: isReservation ? "Reservation not found." : "Booking not found." });
    }
    const targetData = targetDoc.data() || {};
    const liability = (targetData as any).cancellationLiability || null;
    // The `processedAmount` is the cumulative of
    // the refunds subcollection. For new
    // reservations the canonical source is
    // `reservations/{id}/refunds/` (the writer
    // for new reservations per MRB-04 Phase 2.x);
    // for legacy null-`reservationId` bookings
    // the refunds are negative-amount entries on
    // `bookings/{id}/payments/` (the CRL-01
    // historical convention — the
    // `getReservationFolioSummary` helper sums
    // both subcollections for new reservations
    // as belt-and-suspenders). The state helper
    // takes the absolute value (per the spec:
    // "derived from immutable ledger entries",
    // the cumulative is the absolute sum of the
    // refund entries).
    let processedAmount = 0;
    if (isReservation) {
      const refundsSnap = await targetRef.collection("refunds").get();
      processedAmount = refundsSnap.docs.reduce(
        (sum, d) => sum + Math.abs(Number(d.data()?.amount) || 0),
        0
      );
    } else {
      const paymentsSnap = await targetRef.collection("payments").get();
      // Legacy filter: negative-amount entries are
      // the refunds (per CRL-01's historical
      // convention on `bookings/{id}/payments`).
      processedAmount = paymentsSnap.docs
        .filter((d) => Number(d.data()?.amount) < 0)
        .reduce((sum, d) => sum + Math.abs(Number(d.data()?.amount) || 0), 0);
    }
    // Defer the import to avoid a circular
    // dependency at module load time. The
    // `computeCancellationLiabilityState` helper
    // is a pure function in the shared package
    // (no Firestore calls), so the dynamic
    // import is cheap.
    const { computeCancellationLiabilityState } = await import("@spark-inn/shared");
    const projection = computeCancellationLiabilityState({ liability, processedAmount });
    return res.status(200).json({ success: true, data: projection });
  } catch (error: any) {
    console.error("Get cancellation liability handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "Unable to load cancellation liability." });
  }
}

export async function handleMarkPaymentConfirmed(req: any, res: any) {
  const { bookingId } = req.body || {};
  if (!bookingId || typeof bookingId !== "string" || bookingId.length > 64) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);
  // Captured BEFORE the transaction so the row and the booking's
  // `updatedAt` agree to the millisecond.
  const now = new Date();

  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);
    const handledBy = req.staff?.uid || "staff";
    let bookingData: any = null;
    let alreadyConfirmed = false;

    await adminDb.runTransaction(async (transaction) => {
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) throw new Error("BOOKING_NOT_FOUND");
      const data = bookingDoc.data()!;
      bookingData = data;

      if (data.status === "payment-confirmed") {
        alreadyConfirmed = true;
        return;
      }
      if (data.status !== "payment-uploaded") {
        throw new Error(`INVALID_STATUS:${data.status}`);
      }

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
      // the forensic audit row for the manual payment confirmation.
      // Built after the read (so `before` / `after` carry the REAL
      // status) and staged in this transaction, so the row commits
      // atomically with the status flip. The already-confirmed
      // branch returns early, so no row is written for a no-op.
      const auditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.payment-verify",
        targetId: bookingId,
        targetLabel: `${data.bookingRef || bookingId}`,
        before: { status: data.status },
        after: { status: "payment-confirmed" },
        changedFields: ["status", "handledBy", "paymentConfirmedAt", "updatedAt"],
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      transaction.update(bookingRef, {
        status: "payment-confirmed",
        handledBy,
        paymentConfirmedAt: now,
        // Per ATR-09 (2026-11-21): the verifier's stamp, written in
        // the SAME write as `paymentConfirmedAt` and never
        // overwritten — `handledBy` is overwritten by every later
        // staff action, so it cannot answer "who verified this?".
        paymentConfirmedBy: handledBy,
        paymentConfirmedByName: auditActor.name || null,
        updatedAt: now
      });
    });

    if (alreadyConfirmed) {
      return res.status(200).json({ success: true, data: { status: "payment-confirmed", alreadyConfirmed: true } });
    }

    try {
      await sendBookingTrigger("payment-confirmed", { ...bookingData, status: "payment-confirmed" });
    } catch (emailErr) {
      console.error("Failed to send payment-confirmed email:", emailErr);
    }

    return res.status(200).json({ success: true, data: { status: "payment-confirmed" } });
  } catch (error: any) {
    if (error?.message === "BOOKING_NOT_FOUND") {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }
    if (error?.message?.startsWith("INVALID_STATUS:")) {
      return res.status(400).json({
        success: false,
        error: `Payment cannot be confirmed because the booking status is already ${error.message.split(":")[1]}.`
      });
    }
    console.error("Mark payment confirmed handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "Unable to confirm payment." });
  }
}

export async function handleVerifyAndRecordPayment(req: any, res: any) {
  const { bookingId, paymentId, amount, method, transactionReference, note } = req.body || {};
  if (!bookingId || typeof bookingId !== "string" || bookingId.length > 64) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }
  if (!paymentId || !PREALLOCATED_PAYMENT_ID_REGEX.test(String(paymentId))) {
    return res.status(400).json({ success: false, error: "A valid payment ID is required." });
  }
  if (!method) {
    return res.status(400).json({ success: false, error: "Payment method is required." });
  }

  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return res.status(400).json({ success: false, error: "Verified amount must be a positive number." });
  }
  if (numericAmount > 1_000_000) {
    return res.status(400).json({ success: false, error: "Verified amount exceeds the 1,000,000 per-transaction limit." });
  }

  const safeTransactionReference = typeof transactionReference === "string"
    ? transactionReference.trim().slice(0, 200) || null
    : null;
  const safeNote = typeof note === "string" ? note.trim().slice(0, 500) : "";
  const paymentNote = safeNote || "Verified payment proof";

  const staffUid = req.staff?.uid || "staff";

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);

  // Per RPT-05 (QA pass 2026-10-21): the booking doc, declared at
  // the HANDLER scope rather than inside the try block. A `catch`
  // block cannot see the `try` block's locals, so the
  // `ALREADY_CONFIRMED` branch below — which reports the booking's
  // status — threw a ReferenceError instead of returning the
  // already-confirmed payload.
  let bookingData: any = null;

  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);
    let totalCollected = 0;
    let totalPrice = 0;
    let fullyPaid = false;
    let idempotentReplay = false;
    // Per FOL-05 (2026-08-07, per decision #201): the
    // count of sibling children that just transitioned to
    // `payment-confirmed` inside this verify transaction.
    // Surfaced to the post-transaction side effects so the
    // bell panel can emit a `rooms cleared` notification
    // distinct from the per-target `Payment verified` one.
    // The target's own flip is NOT counted here — it's
    // covered by the `fullyPaid` flag.
    let siblingFlippedCount = 0;

    // Per MRB-04 Phase 3 (2026-08-02, per decision #159):
    // the canonical `now` for both the booking update AND
    // the reservation header mirror. Captured at the top
    // of the try block (BEFORE the runTransaction) so it's
    // stable across transaction retries. The existing two
    // `new Date()` calls (one in `bookingUpdates.updatedAt`,
    // one in `bookingUpdates.paymentConfirmedAt`) are
    // replaced with references to this single `now` — no
    // clock skew between the booking update and the
    // reservation mirror, and no second Date allocation
    // inside the transaction.
    const now = new Date();

    await adminDb.runTransaction(async (transaction) => {
      // ---- READS — all reads first, per FOL-03 ----

      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) throw new Error("BOOKING_NOT_FOUND");
      const data = bookingDoc.data()!;
      bookingData = data;

      // Per MRB-04 Phase 2.x (2026-08-02, per decision
      // #159): the reservation-owned payment subcollection
      // path. For new reservations (post-MRB-01, i.e.
      // `data.reservationId` is non-null), the verified
      // payment record lives at
      // `reservations/{reservationId}/payments/{paymentId}`
      // (the reservation header is the canonical money
      // source). For legacy null-`reservationId` bookings
      // (pre-MRB-01), the verified payment record stays at
      // `bookings/{bookingId}/payments/{paymentId}` (the
      // historical contract). The status transition on the
      // booking doc (`payment-confirmed` when fully paid) +
      // the notification write stay the same for both paths
      // — only the payment RECORD moves to the new
      // subcollection. Same pattern as the Phase 2
      // `handleAddPayment` refactor; the new subcollection
      // path preserves the CRL-01 idempotency contract
      // (same `paymentId` + same fingerprint →
      // `idempotentReplay: true`; same `paymentId` with
      // different fields → 409 PAYMENT_ID_CONFLICT).
      const bookingReservationId = String((data as any).reservationId || "").trim();
      const paymentsRef = bookingReservationId.length > 0
        ? adminDb.collection("reservations").doc(bookingReservationId).collection("payments")
        : bookingRef.collection("payments");
      const paymentsSnapshot = await transaction.get(paymentsRef);
      const existingPaid = paymentsSnapshot.docs.reduce((sum: number, docSnap: any) => {
        const paymentData = docSnap.data();
        if (paymentData?.voided === true) return sum;
        return sum + Number(paymentData?.amount || 0);
      }, 0);

      // Per FOL-05 (2026-08-07, per decision #201): the
      // sibling-flip pre-read. For new reservations (post-MRB-01)
      // we pre-read every child of the reservation BEFORE any
      // writes (FOL-03 "reads before writes" rule) so the
      // sibling-flip pass can compute the post-update child
      // Per FOL-05 (2026-08-07, per decision #201):
      // pre-read every child of the reservation BEFORE
      // any writes (FOL-03 "reads before writes") so the
      // sibling-flip pass can compute the post-update
      // child statuses in a single deterministic array.
      // Per BAR-03 (2026-08-08, per decision #204):
      // the pre-read is the shared
      // `preReadSiblingChildren` helper. The
      // `bookingReservationId.length === 0` guard
      // (inside the helper) skips the pre-read for
      // legacy null-`reservationId` bookings — the
      // pre-FOL-05 single-child-only path stays
      // byte-equivalent.
      const siblingChildBookings = await preReadSiblingChildren(
        transaction,
        adminDb,
        bookingReservationId,
        (d) => {
          const childData = d.data() || {};
          return {
            id: d.id,
            status: String(childData.status || ""),
            totalPrice: Number(childData.totalPrice || 0)
          };
        }
      );

      // The client-preallocated document ID is the idempotency key. Matching
      // cash installments remain distinct when they intentionally use
      // different IDs, even if their amount and method are identical.
      const existingPayment = paymentsSnapshot.docs.find((docSnap: any) => docSnap.id === paymentId);
      if (existingPayment) {
        const existingData = existingPayment.data();
        const sameRequest = Number(existingData.amount) === numericAmount
          && String(existingData.method) === String(method)
          && String(existingData.note || "") === paymentNote
          && String(existingData.transactionReference || "") === (safeTransactionReference || "");
        if (!sameRequest) throw new Error("PAYMENT_ID_CONFLICT");
        idempotentReplay = true;
        totalPrice = Number(data.totalPrice || 0);
        totalCollected = existingPaid;
        fullyPaid = totalPrice > 0 && totalCollected >= totalPrice;
        return;
      }

      // Per FOL-05 (2026-08-07, per decision #201): the
      // status check is now reservation-aware. N=1 (no
      // flippable siblings) keeps the pre-FOL-05 contract:
      // a target already past the money gate throws
      // ALREADY_CONFIRMED (the 200 OK with
      // `alreadyConfirmed: true` the catch handler emits).
      // N>1 (at least one flippable sibling in
      // `pending` / `payment-uploaded`) RELAXES the check:
      // a target already past the money gate proceeds so
      // the sibling-flip pass can run — the target's own
      // status update is skipped (its post-update status
      // equals its pre-update status), but every covered
      // sibling still flips in the same transaction. The
      // PRC-13 email + bell notification are gated on the
      // target-flip flag (a target that's already verified
      // doesn't re-fire `payment-confirmed`). checked-in /
      // checked-out / cancelled remain INVALID_STATUS.
      const hasFlippableSiblings = siblingChildBookings.some(
        (c) => c.id !== bookingId && (c.status === "pending" || c.status === "payment-uploaded")
      );
      const targetAlreadyPastMoneyGate =
        data.status === "payment-confirmed" || data.status === "confirmed";
      if (!hasFlippableSiblings && targetAlreadyPastMoneyGate) {
        throw new Error("ALREADY_CONFIRMED");
      }
      if (
        !targetAlreadyPastMoneyGate &&
        data.status !== "payment-uploaded" &&
        data.status !== "pending"
      ) {
        throw new Error(`INVALID_STATUS:${data.status}`);
      }

      // PRC-07: method-aware reference requirement from server config.
      // Skipped when the target is already past the money gate (the
      // reference is per-payment, not per-verify-action; a second
      // verify on an already-confirmed target is the sibling-flip
      // path described above and the staff is recording a
      // supplementary payment, not verifying fresh proof).
      if (!targetAlreadyPastMoneyGate && method !== "pay-at-hotel" && method !== "add-to-bill") {
        const hotelConfigDoc = await transaction.get(adminDb.collection("settings").doc("hotelConfig"));
        const hotelConfig = hotelConfigDoc.exists ? hotelConfigDoc.data()! : {};
        const paymentMethodsArr: any[] = Array.isArray(hotelConfig.paymentMethods) ? hotelConfig.paymentMethods : [];
        const pmConfig = paymentMethodsArr.find((p: any) => p && p.method === method);
        const isRefRequired = pmConfig ? pmConfig.requireReferenceNumber !== false : true;
        if (isRefRequired && !safeTransactionReference) {
          throw new Error("Transaction reference is required for this payment method.");
        }
      }

      totalPrice = Number(data.totalPrice || 0);
      totalCollected = existingPaid + numericAmount;

      // Per FOL-05 (2026-08-07, per decision #201): the
      // post-update child status computation. For each child
      // of the reservation, the post-update status is
      // `payment-confirmed` if the new cumulative reservation
      // payments cover that child's `totalPrice` AND the
      // child's current status is `pending` or
      // `payment-uploaded`. Otherwise no change. For legacy
      // N=1 the array has one element (the target) and the
      // rule is byte-equivalent to the pre-FOL-05 `fullyPaid`
      // flag.
      //
      // Per BAR-03 (2026-08-08, per decision #204): the
      // sibling-flip pass is the shared
      // `applyReservationScopePaymentTransition` helper. The
      // handler passes a per-handler `rule.decide` callback
      // (the per-child coverage check + the write payload);
      // the helper handles the per-sibling
      // `transaction.update` + the post-update statuses
      // array + the reservation header heartbeat.
      const { postUpdateChildStatuses, siblingFlippedCount: helperSiblingFlippedCount } =
        applyReservationScopePaymentTransition(
          transaction,
          adminDb,
          bookingReservationId,
          bookingId,
          siblingChildBookings,
          (child) => {
            const coversChild = child.totalPrice > 0 && totalCollected >= child.totalPrice;
            const isFlippableStatus = child.status === "pending" || child.status === "payment-uploaded";
            if (isFlippableStatus && coversChild) {
              const decision: SiblingFlipDecision = {
                write: {
                  status: "payment-confirmed",
                  paymentConfirmedAt: now,
                  handledBy: staffUid,
                  updatedAt: now,
                  // Per ATR-09 (2026-11-21): the verifier's stamp.
                  // Written in the SAME write as `paymentConfirmedAt`
                  // — and never overwritten, because
                  // `paymentConfirmedAt` is only ever written on the
                  // transition. `handledBy` cannot answer this: it is
                  // overwritten by every later staff action, so the
                  // desk's history tab could not say WHO verified the
                  // money.
                  //
                  // It sits AFTER `updatedAt` on purpose: the FOL-05
                  // guard pins the literal adjacency of the payload's
                  // first four fields. A source-text guard is a
                  // contract — move your field, do not loosen it.
                  paymentConfirmedBy: staffUid,
                  paymentConfirmedByName: auditActor.name || null
                },
                newStatus: "payment-confirmed"
              };
              return decision;
            }
            return null;
          },
          now
        );
      siblingFlippedCount = helperSiblingFlippedCount;
      // The target booking's "fullyPaid" flag = its own
      // post-update status is `payment-confirmed`. Used for
      // the PRC-13 email + the bell notification's "full"
      // variant. A target that's already past the money gate
      // is NOT counted as `fullyPaid` here (the gate was
      // crossed in a prior call; this call is the
      // sibling-flip pass).
      const targetPostStatus = siblingChildBookings.length > 0
        ? postUpdateChildStatuses[siblingChildBookings.findIndex((c) => c.id === bookingId)]
        : (totalCollected >= totalPrice && totalPrice > 0 ? "payment-confirmed" : data.status);
      fullyPaid = targetPostStatus === "payment-confirmed" && !targetAlreadyPastMoneyGate;

      const paymentRecord: Record<string, any> = {
        type: "payment",
        amount: numericAmount,
        method,
        note: paymentNote,
        transactionReference: safeTransactionReference,
        reason: null,
        approvedBy: null,
        recordedBy: staffUid,
        recordedAt: new Date()
      };
      if (!safeTransactionReference) delete paymentRecord.transactionReference;
      // Per MRB-04 Phase 2.x: for new reservations, stamp
      // the `reservationId` + `bookingId` on the record so
      // the new subcollection is self-describing (per-room
      // attribution possible via `bookingId`; canonical
      // reservation linkage via `reservationId`). For
      // legacy null-`reservationId` bookings the record
      // stays byte-equivalent to pre-MRB-04 — no
      // `reservationId` field on the record.
      const recordWithReservation = bookingReservationId.length > 0
        ? { ...paymentRecord, reservationId: bookingReservationId, bookingId: bookingId }
        : paymentRecord;

      // ---- WRITES — all writes after every `get()`, per FOL-03 ----

      // 1. Create the payment record (reservation-owned for new
      // reservations, booking-owned for legacy).
      transaction.create(paymentsRef.doc(paymentId), recordWithReservation);

      // 2. Update the target booking. The status transition fires
      // only when the target's post-update status differs from its
      // pre-update status (the FOL-05 sibling-flip pass may decide
      // the target is already past the money gate — its `fullyPaid`
      // check is "no change" and we skip the status fields). The
      // `updatedAt` stamp is unconditional so the snapshot listener
      // always sees a fresh write.
      const bookingUpdates: Record<string, any> = {
        updatedAt: now
      };
      // Per PAY-01 (P1 MONEY, 2026-10-22): the verified payment write
      // ALSO maintains the booking's `paidAmount` — the money
      // collected AGAINST that booking. Same contract as
      // `handleAddPayment` (see the long note there): the field had
      // NO production writer before this fix (only the refund path
      // decremented it), so every read fell back to 0 and the
      // refund-liability gate never opened.
      //
      // The base is the booking doc's current `paidAmount`, or the
      // ledger seed for a booking that predates the fix. The seed is
      // scope-aware: the legacy `bookings/{id}/payments` subcollection
      // holds THIS booking's payments only; the reservation-scope
      // `reservations/{rid}/payments` subcollection holds EVERY room's,
      // so only the entries attributed to this booking (`bookingId`)
      // count — the same attribution the admin app's canonical
      // payment ledger uses (RPT-01).
      //
      // A store-order tender is NEVER counted: it is not a room-folio
      // payment (the folio adds a billed add-to-bill order to the
      // grand total via `storeTotal`).
      const legacyCollectedAmount = bookingReservationId.length > 0
        ? sumAttributedLedgerEntryAmounts(
          paymentsSnapshot.docs.map((docSnap: any) => ({
            amount: docSnap.data()?.amount,
            bookingId: docSnap.data()?.bookingId,
            voided: docSnap.data()?.voided === true
          })),
          bookingId
        )
        : sumLedgerEntryAmounts(
          paymentsSnapshot.docs.map((docSnap: any) => ({
            amount: docSnap.data()?.amount,
            voided: docSnap.data()?.voided === true
          }))
        );
      bookingUpdates.paidAmount = computeNextBookingPaidAmount({
        currentPaidAmount: (data as any).paidAmount,
        recordedAmount: numericAmount,
        legacyCollectedAmount
      });
      if (targetPostStatus !== data.status) {
        bookingUpdates.status = targetPostStatus;
        bookingUpdates.handledBy = staffUid;
        bookingUpdates.paymentConfirmedAt = now;
        // Per ATR-09 (2026-11-21): the verifier's stamp, written in
        // the SAME write as `paymentConfirmedAt` and never
        // overwritten — `handledBy` is overwritten by every later
        // staff action, so it cannot answer "who verified this?".
        bookingUpdates.paymentConfirmedBy = staffUid;
        bookingUpdates.paymentConfirmedByName = auditActor.name || null;
      }
      if (Object.keys(bookingUpdates).length > 0) {
        transaction.update(bookingRef, bookingUpdates);
      }
      bookingData = { ...data, ...bookingUpdates };

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the verified payment.
      //
      // The payment record itself lives in a payments SUBCOLLECTION,
      // which is not an auditable target collection — so the row
      // targets the BOOKING and carries the money facts (amount +
      // method) the trail needs. The payment's `note` is the desk's
      // free text and its `transactionReference` is an opaque
      // external string that may embed an account number: both are
      // recorded BY NAME only.
      const paymentAuditChangedFields = [
        "paidAmount",
        "totalCollected",
        "paymentAmount",
        "paymentMethod",
        "note",
        "transactionReference"
      ];
      if (bookingUpdates.status) {
        paymentAuditChangedFields.push(
          "status",
          "paymentConfirmedAt",
          "handledBy",
          "updatedAt"
        );
      }
      const paymentAuditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.payment-verify",
        targetId: bookingId,
        targetLabel: `${data.bookingRef || bookingId}`,
        before: {
          status: data.status,
          paidAmount: Number((data as any).paidAmount || 0),
          totalCollected: existingPaid,
          paymentAmount: 0,
          paymentMethod: ""
        },
        after: {
          status: bookingUpdates.status || data.status,
          paidAmount: Number(bookingUpdates.paidAmount || 0),
          totalCollected,
          paymentAmount: numericAmount,
          paymentMethod: method
        },
        changedFields: paymentAuditChangedFields,
        timestamp: now
      });
      if (paymentAuditEntry) stageServerAuditRow(transaction, paymentAuditEntry);

      // Per ATR-02: the sibling rooms whose payment coverage was
      // completed by this same verification. Each flipped sibling is
      // a real booking whose status changed, so it gets its own row.
      for (const sibling of siblingChildBookings) {
        if (sibling.id === bookingId) continue;
        const coversChild = sibling.totalPrice > 0 && totalCollected >= sibling.totalPrice;
        const isFlippableStatus =
          sibling.status === "pending" || sibling.status === "payment-uploaded";
        if (!isFlippableStatus || !coversChild) continue;
        const siblingAuditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.payment-verify",
          targetId: sibling.id,
          targetLabel: sibling.id,
          before: { status: sibling.status },
          after: { status: "payment-confirmed" },
          changedFields: ["status", "paymentConfirmedAt", "handledBy", "updatedAt"],
          timestamp: now
        });
        if (siblingAuditEntry) stageServerAuditRow(transaction, siblingAuditEntry);
      }

      // 3. Per BAR-03 (2026-08-08, per decision #204):
      // the per-sibling `transaction.update` calls + the
      // reservation header heartbeat are queued by the
      // shared `applyReservationScopePaymentTransition`
      // helper above (called from the post-update status
      // computation step). The target's own status
      // update was already queued at step 2.
    });

    if (idempotentReplay) {
      return res.status(200).json({
        success: true,
        data: {
          idempotentReplay: true,
          paymentId,
          totalCollected,
          status: bookingData?.status || null,
          fullyPaid,
          siblingFlippedCount
        }
      });
    }

    // Post-transaction side effects (best-effort)
    try {
      if (fullyPaid) {
        await sendBookingTrigger("payment-confirmed", { ...bookingData, status: "payment-confirmed" });
      }
      await writeNotification({
        type: "payment",
        title: fullyPaid
          ? `Payment verified — ${bookingData?.bookingRef || bookingId} (full)`
          : `Partial payment recorded — ${bookingData?.bookingRef || bookingId} (${numericAmount})`,
        entityType: "booking",
        entityId: bookingId,
        roomNumber: bookingData?.roomNumber || null,
        bookingRef: bookingData?.bookingRef || null
      });
      // Per FOL-05 (2026-08-07, per decision #201): the
      // sibling-flip bell notification. Fires when the
      // verify pass cleared at least one sibling room
      // (the FOL-05 "one click = whole reservation" semantic
      // — the desk sees both the target's full-payment
      // notification AND the per-sibling "rooms cleared"
      // breadcrumb). The notification is keyed to the
      // target booking (the lead) so the bell panel
      // surfaces it under the same reservation row the
      // staff clicked Verify on. The PRC-13 email is
      // intentionally NOT re-fired here — the original
      // `payment-confirmed` email already covered the
      // money event when the FIRST room flipped (which
      // for a full-reservation payment is the first
      // verify call's target); the sibling flips are
      // metadata for the staff, not a new guest-facing
      // event.
      if (siblingFlippedCount > 0) {
        await writeNotification({
          type: "payment",
          title: `${siblingFlippedCount} more room${siblingFlippedCount === 1 ? "" : "s"} cleared — ${bookingData?.bookingRef || bookingId}`,
          entityType: "booking",
          entityId: bookingId,
          roomNumber: bookingData?.roomNumber || null,
          bookingRef: bookingData?.bookingRef || null
        });
      }
    } catch (sideEffectErr) {
      console.error("Verify-and-record side effect error:", sideEffectErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        paymentId,
        amount: numericAmount,
        method,
        transactionReference: safeTransactionReference,
        recordedBy: staffUid,
        totalCollected,
        status: fullyPaid ? "payment-confirmed" : "payment-uploaded",
        fullyPaid,
        // Per FOL-05 (2026-08-07, per decision #201):
        // the sibling-flip count surfaces to the admin UI
        // so the post-verify success modal can show a
        // "X rooms cleared" breadcrumb alongside the
        // per-target `isFullPayment` math. Zero for the
        // N=1 case (the single child either flipped via
        // the target path or didn't flip at all).
        siblingFlippedCount
      }
    });
  } catch (error: any) {
    if (error?.message === "BOOKING_NOT_FOUND") {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }
    if (error?.message === "ALREADY_CONFIRMED") {
      return res.status(200).json({
        success: true,
        data: { alreadyConfirmed: true, status: bookingData?.status || "payment-confirmed", siblingFlippedCount: 0 }
      });
    }
    if (error?.message?.startsWith("INVALID_STATUS:")) {
      return res.status(400).json({
        success: false,
        error: `Payment cannot be verified because the booking status is ${error.message.split(":")[1]}.`
      });
    }
    if (error?.message?.includes("Transaction reference is required")) {
      return res.status(400).json({ success: false, error: error.message });
    }
    if (error?.message === "PAYMENT_ID_CONFLICT") {
      return res.status(409).json({
        success: false,
        error: "Payment ID has already been used for different payment details."
      });
    }
    console.error("Verify and record payment handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "Unable to verify and record payment." });
  }
}

export async function handleConfirmBooking(req: any, res: any) {
  const { bookingId, scope } = req.body || {};
  if (!bookingId || typeof bookingId !== "string" || bookingId.length > 64) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }
  const requestedScope: "room" | "reservation" =
    String(scope || "").trim().toLowerCase() === "reservation" ? "reservation" : "room";

  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);
    const confirmedBy = req.staff?.uid || "staff";
    let bookingData: any = null;
    let alreadyConfirmed = false;
    let siblingConfirmedCount = 0;

    // Per MRB-05 (2026-08-02, per decision #159): the
    // canonical `now` for the booking update AND the
    // reservation header mirror. Captured at the top
    // of the try block (BEFORE the runTransaction) so
    // it's stable across transaction retries. The two
    // existing `new Date()` calls (one in `confirmedAt`,
    // one in `updatedAt`) are replaced with references
    // to this single `now` — no clock skew between the
    // booking update and the reservation mirror.
    const now = new Date();

    // Per ATR-02: the audit row's actor (verified token + display name).
    const auditActor = await resolveServerAuditActor(req.staff);

    // Per S4 (soft batch 2026-06-26): wrap the
    // read + status check + write in a transaction so two
    // staff confirming the same booking in parallel
    // don't both fire the `booking-confirmed` email. The
    // transaction's first reader sees `pending`; the
    // second sees the new `confirmed` status and
    // short-circuits.
    await adminDb.runTransaction(async (transaction) => {
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) {
        throw new Error("BOOKING_NOT_FOUND");
      }
      const data = bookingDoc.data()!;
      bookingData = data;

      const bookingReservationId = String((data as any).reservationId || "").trim();
      const isReservationScope = requestedScope === "reservation" && bookingReservationId.length > 0;

      // FOL-03 reads-before-writes: pre-read sibling rooms before any
      // transaction.update / audit writes when confirming at reservation scope.
      const siblingChildBookings = isReservationScope
        ? await preReadSiblingChildren(
            transaction,
            adminDb,
            bookingReservationId,
            (d) => {
              const childData = d.data() || {};
              return {
                id: d.id,
                status: String(childData.status || ""),
                bookingRef: String(childData.bookingRef || d.id)
              };
            }
          )
        : [];

      const allowedStatuses = ["pending", "payment-uploaded", "payment-confirmed"];
      const confirmableSiblings = isReservationScope
        ? siblingChildBookings.filter(
            (c) => c.id !== bookingId && allowedStatuses.includes(c.status)
          )
        : [];

      if (data.status === "confirmed") {
        if (confirmableSiblings.length === 0) {
          // Idempotent: already confirmed by another staff
          // member. Return success without re-firing the
          // email.
          alreadyConfirmed = true;
          return;
        }
      } else if (!allowedStatuses.includes(data.status)) {
        throw new Error(`INVALID_STATUS:${data.status}`);
      }

      if (data.status !== "confirmed") {
        // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
        // the forensic audit row for the confirmation. Built
        // after the reads (so `before` / `after` carry the real
        // values) and staged in this transaction, so the row
        // commits atomically with the status change.
        const auditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.confirm",
          targetId: bookingId,
          targetLabel: `${data.bookingRef || bookingId}`,
          before: { status: data.status },
          after: { status: "confirmed" },
          timestamp: now
        });
        if (auditEntry) stageServerAuditRow(transaction, auditEntry);

        transaction.update(bookingRef, {
          status: "confirmed",
          confirmedAt: now,
          confirmedBy,
          updatedAt: now
        });
      }

      for (const sibling of confirmableSiblings) {
        const siblingAuditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.confirm",
          targetId: sibling.id,
          targetLabel: sibling.bookingRef,
          before: { status: sibling.status },
          after: { status: "confirmed" },
          timestamp: now
        });
        if (siblingAuditEntry) stageServerAuditRow(transaction, siblingAuditEntry);

        transaction.update(adminDb.collection("bookings").doc(sibling.id), {
          status: "confirmed",
          confirmedAt: now,
          confirmedBy,
          updatedAt: now
        });
        siblingConfirmedCount += 1;
      }

      // Per MRB-05 (2026-08-02, per decision #159):
      // the reservation header's `paymentStatus`
      // mirror. The booking just transitioned to
      // `confirmed` (the only possible new status for
      // this handler — the `allowedStatuses` check
      // above guarantees the prior status was
      // `pending` / `payment-uploaded` / `payment-confirmed`,
      // and the new status is always `confirmed`).
      // The mirror value comes from the N>1 aggregate
      // Per BAR-02 (2026-08-08, per decision #203):
      // the `paymentStatus` mirror is no longer
      // written to the reservation header on
      // confirm-with-balance. Consumers derive it at
      // read time. The per-child status transition
      // (the `transaction.update` of the target
      // booking + the FOL-03 sibling
      // pre-checked-in flip) is unchanged — that is
      // the real state mutation. The
      // `bookingReservationId.length > 0` guard skips
      // the write for legacy null-`reservationId`
      // bookings — byte-equivalent to pre-Phase 5
      // behavior for legacy records. The same `now`
      // is used for the booking update AND the
      // header touch — no clock skew between the two.
      if (bookingReservationId.length > 0) {
        const reservationRef = adminDb.collection("reservations").doc(bookingReservationId);
        transaction.update(reservationRef, {
          updatedAt: now
        });
      }
    });

    if (alreadyConfirmed) {
      return res.status(200).json({ success: true, data: { status: "confirmed", alreadyConfirmed: true } });
    }

    // Per BF-15 (booking-flow audit 2026-06-26): the
    // `confirmedBy` field is a staff UID per the BACKEND.md
    // schema, not the staff email. The audit collection
    // (`bookings/audit/records/{id}`) reads these fields and
    // is PII-sensitive; storing emails leaks the staff member's
    // contact info. Use the UID from the auth result (the
    // dispatcher's `authenticateStaff` guarantees presence).
    // Per #11 (operator-reported 2026-08-20, tracked in
    // `plan/project/ROADMAP.md §Open Operator-Reported Bugs →
    // #11`): the pre-#11 try/catch was a silent swallow —
    // `console.error` only, no DLQ, no retry, no
    // operator notification. The post-#11 shape is
    // (a) `sendEmail` writes to the new `failed_emails`
    // collection on every Resend failure (so the admin
    // dashboard's `FailedEmailsBanner` surfaces it), and
    // (b) the HTTP response carries `emailQueued: boolean`
    // so the desk's confirm-booking UI can branch on
    // the email state — the toast reads "Booking
    // confirmed, email queued" (success) or "Booking
    // confirmed, email failed — see banner" (failure).
    let emailQueued = true;
    try {
      // Per MRB-09 (2026-08-02, per decision #168): the
      // reservation-scope email view. The pre-MRB-09
      // per-child path stayed correct (one email per
      // confirmed child), but the body rendered only
      // the single room. The view loader reads the
      // reservation header + sibling children and
      // hands the multi-room view to the template.
      // Legacy pre-MRB-01 bookings (no `reservationId`)
      // fall through to the per-child view.
      const reservationView = await loadReservationEmailView(bookingId);
      await sendBookingTrigger(
        "booking-confirmed",
        reservationView ?? { ...bookingData, status: "confirmed" }
      );
    } catch (emailErr) {
      // The DLQ write already happened inside
      // `sendEmail` (per #11). The desk-facing
      // surface is the `emailQueued: false` flag
      // on the HTTP response. The console.error
      // is preserved as an operator breadcrumb.
      emailQueued = false;
      console.error("Failed to send booking confirmation email:", emailErr);
    }

    // Per Phase 12 — Notification Center (decision #120):
    // persist a `notifications` doc for the bell panel so
    // the front desk sees the booking move to `confirmed`
    // in the persistent log. Distinct from the
    // `payment` notification (payment receipt) so the bell
    // surfaces both events.
    //
    // Per NC-01 (post-ship review 2026-07-15): awaited
    // before `res.json()` so Vercel does not freeze the
    // instance and drop the doc. Safe — the helper never
    // throws.
    await writeNotification({
      type: "booking",
      title: `Booking confirmed — ${bookingData.bookingRef || bookingId} (Room ${bookingData.roomNumber || ""})`.trim(),
      entityType: "booking",
      entityId: bookingId,
      roomNumber: bookingData.roomNumber || null,
      bookingRef: bookingData.bookingRef || null
    });

    if (siblingConfirmedCount > 0) {
      return res.status(200).json({ success: true, data: { status: "confirmed", emailQueued, siblingConfirmedCount } });
    }
    return res.status(200).json({ success: true, data: { status: "confirmed", emailQueued } });
  } catch (error: any) {
    if (error?.message === "BOOKING_NOT_FOUND") {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }
    if (error?.message?.startsWith("INVALID_STATUS:")) {
      return res.status(400).json({
        success: false,
        error: `Booking cannot be confirmed because its status is already ${error.message.split(":")[1]}.`
      });
    }
    console.error("Confirm booking handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }
}

// Per CWB-01 / decision #122 (2026-07-23): staff can confirm
// a `payment-uploaded` booking with a positive balance when
// the rest will be collected at check-in. Reuses the same
// `hotelConfig.unpaidCheckoutApprovalThreshold` (default 5,000)
// as the unpaid-checkout flow — `front-desk` may approve up
// to the threshold, above it requires an authenticated
// `admin` claim. Threshold check is inside the transaction
// so a race between two staff doesn't bypass the gate.
//
// Atomically stamps four new fields + flips `status` to
// `confirmed` + writes `paymentConfirmedAt` + `handledBy`,
// then fires the new `booking-confirmed-with-balance` email
// + a `booking` notification for the bell.
//
// Reason validation mirrors `unpaidCheckoutReason` (≤500
// chars, required) for consistency. Reason is stored on the
// booking (audit trail) AND included in the guest email
// (operational clarity).
const CONFIRM_WITH_BALANCE_REASON_MAX_LENGTH = 500;
export async function handleConfirmBookingWithBalance(req: any, res: any) {
  const { bookingId, reason, scope } = req.body || {};
  if (!bookingId || typeof bookingId !== "string" || bookingId.length > 64) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }
  const requestedScope: "room" | "reservation" =
    String(scope || "").trim().toLowerCase() === "room" ? "room" : "reservation";

  const safeReason = typeof reason === "string" ? reason.trim().slice(0, CONFIRM_WITH_BALANCE_REASON_MAX_LENGTH) : "";
  if (!safeReason) {
    return res.status(400).json({
      success: false,
      error: "A reason is required when confirming a booking with a balance owed."
    });
  }

  const confirmedBy = req.staff?.uid || "staff";
  const staffRole = req.staff?.role || "front-desk";

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);

  // Pre-read hotelConfig outside the transaction so the 403
  // message can include the configured threshold. The
  // transaction re-reads it for the authoritative gate.
  const hotelConfigDoc = await adminDb.collection("settings").doc("hotelConfig").get();
  const hotelConfig = hotelConfigDoc.exists ? hotelConfigDoc.data()! : {};
  const unpaidCheckoutThreshold = Number(hotelConfig.unpaidCheckoutApprovalThreshold) || 5000;

  let bookingData: any = null;
  let balance = 0;
  let needsAdminApproval = false;
  let balanceThreshold = unpaidCheckoutThreshold;
  let siblingConfirmedCount = 0;

  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);

    // Per MRB-05 (2026-08-02, per decision #159): the
    // canonical `now` for the booking update AND the
    // reservation header mirror. Captured at the top
    // of the try block (BEFORE the runTransaction) so
    // it's stable across transaction retries. The
    // `new Date()` call inside the transaction is
    // removed — the booking update uses this single
    // `now` (no clock skew between the booking update
    // and the reservation mirror).
    const now = new Date();

    await adminDb.runTransaction(async (transaction) => {
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) {
        throw new Error("BOOKING_NOT_FOUND");
      }
      const data = bookingDoc.data()!;
      bookingData = data;

      // CWB-01: `payment-uploaded` bookings are eligible. A
      // `pending` booking has not yet provided proof — staff
      // should verify the payment first.
      //
      // Per VPM-01 (2026-11-19, decision #322):
      // `payment-confirmed` is eligible TOO.
      //
      // The original comment here said "a `payment-confirmed`
      // booking has no balance and should go through the
      // standard confirm flow". That is not true any more, and
      // it was never quite true: the server's own
      // `handleVerifyAndRecordPayment` flips a booking to
      // `payment-confirmed` as soon as the collected total
      // reaches the booking's `totalPrice` — which EXCLUDES
      // the BR-12 "other add-ons" (the airport transfer, the
      // late checkout) that are added on top of it. So a
      // booking whose room was paid in full but which still
      // owed a ₱2,000 transfer sat at `payment-confirmed`
      // WITH a real balance, and the only endpoint that could
      // record that balance with a reason + the four-eyes
      // threshold refused it with
      // `INVALID_STATUS:payment-confirmed`. The desk was stuck:
      // the plain confirm path had no balance gate at all, and
      // the gated path 400'd.
      //
      // Accepting `payment-confirmed` here closes that hole:
      // the outstanding add-on balance now goes through the
      // same reason + threshold contract as every other
      // outstanding balance.
      const bookingReservationId = String((data as any).reservationId || "").trim();
      const isReservationScope = requestedScope === "reservation" && bookingReservationId.length > 0;
      const siblingChildBookings = isReservationScope
        ? await preReadSiblingChildren(
            transaction,
            adminDb,
            bookingReservationId,
            (d) => {
              const childData = d.data() || {};
              return {
                id: d.id,
                status: String(childData.status || ""),
                bookingRef: String(childData.bookingRef || d.id)
              };
            }
          )
        : [];
      const confirmableSiblings = isReservationScope
        ? siblingChildBookings.filter(
            (c) =>
              c.id !== bookingId &&
              (c.status === "payment-uploaded" || c.status === "payment-confirmed")
          )
        : [];

      if (
        data.status !== "payment-uploaded" &&
        data.status !== "payment-confirmed" &&
        !(data.status === "confirmed" && confirmableSiblings.length > 0)
      ) {
        throw new Error(`INVALID_STATUS:${data.status}`);
      }

      // Re-read hotelConfig inside the transaction so the
      // threshold gate uses the most recent value. (Same
      // pattern as `handleCheckoutBooking`.)
      const txHotelConfigDoc = await transaction.get(adminDb.collection("settings").doc("hotelConfig"));
      const txHotelConfig = txHotelConfigDoc.exists ? txHotelConfigDoc.data()! : {};
      const txThreshold = Number(txHotelConfig.unpaidCheckoutApprovalThreshold) || 5000;
      balanceThreshold = txThreshold;

      // MRB-04 Phase 4: the balance gate resolves the reservation
      // folio for new reservations and the historical booking folio
      // for legacy null-reservationId bookings. The resolver runs
      // inside this transaction so the threshold decision and the
      // confirmedWithBalance snapshot observe the same ledger state.
      const folioSnapshot = await readTransactionalFolioSnapshot({
        transaction,
        bookingRef,
        bookingId,
        bookingData: data
      });
      const computedBalance = folioSnapshot.computedBalance;
      balance = computedBalance;

      // CWB-01: threshold gate — front-desk is capped at the
      // threshold; above it requires `admin`. The reason is
      // not zero-balance exempt: a `payment-uploaded` booking
      // can have a 0 balance if the verified payment exactly
      // covered the folio (e.g. a quick GCash equal to the
      // total). In that case the threshold is irrelevant —
      // staff should use the regular `/api/bookings/confirm`
      // endpoint instead. We don't 400 on zero balance here
      // because the server is authoritative; the booking was
      // `payment-uploaded` so the verify-and-record flow
      // recorded an offline payment but the booking never
      // transitioned to `payment-confirmed` (e.g. the client
      // retry never landed). If balance is 0 we still write
      // the fields so the audit trail reflects the explicit
      // confirm-with-balance action.
      if (computedBalance > txThreshold && staffRole !== "admin") {
        needsAdminApproval = true;
        throw new Error(`THRESHOLD_EXCEEDED:${txThreshold}:${computedBalance}`);
      }

      // Per MRB-05 (2026-08-02, per decision #159):
      // the reservation header's `paymentStatus`
      // mirror. The booking just transitioned to
      // Per BAR-02 (2026-08-08, per decision #203):
      // the `paymentStatus` mirror is no longer
      // written to the reservation header on
      // confirm-with-balance-rebooking. Consumers
      // derive it at read time. The per-child status
      // transition is unchanged. The
      // `bookingReservationId.length > 0` guard skips
      // the write for legacy null-`reservationId`
      // bookings — byte-equivalent to pre-Phase 5
      // behavior for legacy records. The same `now`
      // is used for the booking update AND the
      // header touch.
      if (bookingReservationId.length > 0) {
        const reservationRef = adminDb.collection("reservations").doc(bookingReservationId);
        transaction.update(reservationRef, {
          updatedAt: now
        });
      }

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
      // the forensic audit row for the confirm-with-balance. The
      // balance reason is the staff member's own free text, so it
      // is recorded as the row's `reason` (the deliberate channel
      // for operational prose) rather than as a changed VALUE.
      const confirmWithBalancePayload = {
        status: "confirmed",
        // Stamps the original balance at confirm time —
        // never rewritten as the guest settles onsite. The
        // drawer's balance-owed indicator auto-hides when
        // the current balance reaches 0.
        confirmedWithBalance: computedBalance,
        confirmedWithBalanceReason: safeReason,
        confirmedWithBalanceAt: now,
        confirmedWithBalanceBy: confirmedBy,
        // Also stamp the standard confirm fields so the
        // existing `confirmed` email / notification /
        // receipt paths light up uniformly.
        confirmedAt: now,
        paymentConfirmedAt: now,
        // Per ATR-09 (2026-11-21): the verifier's stamp, written in
        // the SAME write as `paymentConfirmedAt` and never
        // overwritten — `handledBy` is overwritten by every later
        // staff action, so it cannot answer "who verified this?".
        // On this path the confirmer IS the verifier: they confirmed
        // the booking with a balance outstanding.
        paymentConfirmedBy: confirmedBy,
        paymentConfirmedByName: auditActor.name || null,
        handledBy: confirmedBy,
        updatedAt: now
      };

      if (data.status !== "confirmed") {
        const auditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.confirm",
          targetId: bookingId,
          targetLabel: `${data.bookingRef || bookingId}`,
          before: { status: data.status },
          after: { status: "confirmed", confirmedWithBalance: computedBalance },
          reason: safeReason,
          timestamp: now
        });
        if (auditEntry) stageServerAuditRow(transaction, auditEntry);

        transaction.update(bookingRef, confirmWithBalancePayload);
      }

      for (const sibling of confirmableSiblings) {
        const siblingAuditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.confirm",
          targetId: sibling.id,
          targetLabel: sibling.bookingRef,
          before: { status: sibling.status },
          after: { status: "confirmed", confirmedWithBalance: computedBalance },
          reason: safeReason,
          timestamp: now
        });
        if (siblingAuditEntry) stageServerAuditRow(transaction, siblingAuditEntry);

        transaction.update(adminDb.collection("bookings").doc(sibling.id), confirmWithBalancePayload);
        siblingConfirmedCount += 1;
      }
    });

    // Fire the dedicated trigger — it carries the original
    // balance + reason, not just the booking document. Best
    // effort: a failure here does not roll back the
    // transaction (Firestore transactions are not reversible
    // from the client) but is logged + surfaced to the staff
    // via the 200 response so they can manually resend.
    try {
      await sendBookingConfirmedWithBalanceTrigger(
        { ...bookingData, status: "confirmed" },
        balance,
        safeReason
      );
    } catch (emailErr) {
      console.error("Failed to send confirm-with-balance email:", emailErr);
    }

    // Per Phase 12 — Notification Center (decision #120).
    try {
      await writeNotification({
        type: "booking",
        title: `Booking confirmed (balance due) — ${bookingData.bookingRef || bookingId} (Room ${bookingData.roomNumber || ""})`.trim(),
        entityType: "booking",
        entityId: bookingId,
        roomNumber: bookingData.roomNumber || null,
        bookingRef: bookingData.bookingRef || null
      });
    } catch (notifErr) {
      console.error("Failed to write confirm-with-balance notification:", notifErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        status: "confirmed",
        balance,
        confirmedWithBalanceReason: safeReason,
        threshold: balanceThreshold,
        ...(siblingConfirmedCount > 0 ? { siblingConfirmedCount } : {})
      }
    });
  } catch (error: any) {
    if (error?.message === "BOOKING_NOT_FOUND") {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }
    if (error?.message?.startsWith("INVALID_STATUS:")) {
      return res.status(400).json({
        success: false,
        error: `Booking cannot be confirmed with balance because its status is ${error.message.split(":")[1]}. Use the standard confirm flow instead.`
      });
    }
    if (error?.message?.startsWith("THRESHOLD_EXCEEDED:")) {
      const parts = error.message.split(":");
      const threshold = Number(parts[1] || balanceThreshold);
      const errorBalance = Number(parts[2] || balance);
      return res.status(403).json({
        success: false,
        error: "Front Desk cannot confirm this booking.",
        thresholdExceeded: true,
        threshold,
        balance: errorBalance,
        message: `The outstanding balance (₱${errorBalance.toFixed(2)}) exceeds the Front Desk approval limit (₱${threshold.toFixed(2)}). An administrator must authorize this confirmation.`
      });
    }
    console.error("Confirm with balance handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }
}

export async function handleCheckinBooking(req: any, res: any) {
  const { bookingId } = req.body;
  if (!bookingId) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }

  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);
    const checkedInBy = req.staff?.uid || "staff";

    // Per ATR-04 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the
    // display name companion to the already-written `checkedInBy`.
    // Resolved BEFORE the transaction — a Firestore transaction
    // rejects a read after a write, and this is a read.
    const checkedInByName = await resolveStaffDisplayName(req.staff?.uid);

    // Per MRB-05 (2026-08-02, per decision #159): the
    // canonical `now` for the booking update + the
    // room update + the reservation header mirror.
    // Captured at the top of the try block (BEFORE
    // the runTransaction) so it's stable across
    // transaction retries. The two existing
    // `new Date()` calls (one in `checkedInAt`, one in
    // `updatedAt`, the third in the room update) are
    // replaced with references to this single `now`.
    const now = new Date();

    await adminDb.runTransaction(async (transaction) => {
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) {
        throw new Error("Booking not found.");
      }
      const bookingData = bookingDoc.data() || {};
      const readiness = getCheckInReadiness({
        status: bookingData.status,
        guestIdPhotoUrl: bookingData.guestIdPhotoUrl,
        guestRegistration: bookingData.guestRegistration
      });
      if (!readiness.ready) {
        throw new Error(`Booking is not ready for check-in. Missing: ${readiness.missingItems.join(", ")}.`);
      }
      if (!bookingData.roomId) {
        throw new Error("Booking has no assigned room.");
      }

      const roomRef = adminDb.collection("rooms").doc(String(bookingData.roomId));
      const roomDoc = await transaction.get(roomRef);
      if (!roomDoc.exists) {
        throw new Error("Assigned room not found.");
      }
      const roomData = roomDoc.data() || {};
      if (roomData.status === "blocked") {
        throw new Error("Assigned room is blocked and cannot be checked in.");
      }

      const activeCheckinQuery = adminDb.collection("bookings")
        .where("roomId", "==", String(bookingData.roomId))
        .where("status", "==", "checked-in")
        .limit(1);
      const activeCheckinSnap = await transaction.get(activeCheckinQuery);
      const occupiedByOtherBooking = activeCheckinSnap.docs.some((doc: any) => doc.id !== bookingId);
      if (occupiedByOtherBooking) {
        throw new Error("Assigned room is already occupied by another checked-in booking.");
      }

      // Per MRB-05 (2026-08-02, per decision #159):
      // the canonical `reservationId` derivation for
      // the reservation header mirror. Same
      // defensive coercion as the other Phase 3/5
      // handlers.
      const bookingReservationId = String((bookingData as any).reservationId || "").trim();

      // Per FOL-03 (2026-08-07, per decision #199):
      // Firestore `runTransaction` requires all `get()`
      // calls to complete BEFORE any `update()` /
      // `set()` / `create()` calls — the SDK throws
      // "Firestore transactions require all reads to
      // be executed before all writes" if the contract
      // is violated. The pre-FOL-03 handler did the
      // childrenForCount `get()` AFTER the booking +
      // room `update()` calls (a leftover from the
      // MRB-15-03 work that recomputed
      // `checkedInRoomCount` from the post-update
      // child statuses). The read-after-write pattern
      // surfaces in production as a 500 from
      // `/api/bookings/checkin` for any booking with a
      // `reservationId` — the listener throws before
      // the `transaction.update(reservationRef, ...)`
      // call ever runs, so the reservation header's
      // mirror is never written either.
      //
      // The fix: do ALL reads first (booking doc + room
      // doc + active-checkin query + children query),
      // then do ALL writes. To preserve the MRB-15-03
      // semantic ("the count includes the
      // just-checked-in booking"), we pre-read the
      // children statuses and then REPLACE the
      // current booking's status in the array with the
      // post-update value (`"checked-in"`) before
      // computing the count + the aggregate. The
      // resulting `childStatuses` array is what every
      // child's status WILL be after the writes
      // commit, so the count and the aggregate are
      // correct for the post-update state.
      //
      // The pattern is the same as
      // `handleCheckoutBooking`'s (per FOL-03) and is
      // the standard Firestore "all reads before all
      // writes" idiom — see the
      // `plan/docs/GOTCHAS.md` "Firestore transaction"
      // entry for the broader pattern.
      let postUpdateChildStatuses: string[] = [];
      if (bookingReservationId.length > 0) {
        const childrenForCount = await transaction.get(
          adminDb.collection("bookings").where("reservationId", "==", bookingReservationId)
        );
        postUpdateChildStatuses = childrenForCount.docs.map((d: any) =>
          d.id === bookingId
            ? "checked-in" // post-update status for the just-checked-in booking
            : String(d.data()?.status || "")
        );
      }

      // ALL WRITES BELOW — no `transaction.get()` calls
      // from this point forward. Per FOL-03.

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
      // the forensic audit row for the check-in. It is BUILT here
      // (after the reads, so `before` / `after` carry the REAL
      // values) and STAGED in this transaction, so the row commits
      // atomically with the status change. The helper never throws —
      // a malformed row is logged and the check-in still completes.
      const auditEntry = buildServerAuditEntry({
        actor: serverAuditActor(req.staff, checkedInByName),
        action: "bookings.checkin",
        targetId: bookingId,
        targetLabel: `${bookingData.bookingRef || bookingId}`,
        before: { status: bookingData.status },
        after: { status: "checked-in" },
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      transaction.update(bookingRef, {
        status: "checked-in",
        checkedInAt: now,
        checkedInBy,
        // Per ATR-04: the display-name companion to `checkedInBy`.
        // The UID is the durable attribution; the name is what the
        // desk actually reads.
        checkedInByName,
        updatedAt: now
      });
      transaction.update(roomRef, {
        status: "occupied",
        updatedAt: now
      });

      // Re-open the room's Intercom thread on check-in so a previous stay's
      // "resolved" flag never hides the newly checked-in guest from the Inbox.
      const checkinRoomNumber = String(roomData.roomNumber || bookingData.roomNumber || "").trim();
      if (checkinRoomNumber) {
        const intercomRef = adminDb.collection("intercoms").doc(checkinRoomNumber);
        transaction.set(intercomRef, {
          roomId: checkinRoomNumber,
          roomNumber: checkinRoomNumber,
          currentStayId: bookingId,
          resolved: false,
          updatedAt: now
        }, { merge: true });
      }

      // Per MRB-05 (2026-08-02, per decision #159):
      // the reservation header's `paymentStatus`
      // mirror. The booking just transitioned to
      // `checked-in` (the readiness + room gates
      // guarantee this is the only possible new
      // status). The mirror value comes from the
      // N>1 aggregate helper — for the N=1 case
      // (today's entire active surface) the aggregate
      // is `computeReservationAggregatePaymentStatus(["checked-in"])`
      // = `"in-house"`. The
      // `bookingReservationId.length > 0` guard skips
      // the write for legacy null-`reservationId`
      // bookings (pre-MRB-01) — byte-equivalent to
      // pre-Phase 5 behavior for legacy records. The
      // same `now` is used for the booking update +
      // the room update + the header mirror.
      //
      // Per MRB-15-03 (2026-08-03): the same
      // transaction also recomputes
      // `checkedInRoomCount` from every child's
      // status. Per FOL-03, the count reads from the
      // pre-computed `postUpdateChildStatuses` (the
      // pre-update read + the just-checked-in booking's
      // status replaced with `"checked-in"`) so the
      // `get()` happens BEFORE the writes. The
      // header's `activeRoomCount` /
      // `cancelledRoomCount` / `roomCount` are NOT
      // Per BAR-02 (2026-08-08, per decision #203):
      // `checkedInRoomCount` and `paymentStatus` are
      // no longer written to the reservation header on
      // check-in. Consumers derive them at read time.
      // The per-child status transition (the
      // `transaction.update` of the target booking +
      // any FOL-03 sibling pre-checked-in flip) is
      // unchanged — that is the real state mutation.
      if (bookingReservationId.length > 0) {
        const reservationRef = adminDb.collection("reservations").doc(bookingReservationId);
        transaction.update(reservationRef, {
          updatedAt: now
        });
      }
    });

    // Per Phase 12 — Notification Center (decision #120):
    // persist a `notifications` doc for the bell panel.
    // The transaction above only updated the booking +
    // room; re-read here for the denormalized fields
    // (bookingRef, roomNumber).
    //
    // Per NC-01 (post-ship review 2026-07-15): awaited
    // so Vercel does not freeze the instance after
    // `res.json()` and drop the doc. The outer try/catch
    // still covers a failed re-read so the request can
    // still succeed (just without the notification).
    try {
      const freshSnap = await adminDb.collection("bookings").doc(bookingId).get();
      const fresh = freshSnap.data() || {};
      await writeNotification({
        type: "arrival",
        title: `Guest checked in — ${fresh.bookingRef || bookingId} (Room ${fresh.roomNumber || ""})`.trim(),
        entityType: "booking",
        entityId: bookingId,
        roomNumber: fresh.roomNumber || null,
        bookingRef: fresh.bookingRef || null
      });
    } catch (notifErr) {
      console.error("Failed to fetch booking for arrival notification:", notifErr);
    }

    return res.status(200).json({ success: true, data: { status: "checked-in" } });
  } catch (error: any) {
    if (
      error?.message?.startsWith("Booking is not ready for check-in.") ||
      error?.message?.startsWith("Assigned room") ||
      error?.message === "Booking not found." ||
      error?.message === "Booking has no assigned room."
    ) {
      return res.status(400).json({ success: false, error: error.message });
    }
    console.error("Check-in booking handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }
}

const UNPAID_REASON_MAX_LENGTH = 500;
const UNPAID_REASON_SHORTCUTS = [
  "approved company billing",
  "bank transfer pending",
  "payment failure",
  "disputed charge",
  "other"
];

export async function handleCheckoutBooking(req: any, res: any) {
  const { bookingId, unpaidCheckoutReason } = req.body;
  if (!bookingId) {
    return res.status(400).json({ success: false, error: "Booking ID is required." });
  }

  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);

    // Per MRB-05 (2026-08-02, per decision #159): the
    // canonical `now` for the booking update + the
    // room update + the intercom archive + the
    // reservation header mirror. Captured at the top
    // of the try block (BEFORE the runTransaction) so
    // it's stable across transaction retries. The
    // existing `new Date()` calls inside the
    // transaction (`checkedOutAt`, `updatedAt`,
    // `unpaidCheckoutApprovedAt`, `pointsAwardedAt`,
    // room `updatedAt`, intercom `resolvedAt` /
    // `updatedAt`) are replaced with references to
    // this single `now` — no clock skew between the
    // booking update, the room update, the intercom
    // archive, and the reservation mirror.
    const now = new Date();

    const bookingDoc = await bookingRef.get();
    if (!bookingDoc.exists) {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }

    const bookingData = bookingDoc.data()!;
    if (bookingData.status !== "checked-in") {
      return res.status(400).json({
        success: false,
        error: `Booking can only be checked out from 'checked-in' status (current: ${bookingData.status}).`
      });
    }

    // Per BF-15 (booking-flow audit 2026-06-26): store the staff
    // UID (not email) on `checkedOutBy` + `resolvedBy`. These
    // fields flow into the `bookings/audit/records` collection
    // and are PII-sensitive.
    const checkedOutBy = req.staff?.uid || "staff";
    const staffRole = req.staff?.role || "front-desk";

    // Per ATR-04 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the
    // display name companion to the already-written `checkedOutBy`.
    // Resolved BEFORE the transaction — a Firestore transaction
    // rejects a read after a write, and this is a read.
    const checkedOutByName = await resolveStaffDisplayName(req.staff?.uid);

    // Pre-read hotelConfig for unpaid checkout threshold (UCO-03)
    const hotelConfigDoc = await adminDb.collection("settings").doc("hotelConfig").get();
    const hotelConfig = hotelConfigDoc.exists ? hotelConfigDoc.data()! : {};
    const unpaidCheckoutThreshold = Number(hotelConfig.unpaidCheckoutApprovalThreshold) || 5000;

    const safeUnpaidReason = typeof unpaidCheckoutReason === "string"
      ? unpaidCheckoutReason.trim().slice(0, UNPAID_REASON_MAX_LENGTH)
      : null;

    let pointsAwarded = 0;
    let eligiblePoints = 0;
    let checkedOutWithBalance = 0;
    let memberId: string | null = bookingData.memberId || null;
    let rewardsConfig: any = null;
    let unpaidCheckoutApprovedBy: string | null = null;

    // Try to find member either by memberId (if booking is already linked) or by guestEmail
    let memberDoc: any = null;
    if (memberId) {
      memberDoc = await adminDb.collection("members").doc(memberId).get();
    }
    if (!memberDoc?.exists && bookingData.guestEmail) {
      const guestEmail = String(bookingData.guestEmail).toLowerCase();
      const membersSnap = await adminDb.collection("members")
        .where("email", "==", guestEmail)
        .limit(1)
        .get();
      if (!membersSnap.empty) {
        memberDoc = membersSnap.docs[0];
        memberId = memberDoc.id;
      }
    }

    if (memberDoc?.exists) {
      const rewardsDoc = await adminDb.collection("settings").doc("rewardsConfig").get();
      rewardsConfig = rewardsDoc.exists ? rewardsDoc.data() : null;
    }

    // Per Phase 2 of the Spark Rewards tier system (2026-10-12,
    // decision pending): at checkout, derive the member's current
    // tier from the live `rewardsConfig.levels[]` + the member's
    // stored `completedStays`. The tier's `pointsMultiplier` is
    // applied to the base eligible-points so the credit matches
    // the tier displayed on the rewards portal. The
    // `completedStays++` and `currentLevel` cache refresh happen
    // inside the same transaction as the points credit — the
    // three writes are atomic so a retry can't double-count.
    // The multiplier applies to BOTH the `awardNow` and the
    // `pendingLoyaltyPoints` paths — when the outstanding payment
    // settles later (the `settlesCheckedOutFolio` branch in
    // handleAddPayment), the same multiplied value is credited
    // (the checkout-time `pendingLoyaltyPoints` snapshot is the
    // source of truth — no recomputation needed at settle time).
    const memberCurrentLevelBefore = memberDoc?.exists && resolveCurrentLevel
      ? resolveCurrentLevel(rewardsConfig?.levels, Number(memberDoc.data()?.completedStays || 0))
      : null;
    const memberTierMultiplier = memberCurrentLevelBefore?.pointsMultiplier ?? 1;

    await adminDb.runTransaction(async (transaction) => {
      const freshBookingDoc = await transaction.get(bookingRef);
      if (!freshBookingDoc.exists) {
        throw new Error("Booking not found.");
      }
      const freshBookingData = freshBookingDoc.data()!;
      if (freshBookingData.status !== "checked-in") {
        throw new Error(`Booking can only be checked out from 'checked-in' status (current: ${freshBookingData.status}).`);
      }

      // MRB-04 Phase 4: a room may check out only against the
      // authoritative reservation balance. For new reservations
      // this includes payments/refunds/charges and add-to-bill store
      // orders across every child room. Legacy bookings retain their
      // historical single-booking folio path.
      const folioSnapshot = await readTransactionalFolioSnapshot({
        transaction,
        bookingRef,
        bookingId,
        bookingData: freshBookingData
      });
      const collectedTotal = folioSnapshot.collectedTotal;
      const checkoutFolioTotal = folioSnapshot.folioTotal;
      checkedOutWithBalance = folioSnapshot.computedBalance;
      // Per Phase 2 (2026-10-12): the base `eligiblePoints` is
      // multiplied by the member's CURRENT tier (read pre-
      // transaction from `rewardsConfig.levels[]` + member's
      // pre-checkout `completedStays`). The multiplied value is
      // what gets credited (or stored as `pendingLoyaltyPoints`
      // if the guest has an outstanding balance). The multiplier
      // is applied here once — the settled-credit branch at
      // line 8109 reads `pendingLoyaltyPoints` as-is so no
      // double-multiplication occurs.
      const baseEligiblePoints = memberId
        ? calculateCheckoutPoints(Number(freshBookingData.totalPrice || 0), rewardsConfig)
        : 0;
      eligiblePoints = calculatePointsWithMultiplier(baseEligiblePoints, memberTierMultiplier);

      // UCO-02: require reason for unpaid checkout
      if (checkedOutWithBalance > 0 && !safeUnpaidReason) {
        throw new Error("UNPAID_REASON_REQUIRED");
      }

      // UCO-03/UCO-13: threshold enforcement — admin may override, Front Desk is capped
      const needsAdminApproval = checkedOutWithBalance > 0 && checkedOutWithBalance > unpaidCheckoutThreshold;
      if (needsAdminApproval && staffRole !== "admin") {
        throw new Error(`THRESHOLD_EXCEEDED:${unpaidCheckoutThreshold}:${checkedOutWithBalance}`);
      }
      unpaidCheckoutApprovedBy = (checkedOutWithBalance > 0 && staffRole === "admin") ? checkedOutBy : null;

      const memberRef = memberId && eligiblePoints > 0
        ? adminDb.collection("members").doc(memberId)
        : null;
      const memberDocInTransaction = memberRef
        ? await transaction.get(memberRef)
        : null;
      const { todayStr } = getManilaDateInfo();
      const checkoutDate = new Date(`${todayStr}T00:00:00Z`);
      const originalCheckIn = toDateOrNull(freshBookingData.checkIn);
      const originalCheckOut = toDateOrNull(freshBookingData.checkOut);
      const shouldTruncateStay = originalCheckIn
        && originalCheckOut
        && checkoutDate > originalCheckIn
        && checkoutDate < originalCheckOut;

      const bookingUpdate: Record<string, any> = {
        status: "checked-out",
        checkedOutAt: now,
        checkedOutBy,
        // Per ATR-04: the display-name companion to `checkedOutBy`.
        checkedOutByName,
        checkedOutWithBalance,
        checkedOutFolioTotal: checkoutFolioTotal,
        checkedOutCollectedTotal: collectedTotal,
        updatedAt: now
      };

      // UCO-06: stamp unpaid departure exception data
      if (checkedOutWithBalance > 0) {
        bookingUpdate.unpaidCheckoutReason = safeUnpaidReason;
        bookingUpdate.unpaidCheckoutApprovalThreshold = unpaidCheckoutThreshold;
        bookingUpdate.unpaidCheckoutApprovedBy = unpaidCheckoutApprovedBy;
        bookingUpdate.unpaidCheckoutApprovedAt = now;
        bookingUpdate.unpaidCheckoutSnapshotFolioTotal = checkoutFolioTotal;
        bookingUpdate.unpaidCheckoutSnapshotCollectedTotal = collectedTotal;
        bookingUpdate.unpaidCheckoutSnapshotBalance = checkedOutWithBalance;
      }

      if (memberId && freshBookingData.memberId !== memberId) {
        bookingUpdate.memberId = memberId;
      }
      if (shouldTruncateStay && originalCheckIn) {
        const truncatedNights = Math.max(Math.round((checkoutDate.getTime() - originalCheckIn.getTime()) / 86400000), 1);
        bookingUpdate.checkOut = Timestamp.fromDate(checkoutDate);
        bookingUpdate.numNights = truncatedNights;
        bookingUpdate.earlyCheckoutOriginalCheckOut = freshBookingData.checkOut;
        bookingUpdate.rateBreakdown = rebuildEarlyCheckoutRateBreakdown(freshBookingData, truncatedNights);
      }

      const canAwardPoints = Boolean(memberId && eligiblePoints > 0 && memberRef && memberDocInTransaction?.exists);
      const awardNow = canAwardPoints && checkedOutWithBalance <= 0;
      pointsAwarded = awardNow ? eligiblePoints : 0;
      Object.assign(bookingUpdate, {
        pointsAwarded,
        pendingLoyaltyPoints: canAwardPoints && !awardNow ? eligiblePoints : 0,
        loyaltyAwardStatus: canAwardPoints ? (awardNow ? "awarded" : "pending-payment") : "ineligible",
        pointsAwardedAt: awardNow ? now : null
      });

      // Per MRB-05 (2026-08-02, per decision #159):
      // the canonical `reservationId` derivation for
      // the reservation header mirror. Same
      // defensive coercion as the other Phase 3/5
      // handlers.
      const bookingReservationId = String((freshBookingData as any).reservationId || "").trim();

      // Per FOL-03 (2026-08-07, per decision #199):
      // pre-compute the post-update child statuses
      // BEFORE the writes. Same read-before-writes
      // contract as `handleCheckinBooking` (per
      // FOL-03) — Firestore `runTransaction` requires
      // all `get()` calls to complete before any
      // `update()` / `set()` / `create()` calls.
      // The pre-update `get()` of the children lets us
      // know every child's current status; we then
      // REPLACE the current booking's status with
      // `"checked-out"` (the post-update value) so
      // the count + aggregate match the post-update
      // state. The pre-FOL-03 handler did the
      // childrenForCount `get()` AFTER the booking +
      // room + intercom updates — a Firestore
      // transaction violation that surfaces as a
      // 500 for any checkout with a `reservationId`.
      let postUpdateChildStatuses: string[] = [];
      if (bookingReservationId.length > 0) {
        const childrenForCount = await transaction.get(
          adminDb.collection("bookings").where("reservationId", "==", bookingReservationId)
        );
        postUpdateChildStatuses = childrenForCount.docs.map((d: any) =>
          d.id === bookingId
            ? "checked-out" // post-update status for the just-checked-out booking
            : String(d.data()?.status || "")
        );
      }

      // ALL WRITES BELOW — no `transaction.get()` calls
      // from this point forward. Per FOL-03.

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
      // the forensic audit row for the check-out. Built after the
      // reads (so `before` / `after` carry the real values) and
      // staged in this transaction, so the row commits atomically
      // with the status change. `unpaidCheckoutReason` is recorded
      // by NAME only — it is the staff member's free text.
      const auditEntry = buildServerAuditEntry({
        actor: serverAuditActor(req.staff, checkedOutByName),
        action: "bookings.checkout",
        targetId: bookingId,
        targetLabel: `${freshBookingData.bookingRef || bookingId}`,
        before: { status: freshBookingData.status },
        after: { status: "checked-out" },
        changedFields: checkedOutWithBalance > 0
          ? ["status", "checkedOutAt", "checkedOutWithBalance", "unpaidCheckoutReason"]
          : undefined,
        reason: safeUnpaidReason,
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      transaction.update(bookingRef, bookingUpdate);

      if (bookingData.roomId) {
        const roomRef = adminDb.collection("rooms").doc(String(bookingData.roomId));
        transaction.update(roomRef, {
          status: "available",
          housekeepingStatus: "dirty",
          updatedAt: now
        });
      }

      // Per W2.7 / decision #95: auto-archive the intercom thread on
      // checkout. Sets `intercoms/{roomNumber}.resolved = true` so the
      // thread moves out of the active inbox tab. Staff can reopen from
      // the admin Inbox by toggling resolved: false.
      const roomNumber = String(bookingData.roomNumber || "");
      if (roomNumber) {
        const intercomRef = adminDb.collection("intercoms").doc(roomNumber);
        transaction.set(
          intercomRef,
          { resolved: true, resolvedAt: now, resolvedBy: checkedOutBy, roomNumber, updatedAt: now },
          { merge: true }
        );
      }

      // Per MRB-05 (2026-08-02, per decision #159):
      // the reservation header's `paymentStatus`
      // mirror. The booking just transitioned to
      // `checked-out` (the only possible new status
      // for this handler — the pre-transaction check
      // guarantees the prior status was `checked-in`).
      // The mirror value comes from the N>1 aggregate
      // helper — for the N=1 case (today's entire
      // active surface) the aggregate is
      // `computeReservationAggregatePaymentStatus(["checked-out"])`
      // = `"completed"`. The
      // `bookingReservationId.length > 0` guard skips
      // the write for legacy null-`reservationId`
      // bookings (pre-MRB-01) — byte-equivalent to
      // pre-Phase 5 behavior for legacy records. The
      // same `now` is used for the booking update +
      // the room update + the intercom archive + the
      // header mirror.
      //
      // Per MRB-15-03 (2026-08-03): the same
      // transaction also recomputes
      // `checkedInRoomCount` (decrement) +
      // `checkedOutRoomCount` (increment) from every
      // child's status. Per FOL-03, the counts read
      // from the pre-computed
      // `postUpdateChildStatuses` (the pre-update
      // read + the just-checked-out booking's status
      // replaced with `"checked-out"`) so the `get()`
      // happens BEFORE the writes. The header's
      // `activeRoomCount` / `cancelledRoomCount` /
      // `roomCount` are NOT touched here — those are
      // owned by the create / add-room / cancel paths
      // only (per the JSDoc on `Reservation` in
      // `shared/types/index.ts`). The
      // `paymentStatus` aggregate reads every
      // Per BAR-02 (2026-08-08, per decision #203):
      // `checkedInRoomCount` / `checkedOutRoomCount`
      // and `paymentStatus` are no longer written to
      // the reservation header on check-out. Consumers
      // derive them at read time. The per-child status
      // transition (the `transaction.update` of the
      // target booking + the FOL-03 sibling
      // pre-checked-in flip) is unchanged — that is
      // the real state mutation.
      if (bookingReservationId.length > 0) {
        const reservationRef = adminDb.collection("reservations").doc(bookingReservationId);
        transaction.update(reservationRef, {
          updatedAt: now
        });
      }

      if (canAwardPoints && memberId && memberRef && memberDocInTransaction?.exists) {
        // Per Phase 2 (2026-10-12): atomic increment of the
        // member's stay-completion counter + refresh of the
        // `currentLevel` cache to the new tier (post-increment).
        // Both writes share the same `transaction.update` so a
        // transaction retry can't double-count or leave the
        // cache out of sync. The tier is re-derived using the
        // post-increment `completedStays` so the cached snapshot
        // reflects what the next booking will see.
        //
        // The increment runs on BOTH paths (immediate credit
        // AND pending-payment deferral) — the stay IS completed
        // either way, and the tier progress should be visible
        // to the member immediately even if the points lag
        // behind. The settle-payment branch (line 8109+) only
        // touches `rewardsPoints` + writes the `pointsHistory`
        // entry; it does NOT touch `completedStays` or
        // `currentLevel` so no double-increment.
        const priorCompletedStays = Number(memberDocInTransaction.data()?.completedStays || 0);
        const nextCompletedStays = priorCompletedStays + 1;
        const nextCurrentLevel = resolveCurrentLevel(rewardsConfig?.levels, nextCompletedStays);

        if (awardNow) {
          // Immediate-credit path: increment rewardsPoints +
          // write the pointsHistory entry.
          const currentPoints = Number(memberDocInTransaction.data()?.rewardsPoints || 0);
          transaction.update(memberRef, {
            rewardsPoints: currentPoints + pointsAwarded,
            completedStays: nextCompletedStays,
            currentLevel: nextCurrentLevel,
            updatedAt: now
          });

          const historyRef = adminDb.collection("members").doc(memberId).collection("pointsHistory").doc(`earn-${bookingId}`);
          transaction.set(historyRef, {
            type: "earn",
            points: pointsAwarded,
            bookingId,
            bookingRef: bookingData.bookingRef,
            description: `Stay Checkout Earnings (${bookingData.bookingRef})`,
            by: checkedOutBy,
            createdAt: now,
            at: now
          });
        } else {
          // Deferred-credit path (guest has an outstanding
          // balance): only bump the stay counter + refresh the
          // tier cache. The `pendingLoyaltyPoints` snapshot on
          // the booking + the settle-payment branch handle the
          // actual credit when the balance clears.
          transaction.update(memberRef, {
            completedStays: nextCompletedStays,
            currentLevel: nextCurrentLevel,
            updatedAt: now
          });
        }

        // Per Phase 5 of the Spark Rewards tier system
        // (2026-10-12, decision pending): free-night reward
        // voucher. When `rewardsConfig.freeNightEvery > 0` AND
        // `completedStays % freeNightEvery === 0`, write a
        // single-use 100%-off voucher (canonical reward voucher
        // shape: `kind: "reward"`, `valueType: "free-night"`)
        // valid for 90 days. The voucher write lives INSIDE the
        // existing transaction so a retry can't double-award —
        // the nextCompletedStays computation already happened,
        // so the trigger condition is stable across retries.
        // The voucher code is deterministic from the
        // memberNumber + nextCompletedStays so the member can
        // find it on the rewards portal (Phase 7).
        //
        // Decision (2026-10-12): the trigger fires for BOTH the
        // immediate-credit and the deferred-credit paths — the
        // stay IS completed either way. If the booking is
        // later cancelled post-settlement (the MRB-05 path),
        // the voucher stays valid (cancelled stays still count
        // toward free-night per Phase 3's clawback philosophy).
        // Per EC-02 (2026-08-21) pattern: the trigger is gated
        // on `nextCompletedStays > 0` to avoid the "0 % N === 0"
        // false-positive when freeNightEvery > 0 and the member
        // has 0 stays.
        const freeNightEvery = Number(rewardsConfig?.freeNightEvery || 0);
        if (
          freeNightEvery > 0 &&
          nextCompletedStays > 0 &&
          nextCompletedStays % freeNightEvery === 0
        ) {
          const memberNumber =
            memberDocInTransaction.data()?.memberNumber ||
            `M${memberId.slice(0, 8)}`;
          const freeNightCode = `FREENIGHT-${memberNumber}-${nextCompletedStays}`;
          const freeNightVoucherRef = adminDb.collection("vouchers").doc(freeNightCode);
          // 90-day expiry — long enough for a member to plan a
          // future stay, short enough that abandoned rewards
          // don't accumulate indefinitely. Matches the
          // spec copy "Free night every N stays" intent.
          const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
          transaction.set(freeNightVoucherRef, {
            code: freeNightCode,
            // Phase 5 discriminator — pre-Phase-5 promo vouchers
            // are missing these (treated as "promo" + valueType =
            // discountType on read).
            kind: "reward",
            valueType: "free-night",
            // Backward-compat with the existing percent/flat
            // discount math — `discountType: "percent"` +
            // `discountValue: 100` produces a 100% off discount.
            // `calculateVoucherDiscount` caps at subtotal so any
            // over-discount rounds to 0.
            discountType: "percent",
            discountValue: 100,
            usageCap: 1,
            usageCount: 0,
            expiresAt,
            // Empty array = applies to all room types (per
            // VOU-03 all-or-none rule).
            applicableRoomTypes: [],
            isActive: true,
            guestEmail: memberDocInTransaction.data()?.email || null,
            // Phase 5 back-link fields for member portal display
            // + admin "Reward vouchers" filter.
            memberId,
            memberNumber,
            rewardSource: "free-night-tier",
            createdBy: checkedOutBy || "system",
            createdAt: new Date(),
            updatedAt: new Date(),
          });
        }
      }
    });

    // Per Phase 12 — Notification Center (decision #120):
    // persist a `notifications` doc for the bell panel.
    try {
      const freshSnap = await adminDb.collection("bookings").doc(bookingId).get();
      const fresh = freshSnap.data() || {};
      await writeNotification({
        type: "departure",
        title: `Guest checked out — ${fresh.bookingRef || bookingId} (Room ${fresh.roomNumber || ""})`.trim(),
        entityType: "booking",
        entityId: bookingId,
        roomNumber: fresh.roomNumber || null,
        bookingRef: fresh.bookingRef || null
      });
    } catch (notifErr) {
      console.error("Failed to fetch booking for departure notification:", notifErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        status: "checked-out",
        pointsAwarded,
        memberId,
        checkedOutWithBalance,
        unpaidCheckoutReason: safeUnpaidReason,
        unpaidCheckoutApprovedBy
      }
    });
  } catch (error: any) {
    if (error?.message === "UNPAID_REASON_REQUIRED") {
      return res.status(400).json({
        success: false,
        error: "An unpaid checkout reason is required when the folio has a positive balance."
      });
    }
    if (error?.message?.startsWith("THRESHOLD_EXCEEDED:")) {
      const parts = error.message.split(":");
      const threshold = parts[1] || "5000";
      const balance = parts[2] || "0";
      return res.status(403).json({
        success: false,
        error: "Front Desk cannot complete this checkout.",
        thresholdExceeded: true,
        threshold: Number(threshold),
        balance: Number(balance),
        message: `The outstanding balance (₱${Number(balance).toFixed(2)}) exceeds the Front Desk approval limit (₱${Number(threshold).toFixed(2)}). An administrator must authorize this checkout.`
      });
    }
    console.error("Checkout booking handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }
}

export async function handleLookupBooking(req: any, res: any) {
  const parsed = lookupSchema.safeParse(req.body || {});
  if (!parsed.success) {
    // Per BF-21 (booking-flow audit 2026-06-26): return 400
    // (not 404) on malformed input so the caller can
    // distinguish "bad input" from "no match". The error
    // message is intentionally generic so the validator
    // does not become an oracle for the booking-ref shape.
    return res.status(400).json({
      success: false,
      error: "Please provide a valid booking reference, email, or lookup token."
    });
  }

  const { bookingRef: trimmedRef, guestEmail: normalizedEmail, token: lookupToken, reservationRef: trimmedReservationRef } = parsed.data;

  try {
    // Per feat/relax-booking-lookup: dispatch on whichever
    // key the guest supplied. Priority is most-specific-first
    // so an attacker can't bypass the token or email check by
    // adding an extra field:
    //   ref + token  → token path (H2, the strictest)
    //   ref + email  → email path (H2 / BF-21, with case-insensitive fallback)
    //   ref alone    → ref-only path (new)
    //   email alone  → most-recent-active-by-email (new)
    //   token alone  → token-only path (new; rare — magic link without a ref)
    if (trimmedRef && lookupToken) {
      // H2 magic-link path — query the indexed compound
      // (bookingRef, lookupToken) directly.
      const snapshot = await adminDb.collection("bookings")
        .where("bookingRef", "==", trimmedRef)
        .where("lookupToken", "==", String(lookupToken).toLowerCase())
        .limit(1)
        .get();

      if (snapshot.empty) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }
      const bookingData: any = { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
      return await enrichAndRespond(res, bookingData);
    }

    if (trimmedReservationRef) {
      // Per MRB-10 (2026-08-02, per decision #169) +
      // #209 (RFO-01, 2026-08-10): the direct
      // reservation-scope lookup. The MRB-09
      // reservation-scope emails carry a
      // `reservationRef` link so the guest can
      // deep-link straight to the reservation
      // without first landing on a per-child
      // booking.
      //
      // Three input shapes are accepted (priority
      // is most-specific-first, mirroring the
      // per-child dispatch above):
      //   R- + email   → email-second-factor gate
      //                   against `reservation.leadGuestEmail`
      //   R- + token   → token gate against the
      //                   first child's `lookupToken`
      //                   (the per-child magic link
      //                   path)
      //   R- alone     → no credential gate; the
      //                   defense is the same
      //                   Turnstile + 10/min/IP rate
      //                   limit + 3-failure 1-hour
      //                   backoff as the
      //                   `ref`-alone path
      //                   (`plan/docs/SECURITY.md
      //                   §Booking Lookup Security`).
      //                   The R- ref is the
      //                   reservation's public
      //                   identifier (subject line,
      //                   body header, receipt PDF
      //                   filename) — the form copy
      //                   on `/my-booking` reads
      //                   "Enter your booking
      //                   reference or the email you
      //                   used to book", so the
      //                   guest expects the R- to
      //                   work without a second
      //                   factor. The 99,999-key
      //                   per-day namespace
      //                   (5-digit sequence per
      //                   `RESERVATION_REF_REGEX`)
      //                   has the same enumeration
      //                   risk as the SI- ref-alone
      //                   path; the same defenses
      //                   apply.
      const reservationSnap = await adminDb.collection("reservations")
        .where("reservationRef", "==", trimmedReservationRef)
        .limit(1)
        .get();
      if (reservationSnap.empty) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }
      const reservation = { id: reservationSnap.docs[0].id, ...reservationSnap.docs[0].data() };
      // Resolve the credential when one was
      // supplied. The reservation's `leadGuestEmail`
      // is the canonical email for the
      // email-second-factor path; the magic-link
      // path is per-child (the first child's
      // `lookupToken` is what the email footer
      // carries).
      if (normalizedEmail) {
        const leadEmail = String(reservation.leadGuestEmail || "").trim().toLowerCase();
        if (leadEmail !== normalizedEmail) {
          return res.status(404).json({ success: false, error: "Booking not found." });
        }
      } else if (lookupToken) {
        // The reservation's first child carries the
        // email footer's lookup token. Find it by
        // sorting the children by `reservationPosition`.
        const childrenSnap = await adminDb.collection("bookings")
          .where("reservationId", "==", reservation.id)
          .get();
        const sorted = childrenSnap.docs
          .map((doc: any) => ({ id: doc.id, ...doc.data() }))
          .sort((a: any, b: any) => Number(a.reservationPosition || 0) - Number(b.reservationPosition || 0));
        const match = sorted.find((c: any) => String(c.lookupToken || "").toLowerCase() === String(lookupToken).toLowerCase());
        if (!match) {
          return res.status(404).json({ success: false, error: "Booking not found." });
        }
        // Fall through to enrichAndRespond with the
        // matched child so the existing single-booking
        // paths can detect the reservationId + return
        // the reservation view.
        return await enrichAndRespond(res, { id: match.id, ...match });
      }
      // R- alone (no credential) OR credential
      // matched. Find the first child by
      // `reservationPosition` and hand to
      // `enrichAndRespond` which detects the
      // `reservationId` and returns the
      // reservation view (N>1 → `kind:
      // "reservation"`; N=1 → `kind: "single"`,
      // byte-equivalent to the per-child view).
      const firstChildSnap = await adminDb.collection("bookings")
        .where("reservationId", "==", reservation.id)
        .orderBy("reservationPosition", "asc")
        .limit(1)
        .get();
      if (firstChildSnap.empty) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }
      const firstChild = { id: firstChildSnap.docs[0].id, ...firstChildSnap.docs[0].data() };
      return await enrichAndRespond(res, firstChild);
    }

    if (trimmedRef && normalizedEmail) {
      // Original BF-21 path — composite (bookingRef, guestEmail)
      // with a case-insensitive fallback in JS.
      const snapshot = await adminDb.collection("bookings")
        .where("bookingRef", "==", trimmedRef)
        .where("guestEmail", "==", normalizedEmail)
        .limit(1)
        .get();

      if (snapshot.empty) {
        const fallbackSnapshot = await adminDb.collection("bookings")
          .where("bookingRef", "==", trimmedRef)
          .limit(5)
          .get();

        const matched = fallbackSnapshot.docs.find((doc: any) => {
          const data = doc.data();
          return String(data.guestEmail || "").trim().toLowerCase() === normalizedEmail;
        });

        if (!matched) {
          return res.status(404).json({ success: false, error: "Booking not found." });
        }

        const bookingData: any = { id: matched.id, ...matched.data() };
        return await enrichAndRespond(res, bookingData);
      }

      const bookingData: any = { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
      return await enrichAndRespond(res, bookingData);
    }

    if (trimmedRef) {
      // Ref-alone path. The booking-ref format is
      // `{prefix}-YYYYMMDD-NNN` (3-digit sequence, ~1000
      // keys per day) — small enough that the existing
      // 10/min rate limit + Turnstile + 3-failure 1-hour
      // backoff are the load-bearing defenses, not the
      // second factor. Refs are globally unique (date +
      // daily sequence), so `limit(1)` is exact.
      const snapshot = await adminDb.collection("bookings")
        .where("bookingRef", "==", trimmedRef)
        .limit(1)
        .get();

      if (snapshot.empty) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }
      const bookingDoc = snapshot.docs[0];
      const bookingData: any = { id: bookingDoc.id, ...bookingDoc.data() };
      return await enrichAndRespond(res, bookingData);
    }

    if (normalizedEmail) {
      // Email-alone path. Per MBP / decision #123 (2026-07-24):
      // returns a privacy-preserving list when the email
      // matches more than one booking, capped at 10 displayed
      // + an 11th sentinel that flips `moreExist: true` (no
      // second query). The 1-match case keeps the existing
      // single-booking flow (the same `kind: "single"` shape
      // every other path returns, just from this entry point
      // too). Sort is by `checkIn` desc with `createdAt` desc
      // as the tiebreaker — recent stays first.
      //
      // Privacy contract (RA 10173) — tightened per decision
      // #126 (2026-07-25): the picker never returns
      // `guestName` at all, even when every match is for the
      // same person. The earlier "single-name mode attaches
      // guestName / multi-name mode omits it" still leaked
      // the full name to anyone with access to the email —
      // a spouse, ex-partner, shared family inbox. Now the
      // picker exposes a uniform row shape regardless of how
      // many distinct names are behind the email:
      //   { id, bookingRef, maskedEmail, checkIn, checkOut,
      //     numNights, roomType, status }
      //   • `maskedEmail` is `j***@gmail.com` — first char of
      //     the local part + *** + the full domain. The
      //     attacker already typed the email, so the leak
      //     surface is zero; for the legit user it confirms
      //     "yes, the search keyed on the email I typed".
      //   • `guestName` is dropped from the wire entirely.
      //     The legit user has bookingRef + dates + room +
      //     status to disambiguate, and the single-booking
      //     card (rendered after they pick) still shows the
      //     name behind the existing email-as-second-factor
      //     click.
      // - The list still never reveals folio / balance /
      //   payment method / discount / email existence beyond
      //   what the guest already entered.
      // - "Booking not found." is still the same reply for 0
      //   / 1 / many matches, so this is not an email-
      //   existence oracle.
      //
      // At 14 rooms an email has at most a handful of
      // bookings; the in-memory sort over an 11-row cap is
      // fine. For scale, add a `(guestEmail, createdAt desc)`
      // composite index in `firebase/firestore.indexes.json`
      // and replace the in-memory sort with
      // `orderBy("createdAt", "desc").limit(11)` (FLR-03
      // trigger). The contract is index-compatible.
      const PICKER_LIMIT = 11; // 10 displayed + 1 "more exist" sentinel
      const snapshot = await adminDb.collection("bookings")
        .where("guestEmail", "==", normalizedEmail)
        .limit(PICKER_LIMIT)
        .get();

      if (snapshot.empty) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }

      const sorted = snapshot.docs
        .map((doc: any) => ({ id: doc.id, data: doc.data() }))
        .sort((a: any, b: any) => {
          // Primary: checkIn desc. Secondary: createdAt desc.
          const aCheckIn = a.data?.checkIn?.toMillis?.() ?? 0;
          const bCheckIn = b.data?.checkIn?.toMillis?.() ?? 0;
          if (aCheckIn !== bCheckIn) return bCheckIn - aCheckIn;
          const aCreated = a.data?.createdAt?.toMillis?.() ?? 0;
          const bCreated = b.data?.createdAt?.toMillis?.() ?? 0;
          return bCreated - aCreated;
        });

      // 1 match: existing single-booking flow. Same enriched
      // shape as every other path, just sourced from the
      // email alone. Per decisions #128 + #131 (2026-07-25),
      // the single-booking response never reflects the guest
      // name back to the caller (the email-alone path has no
      // second factor, and #131 extends the same rule to the
      // strict paths). The `enrichAndRespond` helper now
      // drops `guestName` and adds `maskedEmail` for all
      // callers — no per-path option needed.
      if (sorted.length === 1) {
        const top = sorted[0];
        const bookingData: any = { id: top.id, ...top.data };
        return await enrichAndRespond(res, bookingData);
      }

      // 2+ matches: list response. The 11th row (when present)
      // is the sentinel — never included in entries; its
      // presence flips `moreExist: true` so the client can
      // surface the "contact us for older stays" footer.
      const moreExist = sorted.length > 10;
      const entriesSource = moreExist ? sorted.slice(0, 10) : sorted;

      // Per decision #126 (2026-07-25): row shape is uniform
      // regardless of whether the bookings behind the email
      // are by the same person, different people, or mixed.
      // `guestName` is never attached (it would still be a
      // name-leak for an attacker with email access); only
      // `maskedEmail` is included so the legit user can
      // confirm the search keyed on the email they typed.
      const entries = entriesSource.map(({ id, data }: any) => ({
        id,
        bookingRef: data.bookingRef,
        maskedEmail: maskEmail(String(data.guestEmail || "")),
        checkIn: data.checkIn,
        checkOut: data.checkOut,
        numNights: data.numNights,
        roomType: data.roomType,
        status: data.status
      }));

      return res.status(200).json({
        success: true,
        data: {
          kind: "list",
          bookings: entries,
          moreExist
        }
      });
    }

    if (lookupToken) {
      // Token-alone path (rare — the magic link normally
      // carries the ref in the URL). The token is 32-char
      // hex, globally unique, so `limit(1)` is exact.
      const snapshot = await adminDb.collection("bookings")
        .where("lookupToken", "==", String(lookupToken).toLowerCase())
        .limit(1)
        .get();

      if (snapshot.empty) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }
      const bookingDoc = snapshot.docs[0];
      const bookingData: any = { id: bookingDoc.id, ...bookingDoc.data() };
      return await enrichAndRespond(res, bookingData);
    }

    // Schema's refine guarantees we never reach here.
    return res.status(400).json({
      success: false,
      error: "Please provide a valid booking reference, email, or lookup token."
    });
  } catch (error: any) {
    console.error("Booking lookup failed:", error?.message || error);
    return res.status(500).json({ success: false, error: "Unable to look up booking. Please try again." });
  }
}

async function enrichAndRespond(res: any, bookingData: any) {
  let roomData: any = null;
  if (bookingData.roomId) {
    try {
      const roomDoc = await adminDb.collection("rooms").doc(String(bookingData.roomId)).get();
      if (roomDoc.exists) {
        roomData = roomDoc.data();
      }
    } catch (roomErr) {
      console.error("Failed to enrich booking with room data:", roomErr);
    }
  }

  // Per MRB-10 (2026-08-02, per decision #169): the
  // reservation-scope lookup. When the looked-up
  // booking has a `reservationId` AND the reservation
  // has N>1 children (i.e. `reservationRoomCount > 1`),
  // the page renders a single card with every room
  // nested inside. N=1 falls through to the legacy
  // `kind: "single"` path (the reservation view is
  // byte-equivalent to the per-child view for N=1).
  // Legacy pre-MRB-01 bookings (no `reservationId`)
  // also fall through to `kind: "single"`.
  const reservationId = String(bookingData.reservationId || "").trim();
  if (reservationId) {
    const reservationRef = adminDb.collection("reservations").doc(reservationId);
    const reservationSnap = await reservationRef.get();
    if (reservationSnap.exists) {
      const reservation = { id: reservationId, ...reservationSnap.data() };
      const childrenSnap = await adminDb.collection("bookings")
        .where("reservationId", "==", reservationId)
        .get();
      const children = childrenSnap.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
      if (children.length > 1) {
        return res.status(200).json({
          success: true,
          data: buildReservationLookupView(reservation, children, roomData, bookingData)
        });
      }
    }
  }

  // Per decisions #128 (2026-07-25) + #131 (2026-07-25):
  // the public /my-booking page NEVER reflects the guest
  // name back to the caller — neither via the email-alone
  // path nor via the strict paths (ref+email, ref+token,
  // ref alone, token alone). The picker (decision #126)
  // already dropped it on the list shape; the single-booking
  // card drops it on every path now. The booking doc still
  // stores `guestName` (every staff-gated reader — drawer,
  // table, PDF, email — still needs it); the public lookup
  // just stops reflecting it back.
  //
  // We also add `maskedEmail` to the response so the card
  // can show the user a low-fidelity echo of the search key
  // without re-exposing the full address. Same format as
  // the picker: first char of local + `***` + full domain.
  return res.status(200).json({
    success: true,
    data: {
      // Per MBP / decision #123: every single-booking
      // response carries `kind: "single"` so the page can
      // branch deterministically. Backward-compatible —
      // older clients that don't read `kind` still get the
      // same fields they always did.
      kind: "single",
      id: bookingData.id,
      bookingRef: bookingData.bookingRef,
      // `guestEmail` is dropped from the wire entirely.
      // The card uses `maskedEmail` for the echo; the
      // cancellation + resend flows use the value the user
      // typed into the form (kept in local state).
      maskedEmail: maskEmail(String(bookingData.guestEmail || "")),
      guestPhone: (() => {
        const raw = String(bookingData.guestPhone || "").trim();
        return raw.length > 4 ? `${"*".repeat(Math.max(4, raw.length - 4))}${raw.slice(-4)}` : raw ? "****" : "";
      })(),
      roomId: bookingData.roomId,
      roomNumber: bookingData.roomNumber,
      roomName: roomData?.name || bookingData.roomType || "",
      roomType: bookingData.roomType,
      checkIn: bookingData.checkIn,
      checkOut: bookingData.checkOut,
      numNights: bookingData.numNights,
      numGuests: bookingData.numGuests,
      ratePerNight: bookingData.ratePerNight,
      totalPrice: bookingData.totalPrice,
      rateBreakdown: bookingData.rateBreakdown || null,
      paymentMethod: bookingData.paymentMethod,
      status: bookingData.status,
      specialRequests: bookingData.specialRequests || ""
    }
  });
}

// Per MRB-10 (2026-08-02, per decision #169): the
// reservation-scope lookup view. Mirrors the
// MRB-09 email view's privacy posture (no `guestName`,
// `maskedEmail` instead of `guestEmail`) + the
// per-room projection shape (position + ref + type +
// occupancy + per-stay total). The view is what the
// `/my-booking` page renders when a looked-up booking
// has a `reservationId` AND the reservation has N>1
// children. Cancel + resend act on the reservation
// (the server resolves the first child for the
// credential, then `scope: "reservation"` for the
// cancel — per MRB-13).
function buildReservationLookupView(reservation: any, children: any[], anchorRoomData: any | null, anchorBooking: any) {
  // Sort the children by `reservationPosition`
  // (1..N) so the page renders them in the same
  // order they were created. Children without a
  // `reservationPosition` (legacy) fall to the end
  // and keep their natural order.
  const sortedChildren = [...children].sort((a: any, b: any) => {
    const ap = Number(a.reservationPosition || 0);
    const bp = Number(b.reservationPosition || 0);
    return ap - bp;
  });
  // For each child, fetch the room data so the page
  // can show the friendly room name. The reads run
  // in parallel — the per-room fetches are independent.
  // (The `anchorRoomData` is the first room's data,
  // already fetched by `enrichAndRespond` — reuse
  // it for the first child to skip one round trip.)
  const rooms = sortedChildren.map((child: any, index: number) => {
    // The room data isn't fetched here — the page
    // falls back to `roomType` when `roomName` is
    // missing (matches the legacy `roomName` /
    // `roomType` fallback in the single-booking
    // card). The anchor child reuses the already-
    // fetched room data; other children surface
    // only their type until the page deep-links
    // into a specific child (MRB-15 follow-up).
    const childRoomData = index === 0 ? anchorRoomData : null;
    return {
      id: child.id,
      position: child.reservationPosition || index + 1,
      bookingRef: child.bookingRef,
      maskedEmail: maskEmail(String(child.guestEmail || "")),
      roomId: child.roomId,
      roomName: childRoomData?.name || child.roomType || "",
      roomNumber: child.roomNumber || "",
      roomType: child.roomType,
      checkIn: child.checkIn,
      checkOut: child.checkOut,
      numNights: Number(child.numNights || 0),
      numGuests: Number(child.numGuests || 0),
      numAdults: Number(child.numAdults || 0),
      numChildren: Number(child.numChildren || 0),
      extraBedCount: Number(child.extraBedCount || 0),
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the legacy `hasBreakfast: boolean` flat-rate flag is
      // removed; the lookup view carries the BR-01
      // `breakfastTotal` stamp + the per-slot
      // `breakfastSelections` map so the page can render
      // the new model end-to-end without the legacy gate.
      breakfastTotal: Number(child.breakfastTotal || 0),
      breakfastSelections: child.breakfastSelections && typeof child.breakfastSelections === "object"
        ? child.breakfastSelections
        : null,
      ratePerNight: Number(child.ratePerNight || 0),
      totalPrice: Number(child.totalPrice || 0),
      status: child.status,
      // Per-child rate breakdown (snapshotted at
      // create time per MRB-04) for the receipt
      // PDF and the receipt card. The page renders
      // the per-stay lines when the guest expands
      // a row.
      rateBreakdown: child.rateBreakdown || null
    };
  });
  return {
    kind: "reservation",
    // The reservation header fields the page reads
    // to render the card (reservation ref + dates +
    // aggregate total + payment status). The legacy
    // `id` field is the reservation doc id (NOT a
    // booking id) so the cancel + resend paths can
    // pass it to the server without confusing it
    // with a single-booking id.
    id: reservation.id,
    reservationRef: reservation.reservationRef,
    maskedEmail: maskEmail(String(anchorBooking.guestEmail || "")),
    guestPhone: (() => {
      const raw = String(anchorBooking.guestPhone || "").trim();
      return raw.length > 4 ? `${"*".repeat(Math.max(4, raw.length - 4))}${raw.slice(-4)}` : raw ? "****" : "";
    })(),
    checkIn: reservation.checkIn,
    checkOut: reservation.checkOut,
    numNights: Number(reservation.numNights || 0),
    // Per MRB-04 (2026-08-02, per decision #159): the
    // reservation header is the source of truth for
    // the aggregate total. The per-room values are
    // the source of truth for the per-stay lines.
    // The page renders the aggregate + the per-stay
    // values for the receipt card.
    totalPrice: Number(reservation.totalPrice || 0),
    paymentMethod: reservation.paymentMethod,
    // Per MRB-04: the reservation header's
    // `paymentStatus` is the aggregate mirror. The
    // page renders the per-child status badges for
    // each room and the aggregate status for the
    // header.
    status: reservation.paymentStatus || "pending",
    // Per BAR-02 (2026-08-08, per decision #203): the
    // three counter fields are no longer read from the
    // reservation header. They are always derived from
    // the `rooms` array (already in memory at this
    // point). Pre-BAR-02 the header mirror was
    // maintained transactionally; the new code is
    // byte-equivalent for both pre- and post-BAR-02
    // reservations because the derivation is the same
    // calculation the pre-BAR-02 write performed.
    roomCount: rooms.length,
    activeRoomCount: Math.max(
      rooms.length - rooms.filter((r) => r.status === "cancelled").length,
      0
    ),
    cancelledRoomCount: rooms.filter((r) => r.status === "cancelled").length,
    rooms,
    // The "active room" data is what the cancel +
    // resend flows use as the server credential. The
    // server resolves the reservation from the
    // booking, so any child's `bookingId` + `ref` is
    // valid; we use the first child for consistency
    // with the legacy single-booking card.
    primaryBookingId: anchorBooking.id,
    primaryBookingRef: anchorBooking.bookingRef
  };
}

const resolveEarlyCheckinSchema = z.object({
  bookingId: z.string().trim().min(1).max(80),
  status: z.enum(["approved", "declined"]),
  grantIfMissing: z.boolean().optional().default(false),
  staffNote: z.string().trim().max(500).optional().default(""),
  // An empty string means "no override" (the admin form sends "" when the
  // guest's requested time could not seed the dropdown) — treat it as absent
  // so the approve path falls back to requestedTime instead of failing.
  confirmedTime: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().regex(/^(0[1-9]|1[0-2]):[0-5][0-9]\s(AM|PM)$/).optional()
  )
}).strict();

export async function handleResolveEarlyCheckin(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const parsed = resolveEarlyCheckinSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: "Invalid resolution request details." });
  }

  const { bookingId, status, grantIfMissing, staffNote, confirmedTime } = parsed.data;

  if (grantIfMissing && req.staff?.role !== "admin") {
    return res.status(403).json({ success: false, error: "Only administrators can grant early check-in." });
  }
  if (grantIfMissing && status !== "approved") {
    return res.status(400).json({ success: false, error: "A new early check-in grant must use approved status." });
  }
  if (grantIfMissing && !confirmedTime) {
    return res.status(400).json({ success: false, error: "Choose an early check-in time before granting it." });
  }

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);
  // Captured BEFORE the transaction so the row and the booking's
  // `updatedAt` agree to the millisecond.
  const now = new Date();

  try {
    const bookingRef = adminDb.collection("bookings").doc(bookingId);
    const resolvedBy = req.staff?.name || req.staff?.email || "Staff Member";
    let bookingData: any = null;
    let didWrite = false;
    let idempotentReplay = false;

    await adminDb.runTransaction(async (transaction) => {
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) {
        throw new Error("BOOKING_NOT_FOUND");
      }
      const data = bookingDoc.data()!;

      if (grantIfMissing) {
        const existing = data.earlyCheckIn;
        if (existing) {
          const sameGrant = existing.source === "staff-granted"
            && existing.status === "approved"
            && existing.confirmedTime === confirmedTime
            && String(existing.staffNote || "") === staffNote;
          if (sameGrant) {
            idempotentReplay = true;
            bookingData = { id: bookingDoc.id, ...data };
            return;
          }
          throw new Error("EARLY_CHECKIN_EXISTS");
        }
        if (!["payment-confirmed", "confirmed"].includes(data.status)) {
          throw new Error("GRANT_STATUS_INVALID");
        }
        const checkInDate = toDateOrNull(data.checkIn);
        if (!checkInDate) {
          throw new Error("INVALID_CHECKIN_DATE");
        }
        const checkInKey = typeof data.checkIn === "string"
          ? data.checkIn.slice(0, 10)
          : checkInDate.toISOString().slice(0, 10);
        if (checkInKey < getManilaDateInfo().todayStr) {
          throw new Error("CHECKIN_DATE_PASSED");
        }

        const nowIso = new Date().toISOString();
        const grantedEarlyCheckIn = {
          source: "staff-granted",
          status: "approved",
          requestedTime: confirmedTime,
          notes: "",
          requestedAt: nowIso,
          resolvedAt: nowIso,
          resolvedBy,
          staffNote: staffNote || "",
          confirmedTime
        };
        bookingData = { id: bookingDoc.id, ...data, earlyCheckIn: grantedEarlyCheckIn };

        // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
        // forensic audit row for the granted early check-in. The
        // `staffNote` is the desk's free text — it rides the row's
        // `reason` channel and the field is recorded BY NAME only.
        const grantAuditEntry = buildServerAuditEntry({
          actor: auditActor,
          action: "bookings.update",
          targetId: bookingId,
          targetLabel: `${data.bookingRef || bookingId}`,
          before: { earlyCheckInStatus: "", earlyCheckInConfirmedTime: "" },
          after: {
            earlyCheckInStatus: "approved",
            earlyCheckInConfirmedTime: String(confirmedTime || "")
          },
          changedFields: [
            "earlyCheckIn",
            "earlyCheckIn.status",
            "earlyCheckIn.confirmedTime",
            "earlyCheckIn.staffNote",
            "earlyCheckIn.resolvedAt",
            "earlyCheckIn.resolvedBy",
            "updatedAt"
          ],
          reason: typeof staffNote === "string" ? staffNote.slice(0, 500) : null,
          timestamp: now
        });
        if (grantAuditEntry) stageServerAuditRow(transaction, grantAuditEntry);

        transaction.update(bookingRef, {
          earlyCheckIn: grantedEarlyCheckIn,
          updatedAt: now
        });
        didWrite = true;
        return;
      }

      if (!data.earlyCheckIn) {
        throw new Error("NO_REQUEST_FOUND");
      }
      if (data.earlyCheckIn.source === "staff-granted" && req.staff?.role !== "admin") {
        throw new Error("STAFF_GRANT_ADMIN_ONLY");
      }
      
      const updatedEarlyCheckIn = {
        ...data.earlyCheckIn,
        status,
        resolvedAt: new Date().toISOString(),
        resolvedBy,
        staffNote: staffNote || "",
        confirmedTime: status === "approved" ? (confirmedTime || data.earlyCheckIn.requestedTime) : null
      };

      bookingData = { id: bookingDoc.id, ...data, earlyCheckIn: updatedEarlyCheckIn };

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the resolved early check-in. The
      // `staffNote` is the desk's free text — it rides the row's
      // `reason` channel and the field is recorded BY NAME only.
      const resolveAuditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.update",
        targetId: bookingId,
        targetLabel: `${data.bookingRef || bookingId}`,
        before: {
          earlyCheckInStatus: String(data.earlyCheckIn.status || ""),
          earlyCheckInConfirmedTime: String(data.earlyCheckIn.confirmedTime || "")
        },
        after: {
          earlyCheckInStatus: status,
          earlyCheckInConfirmedTime: String(
            status === "approved" ? (confirmedTime || data.earlyCheckIn.requestedTime) || "" : ""
          )
        },
        changedFields: [
          "earlyCheckIn",
          "earlyCheckIn.status",
          "earlyCheckIn.confirmedTime",
          "earlyCheckIn.staffNote",
          "earlyCheckIn.resolvedAt",
          "earlyCheckIn.resolvedBy",
          "updatedAt"
        ],
        reason: typeof staffNote === "string" ? staffNote.slice(0, 500) : null,
        timestamp: now
      });
      if (resolveAuditEntry) stageServerAuditRow(transaction, resolveAuditEntry);

      transaction.update(bookingRef, {
        earlyCheckIn: updatedEarlyCheckIn,
        updatedAt: now
      });
      didWrite = true;
    });

    // Send resolve email trigger to the guest
    if (didWrite) {
      try {
        await sendEarlyCheckinResolveTrigger(bookingData, status, staffNote);
      } catch (emailErr) {
        console.error("Failed to send early check-in resolve email:", emailErr);
      }
    }

    return res.status(200).json({ success: true, data: { earlyCheckIn: bookingData?.earlyCheckIn, idempotentReplay } });
  } catch (error: any) {
    if (error?.message === "BOOKING_NOT_FOUND") {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }
    if (error?.message === "NO_REQUEST_FOUND") {
      return res.status(400).json({ success: false, error: "No early check-in request exists for this booking." });
    }
    if (error?.message === "EARLY_CHECKIN_EXISTS") {
      return res.status(409).json({ success: false, error: "This booking already has an early check-in request or grant." });
    }
    if (error?.message === "GRANT_STATUS_INVALID") {
      return res.status(400).json({ success: false, error: "Early check-in can only be granted after payment is confirmed and before check-in." });
    }
    if (error?.message === "INVALID_CHECKIN_DATE") {
      return res.status(400).json({ success: false, error: "This booking has an invalid check-in date." });
    }
    if (error?.message === "CHECKIN_DATE_PASSED") {
      return res.status(400).json({ success: false, error: "Early check-in cannot be granted after the check-in date has passed." });
    }
    if (error?.message === "STAFF_GRANT_ADMIN_ONLY") {
      return res.status(403).json({ success: false, error: "Only administrators can change an admin-granted early check-in." });
    }
    console.error("Resolve early check-in handler error:", error);
    return res.status(500).json({ success: false, error: error.message || "An unexpected error occurred." });
  }
}

export async function handleRescheduleBooking(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  // Per MRB-02.x (2026-08-02, per decision #164): strict-Zod
  // validates the reschedule body. The schema accepts an
  // optional `reservationId` (the staff modal doesn't
  // preallocate, but a future migration tool that wants
  // to bulk-reschedule and retry the same call rides the
  // same contract). The schema is `strict()` so a client
  // can't add unexpected fields (same posture as the
  // create + walkin schemas).
  const parsedReschedule = RescheduleBookingSchema.safeParse(req.body || {});
  if (!parsedReschedule.success) {
    return res.status(400).json({
      success: false,
      error: "Booking, room, check-in, and check-out are required."
    });
  }
  const { bookingId, roomId, checkIn, checkOut, reason, reservationId: requestedReservationId, mode } = parsedReschedule.data;

  const checkInDate = new Date(`${checkIn}T00:00:00Z`);
  const checkOutDate = new Date(`${checkOut}T00:00:00Z`);
  // Per OCT-L7 (2026-10-20, decision #299): strict ISO validation.
  // `RescheduleBookingSchema` validates the SHAPE only, and
  // `new Date("2026-02-31T00:00:00Z")` ROLLS OVER to Mar 3 rather
  // than producing an Invalid Date — so the `isNaN(getTime())` guard
  // never fired and the booking was RESCHEDULED onto a day the front
  // desk never entered. `isValidIsoDate` (the shared helper) rejects
  // it.
  if (!isValidIsoDate(checkIn) || !isValidIsoDate(checkOut)) {
    return res.status(400).json({ success: false, error: "Invalid check-in or check-out date." });
  }
  if (Number.isNaN(checkInDate.getTime()) || Number.isNaN(checkOutDate.getTime()) || checkOutDate <= checkInDate) {
    return res.status(400).json({ success: false, error: "Invalid check-in or check-out date." });
  }
  const numNights = Math.max(Math.round((checkOutDate.getTime() - checkInDate.getTime()) / 86400000), 0);
  if (numNights < 1) {
    return res.status(400).json({ success: false, error: "Stay must be at least 1 night." });
  }

  // MSL-01 (2026-10-15): maximum stay length on the RESCHEDULE path.
  // This guard was genuinely MISSING before MSL-01 — `handleCreateBooking`
  // and `handleCreateWalkin` both capped `numNights`, but reschedule
  // only ever checked the lower bound (`< 1`). A front-desk user could
  // therefore stretch a legal 2-night booking to 200 nights and
  // completely bypass the cap the guest-facing flow enforced. Resolved
  // from the same `settings/hotelConfig.maxStayNights` as the other two
  // paths, so all three agree.
  const maxStayNights = await loadMaxStayNights();
  if (numNights > maxStayNights) {
    buildMaxStayNightsError(res, maxStayNights);
    return;
  }

  const { todayStr: todayKey, manilaDate: currentManilaDate } = getManilaDateInfo();
  const currentManilaMinutes = currentManilaDate.getHours() * 60 + currentManilaDate.getMinutes();

  // Per ATR-02: the audit row's actor (verified token + display name).
  // Resolved before the transaction — the name lookup is a READ, and a
  // Firestore transaction rejects a read after a write (FOL-03).
  const auditActor = await resolveServerAuditActor(req.staff);

  try {
    let updatedBooking: any = null;
    let fullBookingForEmail: any = null;
    // Per CNE-01 (2026-11-19): whether the move changed anything
    // the guest can SEE or PAY. A physical-room shuffle (same
    // dates, same room type, same price) leaves this `false` and
    // the guest is not emailed. Computed inside the transaction
    // (it needs the pre-move booking + the target room) and
    // applied to the send below.
    let guestVisibleChange = false;
    // Per MRB-02.x (2026-08-02, per decision #164): the
    // canonical reservation id + header snapshot for this
    // reschedule. Hoisted to the outer `try` scope because
    // the response payload (after the transaction commits)
    // echoes both `reservationId` and `reservationRef` —
    // keeping the declarations inside the transaction
    // callback would leave them out of scope at the
    // success branch and surface as `bookingReservationId
    // is not defined` 400s on every reschedule.
    let bookingReservationId: string | null = null;
    let existingReservationData: any = null;
    // Per PEX-03 (2026-08-01, per decision #147): same retirement
    // list pattern as handleCreateBooking / handleCreateWalkin.
    // The reschedule transaction may displace an expired `pending`
    // hold on the target room (or the same room, for a dates-only
    // move); the retirement is atomic with the move.
    const expiredHoldRetirements: Array<{ ref: FirebaseFirestore.DocumentReference; previousData: any; bookingRef: string; guestEmail: string; holdExpiresAt: Date | null }> = [];

    await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(String(bookingId));
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) throw new Error("Booking not found.");
      const booking = bookingDoc.data() || {};

      // Per EXT-01 (2026-01-27): when `mode: "extend"` is set,
      // the room and check-in are locked to the booking's current
      // values — only check-out can be extended. The server enforces
      // this invariant so a client cannot bypass it. The new
      // check-out must also be strictly after the current check-out.
      if (mode === "extend") {
        const currentRoomId = String(booking.roomId || "");
        const currentCheckIn = toDateOrNull(booking.checkIn);
        if (String(roomId) !== currentRoomId) {
          throw new Error("Extend stay cannot change the assigned room.");
        }
        if (!currentCheckIn || checkInDate.getTime() !== currentCheckIn.getTime()) {
          throw new Error("Extend stay cannot change the check-in date.");
        }
        const currentCheckOut = toDateOrNull(booking.checkOut);
        if (!currentCheckOut || checkOutDate.getTime() <= currentCheckOut.getTime()) {
          throw new Error("Extended check-out must be after the current check-out date.");
        }
      }

      // Per MRB-02.x (2026-08-02, per decision #164): the
      // canonical reservation id for this reschedule. The
      // reschedule re-uses the existing booking's
      // `reservationId` (the reschedule is a modification of
      // the same reservation group, not a new reservation).
      // A `body.reservationId` is accepted but only honored
      // when the booking's stored `reservationId` is null
      // (a defensive migration path for a future bulk
      // reschedule tool that wants to attach a fresh id);
      // when the booking already has a `reservationId`, the
      // body's value is ignored (the booking's id is the
      // canonical anchor). Legacy null-`reservationId`
      // bookings (pre-MRB-02) keep today's self-contained
      // behavior: the reschedule updates the booking but
      // does NOT touch a reservation header (the booking's
      // own rate breakdown + status matrix remain the
      // single source of truth for those legacy records).
      bookingReservationId = (() => {
        const stored = String((booking as any).reservationId || "").trim();
        if (stored.length > 0) return stored;
        if (requestedReservationId && RESERVATION_ID_REGEX.test(requestedReservationId)) {
          return requestedReservationId;
        }
        return null;
      })();
      // The reservation doc ref is built only when the
      // booking has a `reservationId` — legacy bookings
      // stay on the self-contained path.
      const reservationDocRef = bookingReservationId
        ? adminDb.collection("reservations").doc(bookingReservationId)
        : null;
      // Read the reservation header early so the
      // half-stamped guard fires BEFORE the pricing math
      // (a missing header means the booking is in an
      // inconsistent state; we don't want to recompute
      // the rate breakdown just to throw 500 on the
      // commit). When the booking has a `reservationId`
      // but the header is missing, the state is
      // unrecoverable by this request — staff must
      // investigate, then either restore the header or
      // migrate the booking to a fresh one.
      //
      // `existingReservationData` is declared in the
      // outer `try` scope (above the transaction) so
      // the post-commit response payload can echo the
      // header's `reservationRef`.
      // Per FOL-03 (2026-08-10, audit follow-up): the
      // children `get()` for the `actualDateRange`
      // recompute must happen BEFORE the booking +
      // reservation header `transaction.update()` calls.
      // The pre-FOL-03 handler did the read AFTER the
      // writes (the comment claimed it needed the
      // post-update state for the just-rescheduled
      // child) — Firestore's `runTransaction` rejects
      // any read after a write, so the whole reschedule
      // surfaced as a 500. The fix pre-reads the
      // children here, and for the just-rescheduled
      // child substitutes the in-memory NEW dates
      // (checkInDate / checkOutDate) into the array.
      // The post-update state of the just-rescheduled
      // child is constructed in JavaScript, not
      // observed via a re-read. Same pattern as
      // `handleCheckinBooking` + `handleCheckoutBooking`
      // (FOL-03 original, 2026-08-07).
      let rescheduleChildrenDates: Array<{ checkIn: Date; checkOut: Date }> | null = null;
      let rescheduleSiblingDocs: Array<{ id: string; data: Record<string, any> }> = [];
      if (reservationDocRef) {
        const existingReservationSnap = await transaction.get(reservationDocRef);
        if (existingReservationSnap.exists) {
          existingReservationData = existingReservationSnap.data() || {};
        } else {
          throw new Error("RESERVATION_HEADER_WITHOUT_CHILD");
        }
        // Pre-read every sibling of the just-rescheduled
        // booking. The just-rescheduled child is the
        // current `booking` (it carries the OLD dates at
        // this point — the write hasn't happened yet);
        // we replace its contribution with the NEW dates
        // in the array below.
        const rescheduleChildrenQuery = adminDb
          .collection("bookings")
          .where("reservationId", "==", bookingReservationId as string);
        const rescheduleChildrenSnap = await transaction.get(rescheduleChildrenQuery);
        rescheduleSiblingDocs = rescheduleChildrenSnap.docs.map((docSnap) => ({
          id: docSnap.id,
          data: (docSnap.data() || {}) as Record<string, any>
        }));
        rescheduleChildrenDates = rescheduleChildrenSnap.docs.map((docSnap) => {
          if (docSnap.id === String(bookingId)) {
            // The just-rescheduled child — use the
            // NEW dates from the in-memory function
            // scope. The Firestore doc still carries
            // the old dates; the post-update state
            // is constructed in JavaScript per the
            // FOL-03 "pre-read + post-update construct"
            // pattern.
            return {
              checkIn: checkInDate,
              checkOut: checkOutDate
            };
          }
          const childData = docSnap.data() as any;
          return {
            checkIn: toDateOrNull(childData.checkIn) || checkInDate,
            checkOut: toDateOrNull(childData.checkOut) || checkOutDate
          };
        });
      }
      if (!RESCHEDULABLE_STATUSES.includes(String(booking.status))) {
        throw new Error(`Booking cannot be moved while status is ${booking.status}.`);
      }

      const roomRef = adminDb.collection("rooms").doc(String(roomId));
      const roomDoc = await transaction.get(roomRef);
      if (!roomDoc.exists) throw new Error("Room not found.");
      const room = roomDoc.data() || {};
      if (room.isActive === false) throw new Error("Target room is inactive.");
      if (room.status === "blocked") {
        const blockedFrom = toDateOrNull(room.blockedFrom);
        const blockedTo = toDateOrNull(room.blockedTo);
        const windowActive = blockedFrom && blockedTo
          ? rangesOverlap(blockedFrom, blockedTo, checkInDate, checkOutDate)
          : true;
        if (windowActive) throw new Error("Target room is blocked for those dates.");
      }

      // Load Hotel Config before occupancy checks because runtime
      // checkout time controls when today's departures become overdue.
      const hotelConfigDoc = await transaction.get(adminDb.collection("settings").doc("hotelConfig"));
      const hotelConfig = hotelConfigDoc.data() || {};
      const roomTypesArr: any[] = Array.isArray(hotelConfig.roomTypes) ? hotelConfig.roomTypes : [];

      const overlapQuery = adminDb.collection("bookings")
        .where("roomId", "==", String(roomId))
        .where("status", "in", ROOM_OCCUPYING_STATUSES);
      const overlapSnapshot = await transaction.get(overlapQuery);
      const now = new Date();
      let sawConflict = false;
      let sawLingering = false;
      for (const doc of overlapSnapshot.docs) {
        if (doc.id === String(bookingId)) continue;
        const docData = doc.data();
        if (isExpiredPendingHold(docData, now)) {
          const existingCheckIn = toDateOrNull(docData.checkIn);
          const existingCheckOut = toDateOrNull(docData.checkOut);
          const dateOverlaps = existingCheckIn && existingCheckOut
            ? rangesOverlap(existingCheckIn, existingCheckOut, checkInDate, checkOutDate)
            : false;
          if (dateOverlaps) {
            expiredHoldRetirements.push({
              ref: doc.ref,
              previousData: docData,
              bookingRef: String(docData.bookingRef || doc.id),
              guestEmail: String(docData.guestEmail || ""),
              holdExpiresAt: toDateOrNull(docData.holdExpiresAt)
            });
          }
          continue;
        }
        const reason = getOccupancyConflictReason({
          bookingData: docData,
          requestedCheckIn: checkInDate,
          requestedCheckOut: checkOutDate,
          requestedCheckInKey: checkIn,
          todayKey,
          currentMinutes: currentManilaMinutes,
          checkOutTime: hotelConfig.checkOutTime,
          now
        });
        if (reason === "overlap" || reason === "lingering-checked-in") {
          if (reason === "lingering-checked-in") sawLingering = true;
          sawConflict = true;
          break;
        }
      }
      if (sawConflict) {
        throw new Error(sawLingering
          ? "Target room is not ready because the previous guest has not checked out yet."
          : "Target room already has a booking in that date range.");
      }

      const hasBlockConflict = await hasActiveRoomBlockConflict(transaction, String(roomId), checkInDate, checkOutDate);
      if (hasBlockConflict) throw new Error("Target room is blocked for that date range.");

      // Load Breakfast Config (source of truth for the live rate). Read
      // here alongside the other transaction reads, before any writes.
      const breakfastConfigDoc = await transaction.get(adminDb.collection("settings").doc("breakfastConfig"));
      const breakfastConfig = breakfastConfigDoc.data() || {};
      const rawTypeEntry = roomTypesArr.find((entry) => entry && entry.value === room.type);
      if (!rawTypeEntry) throw new Error("Room type configuration not found.");
      const typeEntry = applyRoomTypeDefaults(rawTypeEntry);

      // Per CHD-04 + EXB-03 (2026-08-01, per decision #144
      // + #145): the reschedule transaction validates the
      // existing booking's adult/child occupancy against
      // the NEW room type's caps, using the existing
      // snapshotted `extraBedCount` (the reschedule body
      // does not let staff change the extra bed count;
      // the count is part of the booking, not the
      // reschedule). The booking doc already has
      // `numAdults` + `numChildren` (validated at create /
      // walkin time per CHD-04) — for legacy pre-CHD
      // bookings the fields are absent, so we derive
      // `numAdults = numGuests, numChildren = 0` (the
      // historical "all guests are adults" shape).
      //
      // This subsumes the previous PF-03 combined-cap
      // check (`numGuests > maxCapacity`), which could
      // not express the overflow case: a booking with
      // extra beds fits a larger occupancy than the
      // type's `maxCapacity`. The EXB-03 helper is the
      // single authority — when `extraBedCount === 0` it
      // reduces to the two hard caps (PF-03's shape +
      // CHD-04's `numChildren > maxChildren`); when
      // `> 0` it allows overflow up to the extra bed
      // count. See `requiredExtraBedsFor` in
      // `shared/utils/roomTypes.ts`.
      const rescheduleNumAdults = Number.isFinite(Number(booking.numAdults))
        ? Math.max(0, Math.floor(Number(booking.numAdults)))
        : Math.max(0, Math.floor(Number(booking.numGuests) || 0));
      const rescheduleNumChildren = Math.max(0, Math.floor(Number(booking.numChildren) || 0));
      const rescheduleMaxCapacity = Math.max(0, Number(typeEntry.maxCapacity) || 0);
      const rescheduleMaxChildren = Math.max(0, Number(typeEntry.maxChildren) || 0);
      const rescheduleExtraBedCount = Math.max(0, Number(booking.extraBedCount) || 0);
      const rescheduleMaxExtraBeds = Math.max(0, Number(typeEntry.maxExtraBeds) || 0);
      // Per Addendum No. 1 (#2, 2026-12): enforce optional per-room hard
      // total occupancy cap when rescheduling to a target room type.
      const rescheduleTotalOccupancyCheck = checkRoomTotalOccupancy({
        numAdults: rescheduleNumAdults,
        numChildren: rescheduleNumChildren,
        maxTotalGuests: typeEntry.maxTotalGuests
      });
      if (rescheduleTotalOccupancyCheck.exceedsTotalCap) {
        throw new Error(
          `Booking exceeds the target room type's maximum of ${rescheduleTotalOccupancyCheck.maxTotalGuests} total guest(s) per room (${rescheduleTotalOccupancyCheck.totalGuests} on booking).`
        );
      }
      const rescheduleOverflow = requiredExtraBedsFor({
        numAdults: rescheduleNumAdults,
        numChildren: rescheduleNumChildren,
        maxCapacity: rescheduleMaxCapacity,
        maxChildren: rescheduleMaxChildren
      });
      if (rescheduleOverflow.requiredExtraBeds > rescheduleExtraBedCount) {
        throw new Error(
          `Booking does not fit the target room type: ${rescheduleOverflow.overflowAdults} overflow adult(s) + ${rescheduleOverflow.overflowChildren} overflow child(ren) = ${rescheduleOverflow.requiredExtraBeds} extra person(s) needed, but the booking has ${rescheduleExtraBedCount} extra person(s) snapshotted. The target room type allows up to ${rescheduleMaxExtraBeds} extra person(s).`
        );
      }

      // Per EXB-10 (2026-08-01, per decision #157): the
      // hotel-wide rollaway-bed inventory check. Same
      // shape as the create / walkin paths, with the
      // critical `excludeBookingId: bookingId` so the
      // booking's own snapshotted `extraBedCount` is
      // NOT counted against itself — without the
      // exclusion, every reschedule would always "use"
      // its own bed and reject the new configuration
      // when the inventory is tight. The helper is pure:
      // the same `countExtraBedsInUse` + the same
      // `checkExtraBedInventory` call as the other 2
      // transactions. `0 inventory` short-circuits to
      // `ok: true` so the historical "any number"
      // behavior is preserved when the field is absent
      // (legacy / freshly bootstrapped projects).
      if (rescheduleExtraBedCount > 0) {
        const rescheduleExtraBedOverlapQuery = adminDb.collection("bookings")
          .where("status", "in", ROOM_OCCUPYING_STATUSES);
        const rescheduleExtraBedOverlapSnapshot = await transaction.get(rescheduleExtraBedOverlapQuery);
        const rescheduleExtraBedInUse = countExtraBedsInUse(
          rescheduleExtraBedOverlapSnapshot.docs.map((d) => ({ id: d.id, ...d.data() })),
          checkInDate,
          checkOutDate,
          bookingId
        );
        const rescheduleInventoryResult = checkExtraBedInventory(
          Math.max(0, Number(hotelConfig.extraBedInventory) || 0),
          rescheduleExtraBedInUse,
          rescheduleExtraBedCount
        );
        if (!rescheduleInventoryResult.ok) {
          throw new Error(
            `Not enough extra persons: ${rescheduleExtraBedInUse} already booked across overlapping stays + ${rescheduleExtraBedCount} requested = ${rescheduleExtraBedInUse + rescheduleExtraBedCount}, but the hotel only has ${hotelConfig.extraBedInventory} rollaway bed(s) in inventory.`
          );
        }
      }

      // PF-03: Pricing recalculation
      const manualNightlyRate = getLockedManualNightlyRate(
        booking.rateBreakdown as BookingRateBreakdown | null | undefined
      );
      let activeRoomRate = typeEntry.pricePerNight || 0;
      if (booking.isCorporate) {
        let typeCorporateRate = typeEntry.corporateRate || 0;
        activeRoomRate = typeCorporateRate > 0 ? typeCorporateRate : activeRoomRate;

        if (booking.corporateCode) {
          const corpRef = adminDb.collection("corporateCodes").doc(booking.corporateCode);
          const corpDoc = await transaction.get(corpRef);
          if (corpDoc.exists) {
            const corpData = corpDoc.data() || {};
            if (corpData.ratePerRoomType?.[room.type]) {
              activeRoomRate = corpData.ratePerRoomType[room.type];
            }
          }
        }
      }

      const seasonalRateOverrides = normalizeSeasonalRateOverrides(hotelConfig.seasonalRateOverrides);
      const rescheduleTodayIso = getDateKeyInTimezone(String(hotelConfig.timezone || "Asia/Manila"));
      const bookingAppliedPromo = (booking as any).appliedPromotion as AppliedPromotionSnapshot | undefined | null;
      const reschedulePromos: PromotionLike[] = [];
      if (!booking.isCorporate && bookingAppliedPromo?.promotionId) {
        const promoSnap = await transaction.get(
          adminDb.collection("promotions").doc(bookingAppliedPromo.promotionId)
        );
        const livePromo = promoSnap.exists ? normalizePromotion(promoSnap.id, promoSnap.data()) : null;
        const preserveOutside = bookingAppliedPromo.repriceOnRescheduleOutsideWindow === false;
        if (livePromo) {
          reschedulePromos.push({
            ...livePromo,
            status: "active",
            applicationMode: "auto",
            bookingStartDate: "0000-01-01",
            bookingEndDate: "9999-12-31",
            stayStartDate: preserveOutside ? "0000-01-01" : bookingAppliedPromo.stayStartDate,
            stayEndDate: preserveOutside ? "9999-12-31" : bookingAppliedPromo.stayEndDate,
            // Never strip a guest's already-booked promo rate because the campaign
            // later reached its usageCap (Locked Business Rule #4).
            usageCap: null,
          });
        } else {
          const fallbackPromoLine = Array.isArray(booking.rateBreakdown?.roomLines)
            ? booking.rateBreakdown.roomLines.find((l: any) => l?.source === "promo")
            : null;
          if (fallbackPromoLine && Number.isFinite(Number(fallbackPromoLine.nightlyRate))) {
            reschedulePromos.push({
              id: bookingAppliedPromo.promotionId,
              name: bookingAppliedPromo.name,
              slug: bookingAppliedPromo.slug,
              tagline: "",
              badgeLabel: bookingAppliedPromo.badgeLabel || "Promo Rate",
              termsText: "",
              showOnHomepage: false,
              applicationMode: "auto",
              status: "active",
              bookingStartDate: "0000-01-01",
              bookingEndDate: "9999-12-31",
              stayStartDate: preserveOutside ? "0000-01-01" : bookingAppliedPromo.stayStartDate,
              stayEndDate: preserveOutside ? "9999-12-31" : bookingAppliedPromo.stayEndDate,
              pricingType: "fixed_rate",
              rateByRoomType: { [room.type]: Number(fallbackPromoLine.nightlyRate) },
              applicableRoomTypes: [room.type],
              includedBreakfastGuestsPerRoom: bookingAppliedPromo.includedBreakfastGuestsPerRoom ?? 0,
              allowVoucherStacking: bookingAppliedPromo.allowVoucherStacking,
              allowMemberDiscountStacking: bookingAppliedPromo.allowMemberDiscountStacking,
              beatsSeasonalOverride: true,
              priority: 0,
            });
          }
        }
      }
      const roomBreakdown = manualNightlyRate !== null
        ? {
            roomSubtotal: Math.round(manualNightlyRate * numNights),
            roomLines: [{
              source: "manual" as const,
              label: "Manual front-desk rate",
              startDate: checkIn,
              endDate: checkOut,
              nights: numNights,
              nightlyRate: manualNightlyRate,
              subtotal: Math.round(manualNightlyRate * numNights)
            }]
          }
        : booking.isCorporate
        ? {
            roomSubtotal: activeRoomRate * numNights,
            roomLines: [{
              source: "corporate" as const,
              label: booking.corporateCode ? "Corporate negotiated rate" : "Corporate flat rate",
              startDate: checkIn,
              endDate: checkOut,
              nights: numNights,
              nightlyRate: activeRoomRate,
              subtotal: activeRoomRate * numNights
            }]
          }
        : calculateSeasonalAwareRoomBreakdown({
            checkIn: checkInDate,
            checkOut: checkOutDate,
            roomType: room.type,
            baseRate: activeRoomRate,
            weekendRate: typeEntry.weekendRate || typeEntry.pricePerNight || 0,
            seasonalRateOverrides,
            promotions: reschedulePromos,
            todayIso: rescheduleTodayIso,
            includeLinkOnly: true
          });
      const roomTotal = roomBreakdown.roomSubtotal;

      // Per OCT-H8 (2026-10-20, decision #288): the stay window
      // moved, so the add-on selections must move with it.
      //
      // Before this, the reschedule carried `booking.breakfastTotal`
      // forward verbatim and never touched `breakfastSelections` —
      // so a guest who rescheduled Oct 14–17 → Oct 20–23 kept
      // paying for three breakfasts that were never served (the
      // kitchen list for Oct 20 showed nothing, because the
      // selection keys still said `2026-10-14…`).
      //
      // The re-dating rule (per `plan/features/BREAKFAST.md` §Edge
      // cases 2): any selection whose service date falls outside
      // the NEW window is auto-cancelled; a PAID removal opens a
      // refund liability, an UNPAID removal simply comes off the
      // bill.
      //
      // The `mode: "extend"` wrapper reaches this same code with a
      // window that only GROWS (the check-in is locked and the
      // check-out moves later), so nothing ever falls out of range
      // and the re-dating is a no-op there.
      const redatedBreakfast = redateBreakfastSelections({
        mode: "reschedule",
        window: { checkIn, checkOut },
        today: todayKey,
        selections: booking.breakfastSelections as Record<string, BreakfastSelectionEntry>,
        // Per FIN-PAID-AMOUNT-SOURCE (QA pass 2026-10-24) — the
        // denormalized field can be negative or absent; fall back to the
        // ledger so a PAID removal still opens its refund liability.
        paidAmount: await resolvePaidAmountForLiability({
          transaction,
          bookingId,
          bookingData: booking
        })
      });
      const redatedOtherAddOns = redateOtherAddOnSelections({
        mode: "reschedule",
        window: { checkIn, checkOut },
        today: todayKey,
        selections: booking.otherAddOnSelections as Record<string, OtherAddOnSelectionEntry[]>,
        paidAmount: await resolvePaidAmountForLiability({
          transaction,
          bookingId,
          bookingData: booking
        })
      });

      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the legacy `breakfastRate × numGuests × numNights`
      // derivation is gone. The reschedule path reads the
      // snapshotted `booking.breakfastTotal` directly. The
      // pre-BR-08 legacy helpers (`breakfastRate` + the
      // legacy `calculateBreakfastAddOn` import) are all
      // removed; the reschedule now relies on the new
      // `breakfastTotal` field the create transaction
      // stamps on every booking doc.
      //
      // Per OCT-H8: the total is now the RE-DATED total (the
      // survivors only) rather than the carried-forward one.
      //
      // A walk-in manual override (`manualNightlyRate !== null`)
      // is the complete staff-agreed pricing basis; its
      // original breakdown intentionally carries no separate
      // breakfast line. Preserve that convention instead of
      // adding breakfast on move.
      const preservedExtraBedCount = Number(booking.extraBedCount) || 0;
      const preservedExtraBedRate = Number(booking.extraBedRate) || 0;
      const breakfastTotal = manualNightlyRate === null
        ? redatedBreakfast.total
        : 0;
      const extraBedTotal = manualNightlyRate === null
        ? calculateExtraBedAddOn({
            extraBedCount: preservedExtraBedCount,
            extraBedRate: preservedExtraBedRate,
            numNights
          })
        : 0;
      const subtotal = roomTotal + breakfastTotal + extraBedTotal;

      let discountPct = 0;
      if (booking.discountType === "senior" || booking.discountType === "pwd") {
        discountPct = 20;
      }

      let voucherDiscount = 0;
      if (booking.voucherCode) {
        const voucherRef = adminDb.collection("vouchers").doc(booking.voucherCode);
        const voucherDoc = await transaction.get(voucherRef);
        if (voucherDoc.exists) {
          const vData = voucherDoc.data() || {};
          // Per DSC (2026-07-31): the percentage step and the clamped
          // `subtotal − senior` subtraction now route through the shared
          // `calculatePercentDiscount` + `calculateVoucherBase` helpers.
          // Byte-equivalent output: same `Math.round` wrap, same clamp.
          const seniorPwdDiscountForVoucher = Math.round(calculatePercentDiscount(subtotal, discountPct));
          const voucherBase = calculateVoucherBase(subtotal, seniorPwdDiscountForVoucher);
          voucherDiscount = Math.round(calculateVoucherDiscount({
            discountType: vData.discountType === "percent" ? "percent" : "flat",
            discountValue: Number(vData.discountValue) || 0
          }, voucherBase));
        } else {
          voucherDiscount = booking.voucherDiscount || 0;
        }
      }

      let appliedMemberDiscountPct = 0;
      if (booking.memberId) {
        // Per Phase 4 of the Spark Rewards tier system
        // (2026-10-12): same tier-precedence rule as
        // `handleCreateBooking` — the tier's `discountPct` wins
        // over the global `memberDiscountPct` for tier-aware
        // members. See the comment in handleCreateBooking for the
        // decision rationale. Both reads happen in this single
        // `get()` block (FOL-03 requires all `get()` calls to
        // complete before any `update()`).
        const memberRef = adminDb.doc(`members/${booking.memberId}`);
        const memberDocInTx = await transaction.get(memberRef);
        const memberTier = memberDocInTx.exists
          ? memberDocInTx.data()?.currentLevel
          : null;
        const tierPct = memberTier && Number.isFinite(Number(memberTier.discountPct))
          ? Math.max(0, Math.floor(Number(memberTier.discountPct)))
          : null;

        const rewardsRef = adminDb.doc("settings/rewardsConfig");
        const rewardsDoc = await transaction.get(rewardsRef);
        if (rewardsDoc.exists) {
          const rc = rewardsDoc.data()!;
          if (tierPct !== null) {
            appliedMemberDiscountPct = tierPct;
          } else if (rc.memberDiscountEnabled !== false) {
            const pct = Number(rc.memberDiscountPct) || 0;
            if (pct > 0) appliedMemberDiscountPct = pct;
          }
        }
      }

      // Per DSC-01..05 (2026-08-01, per CVQ-06): the chain now
      // routes through the shared `calculateDiscountChain` helper
      // with the booking's snapshotted per-class scope. Legacy
      // bookings without the field read as the broad default
      // via `normalizeDiscountScope`. The chain is byte-equivalent
      // to the previous inline math for the broad default
      // scope; for narrow scopes it applies the scope to the
      // senior + voucher + member steps. `round: true` preserves
      // the server's per-step `Math.round(...)` wrap. The chain
      // returns the post-discount total; the points-redemption
      // deduction is applied separately below (preserved as-is).
      const rescheduleWinningPromo = (roomBreakdown as any).winningPromotion ?? null;
      if (rescheduleWinningPromo && !rescheduleWinningPromo.allowMemberDiscountStacking) {
        appliedMemberDiscountPct = 0;
      }

      const rescheduleChain = calculateDiscountChain({
        roomTotal,
        breakfastTotal,
        extraBedTotal,
        seniorPct: discountPct,
        voucherAmount: voucherDiscount,
        memberPct: appliedMemberDiscountPct,
        scope: normalizeDiscountScope(booking.discountScopeSnapshot),
        round: true
      });
      const totalPrice = rescheduleChain.total;
      const finalTotalPrice = Math.max(totalPrice - (booking.pointsRedeemedValue || 0), 0);
      const originalTotalPrice = subtotal;
      const rateBreakdown = buildRateBreakdown({
        roomLines: roomBreakdown.roomLines,
        roomSubtotal: roomTotal,
        breakfastTotal,
        // Per EXB-08 (2026-08-01, per decision #156):
        // the addOns array must include the "Extra bed
        // add-on" line on reschedule so the receipt PDF
        // + email + admin drawer surfaces render the
        // term. Pre-v0.264.8 the reschedule dropped these
        // three fields, leaving the addOns array with
        // only the breakfast line — the extra bed was
        // invisible on every downstream surface even
        // though the `extraBedTotal` was correctly
        // computed by `calculateExtraBedAddOn` two
        // blocks above. Same shape as the create +
        // walkin + add-room `buildRateBreakdown` calls.
        extraBedTotal,
        extraBedCount: preservedExtraBedCount,
        extraBedRate: preservedExtraBedRate,
        discountType: booking.discountType || "",
        discountPct,
        seniorDiscountAmount: rescheduleChain.seniorDeduction,
        voucherDiscount,
        memberDiscountPct: appliedMemberDiscountPct,
        memberDiscountAmount: rescheduleChain.memberDeduction,
        pointsRedeemedValue: booking.pointsRedeemedValue || 0,
        finalTotal: finalTotalPrice
      });

      const rescheduleEntry = {
        fromRoomId: booking.roomId || "",
        fromRoomNumber: booking.roomNumber || "",
        fromCheckIn: toDateOrNull(booking.checkIn)?.toISOString() || "",
        fromCheckOut: toDateOrNull(booking.checkOut)?.toISOString() || "",
        toRoomId: String(roomId),
        toRoomNumber: String(room.roomNumber || ""),
        toCheckIn: checkIn,
        toCheckOut: checkOut,
        reason: typeof reason === "string" ? reason.slice(0, 500) : "",
        by: req.staff?.uid || req.staff?.email || "staff",
        at: new Date().toISOString(),
        pricingBasis: manualNightlyRate !== null ? "manual" : "recalculated",
        deltaTotalPrice: finalTotalPrice - (booking.totalPrice || 0),
        // Per EXT-01 (2026-01-27): the `kind` field distinguishes
        // an extend-stay reschedule from a room move. Both write
        // the same `rescheduleHistory[]` array; clients render
        // them differently (extend shows a timeline entry with
        // only the check-out change; move shows room + dates).
        kind: mode === "extend" ? "extend" : "move"
      };

      updatedBooking = {
        roomId: String(roomId),
        roomNumber: String(room.roomNumber || ""),
        roomType: String(room.type || booking.roomType || ""),
        checkIn: Timestamp.fromDate(checkInDate),
        checkOut: Timestamp.fromDate(checkOutDate),
        numNights,
        ratePerNight: manualNightlyRate ?? activeRoomRate,
        totalPrice: finalTotalPrice,
        rateBreakdown,
        originalTotalPrice,
        voucherDiscount,
        // Per MRB-11 (2026-08-03, per decision #177):
        // the rescheduled revenue allocation. The
        // per-stream values are the GROSS amounts for
        // the new dates; `deductionNet` includes the
        // chain's senior + voucher + member deductions
        // AND the snapshotted `pointsRedeemedValue`
        // (a separate deduction layer the chain does
        // not see — see `finalTotalPrice = totalPrice
        // - pointsRedeemedValue`). The invariant
        // `room + breakfast + addOn - deduction === finalTotalPrice`
        // holds by construction. Reschedule is the
        // only path that re-snapshots a `revenueAllocation`
        // because the dates (and therefore the gross
        // amounts) have changed.
        revenueAllocation: assertBookingRevenueAllocationInvariant(
          {
            roomNet: roomTotal,
            breakfastNet: breakfastTotal,
            // Per MRB-11b (QA pass 2026-10-25): the BR-12 other
            // add-ons join the add-on stream — they sit on top of the
            // room bill (OCT-FOL-01), so the allocation's total is the
            // booking's WHOLE bill.
            addOnNet: round2(extraBedTotal) + redatedOtherAddOns.total,
            deductionNet:
              rescheduleChain.seniorDeduction +
              rescheduleChain.voucherDeduction +
              rescheduleChain.memberDeduction +
              (Number(booking.pointsRedeemedValue) || 0),
            totalNet: round2(finalTotalPrice) + redatedOtherAddOns.total
          },
          round2(finalTotalPrice) + redatedOtherAddOns.total
        ),
        rescheduleHistory: [...(Array.isArray(booking.rescheduleHistory) ? booking.rescheduleHistory : []), rescheduleEntry],
        // Per OCT-H8 (2026-10-20, decision #288): the re-dated
        // add-on selections + their recomputed totals.
        //
        // Without this, the booking kept the OLD selection keys
        // and the OLD breakfast total after a date change — the
        // guest was charged for meals on dates they were no longer
        // staying for, and the kitchen list for the new dates
        // showed nothing.
        //
        // `breakfastTotal` is the recomputed total over the
        // survivors (the auto-cancelled entries are marked
        // `removedAt`, and `recomputeBreakfastTotal` skips those),
        // so the BR-01 invariant
        // `breakfastTotal === recomputeBreakfastTotal(selections)`
        // holds.
        //
        // The other add-ons are NOT inside `totalPrice` (they are
        // added on top of it for the balance), so they are written
        // separately — the same shape the BR-12 write paths use.
        breakfastSelections: redatedBreakfast.selections,
        breakfastTotal: redatedBreakfast.total,
        hasAnyBreakfast: redatedBreakfast.total > 0,
        otherAddOnSelections: redatedOtherAddOns.selections,
        otherAddOnTotal: redatedOtherAddOns.total,
        hasAnyOtherAddOns: redatedOtherAddOns.total > 0,
        ...(bookingAppliedPromo && !rescheduleWinningPromo && manualNightlyRate === null
          ? { appliedPromotion: null, regularRoomSubtotal: null }
          : rescheduleWinningPromo && bookingAppliedPromo
          ? {
              regularRoomSubtotal: (roomBreakdown as any).regularRoomSubtotal ?? roomTotal,
              appliedPromotion: {
                ...bookingAppliedPromo,
                regularRoomSubtotal: Math.round(((roomBreakdown as any).regularRoomSubtotal ?? roomTotal) * 100) / 100,
                promoRoomSubtotal: Math.round(roomTotal * 100) / 100,
              },
            }
          : rescheduleWinningPromo
          ? { regularRoomSubtotal: (roomBreakdown as any).regularRoomSubtotal ?? roomTotal }
          : {}),
        updatedAt: new Date()
      };

      fullBookingForEmail = {
        ...booking,
        ...updatedBooking,
        id: bookingId
      };

      // Per CNE-01 (2026-11-19): the GUEST-VISIBLE-CHANGE gate.
      //
      // The client asked us to stop emailing the guest when the
      // front desk moves a booking to a different PHYSICAL ROOM
      // (same dates, same room type) — "it is only a backend
      // change".
      //
      // That request is well-founded: the guest-facing email
      // renders the room TYPE, the dates, the occupancy and the
      // price — and it deliberately NEVER renders the room NUMBER
      // (the room-number-visibility rule). So a room-number-only
      // move produced an email whose entire content was
      // IDENTICAL to the booking's previous state while telling
      // the guest "your dates or room have changed". A no-op
      // email with a scary subject line.
      //
      // So the email now fires only when something the guest can
      // actually SEE or PAY changed:
      //   (a) the stay dates moved (arrival / departure);
      //   (b) the room TYPE changed (upgrade / downgrade);
      //   (c) the price changed (the new dates re-price the stay,
      //       and the re-dated breakfast + add-on selections can
      //       move the total — OCT-H8).
      // A move that changes NONE of those is a physical-room
      // shuffle and stays silent.
      //
      // NOTE the asymmetry: the room NUMBER is deliberately NOT
      // part of the gate. An in-house guest who is moved to
      // another room learns about it from the desk (the email
      // could not carry the number anyway); a guest who is not
      // yet here has no reason to know.
      guestVisibleChange = (() => {
        const previousCheckIn = toDateOrNull(booking.checkIn);
        const previousCheckOut = toDateOrNull(booking.checkOut);
        const datesChanged =
          (previousCheckIn ? previousCheckIn.getTime() : 0) !== checkInDate.getTime() ||
          (previousCheckOut ? previousCheckOut.getTime() : 0) !== checkOutDate.getTime();
        const roomTypeChanged = String(booking.roomType || "") !== String(room.type || "");
        const priceChanged = Number(booking.totalPrice || 0) !== Number(finalTotalPrice || 0);
        return datesChanged || roomTypeChanged || priceChanged;
      })();

      // If the guest is in-house (checked-in), sync room statuses
      if (booking.status === "checked-in") {
        const oldRoomRef = adminDb.collection("rooms").doc(booking.roomId);
        transaction.update(oldRoomRef, { status: "available" });
        transaction.update(roomRef, { status: "occupied" });
      }

      // Per OCT-H8 (2026-10-20, decision #288): the auto-cancelled
      // selections get an audit entry + (for the PAID ones) a
      // refund liability — all inside the SAME transaction, so the
      // liability commits atomically with the date move.
      //
      // The audit action is `"remove"` with a reason naming the
      // reschedule, and `occurredAfterCutoff: false` (the change
      // was caused by the date move, not by a late staff
      // override).
      for (const removed of redatedBreakfast.removed) {
        auditBreakfastOp({
          transaction,
          bookingId: String(bookingId),
          slotKey: removed.key,
          action: "remove",
          mealSnapshot: {
            mealId: String(removed.entry.mealId || ""),
            mealName: String(removed.entry.mealName || ""),
            price: removed.amount
          },
          actorUid: "system",
          actorRole: "admin",
          reasonOrCutoff: {
            reason: `Auto-cancelled — the stay moved to ${checkIn} → ${checkOut} and this date is outside the new window.`,
            occurredAfterCutoff: false
          }
        });
        if (removed.wasPaid) {
          createBreakfastRefundLiability({
            transaction,
            booking: {
              id: String(bookingId),
              bookingRef: String(booking.bookingRef || "")
            },
            slotKey: removed.key,
            mealEntry: {
              mealId: String(removed.entry.mealId || ""),
              mealName: String(removed.entry.mealName || ""),
              price: removed.amount
            },
            amount: removed.amount,
            reason: "Booking rescheduled — the breakfast date is outside the new stay window.",
            recordedBy: "admin",
            recordedByUid: "system"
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
            quantity: Math.max(0, Math.floor(Number(removed.entry.quantity) || 0))
          },
          actorUid: "system",
          actorRole: "admin",
          reasonOrCutoff: {
            reason: `Auto-cancelled — the stay moved to ${checkIn} → ${checkOut} and this date is outside the new window.`,
            occurredAfterCutoff: false
          }
        });
        if (removed.wasPaid) {
          createOtherAddOnRefundLiability({
            transaction,
            booking: {
              id: String(bookingId),
              bookingRef: String(booking.bookingRef || "")
            },
            selectionKey: removed.selectionKey,
            addOnEntry: {
              addOnId: removed.addOnId,
              nameSnapshot: String(removed.entry.nameSnapshot || ""),
              priceSnapshot: Number(removed.entry.priceSnapshot) || 0,
              quantity: Math.max(0, Math.floor(Number(removed.entry.quantity) || 0))
            },
            amount: removed.amount,
            reason: "Booking rescheduled — the add-on date is outside the new stay window.",
            recordedBy: "admin",
            recordedByUid: "system"
          });
        }
      }

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`):
      // the forensic audit row for the reschedule. The old and new
      // stay dates are the whole point of the row — the staff member
      // moved the guest's dates and the trail must show which dates.
      // The staff member's reason rides the row's `reason` channel.
      const auditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.reschedule",
        targetId: String(bookingId),
        targetLabel: `${booking.bookingRef || bookingId}`,
        before: {
          checkIn: toDateOrNull(booking.checkIn)?.toISOString() || null,
          checkOut: toDateOrNull(booking.checkOut)?.toISOString() || null
        },
        after: { checkIn: checkIn, checkOut: checkOut },
        reason: typeof reason === "string" ? reason.slice(0, 500) : null,
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      transaction.update(bookingRef, updatedBooking);
      // Per MRB-02.x (2026-08-02, per decision #164):
      // update the reservation header in the SAME
      // transaction as the booking update. The header's
      // date range + totals + `requestFingerprint` reflect
      // the new state. The fingerprint computation
      // re-uses the existing booking's source / corporate
      // / member context (the reschedule doesn't change
      // those — only the dates/room/rate change) + the
      // NEW checkIn/checkOut + the NEW room's type. The
      // fingerprint's `roomLines[0].type` uses the NEW
      // room's type (the same field the create + walkin
      // paths use); the adults/children/extraBeds mirror
      // the existing booking's snapshotted occupancy
      // (the reschedule doesn't change occupancy — only
      // dates + room). When the booking is legacy
      // (no `reservationId`), this block is skipped
      // entirely — the booking's own fields remain the
      // source of truth.
      if (reservationDocRef && existingReservationData) {
        // Per MRB-14 (2026-08-03, per decision #180 —
        // proposed): the `actualDateRange` recompute. The
        // header's original `checkIn` / `checkOut` stay
        // immutable (the previous block of code no longer
        // updates them); we read every child via
        // `where("reservationId", "==", id)` INSIDE the
        // transaction (the read happens at the top of the
        // transaction, right after the reservation header
        // read — per FOL-03, all reads must complete before
        // any writes) and pass their current dates to
        // `computeReservationActualDateRange`. The
        // just-rescheduled child is represented by its
        // NEW dates (constructed in JavaScript from
        // `checkInDate` / `checkOutDate` — the
        // post-update state, not the pre-write Firestore
        // snapshot); every other child contributes its
        // current dates as-is. Pre-MRB-14 reservations
        // have no `actualDateRange` — for those the
        // helper falls through to writing
        // `isDivergent: true` + a fallback range when
        // the children's dates differ from the
        // header's (legacy stays byte-equivalent
        // because the admin surfaces + email continue
        // to read the children's per-child dates for
        // pre-MRB-14 rows).
        //
        // The pre-read `rescheduleChildrenDates` array
        // was populated right after the reservation
        // header read at the top of the transaction
        // (around line 10058) — the just-rescheduled
        // child's entry already has the NEW dates
        // substituted in via the `if (docSnap.id === String(bookingId))`
        // branch in the early-read `.map()`. Reusing
        // the pre-built array here means the late
        // block is pure compute + writes — no reads
        // — which is what the FOL-03 contract demands.
        const rescheduleActualDateRange = computeReservationActualDateRange(
          existingReservationData.checkIn,
          existingReservationData.checkOut,
          rescheduleChildrenDates || []
        );
        const rescheduleFingerprint = computeRequestFingerprint({
          reservationId: bookingReservationId as string,
          roomLines: [{
            type: String(room.type || "").trim(),
            quantity: 1,
            adults: Math.max(0, Math.floor(Number(booking.numAdults ?? booking.numGuests) || 0)),
            children: Math.max(0, Math.floor(Number(booking.numChildren) || 0)),
            extraBeds: Math.max(0, Math.floor(Number(booking.extraBedCount) || 0))
          }],
          checkIn: String(checkIn || "").trim(),
          checkOut: String(checkOut || "").trim(),
          leadGuestName: String(booking.guestName || "").trim(),
          leadGuestEmail: String(booking.guestEmail || "").trim().toLowerCase(),
          leadGuestPhone: String(booking.guestPhone || "").trim(),
          source: String(booking.source || (booking.isCorporate ? "corporate" : "online")).trim(),
          isCorporate: Boolean(booking.isCorporate),
          corporateCode: String(booking.corporateCode || "").trim().toUpperCase(),
          companyName: String(booking.companyName || "").trim(),
          voucherCode: String(booking.voucherCode || "").trim().toUpperCase(),
          memberDiscountPct: Math.max(0, Math.floor(Number(booking.memberDiscountPct) || 0)),
          discountScope: normalizeDiscountScope(booking.discountScopeSnapshot),
          termsVersion: String(existingReservationData.termsVersion || DEFAULT_TERMS_VERSION),
          privacyVersion: String(existingReservationData.privacyVersion || DEFAULT_TERMS_VERSION)
        });
        // Sum active sibling totals + revenue allocations so rescheduling 1 room
        // in an N>1 MRB never overwrites the reservation header with a single room's total.
        const activeRescheduleChildren = rescheduleSiblingDocs.filter(
          (sib) => sib.id === String(bookingId) || sib.data.status !== "cancelled"
        );
        const reservationTotalPrice = activeRescheduleChildren.length > 1
          ? activeRescheduleChildren.reduce(
              (sum, sib) =>
                sum + (sib.id === String(bookingId) ? finalTotalPrice : Number(sib.data.totalPrice || 0)),
              0
            )
          : finalTotalPrice;
        const reservationSubtotal = activeRescheduleChildren.length > 1
          ? activeRescheduleChildren.reduce(
              (sum, sib) =>
                sum + (sib.id === String(bookingId) ? originalTotalPrice : Number(sib.data.originalTotalPrice ?? sib.data.totalPrice ?? 0)),
              0
            )
          : originalTotalPrice;
        const reservationAggregateAllocation = activeRescheduleChildren.length > 1
          ? activeRescheduleChildren.reduce(
              (acc, sib) => {
                const alloc = sib.id === String(bookingId)
                  ? updatedBooking.revenueAllocation
                  : sib.data.revenueAllocation;
                if (!alloc) return acc;
                return {
                  roomNet: Math.round((acc.roomNet + Number(alloc.roomNet || 0)) * 100) / 100,
                  breakfastNet: Math.round((acc.breakfastNet + Number(alloc.breakfastNet || 0)) * 100) / 100,
                  extraBedNet: Math.round((acc.extraBedNet + Number(alloc.extraBedNet || 0)) * 100) / 100,
                  otherAddOnNet: Math.round((acc.otherAddOnNet + Number(alloc.otherAddOnNet || 0)) * 100) / 100,
                  totalNet: Math.round((acc.totalNet + Number(alloc.totalNet || 0)) * 100) / 100
                };
              },
              { roomNet: 0, breakfastNet: 0, extraBedNet: 0, otherAddOnNet: 0, totalNet: 0 }
            )
          : updatedBooking.revenueAllocation;
        transaction.update(reservationDocRef, {
          totalPrice: reservationTotalPrice,
          subtotal: reservationSubtotal,
          originalSubtotal: reservationSubtotal,
          aggregateRevenueAllocation: reservationAggregateAllocation,
          // The fingerprint is INTENTIONALLY allowed
          // to change on reschedule — the reschedule
          // IS the legitimate request to change the
          // fingerprint (the dates + room changed).
          // Replaying the same `reservationId` with a
          // different fingerprint is the natural
          // reschedule flow, not a conflict.
          requestFingerprint: rescheduleFingerprint,
          // Per MRB-14 (2026-08-03, per decision #180
          // — proposed): the recomputed
          // `actualDateRange`. Built by the helper
          // above from every child's post-write
          // dates. `isDivergent: true` ⇔ the
          // just-rescheduled child (or any other
          // child) now has dates that differ from
          // the header's original. The admin surface
          // + email switch to per-child dates when
          // this flag flips. Null when the helper
          // returned null (no children, which is a
          // never-true invariant — the transaction
          // never lands with 0 children).
          actualDateRange: rescheduleActualDateRange,
          updatedAt: now
        });
      }
      // Per PEX-03 (2026-08-01, per decision #147): same
      // in-transaction retirement as handleCreateBooking /
      // handleCreateWalkin. The reschedule transaction may
      // displace an expired `pending` hold on the target room
      // (or the same room, for a dates-only move).
      for (const retirement of expiredHoldRetirements) {
        transaction.update(retirement.ref, {
          status: "cancelled",
          cancellationReason: EXPIRED_HOLD_CANCELLATION_REASON,
          // Per CRL-02 (2026-08-02): the in-transaction retirement
          // is a server-initiated cancellation, so the audit
          // metadata is `cancelledBy: "system"` +
          // `cancellationSource: "system"`. The canonical
          // EXPIRED_HOLD_CANCELLATION_REASON stays as the reason
          // string — CRL-02 adds the parallel discriminator, it
          // does not replace the existing one. Reports + emails
          // can switch on either field.
          cancelledBy: "system",
          cancellationSource: "system",
          cancelledAt: now,
          updatedAt: now
        });
      }
    });

    // Per CNE-01 (2026-11-19): the send is gated on the
    // GUEST-VISIBLE-CHANGE check. A move that only changed the
    // physical room number is silent — the client asked for
    // exactly that ("it is only a backend change"), and the email
    // could not have carried the number anyway.
    //
    // `emailQueued` starts `true` because the pre-transaction
    // failure paths return early — reaching this line means the
    // transaction committed. A DELIBERATELY SUPPRESSED email is
    // not a failure: the flag reports a send failure, not a send.
    let emailQueued = true;
    if (fullBookingForEmail && guestVisibleChange) {
      try {
        await sendBookingTrigger("booking-rescheduled", fullBookingForEmail);
      } catch (emailErr) {
        emailQueued = false;
        console.error("Failed to send reschedule email:", emailErr);
      }
    }

    // Per PEX-05 (2026-08-01, per decision #147): same
    // per-retirement email send as handleCreateBooking /
    // handleCreateWalkin. Best-effort, outside the transaction.
    for (const retirement of expiredHoldRetirements) {
      if (!retirement.guestEmail) continue;
      try {
        await sendBookingTrigger("booking-cancelled", {
          bookingRef: retirement.bookingRef,
          guestEmail: retirement.guestEmail,
          source: "online",
          notes: "Held until " + (retirement.holdExpiresAt ? retirement.holdExpiresAt.toISOString() : "unknown")
            + " — your reservation has been released. Please rebook at /book to choose new dates."
        });
      } catch (expiredEmailErr) {
        console.error("Failed to send reschedule retired-hold email for", retirement.bookingRef, expiredEmailErr);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        // Per MRB-02.x (2026-08-02, per decision #164):
        // echo the reservation linkage in the reschedule
        // success payload. The booking update + the
        // reservation header update both committed in the
        // same transaction, so the response carries both
        // ids. For legacy null-`reservationId` bookings
        // the `reservationId` + `reservationRef` are
        // empty strings (the booking was created before
        // MRB-02, so it has no header to echo).
        ...updatedBooking,
        reservationId: bookingReservationId || "",
        reservationRef: String((existingReservationData as any)?.reservationRef || ""),
        // Per RSQ-01 (2026-11-19): the desk branches its toast on
        // this flag. `false` means the guest-notification email
        // failed — the desk banner lists the failure and the
        // drawer can now resend it manually.
        emailQueued
      }
    });
  } catch (error: any) {
    // Per MRB-02.x (2026-08-02, per decision #164): the
    // half-stamped state (booking has `reservationId`
    // but the corresponding `reservations/{id}` header
    // is missing) is a 500 — the state is
    // unrecoverable by the request and must be flagged
    // to staff. The pre-existing 400 path handles every
    // other error (validation, occupancy, rate
    // recalc) — those stay 400 because the staff can
    // fix them by adjusting the input.
    if (error?.message === "RESERVATION_HEADER_WITHOUT_CHILD") {
      return res.status(500).json({
        success: false,
        error: "Booking has a reservation id but the reservation header is missing — please contact support."
      });
    }
    return res.status(400).json({ success: false, error: error.message || "Failed to move booking." });
  }
}

// Per RAR-01 (2026-11-19, decision #323): the pre-assigned
// room OVERRIDE. The booking create path auto-assigns a room
// (the room the guest is booked into). Sometimes that
// assignment is wrong — the desk knows the room is taken,
// the guest prefers the other side of the hall, the room
// needs cleaning. The desk must be able to re-point the
// booking at a DIFFERENT ROOM OF THE SAME CATEGORY without
// disturbing the money.
//
// Why a dedicated endpoint rather than `mode: "room"` on the
// reschedule route:
//
//   The reschedule path RE-PRICES. It rebuilds `roomBreakdown`
//   from the CURRENT rate table (`typeEntry.pricePerNight`),
//   re-runs the discount chain, re-dates the breakfast
//   selections, and re-stamps `revenueAllocation`. For a
//   same-category move those steps are all no-ops IN THEORY —
//   but "in theory" is exactly the gap: if the hotel's rate
//   for that category changed after the booking was made, the
//   reschedule path would silently RE-PRICE the booking to
//   today's rate. The desk would swap room 201 for room 202
//   and the guest's total would move, with nothing on screen
//   explaining why.
//
//   This handler has no pricing code at all. It writes the
//   room identity and NOTHING else: `totalPrice`,
//   `ratePerNight`, `rateBreakdown`, `originalTotalPrice`,
//   `voucherDiscount`, `revenueAllocation`, the breakfast
//   selections, the add-on selections, and the discount
//   snapshots are all left exactly as they were. "The price
//   stays the same" is therefore a STRUCTURAL property of
//   this route, not a promise that depends on the rate table
//   happening not to have moved.
//
// The rules the server enforces (the client is never trusted):
//   1. SAME CATEGORY ONLY — the target room's `type` must
//      equal the booking's `roomType`. A different category is
//      a DIFFERENT product (different rate, different
//      capacity, different breakfast) and stays on the
//      drawer's "Move / upgrade room" action, which re-prices
//      deliberately and shows the price delta.
//   2. DATES UNCHANGED — the stay window is read from the
//      booking and carried forward verbatim.
//   3. AVAILABLE — the same transactional occupancy check the
//      reschedule path uses (self-excluded, so re-assigning a
//      booking to the room it already holds is not a
//      self-conflict), plus the room-block + staff-hold check.
//   4. AUDITABLE — a `rescheduleHistory[]` entry with
//      `kind: "room"` and `pricingBasis: "preserved"` records
//      the from/to room, the reason, the actor, and the
//      timestamp.
//
// No guest email fires. The room NUMBER is never sent to a
// guest (the room-number-visibility rule), the room TYPE and
// the DATES are unchanged, and the room is only finalised at
// check-in — so a "your booking was updated" email would carry
// no guest-visible change at all. The audit trail in
// `rescheduleHistory[]` is where this change lives.
export async function handleAssignBookingRoom(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  // Per RAR-01: strict-Zod validation, same posture as the
  // create + walkin + reschedule schemas. The body carries NO
  // dates and NO price — the server reads them from the
  // booking.
  const parsedAssign = AssignRoomSchema.safeParse(req.body || {});
  if (!parsedAssign.success) {
    return res.status(400).json({
      success: false,
      error: "Booking and room are required."
    });
  }
  const { bookingId, roomId, reason } = parsedAssign.data;

  const { todayStr: todayKey, manilaDate: currentManilaDate } = getManilaDateInfo();
  const currentManilaMinutes = currentManilaDate.getHours() * 60 + currentManilaDate.getMinutes();

  // Per ATR-02: the audit row's actor (verified token + display name).
  const auditActor = await resolveServerAuditActor(req.staff);
  // Captured BEFORE the transaction so the row and the booking's
  // `updatedAt` agree to the millisecond.
  const now = new Date();

  try {
    const assigned = await adminDb.runTransaction(async (transaction) => {
      const bookingRef = adminDb.collection("bookings").doc(String(bookingId));
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) throw new Error("Booking not found.");
      const booking = bookingDoc.data() || {};

      // The same status gate the reschedule path uses. A
      // `pending` hold, an unpaid booking, a confirmed booking
      // and an in-house guest are all re-assignable; a
      // cancelled or checked-out booking is not.
      if (!RESCHEDULABLE_STATUSES.includes(String(booking.status))) {
        throw new Error(`Room cannot be reassigned while status is ${booking.status}.`);
      }

      // The stay window comes from the BOOKING, never from the
      // body — that is the "dates unchanged" rule.
      const checkInDate = toDateOrNull(booking.checkIn);
      const checkOutDate = toDateOrNull(booking.checkOut);
      if (!checkInDate || !checkOutDate) {
        throw new Error("Booking dates are missing — cannot re-assign the room.");
      }
      const checkInKey = dateKeyFromDate(checkInDate);
      const checkOutKey = dateKeyFromDate(checkOutDate);

      const roomRef = adminDb.collection("rooms").doc(String(roomId));
      const roomDoc = await transaction.get(roomRef);
      if (!roomDoc.exists) throw new Error("Room not found.");
      const room = roomDoc.data() || {};
      if (room.isActive === false) throw new Error("Target room is inactive.");
      if (room.status === "blocked") {
        const blockedFrom = toDateOrNull(room.blockedFrom);
        const blockedTo = toDateOrNull(room.blockedTo);
        const windowActive = blockedFrom && blockedTo
          ? rangesOverlap(blockedFrom, blockedTo, checkInDate, checkOutDate)
          : true;
        if (windowActive) throw new Error("Target room is blocked for those dates.");
      }

      // RULE 1 — SAME CATEGORY ONLY. The target room must be
      // the same product as the one the booking was priced for.
      // A different category changes the rate, the occupancy
      // caps and the breakfast, so it is a different action
      // (the drawer's "Move / upgrade room").
      const currentRoomType = String(booking.roomType || "").trim();
      const targetRoomType = String(room.type || "").trim();
      if (!targetRoomType || targetRoomType !== currentRoomType) {
        throw new Error(
          "Room category cannot be changed here — use “Move / upgrade room” for a different room type."
        );
      }

      // Re-assigning a booking to the room it already holds is
      // a no-op, not an error: the desk may re-open the picker
      // and pick the current room. Refusing it would make the
      // UI look broken for no reason.
      const currentRoomId = String(booking.roomId || "");
      if (currentRoomId === String(roomId)) {
        return {
          roomId: currentRoomId,
          roomNumber: String(booking.roomNumber || room.roomNumber || ""),
          roomType: currentRoomType,
          checkIn: checkInKey,
          checkOut: checkOutKey,
          totalPrice: Number(booking.totalPrice || 0),
          unchanged: true
        };
      }

      // RULE 3 — AVAILABILITY. The same transactional occupancy
      // check the reschedule path uses. The booking itself is
      // excluded, so a booking that is being moved out of a
      // room does not conflict with itself.
      const overlapQuery = adminDb.collection("bookings")
        .where("roomId", "==", String(roomId))
        .where("status", "in", ROOM_OCCUPYING_STATUSES);
      const overlapSnapshot = await transaction.get(overlapQuery);
      // The hotel's checkout time drives the "lingering checked-in"
      // rule, so the config is read ONCE here (before the loop)
      // rather than inside it — every read in a Firestore
      // transaction must happen before any write, and a read in
      // a loop is a wasted round trip.
      const hotelConfigDoc = await transaction.get(adminDb.collection("settings").doc("hotelConfig"));
      const hotelConfig = hotelConfigDoc.data() || {};
      // Per ATR-02: the handler-scoped `now` (captured before the
      // transaction) is used here so the conflict check, the audit row
      // and the booking's `updatedAt` all agree — and so a
      // transaction retry does not move the clock.
      let sawConflict = false;
      let sawLingering = false;
      for (const doc of overlapSnapshot.docs) {
        if (doc.id === String(bookingId)) continue;
        const docData = doc.data();
        const reason = getOccupancyConflictReason({
          bookingData: docData,
          requestedCheckIn: checkInDate,
          requestedCheckOut: checkOutDate,
          requestedCheckInKey: checkInKey,
          todayKey,
          currentMinutes: currentManilaMinutes,
          checkOutTime: hotelConfig.checkOutTime,
          now
        });
        if (reason === "overlap" || reason === "lingering-checked-in") {
          if (reason === "lingering-checked-in") sawLingering = true;
          sawConflict = true;
          break;
        }
      }
      if (sawConflict) {
        throw new Error(sawLingering
          ? "Target room is not ready because the previous guest has not checked out yet."
          : "Target room already has a booking in that date range.");
      }

      // The room-block + staff-hold check. This one does its
      // own reads inside the transaction.
      const hasBlockConflict = await hasActiveRoomBlockConflict(
        transaction,
        String(roomId),
        checkInDate,
        checkOutDate
      );
      if (hasBlockConflict) throw new Error("Target room is blocked for that date range.");

      // RULE 4 — the audit entry. `kind: "room"` distinguishes
      // a room override from a move (`"move"`) and an extend
      // (`"extend"`). `pricingBasis: "preserved"` records that
      // the money was deliberately NOT re-derived.
      const nowIso = now.toISOString();
      const assignmentEntry = {
        fromRoomId: currentRoomId,
        fromRoomNumber: String(booking.roomNumber || ""),
        fromCheckIn: checkInKey,
        fromCheckOut: checkOutKey,
        toRoomId: String(roomId),
        toRoomNumber: String(room.roomNumber || ""),
        toCheckIn: checkInKey,
        toCheckOut: checkOutKey,
        reason: typeof reason === "string" ? reason.slice(0, 500) : "",
        by: req.staff?.uid || req.staff?.email || "staff",
        at: nowIso,
        pricingBasis: "preserved",
        deltaTotalPrice: 0,
        kind: "room"
      };

      // The write. NOTE what is NOT here: no `totalPrice`, no
      // `ratePerNight`, no `rateBreakdown`, no
      // `originalTotalPrice`, no `voucherDiscount`, no
      // `revenueAllocation`, no breakfast / add-on selections,
      // no discount snapshots, no date fields. The booking's
      // money is untouched by construction.
      transaction.update(bookingRef, {
        roomId: String(roomId),
        roomNumber: String(room.roomNumber || ""),
        roomType: targetRoomType,
        rescheduleHistory: [
          ...(Array.isArray(booking.rescheduleHistory) ? booking.rescheduleHistory : []),
          assignmentEntry
        ],
        updatedAt: now
      });

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the room re-assignment. Built after
      // the reads (so `before` / `after` carry the REAL room) and
      // staged in this transaction, so the row commits atomically
      // with the move. The desk's reason is free text: it rides the
      // row's `reason` channel, never a changed VALUE.
      const auditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.room-reassign",
        targetId: String(bookingId),
        targetLabel: `${booking.bookingRef || bookingId}`,
        before: {
          roomId: currentRoomId,
          roomNumber: String(booking.roomNumber || ""),
          roomType: currentRoomType
        },
        after: {
          roomId: String(roomId),
          roomNumber: String(room.roomNumber || ""),
          roomType: targetRoomType
        },
        changedFields: [
          "roomId",
          "roomNumber",
          "roomType",
          "rescheduleHistory",
          "updatedAt"
        ],
        reason: typeof reason === "string" ? reason.slice(0, 500) : null,
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      // An in-house guest physically moves: the old room is
      // released and the new room is marked occupied, in the
      // SAME transaction.
      if (booking.status === "checked-in" && currentRoomId) {
        const oldRoomRef = adminDb.collection("rooms").doc(currentRoomId);
        transaction.update(oldRoomRef, { status: "available" });
        transaction.update(roomRef, { status: "occupied" });
      }

      return {
        roomId: String(roomId),
        roomNumber: String(room.roomNumber || ""),
        roomType: targetRoomType,
        checkIn: checkInKey,
        checkOut: checkOutKey,
        totalPrice: Number(booking.totalPrice || 0),
        unchanged: false
      };
    });

    return res.status(200).json({ success: true, data: assigned });
  } catch (error: any) {
    return res.status(400).json({
      success: false,
      error: error?.message || "Failed to re-assign the room."
    });
  }
}

// Per MRB-14 (2026-08-03, per decision #180 — proposed):
// the add-room surface. Staff adds a room to an existing
// pre-arrival reservation using the header's current
// dates — the dates are NEVER in the body (the server
// reads them from the header). The new child is created
// with the same `reservationId` / `reservationRef` as the
// existing children; the public ref for the new room is
// a fresh `SI-YYYYMMDD-NNN`. The header is updated in the
// same transaction: `roomCount += 1`,
// `activeRoomCount += 1`, the totals + aggregate allocation
// + `actualDateRange` (recomputed, but `isDivergent` stays
// `false` because the new child shares the header's
// dates). Corporate `usageCount` increments by 1 if the
// reservation is corporate; voucher `usageCount` increments
// by 1 if a `voucherCode` is applied to the new child
// (per MRB-08's "N rooms = N uses" rule for the corporate
// path + the per-child voucher rule). One
// `booking-rescheduled` email fires after the commit (the
// reservation-scope view carries the new room).

// Per EXT-02 (2026-01-27): guest self-service extend stay.
// Thin wrapper around handleRescheduleBooking with mode:"extend".
// The booking is locked to its current room + check-in; only
// check-out can be extended. The existing reschedule transaction
// enforces the room-availability check — if the room is occupied
// in the new window the transaction throws and we surface that
// as a user-friendly error.
//
// Auth: same bookingRef + (guestEmail | lookupToken) credential
// as handleCancelBooking. No staff auth on this endpoint.
const GUEST_EXTEND_STATUSES = ["payment-confirmed", "confirmed", "checked-in"];

export async function handleExtendStay(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const {
    bookingId,
    bookingRef,
    guestEmail,
    token,
    checkOut,
    reason
  } = req.body || {};

  if (!bookingRef || (!guestEmail && !token) || !checkOut) {
    return res.status(400).json({
      success: false,
      error: "Booking reference, email or token, and new check-out date are required."
    });
  }

  try {
    // ── Guest credential check (same as cancel) ────────────────────────
    const parsed = guestCancelSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: "Please provide a valid booking reference and email or lookup token."
      });
    }

    const compositeFilter = parsed.data.token
      ? { field: "lookupToken" as const, value: String(parsed.data.token).toLowerCase() }
      : { field: "guestEmail" as const, value: parsed.data.guestEmail };

    const query = adminDb.collection("bookings")
      .where("bookingRef", "==", parsed.data.bookingRef)
      .where(compositeFilter.field, "==", compositeFilter.value)
      .limit(1);

    const snapshot = await query.get();
    if (snapshot.empty) {
      return res.status(404).json({
        success: false,
        error: parsed.data.token
          ? "Booking not found with matching token."
          : "Booking not found with matching email."
      });
    }

    const bookingDocumentRef = snapshot.docs[0].ref;
    const bookingData = snapshot.docs[0].data();

    // ── Status gate: only confirmed / checked-in can self-extend ────────
    if (!GUEST_EXTEND_STATUSES.includes(String(bookingData.status || ""))) {
      return res.status(400).json({
        success: false,
        error: "EXTEND_NOT_ELIGIBLE"
      });
    }

    // ── Delegate to the reschedule transaction with mode:"extend" ───────
    // Pass through the req so handleRescheduleBooking reads req.staff
    // (always null/undefined on this guest-only path) and writes the
    // rescheduleHistory[] entry with kind:"extend".
    const extendReq = {
      ...req,
      body: {
        bookingId: snapshot.docs[0].id,
        roomId: bookingData.roomId,   // locked — transaction enforces
        checkIn: bookingData.checkIn, // locked — transaction enforces
        checkOut,
        reason: typeof reason === "string" ? reason.slice(0, 500) : "",
        mode: "extend"
      }
    };

    return await handleRescheduleBooking(extendReq, res);
  } catch (err: any) {
    console.error("[handleExtendStay]", err?.message);
    return res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
}

export async function handleAddRoomToReservation(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }
  const parsedAddRoom = AddRoomBookingSchema.safeParse(req.body || {});
  if (!parsedAddRoom.success) {
    return res.status(400).json({
      success: false,
      error: "Please check the add-room details — a required field is missing or invalid."
    });
  }
  const {
    reservationId,
    roomId,
    numAdults,
    numChildren,
    extraBedCount,
    discountType: requestedDiscountType,
    voucherCode: requestedVoucherCode,
    totalPriceOverride
  } = parsedAddRoom.data;

  try {
    let newBookingId: string | null = null;
    let newBookingRef: string | null = null;
    let updatedHeader: any = null;
    let fullBookingForEmail: any = null;

    // Per ATR-02: the audit row's actor (verified token + display name).
    const auditActor = await resolveServerAuditActor(req.staff);
    // Captured BEFORE the transaction so the row and the new child's
    // `createdAt` agree to the millisecond.
    const now = new Date();

    await adminDb.runTransaction(async (transaction) => {
      // 1. Read the reservation header. The header
      // carries the dates the new child inherits (per
      // MRB-14: the header's `checkIn` / `checkOut` are
      // the ORIGINAL shared-dates snapshot from create
      // time and are now IMMUTABLE — add-room does NOT
      // re-anchor the header's range).
      const reservationRef = adminDb.collection("reservations").doc(reservationId);
      const reservationSnap = await transaction.get(reservationRef);
      if (!reservationSnap.exists) {
        throw new Error("RESERVATION_NOT_FOUND");
      }
      const reservation = reservationSnap.data() || {};
      const headerCheckIn = toDateOrNull(reservation.checkIn);
      const headerCheckOut = toDateOrNull(reservation.checkOut);
      if (!headerCheckIn || !headerCheckOut) {
        throw new Error("Reservation header is missing dates.");
      }
      const headerNumNights = Number(reservation.numNights) || 0;
      if (headerNumNights < 1) {
        throw new Error("Reservation header has invalid numNights.");
      }
      const headerDateString = (() => {
        const y = headerCheckIn.getUTCFullYear();
        const m = String(headerCheckIn.getUTCMonth() + 1).padStart(2, "0");
        const d = String(headerCheckIn.getUTCDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
      })();
      const headerCheckOutString = (() => {
        const y = headerCheckOut.getUTCFullYear();
        const m = String(headerCheckOut.getUTCMonth() + 1).padStart(2, "0");
        const d = String(headerCheckOut.getUTCDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
      })();

      // 2. Read the target room. Validate availability
      // + the room type's capacity / extra-bed caps.
      const targetRoomRef = adminDb.collection("rooms").doc(roomId);
      const targetRoomSnap = await transaction.get(targetRoomRef);
      if (!targetRoomSnap.exists) {
        throw new Error("Target room not found.");
      }
      const targetRoom = targetRoomSnap.data() || {};
      if (targetRoom.isActive === false) {
        throw new Error("Target room is inactive.");
      }
      if (targetRoom.status === "blocked") {
        const blockedFrom = toDateOrNull(targetRoom.blockedFrom);
        const blockedTo = toDateOrNull(targetRoom.blockedTo);
        const windowActive = blockedFrom && blockedTo
          ? rangesOverlap(blockedFrom, blockedTo, headerCheckIn, headerCheckOut)
          : true;
        if (windowActive) {
          throw new Error("Target room is blocked for those dates.");
        }
      }
      // Per CHD-04 + EXB-01: the target room's type
      // caps + the requested occupancy. Same
      // `requiredExtraBedsFor` math the walkin handler
      // uses.
      const targetRoomType = String(targetRoom.type || "").trim();
      if (!targetRoomType) {
        throw new Error("Target room is missing a type.");
      }
      const requiredExtraBeds = requiredExtraBedsFor({
        numAdults,
        numChildren,
        maxCapacity: Number(targetRoom.maxCapacity) || 0,
        maxChildren: Number(targetRoom.maxChildren) || 0
      });
      if (requiredExtraBeds.requiredExtraBeds > extraBedCount) {
        throw new Error(
          `Target room needs ${requiredExtraBeds.requiredExtraBeds} extra person(s) for ${numAdults} adult(s) + ${numChildren} child(ren), but only ${extraBedCount} provided.`
        );
      }
      if (Number(targetRoom.maxExtraBeds) >= 0 && extraBedCount > Number(targetRoom.maxExtraBeds)) {
        throw new Error(`Target room allows at most ${targetRoom.maxExtraBeds} extra person(s).`);
      }

      // 3. Read the existing children. Per MRB-07: the
      // new child's `reservationPosition` is the next
      // consecutive integer. Per the filter-scope
      // contract: a child whose `checkIn` / `checkOut`
      // matches the header is `isDivergent: false`;
      // add-room always matches the header so the
      // recomputed `actualDateRange` stays
      // `isDivergent: false`. Per sibling-claim guard:
      // the new roomId must NOT be claimed by another
      // child in the same reservation.
      const existingChildrenQuery = adminDb
        .collection("bookings")
        .where("reservationId", "==", reservationId);
      const existingChildrenSnap = await transaction.get(existingChildrenQuery);
      const existingChildren = existingChildrenSnap.docs.map((docSnap) => ({
        id: docSnap.id,
        data: docSnap.data() || {}
      }));
      const siblingClaimedRoom = existingChildren.find(
        (child) => String(child.data.roomId || "") === String(roomId)
      );
      if (siblingClaimedRoom) {
        throw new Error("Target room is already claimed by another stay in this reservation.");
      }
      // Pre-arrival guard: the reservation has at
      // least one child in a non-pre-arrival state
      // (`checked-in` or `cancelled`) ⇒ reject. The
      // add-room surface is pre-arrival only — the
      // in-stay path is the reschedule handler. The
      // `RESCHEDULABLE_STATUSES` set is the pre-arrival
      // + `checked-in` set per the existing reschedule
      // contract; we tighten it to "no checked-in or
      // cancelled children anywhere in the
      // reservation" by inspecting the children's
      // statuses (the header's `activeRoomCount` is
      // the canonical counter — `activeRoomCount ===
      // roomCount` is the "all pre-arrival" invariant).
      const cancelledCount = existingChildren.filter(
        (child) => String(child.data.status || "") === "cancelled"
      ).length;
      const checkedInCount = existingChildren.filter(
        (child) => String(child.data.status || "") === "checked-in"
      ).length;
      if (cancelledCount > 0) {
        throw new Error("Reservation has cancelled rooms — staff must clear those before adding a new room.");
      }
      if (checkedInCount > 0) {
        throw new Error("Reservation has a checked-in room — the in-stay reschedule path applies to date changes for an existing room.");
      }
      // The new child's `reservationPosition` is the
      // current max + 1. The header's existing
      // children carry the sequence (the create
      // path writes them as 1..N); the new child
      // is N+1.
      const maxPosition = existingChildren.reduce(
        (max, child) => Math.max(max, Number(child.data.reservationPosition) || 0),
        0
      );
      const newPosition = maxPosition + 1;

      // 4. Read hotel config (for the rate lookup +
      // payment hold window) + the room-type entry.
      const hotelConfigDoc = await transaction.get(adminDb.collection("settings").doc("hotelConfig"));
      const hotelConfig = hotelConfigDoc.exists ? hotelConfigDoc.data() || {} : {};
      const roomTypesConfig: any[] = Array.isArray((hotelConfig as any).roomTypes)
        ? (hotelConfig as any).roomTypes
        : DEFAULT_ROOM_TYPES;
      const targetTypeEntry = roomTypesConfig.find(
        (entry: any) => String(entry.value) === targetRoomType
      );
      if (!targetTypeEntry) {
        throw new Error("Target room type is not configured.");
      }
      const typeBaseRate = Number(targetTypeEntry.pricePerNight) || 0;
      const typeWeekendRate = Number(targetTypeEntry.weekendRate) || typeBaseRate;

      // Per EXB-10 (2026-08-01, per decision #157): the
      // hotel-wide rollaway-bed inventory check. Same
      // shape as the create / walkin / reschedule paths.
      // The candidate query reads every `ROOM_OCCUPYING_STATUSES`
      // booking with `extraBedCount > 0` (the in-memory
      // date-overlap filter is in the helper) and the
      // in-use sum includes the reservation's existing
      // children (they're already in the bookings
      // collection, their beds are already consumed, and
      // the new child shares the header's dates so the
      // overlap is automatic). The new child is NOT yet
      // a doc — it's being created in this transaction
      // — so no `excludeBookingId` is needed. `0
      // inventory` short-circuits to `ok: true` so the
      // historical "any number" behavior is preserved
      // when the field is absent (legacy / freshly
      // bootstrapped projects). Pre-v0.264.8 the
      // add-room path silently skipped this check —
      // the desk could add a room with extra beds that
      // exceeded the hotel's rollaway inventory.
      if (extraBedCount > 0) {
        const addRoomExtraBedOverlapQuery = adminDb.collection("bookings")
          .where("status", "in", ROOM_OCCUPYING_STATUSES);
        const addRoomExtraBedOverlapSnapshot = await transaction.get(addRoomExtraBedOverlapQuery);
        const addRoomExtraBedInUse = countExtraBedsInUse(
          addRoomExtraBedOverlapSnapshot.docs.map((d) => ({ id: d.id, ...d.data() })),
          headerCheckIn,
          headerCheckOut
        );
        const addRoomInventoryResult = checkExtraBedInventory(
          Math.max(0, Number(hotelConfig.extraBedInventory) || 0),
          addRoomExtraBedInUse,
          extraBedCount
        );
        if (!addRoomInventoryResult.ok) {
          throw new Error(
            `Not enough extra persons: ${addRoomExtraBedInUse} already booked across overlapping stays + ${extraBedCount} requested = ${addRoomExtraBedInUse + extraBedCount}, but the hotel only has ${hotelConfig.extraBedInventory} rollaway bed(s) in inventory.`
          );
        }
      }

      // 5. Compute the per-line pricing for the new
      // child. Per MRB-08: corporate rates apply at
      // the room-type level (the negotiated rate or
      // the standard `corporateRate` fallback). Per
      // the public create + walkin surfaces.
      const isCorporateReservation = Boolean(reservation.isCorporate);
      const corporateCode = String(reservation.corporateCode || "").trim().toUpperCase();
      const perRoomTypeCorporateRate = (() => {
        if (!isCorporateReservation) return 0;
        const negotiatedRate = corporateCode && Array.isArray((targetTypeEntry as any).corporateRateByCode)
          ? Number((targetTypeEntry as any).corporateRateByCode[corporateCode]) || 0
          : 0;
        return negotiatedRate > 0
          ? negotiatedRate
          : Number(targetTypeEntry.corporateRate) || 0;
      })();
      const activeBaseRate = perRoomTypeCorporateRate > 0
        ? perRoomTypeCorporateRate
        : typeBaseRate;
      const activeWeekendRate = perRoomTypeCorporateRate > 0
        ? perRoomTypeCorporateRate
        : typeWeekendRate;

      // Per H-01 (corporate booking audit 2026-08-10):
      // the previous add-room path derived the corporate
      // code's `usageCount` delta from the reservation
      // header's `corporateUsageCount` — a field that
      // does not exist on the reservation doc. The real
      // counter lives on `corporateCodes/{code}`. The
      // buggy shape silently wrote `usageCount: 1` to
      // the corporateCodes doc on every add-room,
      // resetting the real counter and breaking the
      // cap check on the create path. The fix reads
      // the corporateCodes doc HERE (before the writes
      // begin at step 9, per FOL-03's reads-before-
      // writes rule) and stashes the snapshot for the
      // deferred `corporateUsageUpdate` write below.
      let corporateCodeDocForUpdate: any = null;
      if (isCorporateReservation && corporateCode) {
        const corpRef = adminDb.collection("corporateCodes").doc(corporateCode);
        corporateCodeDocForUpdate = await transaction.get(corpRef);
      }

      const seasonalRateOverrides = normalizeSeasonalRateOverrides((hotelConfig as any).seasonalRateOverrides || []);
      const roomBreakdown = calculateSeasonalAwareRoomBreakdown({
        checkIn: headerCheckIn,
        checkOut: headerCheckOut,
        roomType: targetRoomType,
        baseRate: activeBaseRate,
        weekendRate: activeWeekendRate,
        seasonalRateOverrides
      });
      const roomTotal = roomBreakdown.roomSubtotal;

      // Per BR-08 (decision #238, 2026-10-14 — close-out): the
      // legacy flat-rate `breakfastRate × numGuests × numNights`
      // derivation is gone. The "add room to reservation"
      // transaction reads the snapshotted
      // `reservation.breakfastTotal` directly (or 0 when no
      // selections are present). The per-room breakfast
      // data is carried by `breakfastSelections` (stamped
      // onto the booking doc when the room is created).
      const breakfastTotal = Number((reservation as any).breakfastTotal) || 0;
      const extraBedRate = Number(targetTypeEntry.extraBedRate) || 0;
      const extraBedTotal = extraBedCount > 0
        ? extraBedCount * extraBedRate * headerNumNights
        : 0;
      const subtotal = roomTotal + breakfastTotal + extraBedTotal;

      // 6. Apply the discount chain. Per DSC-01..05 +
      // CVQ-06: the chain routes through the shared
      // `calculateDiscountChain` helper. Per-child
      // senior + voucher; the corporate code is the
      // reservation-level path (it already
      // discounted the per-room rate via the
      // `perRoomTypeCorporateRate` selection above).
      const discountType = requestedDiscountType || "";
      const discountPct = discountType === "senior" || discountType === "pwd" ? 20 : 0;
      const seniorPwdDiscount = Math.round(
        calculatePercentDiscount(subtotal, discountPct)
      );
      const afterSeniorPwd = subtotal - seniorPwdDiscount;
      const voucherBase = calculateVoucherBase(subtotal, seniorPwdDiscount);

      let voucherDiscount = 0;
      let voucherUsageUpdate: { ref: any; data: any } | null = null;
      const formattedVoucherCode = String(requestedVoucherCode || "").trim().toUpperCase();
      if (formattedVoucherCode) {
        const voucherRef = adminDb.collection("vouchers").doc(formattedVoucherCode);
        const voucherDoc = await transaction.get(voucherRef);
        if (!voucherDoc.exists) {
          throw new Error("Voucher not found.");
        }
        const vData = voucherDoc.data() || {};
        if (!vData.isActive) {
          throw new Error("Voucher is inactive.");
        }
        // Per MRB-09: a percentage voucher applies
        // once per eligible line. A flat voucher
        // applies once per reservation (capped at the
        // remaining subtotal). For add-room v1, a
        // voucher applied to the new child is treated
        // as a per-line flat-equivalent (a single
        // share of the flat value, since the new
        // child is a single line). Per-child
        // percentage vouchers apply to the new
        // child's eligible subtotal.
        if (vData.discountType === "percent") {
          const applicable = (vData.applicableRoomTypes?.length ?? 0) === 0
            || (vData.applicableRoomTypes || []).includes(targetRoomType);
          if (!applicable) {
            throw new Error("Voucher is not applicable to the target room type.");
          }
          voucherDiscount = Math.round(
            calculateVoucherDiscount({
              discountType: "percent",
              discountValue: Number(vData.discountValue) || 0
            }, voucherBase)
          );
        } else {
          // Flat voucher: per MRB-09 the voucher
          // applies once per reservation. If the
          // header already had the same voucher
          // applied, this is a second application
          // (the new child is a new line). For
          // MRB-14 v1 the desk can apply a flat
          // voucher to the new child only by
          // re-submitting the original code; we
          // accept a single share (the full flat
          // value) here for the new child. The
          // per-child share is the simpler v1
          // contract — a future MRB-14.1 can
          // distribute across children.
          voucherDiscount = Math.min(
            Math.round(calculateVoucherDiscount({
              discountType: "flat",
              discountValue: Number(vData.discountValue) || 0
            }, voucherBase)),
            afterSeniorPwd
          );
        }
        const capOk = vData.usageCap == null
          || Number(vData.usageCount || 0) + 1 <= Number(vData.usageCap);
        if (!capOk) {
          throw new Error("Voucher is at its usage cap.");
        }
        voucherUsageUpdate = {
          ref: voucherRef,
          data: { usageCount: Number(vData.usageCount || 0) + 1, updatedAt: new Date() }
        };
      }

      // 7. The optional `totalPriceOverride` (manual
      // front-desk rate). When present, the new
      // child's `subtotal` is overridden; the
      // `deductionNet` collapses to 0 (manual rate
      // means no senior/voucher chain — the
      // override IS the total).
      const hasManualOverride = totalPriceOverride !== undefined && totalPriceOverride !== null;
      const manualSubtotal = hasManualOverride ? Math.round(Number(totalPriceOverride)) : 0;
      const finalSubtotal = hasManualOverride ? manualSubtotal : subtotal;
      const finalVoucherDiscount = hasManualOverride ? 0 : voucherDiscount;
      const finalSeniorDiscount = hasManualOverride ? 0 : seniorPwdDiscount;
      const finalTotalPrice = Math.max(0, finalSubtotal - finalSeniorDiscount - finalVoucherDiscount);

      // 8. Per MRB-11 (2026-08-03, per decision #177):
      // the stored per-stream revenue allocation.
      // Per-stream values are GROSS (pre-deduction);
      // `deductionNet` is the single line for senior
      // + voucher deductions. The invariant
      // `room + breakfast + addOn - deduction === finalTotalPrice`
      // holds by construction.
      const newChildRevenueAllocation = assertBookingRevenueAllocationInvariant(
        {
          roomNet: hasManualOverride ? finalSubtotal : roomTotal,
          breakfastNet: hasManualOverride ? 0 : breakfastTotal,
          addOnNet: hasManualOverride ? 0 : extraBedTotal,
          deductionNet: hasManualOverride ? 0 : (seniorPwdDiscount + voucherDiscount),
          totalNet: finalTotalPrice
        },
        finalTotalPrice
      );

      // 9. Mint the booking ref. Per H3 (hardening
      // batch 2026-06-26): sequence width is 5
      // digits. Per MRB-06 Phase 2: every room stay
      // is its own booking with its own guest-facing
      // reference. The counter is per-day.
      const { todayStr: counterDay, todayCompact } = getManilaDateInfo();
      const counterRef = adminDb.collection("counters").doc(`bookings-${counterDay}`);
      const counterDoc = await transaction.get(counterRef);
      const nextSequence = counterDoc.exists ? (counterDoc.data()?.count || 0) + 1 : 1;
      transaction.set(counterRef, { count: nextSequence, updatedAt: new Date() }, { merge: true });
      const bookingId = parsedAddRoom.data.requestFingerprint
        ? `add-room-${reservationId}-${roomId}-${String(parsedAddRoom.data.requestFingerprint).slice(0, 16)}`
        : `add-room-${reservationId}-${roomId}-${nextSequence}-${Date.now()}`;
      const newBookingRefValue = generateBookingRef("SI", headerCheckIn, nextSequence);

      // 10. Compose the new booking doc. Mirrors the
      // per-child write in the create + walkin paths.
      // Per the intercom-verify-guest permanent fix
      // extension (2026-08-21, add-room-to-reservation):
      // derive the structured first/last name from
      // `reservation.leadGuestDetails` when present (the
      // online + walk-in paths now write it), with a
      // documented legacy split-on-whitespace fallback for
      // reservations created before the fix landed. The
      // structured `guestDetails` is persisted on every
      // new child doc so the intercom verifier has a real
      // `lastName` to match — never a silent fallback.
      const leadDetails = (reservation as any).leadGuestDetails
        && typeof (reservation as any).leadGuestDetails === "object"
          ? (reservation as any).leadGuestDetails
          : {};
      let firstName = String(leadDetails.firstName || "").trim();
      let lastName = String(leadDetails.lastName || "").trim();
      const leadGuestName = String(reservation.leadGuestName || "").trim();
      if (!firstName || !lastName) {
        // Legacy fallback: split the concatenated
        // `reservation.leadGuestName`. Approximate for
        // compound given names — documented as best
        // effort until the reservation is re-created
        // through a fixed flow.
        const parts = leadGuestName.split(/\s+/).filter(Boolean);
        if (!firstName) firstName = parts[0] || "";
        if (!lastName) lastName = parts.length > 1 ? parts.slice(1).join(" ") : "";
      }
      const newBookingDoc = {
        id: bookingId,
        bookingRef: newBookingRefValue,
        reservationId,
        reservationRef: String(reservation.reservationRef || ""),
        reservationPosition: newPosition,
        reservationRoomCount: existingChildren.length + 1,
        roomId: String(roomId),
        roomNumber: String(targetRoom.roomNumber || ""),
        roomType: targetRoomType,
        guestName: leadGuestName,
        guestDetails: {
          firstName,
          lastName,
          email: String(reservation.leadGuestEmail || "").trim().toLowerCase(),
          phone: String(reservation.leadGuestPhone || "").trim()
        },
        guestEmail: String(reservation.leadGuestEmail || "").trim().toLowerCase(),
        guestPhone: String(reservation.leadGuestPhone || "").trim(),
        numGuests: numAdults + numChildren,
        numAdults,
        numChildren,
        extraBedCount,
        extraBedRate,
        extraBedTotal,
        // Per CHD-10 (2026-07-31, per CVQ-01): the
        // snapshotted `breakfastIncludesChildren`
        // value the new child inherits from the
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the legacy `breakfastIncludesChildren: boolean`
        // flat-rate field is removed. The "include
        // children in breakfast" toggle is gone (every
        // guest is an ordinary meal slot in the new
        // `breakfastSelections` map — no parent /
        // children distinction). The add-room path
        // doesn't expose the toggle (a future UX work
        // item, per the EXB-12 spec) — the new child
        // carries no legacy `breakfastIncludesChildren`
        // field; the per-meal math runs through the new
        // `breakfastSelections` picker instead.
        checkIn: Timestamp.fromDate(headerCheckIn),
        checkOut: Timestamp.fromDate(headerCheckOut),
        numNights: headerNumNights,
        ratePerNight: headerNumNights > 0 ? Math.round((hasManualOverride ? finalSubtotal : roomTotal) / headerNumNights) : (hasManualOverride ? finalSubtotal : roomTotal),
        totalPrice: finalTotalPrice,
        originalTotalPrice: subtotal,
        discountType,
        discountPct,
        discountIdPhotoUrl: null,
        discountIdPhotoPath: null,
        discountVerified: Boolean(discountType),
        discountVerifiedBy: discountType ? (req.staff?.uid || "staff") : null,
        discountRejected: false,
        discountRejectedBy: null,
        discountRejectionReason: "",
        voucherCode: formattedVoucherCode,
        voucherDiscount: finalVoucherDiscount,
        isCorporate: isCorporateReservation,
        corporateCode,
        companyName: String(reservation.companyName || "").trim(),
        specialRequests: "",
        status: "confirmed",
        paymentMethod: String(reservation.paymentMethod || "pay-at-hotel").trim(),
        paymentProofUrl: reservation.paymentProofUrl ?? null,
        paymentProofPath: reservation.paymentProofPath ?? null,
        lookupToken: generateLookupToken(),
        source: String(reservation.source || "online").trim(),
        notes: "Room added via staff add-room action.",
        memberId: reservation.memberId ?? null,
        pointsRedeemed: 0,
        pointsRedeemedValue: 0,
        pointsRedeemedBy: null,
        pointsRedeemedAt: null,
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the legacy `hasBreakfast: boolean` +
        // `breakfastRate: number` flat-rate fields are
        // removed from the booking-doc write. The new
        // child carries `breakfastTotal: number` (the
        // sum of `breakfastSelections[key].price`) —
        // any breakfast that the staff add-room path
        // brings in is added via the new per-meal
        // picker, not a legacy boolean toggle.
        breakfastTotal,
        reminderSentAt: null,
        guestIdPhotoUrl: null,
        handledBy: req.staff?.uid || "staff",
        cancellationReason: "",
        cancelledAt: null,
        cancelledBy: null,
        cancellationSource: null,
        cancellationLiability: null,
        createdAt: new Date(),
        breakfastSelections: {},
        breakfastServed: {},
        rateBreakdown: buildRateBreakdown({
          roomLines: roomBreakdown.roomLines,
          roomSubtotal: hasManualOverride ? finalSubtotal : roomTotal,
          breakfastTotal: hasManualOverride ? 0 : breakfastTotal,
          extraBedTotal: hasManualOverride ? 0 : extraBedTotal,
          extraBedCount,
          extraBedRate,
          discountType,
          discountPct,
          voucherDiscount: finalVoucherDiscount,
          memberDiscountPct: 0,
          finalTotal: finalTotalPrice
        }),
        revenueAllocation: newChildRevenueAllocation,
        holdExpiresAt: reservation.holdExpiresAt ?? null,
        // Per ETR-23 (2026-11-19): the new child INHERITS the
        // reservation's classification.
        //
        // This path builds the child doc field by field (it does not
        // copy the parent), so without this the added room would be
        // UNSTAMPED: invisible to the run's cleanup (the manifest
        // queries `bookings.where("testRunId" == runId)`), visible
        // as a live booking, and counted as revenue. A child of a
        // tagged reservation must be tagged with the SAME run.
        //
        // An untagged parent yields an untagged child ON PURPOSE:
        // tagging one child of a live reservation would let the
        // cleanup delete a REAL guest's room out of a live
        // reservation. The classification follows the reservation,
        // so a reservation is never split across the cleanup
        // boundary.
        ...(reservation.isTestData === true
          ? {
              isTestData: true,
              testRunId: reservation.testRunId || null,
              testRunName: String(reservation.testRunName || ""),
              testRunEnvironment: reservation.testRunEnvironment === "staging" ? "staging" : "production"
            }
          : {}),
        updatedAt: new Date()
      };
      const newBookingRefDoc = adminDb.collection("bookings").doc(bookingId);

      // Per ATR-02 (2026-11-21, `plan/features/AUDIT-TRAIL.md`): the
      // forensic audit row for the added room. The staff added a ROOM
      // to an existing reservation, which creates a new child
      // booking — so the row targets the NEW booking and records the
      // stay facts (no guest personal data).
      //
      // The action is `bookings.update`: the closed vocabulary has no
      // plain "bookings.create", and `bookings.create-walkin` is
      // specifically the walk-in surface.
      const auditEntry = buildServerAuditEntry({
        actor: auditActor,
        action: "bookings.update",
        targetId: bookingId,
        targetLabel: `${newBookingRefValue}`,
        before: null,
        after: {
          status: "confirmed",
          roomId: String(roomId),
          roomNumber: String(targetRoom.roomNumber || ""),
          roomType: targetRoomType,
          checkIn: headerCheckIn.toISOString(),
          checkOut: headerCheckOut.toISOString(),
          numGuests: numAdults + numChildren,
          totalPrice: finalTotalPrice,
          reservationId
        },
        changedFields: [
          "status",
          "roomId",
          "roomNumber",
          "roomType",
          "checkIn",
          "checkOut",
          "numGuests",
          "totalPrice",
          "reservationId",
          "reservationPosition",
          "createdAt",
          "updatedAt"
        ],
        timestamp: now
      });
      if (auditEntry) stageServerAuditRow(transaction, auditEntry);

      transaction.set(newBookingRefDoc, newBookingDoc);
      newBookingId = bookingId;
      newBookingRef = newBookingRefValue;
      fullBookingForEmail = {
        ...newBookingDoc,
        id: bookingId,
        bookingId
      };

      // 11. Update the reservation header. Counters
      // + totals + aggregate allocation +
      // `actualDateRange` (recomputed, but
      // `isDivergent` stays `false` because the new
      // child shares the header's dates — the
      // recompute is still done because the children
      // set changed and the admin surfaces read
      // `actualDateRange.earliestCheckIn` /
      // `latestCheckOut` to render the dates).
      const newSubtotal = Number(reservation.subtotal || 0) + subtotal;
      const newTotalPrice = Number(reservation.totalPrice || 0) + finalTotalPrice;
      const newAggregateRevenueAllocation = (() => {
        const existingAlloc = (reservation as any).aggregateRevenueAllocation;
        // Per the P1 revenue-reporting audit (2026-10-22): the
        // aggregate's total is the RESERVATION's billed total
        // (`newTotalPrice`) — the same number the header
        // persists as its `totalPrice`. The legacy branch (a
        // pre-MRB-11 reservation with no stored aggregate)
        // attributes the reservation's existing total to the
        // room stream — the same assumption the legacy revenue
        // heuristic makes — so the per-stream sum still ties to
        // the billed total.
        const baseRoomNet = existingAlloc
          ? Number(existingAlloc.roomNet || 0)
          : Number(reservation.totalPrice || 0);
        const baseBreakfastNet = existingAlloc
          ? Number(existingAlloc.breakfastNet || 0)
          : 0;
        const baseAddOnNet = existingAlloc
          ? Number(existingAlloc.addOnNet || 0)
          : 0;
        // Per MRB-11b (QA pass 2026-10-25): the existing children's
        // allocations already carry the BR-12 other add-ons (they sit on
        // top of the room bill), so the reservation's aggregate total is
        // the SUM of the children's totals — not the header's room-bill
        // `totalPrice`. Using the header's figure here would have
        // absorbed the other add-ons into `deductionNet` as if they were
        // a discount.
        const baseTotalNet = existingAlloc
          ? Number(existingAlloc.totalNet || 0)
          : Number(reservation.totalPrice || 0);
        const roomNet = baseRoomNet + newChildRevenueAllocation.roomNet;
        const breakfastNet = baseBreakfastNet + newChildRevenueAllocation.breakfastNet;
        const addOnNet = baseAddOnNet + newChildRevenueAllocation.addOnNet;
        const grossTotal = roomNet + breakfastNet + addOnNet;
        const totalNet = baseTotalNet + newChildRevenueAllocation.totalNet;
        return assertBookingRevenueAllocationInvariant(
          {
            roomNet,
            breakfastNet,
            addOnNet,
            // The deduction is the difference between the gross
            // streams and the billed total, so the per-stream
            // sum always ties to the total the header persists
            // (in the normal case this is byte-identical to
            // `existing.deductionNet + newChild.deductionNet`).
            deductionNet: grossTotal - totalNet,
            totalNet
          },
          totalNet
        );
      })();
      const newChildrenDates = [
        ...existingChildren.map((child) => ({
          checkIn: child.data.checkIn,
          checkOut: child.data.checkOut
        })),
        { checkIn: headerCheckIn, checkOut: headerCheckOut }
      ];
      const newActualDateRange = computeReservationActualDateRange(
        headerCheckIn,
        headerCheckOut,
        newChildrenDates
      );
      // Per MRB-08: corporate `usageCount` is per
      // reservation, but the cap arithmetic counts
      // N rooms = N uses. Adding a room increments
      // by 1. Vouchers are per-child (the new
      // child's `voucherUsageUpdate` already
      // handled the increment above).
      //
      // Per H-01 (corporate booking audit 2026-08-10):
      // the corporateCodes doc snapshot was read earlier
      // in this transaction (step 5, before any writes,
      // per FOL-03). The increment reads from that
      // snapshot, NOT from the reservation header (which
      // has no `corporateUsageCount` field) — mirrors
      // the create-path pattern at `bookings.ts:2271-2277`
      // and the cancel-path pattern at
      // `bookings.ts:5788-5792`. If the corporateCodes
      // doc was deleted between create and now, we no-op
      // (mirror the cancel path's `cpDoc.exists` guard).
      const corporateUsageUpdate: { ref: any; data: any } | null = (() => {
        if (!isCorporateReservation || !corporateCode) return null;
        if (!corporateCodeDocForUpdate || !corporateCodeDocForUpdate.exists) return null;
        const corpData = corporateCodeDocForUpdate.data() || {};
        const corpRef = adminDb.collection("corporateCodes").doc(corporateCode);
        return {
          ref: corpRef,
          data: {
            usageCount: (Number(corpData.usageCount) || 0) + 1,
            updatedAt: new Date()
          }
        };
      })();
      // Per BAR-02 (2026-08-08, per decision #203):
      // `roomCount` and `activeRoomCount` are no
      // longer written to the reservation header on
      // add-room. Consumers derive them at read time.
      // The real denormalized header values
      // (`subtotal` / `totalPrice` /
      // `aggregateRevenueAllocation` /
      // `actualDateRange`) stay — those are not pure
      // projections.
      updatedHeader = {
        subtotal: newSubtotal,
        totalPrice: newTotalPrice,
        aggregateRevenueAllocation: newAggregateRevenueAllocation,
        actualDateRange: newActualDateRange,
        updatedAt: new Date()
      };
      transaction.update(reservationRef, updatedHeader);
      if (voucherUsageUpdate) {
        transaction.update(voucherUsageUpdate.ref, voucherUsageUpdate.data);
      }
      if (corporateUsageUpdate) {
        transaction.update(corporateUsageUpdate.ref, corporateUsageUpdate.data);
      }
    });

    // 12. Email — `booking-rescheduled` action fires
    // after the commit. The reservation-scope view
    // carries the new room; the subject reads
    // "Reservation updated: R-… (N rooms)" via the
    // existing template.
    //
    // Per RSQ-01 (2026-11-19): the same `emailQueued`
    // flag the reschedule path returns. The pre-fix shape
    // swallowed the failure into `console.error` and the
    // desk never learned the guest was not told about the
    // added room.
    let emailQueued = true;
    if (fullBookingForEmail) {
      try {
        await sendBookingTrigger("booking-rescheduled", fullBookingForEmail);
      } catch (emailErr) {
        emailQueued = false;
        console.error("Failed to send add-room email:", emailErr);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        bookingId: newBookingId,
        bookingRef: newBookingRef,
        reservationId,
        reservationRef: updatedHeader?.reservationRef || null,
        // Per RSQ-01 (2026-11-19): the desk branches its
        // toast on this flag.
        emailQueued
      }
    });
  } catch (error: any) {
    if (error?.message === "RESERVATION_NOT_FOUND") {
      return res.status(404).json({ success: false, error: "Reservation not found." });
    }
    return res.status(400).json({ success: false, error: error?.message || "Failed to add room." });
  }
}
