export type CancellationPenaltyMode = "percentage" | "nights";

export const GUEST_CANCELLATION_ENABLED_DEFAULT = true;

export function normalizeGuestCancellationEnabled(raw: unknown): boolean {
  if (raw === false) return false;
  if (raw === true) return true;
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "false") return false;
    if (normalized === "true") return true;
  }
  return GUEST_CANCELLATION_ENABLED_DEFAULT;
}

export function normalizeCancellationPenaltyMode(raw: unknown): CancellationPenaltyMode {
  if (typeof raw === "string" && raw.trim().toLowerCase() === "nights") {
    return "nights";
  }
  return "percentage";
}

export function normalizeCancellationPenaltyNights(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(30, Math.floor(n));
}

/**
 * Build a human-readable live cancellation policy preview string from
 * the configured Settings values.
 */
export function buildLiveCancellationPolicyText(params: {
  cutoffHours: number;
  penaltyMode: CancellationPenaltyMode;
  refundPctBefore: number;
  refundPctAfter: number;
  penaltyNightsAfter: number;
}): string {
  const safeHours = Math.max(0, Math.floor(Number(params.cutoffHours) || 0));
  const cutoffLabel =
    safeHours >= 24 && safeHours % 24 === 0
      ? `${safeHours / 24} day${safeHours / 24 === 1 ? "" : "s"} (${safeHours} hours)`
      : `${safeHours} hour${safeHours === 1 ? "" : "s"}`;
  const beforeLabel =
    params.refundPctBefore >= 100
      ? "a full refund"
      : params.refundPctBefore <= 0
        ? "no refund"
        : `a ${params.refundPctBefore}% refund`;

  if (params.penaltyMode === "nights") {
    const nights = normalizeCancellationPenaltyNights(params.penaltyNightsAfter);
    const nightsLabel = `${nights}-night`;
    return `Cancellations made ${cutoffLabel} or more before check-in are eligible for ${beforeLabel}. Cancellations within ${cutoffLabel} of check-in incur a ${nightsLabel} room-rate charge per cancelled room (up to the amount paid).`;
  }

  const afterLabel =
    params.refundPctAfter <= 0
      ? "non-refundable"
      : `eligible for a ${params.refundPctAfter}% refund`;
  return `Cancellations made ${cutoffLabel} or more before check-in are eligible for ${beforeLabel}. Cancellations within ${cutoffLabel} of check-in are ${afterLabel}. No-shows will be charged the full booking amount.`;
}

export interface CancellationPolicySnapshot {
  cutoffHours: number;
  refundPctBefore: number;
  refundPctAfter: number;
  /** Per Addendum No. 1 (#4, 2026-12): `"percentage"` (default) or `"nights"`. */
  penaltyMode?: CancellationPenaltyMode;
  /** Per Addendum No. 1 (#4, 2026-12): nights charged when `penaltyMode === "nights"` (default 1). */
  penaltyNightsAfter?: number;
  policyText: string;
  scheduledCheckInTime: string; // The check-in ISO timestamp (UTC)
  source: "settings" | "corporate-override" | "legacy-fallback";
}

export interface CancellationEvaluation {
  refundPct: number;
  isBeforeCutoff: boolean;
  cutoffTimeMs: number;
  hoursRemaining: number;
  policySource: "settings" | "corporate-override" | "legacy-fallback";
}

export function parseCheckInTime(timeStr: string): { hours: number; minutes: number } {
  const normalized = timeStr.trim().toLowerCase();

  // Try 12h or 24h with colon: e.g. "14:00" or "2:00 PM"
  let match = normalized.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/);
  if (match) {
    let hours = parseInt(match[1]);
    const minutes = parseInt(match[2]);
    const ampm = match[3];
    if (ampm === "pm" && hours < 12) {
      hours += 12;
    } else if (ampm === "am" && hours === 12) {
      hours = 0;
    }
    return { hours, minutes };
  }

  // Try 12h without colon: e.g. "2 PM" or "12 am"
  match = normalized.match(/^(\d{1,2})\s*(am|pm)$/);
  if (match) {
    let hours = parseInt(match[1]);
    const ampm = match[2];
    if (ampm === "pm" && hours < 12) {
      hours += 12;
    } else if (ampm === "am" && hours === 12) {
      hours = 0;
    }
    return { hours, minutes: 0 };
  }

  // Default fallback to 14:00
  return { hours: 14, minutes: 0 };
}

function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const representedAsUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second)
  );
  const instantWithoutMilliseconds = Math.floor(date.getTime() / 1000) * 1000;
  return representedAsUtc - instantWithoutMilliseconds;
}

export function getCheckInInstant(dateKey: string, timeStr: string, timeZone: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  const { hours, minutes } = parseCheckInTime(timeStr);
  const targetWallClock = Date.UTC(year, month - 1, day, hours, minutes, 0, 0);
  let instant = targetWallClock;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const offset = timeZoneOffsetMs(new Date(instant), timeZone);
    const next = targetWallClock - offset;
    if (next === instant) break;
    instant = next;
  }
  return new Date(instant);
}

export function getLegacyCancellationPolicy(): string {
  return "Cancellations made 48 hours or more before check-in are eligible for a full refund. Cancellations within 48 hours of check-in are non-refundable. No-shows will be charged the full booking amount.";
}

export function evaluateCancellation(
  cancellationTime: Date | number,
  snapshot: CancellationPolicySnapshot | null | undefined,
  fallbackContext?: {
    checkInDateKey: string; // YYYY-MM-DD
    checkInTime?: string;   // e.g. "14:00"
    timeZone?: string;      // e.g. "Asia/Manila"
  }
): CancellationEvaluation {
  const cancellationMs = typeof cancellationTime === "number" ? cancellationTime : cancellationTime.getTime();

  const cutoffHours = snapshot?.cutoffHours ?? 48;
  const refundPctBefore = snapshot?.refundPctBefore ?? 100;
  const refundPctAfter = snapshot?.refundPctAfter ?? 0;
  const policySource = snapshot?.source ?? "legacy-fallback";

  let checkInMs: number;
  if (snapshot?.scheduledCheckInTime) {
    checkInMs = new Date(snapshot.scheduledCheckInTime).getTime();
  } else if (fallbackContext?.checkInDateKey) {
    checkInMs = getCheckInInstant(
      fallbackContext.checkInDateKey,
      fallbackContext.checkInTime || "14:00",
      fallbackContext.timeZone || "Asia/Manila"
    ).getTime();
  } else {
    checkInMs = Date.now();
  }

  const hoursRemaining = (checkInMs - cancellationMs) / (1000 * 60 * 60);
  const isBeforeCutoff = hoursRemaining >= cutoffHours;
  const cutoffTimeMs = checkInMs - (cutoffHours * 60 * 60 * 1000);
  const refundPct = isBeforeCutoff ? refundPctBefore : refundPctAfter;

  return {
    refundPct,
    isBeforeCutoff,
    cutoffTimeMs,
    hoursRemaining,
    policySource
  };
}

export function createCancellationPolicySnapshot(params: {
  websiteContent: {
    cancellationCutoffHours?: number;
    cancellationRefundPctBefore?: number;
    cancellationRefundPctAfter?: number;
    cancellationPenaltyMode?: CancellationPenaltyMode;
    cancellationPenaltyNightsAfter?: number;
    cancellationPolicy?: string;
  };
  hotelConfig: {
    checkInTime?: string;
    timezone?: string;
  };
  checkInDateKey: string; // YYYY-MM-DD
  corporateCodeData?: {
    cancellationCutoffHours?: number | null;
    cancellationRefundPctBefore?: number | null;
    cancellationRefundPctAfter?: number | null;
    cancellationPolicyText?: string | null;
  } | null;
}): CancellationPolicySnapshot {
  const tz = params.hotelConfig.timezone || "Asia/Manila";
  const stdCheckInTime = params.hotelConfig.checkInTime || "14:00";
  const checkInInstant = getCheckInInstant(params.checkInDateKey, stdCheckInTime, tz);

  let cutoffHours = typeof params.websiteContent.cancellationCutoffHours === "number"
    ? params.websiteContent.cancellationCutoffHours
    : 48;
  let refundPctBefore = typeof params.websiteContent.cancellationRefundPctBefore === "number"
    ? params.websiteContent.cancellationRefundPctBefore
    : 100;
  let refundPctAfter = typeof params.websiteContent.cancellationRefundPctAfter === "number"
    ? params.websiteContent.cancellationRefundPctAfter
    : 0;
  let penaltyMode: CancellationPenaltyMode = normalizeCancellationPenaltyMode(
    params.websiteContent.cancellationPenaltyMode
  );
  let penaltyNightsAfter = normalizeCancellationPenaltyNights(
    params.websiteContent.cancellationPenaltyNightsAfter
  );
  const hasConfiguredPolicyFields =
    typeof params.websiteContent.cancellationCutoffHours === "number" ||
    typeof params.websiteContent.cancellationRefundPctBefore === "number" ||
    typeof params.websiteContent.cancellationRefundPctAfter === "number" ||
    params.websiteContent.cancellationPenaltyMode === "nights";
  let policyText = params.websiteContent.cancellationPolicy
    || (hasConfiguredPolicyFields
      ? buildLiveCancellationPolicyText({
          cutoffHours,
          penaltyMode,
          refundPctBefore,
          refundPctAfter,
          penaltyNightsAfter
        })
      : getLegacyCancellationPolicy());
  let source: "settings" | "corporate-override" | "legacy-fallback" =
    params.websiteContent.cancellationPolicy || hasConfiguredPolicyFields
      ? "settings"
      : "legacy-fallback";

  if (params.corporateCodeData) {
    let hasOverride = false;
    const corp = params.corporateCodeData;
    if (typeof corp.cancellationCutoffHours === "number") {
      cutoffHours = corp.cancellationCutoffHours;
      hasOverride = true;
    }
    if (typeof corp.cancellationRefundPctBefore === "number") {
      refundPctBefore = corp.cancellationRefundPctBefore;
      hasOverride = true;
    }
    if (typeof corp.cancellationRefundPctAfter === "number") {
      refundPctAfter = corp.cancellationRefundPctAfter;
      hasOverride = true;
    }
    if (typeof corp.cancellationPolicyText === "string" && corp.cancellationPolicyText.trim()) {
      policyText = corp.cancellationPolicyText.trim();
      hasOverride = true;
    }
    if (hasOverride) {
      source = "corporate-override";
      penaltyMode = "percentage";
    }
  }

  return {
    cutoffHours,
    refundPctBefore,
    refundPctAfter,
    penaltyMode,
    penaltyNightsAfter,
    policyText,
    scheduledCheckInTime: checkInInstant.toISOString(),
    source
  };
}

// Per CRL-06 (2026-08-02, decisions #171–172):
// the cancellation preview helper. Given the looked-up
// booking + the cancellable-children set + the
// reservation's net-collected total (the caller passes
// the value `getReservationFolioSummary(...).paymentsTotal`,
// sign-aware — refunds are negative), return the
// per-scope `CancellationPreview` shape. The helper is
// pure: no Firestore / no I/O. The handler does the reads
// + the net-collected sum, then hands the precomputed
// values to this function.
//
// Worst-case semantics (per the CRL-06 spec body):
// the aggregate `refundPct` is the MINIMUM per-room
// `refundPct` across the cancellable children — the
// amount the staff can guarantee without an exception.
// A higher per-room refund (e.g. a corporate code that
// overrules the standard policy) is reflected in the
// per-room `refundPct` field so the staff can see the
// upside, but the aggregate is the floor.
//
// `staffProcessingRequired` is true when the policy
// refunds money AND the guest has paid. The destructive
// cancel never auto-refunds per CRL-04 — when both
// conditions are met, the staff must record a refund
// after the cancel commits (CRL-07's admin workflow).
//
// The helper accepts a `null` reservation for the
// legacy per-booking path (pre-MRB-01, no
// `reservationId`); the net-collected total is then
// the looked-up booking's own `paymentsTotal` (the
// caller resolves this from the legacy
// `bookings/{id}/payments` subcollection via the
// existing `getReservationFolioSummary` adapter).

export interface CancelPreviewChild {
  id: string;
  bookingRef: string;
  status: string;
  roomType: string;
  totalPrice: number;
  /** Per Addendum No. 1 (#4): optional nightly rate & stay length for night-based penalties. */
  ratePerNight?: number | null;
  firstNightRate?: number | null;
  numNights?: number | null;
  reservationPosition?: number | null;
  cancellationPolicySnapshot: CancellationPolicySnapshot | null;
}

export interface CancelPreviewInput {
  scope: "room" | "reservation";
  now: Date;
  lookedUpBooking: CancelPreviewChild;
  reservation: {
    id: string;
    reservationRef: string;
    totalPrice: number;
  } | null;
  cancellableChildren: CancelPreviewChild[];
  reservationNetCollected: number;
  /**
   * Subtotal used to allocate a shared reservation folio. For a
   * whole-reservation preview this equals the cancellable subtotal.
   * For a room preview it is the subtotal of every currently
   * cancellable sibling, preventing one room from inheriting the
   * reservation's entire collected balance.
   */
  allocationSubtotal?: number;
}

export function evaluateCancelPreview(input: CancelPreviewInput): {
  kind: "single" | "reservation";
  scope: "room" | "reservation";
  bookingRef: string;
  reservationRef: string | null;
  room: {
    bookingId: string;
    bookingRef: string;
    position: number | null;
    roomType: string;
    status: string;
    subtotal: number;
    netCollected: number;
    policyRefund: number;
    retainedAmount: number;
    refundPct: number;
    isBeforeCutoff: boolean;
    hoursRemaining: number;
  } | null;
  rooms: Array<{
    bookingId: string;
    bookingRef: string;
    position: number | null;
    roomType: string;
    status: string;
    subtotal: number;
    netCollected: number;
    policyRefund: number;
    retainedAmount: number;
    refundPct: number;
    isBeforeCutoff: boolean;
    hoursRemaining: number;
  }> | null;
  subtotal: number;
  netCollected: number;
  policyRefund: number;
  retainedAmount: number;
  staffProcessingRequired: boolean;
  cutoffHours: number;
  cutoffTimeMs: number;
  hoursRemaining: number;
  isBeforeCutoff: boolean;
  refundPct: number;
  penaltyMode: CancellationPenaltyMode;
  penaltyNightsAfter: number;
  policyText: string;
  policySource: "settings" | "corporate-override" | "legacy-fallback";
} {
  // Per-room evaluation. Each cancellable child gets its
  // own `evaluateCancellation(now, snapshot)` so the per-
  // room `refundPct` reflects the per-room snapshot
  // (corporate codes can overrule the standard policy
  // per-room, and that override must surface in the
  // per-room projection). The `reservationPosition` is
  // the 1-indexed position the create handler stamps
  // per MRB-01 — falls back to `null` for legacy null-
  // `reservationId` bookings.
  const evalRoom = (child: CancelPreviewChild) => {
    const evaluation = evaluateCancellation(
      input.now,
      child.cancellationPolicySnapshot,
      // The fallback `fallbackContext` is unused when
      // the snapshot is present; we still pass it for
      // the legacy null-snapshot case so a child without
      // a snapshotted policy (pre-CRL-05) still evaluates
      // against the standard 48h / 100% / 0% rules.
      {
        checkInDateKey: "",
        checkInTime: "14:00",
        timeZone: "Asia/Manila"
      }
    );
    const subtotal = Math.max(Number(child.totalPrice) || 0, 0);
    return {
      child,
      evaluation,
      subtotal
    };
  };

  // For "room" scope the looked-up booking is the only
  // cancellable child. For "reservation" scope the
  // cancellable set is the input's `cancellableChildren`
  // (the handler filtered the children to the cancellable
  // set using the CRL-03 status matrix).
  const children = input.scope === "room"
    ? [input.lookedUpBooking]
    : input.cancellableChildren;
  const roomRows = children.map(evalRoom);

  // Pro-rata net-collected attribution. The reservation
  // folio's `paymentsTotal` (sign-aware — refunds are
  // negative) is the single source of truth; a child's
  // share is its fraction of the cancellable subtotal.
  // For the legacy per-booking path the caller passes the
  // booking's own `paymentsTotal` as
  // `reservationNetCollected` and the attribution is
  // exact (the booking owns the entire ledger).
  const cancellableSubtotal = roomRows.reduce((sum, r) => sum + r.subtotal, 0);
  const allocationSubtotal = Math.max(
    Number(input.allocationSubtotal) || cancellableSubtotal,
    cancellableSubtotal
  );
  const availableNetCollected = Math.max(Number(input.reservationNetCollected) || 0, 0);
  const netCollectedByRoom = roomRows.map((r) => {
    if (allocationSubtotal === 0) return 0;
    return Math.round(
      (r.subtotal / allocationSubtotal) * availableNetCollected * 100
    ) / 100;
  });

  const perRoom = roomRows.map((r, idx) => {
    const netCollected = netCollectedByRoom[idx];
    const snapshot = r.child.cancellationPolicySnapshot;
    const penaltyMode = normalizeCancellationPenaltyMode(snapshot?.penaltyMode);
    const penaltyNightsAfter = normalizeCancellationPenaltyNights(snapshot?.penaltyNightsAfter);

    let policyRefund: number;
    let retainedAmount: number;
    let effectiveRefundPct = r.evaluation.refundPct;

    if (penaltyMode === "nights" && !r.evaluation.isBeforeCutoff) {
      // Per Addendum No. 1 (#4, 2026-12): N-night late cancellation charge
      // uses the first night's room rate (capped at child subtotal for
      // 1-night stays), and retains at most what the guest actually paid.
      const explicitFirstNight = Number(r.child.firstNightRate);
      const explicitRatePerNight = Number(r.child.ratePerNight);
      const explicitNights = Number(r.child.numNights);
      const firstNightRate =
        Number.isFinite(explicitFirstNight) && explicitFirstNight > 0
          ? explicitFirstNight
          : Number.isFinite(explicitRatePerNight) && explicitRatePerNight > 0
            ? explicitRatePerNight
            : Number.isFinite(explicitNights) && explicitNights > 0
              ? r.subtotal / explicitNights
              : r.subtotal;
      const penaltyAmount = Math.min(
        r.subtotal,
        Math.round(firstNightRate * penaltyNightsAfter * 100) / 100
      );
      retainedAmount = Math.round(Math.min(netCollected, penaltyAmount) * 100) / 100;
      policyRefund = Math.round(Math.max(0, netCollected - retainedAmount) * 100) / 100;
      effectiveRefundPct =
        netCollected > 0 ? Math.round((policyRefund / netCollected) * 10000) / 100 : 0;
    } else {
      // A refund can only return money the guest actually paid.
      // Applying the policy percentage to the room subtotal would
      // overstate liability for unpaid and partially-paid bookings.
      policyRefund = Math.round(netCollected * (r.evaluation.refundPct / 100) * 100) / 100;
      retainedAmount = Math.round((netCollected - policyRefund) * 100) / 100;
    }

    return {
      bookingId: r.child.id,
      bookingRef: r.child.bookingRef,
      position: r.child.reservationPosition ?? null,
      roomType: r.child.roomType,
      status: r.child.status,
      subtotal: r.subtotal,
      netCollected,
      policyRefund,
      retainedAmount,
      refundPct: effectiveRefundPct,
      isBeforeCutoff: r.evaluation.isBeforeCutoff,
      hoursRemaining: r.evaluation.hoursRemaining
    };
  });

  // Aggregate fields. For "room" scope the aggregate
  // is the per-room row; for "reservation" scope it's
  // the sum of the per-room rows. The aggregate
  // `refundPct` is the MINIMUM per-room `refundPct` —
  // the worst-case floor the staff can guarantee
  // without an exception (CRL-07). The aggregate
  // `policyText` + `cutoffHours` + `cutoffTimeMs` come
  // from the looked-up booking's snapshot (the
  // reservation's policy is the same across children
  // because every child snapshots the reservation's
  // policy at create time, and a corporate override
  // is per-reservation, not per-room).
  const aggregateSubtotal = cancellableSubtotal;
  const aggregateNetCollected = Math.round(
    netCollectedByRoom.reduce((sum, n) => sum + n, 0) * 100
  ) / 100;
  const aggregatePolicyRefund = perRoom.reduce((sum, r) => sum + r.policyRefund, 0);
  const aggregateRetained = Math.round((aggregateNetCollected - aggregatePolicyRefund) * 100) / 100;
  const aggregateRefundPct = perRoom.length > 0
    ? Math.min(...perRoom.map((r) => r.refundPct))
    : 0;
  // The first cancellable room's policy metadata is
  // representative — every child snapshots the same
  // reservation-level policy (corporate override or
  // settings snapshot). The per-room `refundPct` may
  // differ across rooms when the standard-vs-corporate
  // split exists, but the cutoff / cutoff time /
  // policy text are the same.
  const representativeEvaluation = roomRows[0]?.evaluation;

  // The destructive cancel never auto-refunds (CRL-04).
  // Staff processing is required when the policy
  // refunds money AND the guest has paid. The aggregate
  // net collected > 0 + aggregate policy refund > 0
  // is the right condition; partial-overlap cases
  // (refund > collected) collapse to "still need a
  // staff action to record what was actually refunded,
  // bounded by the collected amount".
  const staffProcessingRequired = aggregateNetCollected > 0 && aggregatePolicyRefund > 0;

  const isReservation = input.scope === "reservation" && input.reservation !== null;
  return {
    kind: isReservation ? "reservation" : "single",
    scope: input.scope,
    bookingRef: input.lookedUpBooking.bookingRef,
    reservationRef: input.reservation?.reservationRef ?? null,
    room: isReservation ? null : (perRoom[0] ?? null),
    rooms: isReservation ? perRoom : null,
    subtotal: Math.round(aggregateSubtotal * 100) / 100,
    netCollected: aggregateNetCollected,
    policyRefund: Math.round(aggregatePolicyRefund * 100) / 100,
    retainedAmount: aggregateRetained,
    staffProcessingRequired,
    cutoffHours: representativeEvaluation?.refundPct !== undefined
      ? (representativeEvaluation.cutoffTimeMs && input.lookedUpBooking.cancellationPolicySnapshot
          ? input.lookedUpBooking.cancellationPolicySnapshot.cutoffHours
          : 48)
      : 48,
    cutoffTimeMs: representativeEvaluation?.cutoffTimeMs ?? 0,
    hoursRemaining: representativeEvaluation?.hoursRemaining ?? 0,
    isBeforeCutoff: representativeEvaluation?.isBeforeCutoff ?? false,
    refundPct: aggregateRefundPct,
    penaltyMode: normalizeCancellationPenaltyMode(
      input.lookedUpBooking.cancellationPolicySnapshot?.penaltyMode
    ),
    penaltyNightsAfter: normalizeCancellationPenaltyNights(
      input.lookedUpBooking.cancellationPolicySnapshot?.penaltyNightsAfter
    ),
    policyText: input.lookedUpBooking.cancellationPolicySnapshot?.policyText ?? getLegacyCancellationPolicy(),
    policySource: representativeEvaluation?.policySource ?? "legacy-fallback"
  };
}

// Per CRL-07 (2026-08-03, per decision #173): the
// state machine for the durable refund-liability
// snapshot. Pure function — no Firestore, no React
// state, no async. The caller supplies the stored
// liability (read from the cancelled entity's
// `cancellationLiability` field) + the derived
// `processedAmount` (computed by summing the refunds
// subcollection — see `computeReservationProcessedRefund`
// in the server handler), and the helper returns the
// current state + the breakdown the admin UI renders.
//
// The five states (per the spec body):
//   - `not-required`: `policyRefund === 0`. Nothing to
//     refund, the hotel keeps everything (or the guest
//     paid nothing). No admin action required.
//   - `retained`: `approvedAmount < policyRefund` —
//     the admin applied an exception to reduce the
//     refund. The retention is `policyRefund -
//     approvedAmount` (the "extra we kept beyond what
//     the policy gave"). This state INCLUDES the
//     fully-processed exception case
//     (`processedAmount >= approvedAmount`); once
//     the reduced refund is fully paid out, the
//     exception stays visible in the state until a
//     later change moves it elsewhere.
//   - `pending-processing`: `approvedAmount ===
//     policyRefund` (no exception) AND
//     `processedAmount === 0`. Full policy refund
//     approved, nothing refunded yet.
//   - `partially-processed`: `0 < processedAmount <
//     approvedAmount`. Some refunds recorded, more
//     to go. Independent of the exception flag —
//     applies whether or not the admin reduced the
//     approved amount.
//   - `processed`: `processedAmount >=
//     approvedAmount`. Fully refunded.
//
// **Defensive coercion** — every numeric input is
// clamped to `≥ 0` (the helper is not a sanitizer; a
// malformed input never throws). `null` / `undefined`
// liability is treated as "not-required" so a
// pre-CRL-07 cancel reads as the no-work state
// (backward-compatible UI fall-through). The state
// is computed in a single pass so the breakdown
// fields + the state stay consistent at the math
// level — no separate derivation that could drift.

import type { CancellationLiability, CancellationLiabilityState, CancellationPolicyResult } from "../types";

export interface CancellationLiabilityStateInput {
  /** The stored liability. `null` / `undefined` → "not-required" (the pre-CRL-07 fall-through). */
  liability: CancellationLiability | null | undefined;
  /** The cumulative processed refund amount (positive, in PHP). Derived from the refunds subcollection — see `computeReservationProcessedRefund`. `0` when no refunds have been recorded. */
  processedAmount: number;
}

export interface CancellationLiabilityStateOutput {
  state: CancellationLiabilityState;
  /** The stored liability, passed through for the UI. */
  liability: CancellationLiability | null;
  /** `|sum(refund entries)|` — the caller-supplied cumulative. Pass-through for the UI. */
  processedAmount: number;
  /** `approvedAmount - processedAmount`, clamped to `≥ 0`. The next refund the admin should record. `0` when state is `processed`. */
  outstandingAmount: number;
  /** `policyRefund - approvedAmount`, clamped to `≥ 0`. The "extra we kept beyond what the policy gave" via exception. `0` when no exception applied. */
  retentionAmount: number;
  /** Human-readable label per state — the UI uses this for the badge. Localisable at the call site if needed. */
  stateLabel: string;
}

export function computeCancellationLiabilityState(
  input: CancellationLiabilityStateInput
): CancellationLiabilityStateOutput {
  // Defensive: a null / undefined liability is the
  // pre-CRL-07 fall-through. The UI shows the same
  // "no liability work to do" view a fresh `not-required`
  // state would show, and the absence of the field on
  // the booking doc / reservation header is the same
  // signal.
  if (!input.liability) {
    return {
      state: "not-required",
      liability: null,
      processedAmount: 0,
      outstandingAmount: 0,
      retentionAmount: 0,
      stateLabel: "No refund owed"
    };
  }
  // Clamp every numeric input to `≥ 0`. The helper
  // never throws on malformed input — a negative
  // `processedAmount` (a writer bug, not a normal
  // state) reads as 0.
  const policyRefund = Math.max(Number(input.liability.policyResult?.policyRefund) || 0, 0);
  const approvedAmount = Math.max(Math.min(
    Number(input.liability.approvedAmount) || 0,
    // The exception can only reduce, never increase. A
    // writer bug that stamped `approvedAmount >
    // policyRefund` is clamped to the policy result.
    policyRefund
  ), 0);
  const processedAmount = Math.max(Number(input.processedAmount) || 0, 0);
  const outstandingAmount = Math.max(approvedAmount - processedAmount, 0);
  const retentionAmount = Math.max(policyRefund - approvedAmount, 0);

  // The state transitions. The order matters: the
  // exception check (`approvedAmount < policyRefund`)
  // takes precedence over the processed-vs-pending
  // check, because an exception changes the story —
  // a fully-processed exception is still a
  // "retained" state, not a "processed" one. The
  // UI shows the retention amount as the dominant
  // narrative.
  let state: CancellationLiabilityState;
  let stateLabel: string;
  if (policyRefund === 0) {
    state = "not-required";
    stateLabel = "No refund owed";
  } else if (approvedAmount < policyRefund) {
    state = "retained";
    stateLabel = processedAmount >= approvedAmount
      ? "Exception applied · fully refunded"
      : "Exception applied · refund in progress";
  } else if (processedAmount === 0) {
    state = "pending-processing";
    stateLabel = "Pending refund";
  } else if (processedAmount < approvedAmount) {
    state = "partially-processed";
    stateLabel = "Partially refunded";
  } else {
    state = "processed";
    stateLabel = "Refunded";
  }

  return {
    state,
    liability: input.liability,
    processedAmount,
    outstandingAmount,
    retentionAmount,
    stateLabel
  };
}

// Per CRL-07 (2026-08-03, per decision #173): the
// pure helper that produces the stored liability
// snapshot from a cancel-time preview. Called by
// the destructive cancel handler (per-child +
// reservation-scope branches) in the same
// transaction as the status flip. The helper is
// pure — no I/O, no React state. The caller is
// responsible for reading the preview's
// `policyResult`-shaped values + supplying the
// `now` from the same `Date` the cancel's
// `cancelledAt` uses (no clock skew between the
// two stamps).
//
// The `source` field comes from the preview's
// `policySource` (CRL-05's discriminator). The
// `refundPct` is the aggregate (MIN per-room, per
// CRL-06). The `netCollected` / `policyRefund` /
// `retainedAmount` are the aggregate amounts from
// the preview. The helper preserves the per-room
// detail implicitly via the reservation/booking
// subcollections — Reports (CRL-08) will read the
// per-room projection from the cancelled
// children's snapshots when N>1 lands.

export interface CancellationLiabilitySnapshotInput {
  /** The cancel-time `now`. Same Date as the cancel's `cancelledAt` — no clock skew. */
  now: Date;
  /** The aggregate policy result from the cancel-time preview. The `refundPct` is the MIN per-room (per CRL-06). */
  policyRefund: number;
  /** The aggregate net collected from the cancel-time preview. */
  netCollected: number;
  /** The aggregate retained amount from the cancel-time preview. */
  retainedAmount: number;
  /** The aggregate refundPct (MIN per-room). */
  refundPct: number;
  /** The cutoff hours from the snapshotted policy. */
  cutoffHours: number;
  /** The policy source discriminator. */
  source: "settings" | "corporate-override" | "legacy-fallback";
}

export function buildCancellationLiabilitySnapshot(
  input: CancellationLiabilitySnapshotInput
): import("../types").CancellationLiability {
  // Round to 2dp at the boundary so the stored
  // snapshot is byte-equal to what the preview
  // showed. The preview's `aggregatePolicyRefund`
  // is already rounded (per CRL-06's `Math.round
  // (... * 100) / 100`), but we re-round here to
  // guard against a future caller that passes an
  // unrounded value.
  const policyRefund = Math.round(Math.max(Number(input.policyRefund) || 0, 0) * 100) / 100;
  const netCollected = Math.round(Math.max(Number(input.netCollected) || 0, 0) * 100) / 100;
  const retainedAmount = Math.round(Math.max(Number(input.retainedAmount) || 0, 0) * 100) / 100;
  const policyResult: CancellationPolicyResult = {
    refundPct: Math.max(Number(input.refundPct) || 0, 0),
    policyRefund,
    netCollected,
    retainedAmount,
    cutoffHours: Math.max(Number(input.cutoffHours) || 0, 0),
    source: input.source,
    snapshottedAt: input.now
  };
  return {
    policyResult,
    // `approvedAmount` defaults to the policy result. An
    // exception is a separate admin-only mutation (the
    // new `handleRecordCancellationException` endpoint)
    // that reduces this value. The destructive cancel
    // never auto-mutates `approvedAmount` beyond the
    // default — CRL-04's "never auto-refund" rule.
    approvedAmount: policyRefund,
    exception: null
  };
}
