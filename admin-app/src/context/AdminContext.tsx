import React, { createContext, useContext, useEffect, useRef, useState, ReactNode, useCallback, useMemo } from "react";
import {
  browserSessionPersistence,
  getIdTokenResult,
  onAuthStateChanged,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut
} from "firebase/auth";
import {
  ACTIVE_BOOKING_STATUSES,
  // Per SR-01..05 (2026-10-12): the admin-configurable bed set-up
  // + additional-preferences catalogs that live alongside the
  // existing intercom quick-requests + payment methods lists.
  type BedSetupOption,
  type BookingEditRequest,
  type BookingPreferenceOption,
  type CreateBookingEditRequestInput,
  BROAD_DISCOUNT_SCOPE,
  CreateRoomInput,
  DEFAULT_BOOKING_SOURCES,
  // Per SR-01..05 (2026-10-12): default seeds for the
  // admin-configurable bed set-up + additional preferences
  // catalogs (the booking-flow "I'd like a large bed" +
  // "I'd like twin beds" pair + 9 preference checkboxes).
  DEFAULT_BED_SETUPS,
  DEFAULT_BOOKING_PREFERENCES,
  DEFAULT_CORPORATE_PERKS,
  DEFAULT_CORPORATE_PAGE_CONTENT,
  DEFAULT_ROOM_TYPES,
  MAX_PAYMENT_METHOD_QR_BYTES,
  MAX_BREAKFAST_MEAL_IMAGE_BYTES,
  BREAKFAST_MEAL_IMAGE_ACCEPTED_TYPES,
  MAX_ROOM_TYPE_PHOTOS,
  Notification,
  type NotificationType,
  type OtherAddOnPrepEntry,
  type OtherAddOnPrepStatus,
  normalizeOtherAddOnPrepMap,
  // Per #11 (operator-reported 2026-08-20, tracked in
  // `plan/project/ROADMAP.md §Open Operator-Reported Bugs
  // → #11 row`): the canonical shape of a row in the
  // `failed_emails` Firestore collection (the DLQ for
  // every Resend send failure). The admin banner's
  // listener uses this type.
  FailedEmail,
  PaymentMethodConfig,
  PROTECTED_BOOKING_SOURCES,
  PROTECTED_PAYMENT_METHODS,
  StoreConfig,
  bustPublicSiteContentCache,
  compressImageFile,
  // Per NBS-2026-08-08 (F1, booking-flow audit 2026-08-08):
  // the optional client-preallocated `reservationId` for
  // walk-in create requests. When the call site supplies
  // one, the server's transactional create replays the
  // original commit on a retry-after-uncertain-response
  // (same `reservationId` + same `requestFingerprint` →
  // idempotent replay; different `requestFingerprint` →
  // 409). When absent (the historical default), the server
  // auto-mints a UUIDv4 — same pattern as the public
  // `/api/bookings/create` path. Walk-in callers should
  // always preallocate so a double-click on Confirm
  // doesn't create a duplicate booking.
  generateReservationId,
  normalizeDiscountScope,
  normalizePaymentHoldWindowHours,
  // Per the IFH-01.2 (settings-routing) follow-up:
  // mirrors the payment-hold normalize helper for the
  // in-flow hold window.
  normalizeInFlowHoldMinutes,
  normalizeSeasonalRateOverrides,
  // Per VAT-01 (2026-10-12): the admin toggle for the
  // hotel's VAT-registration status. Philippine hotels
  // below the BIR VAT-registration threshold (currently
  // ₱3M annual gross sales) are not required to charge
  // 12% VAT — the toggle lets a non-VAT-registered hotel
  // turn off the 12% VAT breakdown across every surface
  // (Reports + XLSX, admin booking drawer, admin
  // print-to-PDF receipt, guest `/book` live preview)
  // without re-deploying. The default is `enabled: true`
  // (BIR-compliant state) so existing hotels hydrate to
  // byte-equivalent behavior.
  DEFAULT_VAT_CONFIG,
  isVatEnabled,
  getEffectiveVatRate,
  normalizeVatConfig,
  type VatConfig,
  // Per OCT-M1 (2026-10-20, decision #295): the hotel-wide
  // "Add-ons enabled" master switch. Shared with the server so the
  // stored value and the value the public catalog endpoint reads can
  // never disagree on what "off" means.
  normalizeOtherAddOnsEnabled,
  // Per QA-2026-10-23 §3.2 (2026-10-25): the hotel-wide
  // bot-protection mode. Shared with the guest-app server gate so the
  // stored value and the value the server reads can never disagree on
  // what "off" means. FAIL CLOSED — only the exact string "disabled"
  // opens the gate.
  normalizeBotProtectionMode,
  BOT_PROTECTION_MODE_DEFAULT,
  type BotProtectionMode,
  // Per IFS-01 (2026-11-20, decision #318): the hotel-wide in-room
  // feature switches — the intercom CHAT and the intercom VOICE CALL.
  // Shared with the guest-app server gate and the guest panel so the
  // stored value and every reader can never disagree on what "off"
  // means. FAIL OPEN — only an explicit `false` disables a feature.
  normalizeIntercomChatEnabled,
  normalizeIntercomCallsEnabled,
  normalizeOnlineBookingEnabled,
  normalizeCorporateBookingEnabled,
  normalizeGuestCancellationEnabled,
  normalizeOnlineBookingDisabledMessage,
  normalizeMaxTotalGuests,
  normalizeRoomTypeIncludedBreakfastOverride,
  // Per MSL-01 (2026-10-15): the stay-length cap. Stored RESOLVED
  // (`Infinity` when the admin chose "no limit"), so every admin
  // read gets a safe number. The Settings editor maps `Infinity` back
  // to a literal `0` for display.
  resolveMaxStayNights,
  DEFAULT_MAX_STAY_NIGHTS,
  // Per BR-08 (decision #238, 2026-10-14 — close-out):
  // `DEFAULT_BREAKFAST_RATE_PER_PERSON_PER_NIGHT` import
  // removed — the constant was deleted from
  // `shared/constants/index.ts`. The admin uses the
  // per-meal catalog (`breakfastConfig.meals[]`) now.
  type BookingRateBreakdown,
  type BookingSourceConfig,
  type DiscountScope,
  type ProtectedBookingSource,
  type ProtectedPaymentMethod,
  type Reservation,
  type RoomBlock,
  type StaffInventoryHold,
  type RoomTypeEntry,
  type SeasonalRateOverride,
  type TestRun,
  type TestRunStatus,
  // Per BR-05 (2026-10-13): the admin booking drawer's
  // Breakfast tab reads the rich per-slot shapes from
  // the booking doc. The old `Record<string, string>`
  // legacy shape is preserved as a sibling field so
  // older bookings still hydrate + the drawer graceful-
  // degrades (renders empty selection rows for legacy
  // bookings with the old string-id map).
  type BreakfastSelectionEntry,
  type BreakfastServedEntry,
  type OtherAddOnSelectionEntry,
  // Per OCT-H4 (2026-10-20, decision #285): the MRB-11 revenue
  // allocation snapshot shape, so the admin mapper can hydrate the
  // stored allocation instead of letting the folio fall back to
  // the legacy proportional heuristic.
  type BookingRevenueAllocation,
  // Per OCT-H4 (2026-10-20, decision #285): the SERVER-side
  // recompute helpers, so the admin mapper derives the same
  // breakfast / add-on totals and mirrors the server writes
  // rather than inventing a second set of rules.
  recomputeBreakfastTotal,
  recomputeOtherAddOnTotal,
  hasAnyOtherAddOns,
  // Per OCT-H5 (2026-10-20, decision #283): the deep strip of
  // `undefined`-valued keys applied to every settings write. The
  // Firestore SDK rejects `undefined` outright
  // (`Unsupported field value: undefined`) and the admin app does
  // not set `ignoreUndefinedProperties`, so one stray
  // `undefined`-valued key inside a settings payload made EVERY
  // save of that section fail. See
  // `shared/utils/firestorePayload.ts`.
  stripUndefinedValues,
  // Per HC-01 (decision #328): the SHARED contact resolver, so the
  // admin's pre-snapshot state seeds the same four contact fields
  // (and the same address shape) the runtime document carries.
  formatHotelAddress,
  // Per ATR-03 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the
  // shared audit contract. `buildAuditEntry` is the ONLY sanctioned
  // way to build an `auditLogs` row — it applies the PII redaction
  // list, so a redacted field is recorded in `changedFields` BY NAME
  // ONLY and never in `before` / `after`.
  buildAuditEntry,
  type AuditAction,
  normalizeEmailTriggersMap,
  type EmailTriggersMap,
  normalizePromotion,
  PromotionWriteSchema,
  type Promotion,
  type PromotionWriteInput,
  type AppliedPromotionSnapshot,
  isUnpaidRefund
} from "@spark-inn/shared";
import config from "@config";
import { auth } from "../firebase/auth";
import { arrayUnion, collection, collectionGroup, deleteField, doc, getDoc, getDocs, limit, onSnapshot, updateDoc, addDoc, deleteDoc, setDoc, Timestamp, serverTimestamp, orderBy, query, runTransaction, where } from "firebase/firestore";
import { deleteObject, getDownloadURL, listAll, ref as storageRef, uploadBytes } from "firebase/storage";
import { db, storage } from "../firebase/config";
import { notify } from "../components/Toast";
import { getApiBaseUrl } from "../utils/apiBaseUrl";
import { PrivateStoragePathCache } from "../utils/privateStorageCache";
import { useAudioRouting, type AudioSurface } from "../hooks/useAudioRouting";
import { setSinkIdSafe } from "../utils/audioOutputDevices";
import { renderRingtoneWav } from "../utils/renderRingtoneWav";
// Per RPT-01 (QA pass 2026-10-21): the canonical payment ledger
// resolver. The booking doc's denormalized `onsitePayments[]` array
// is never written by the server, so the row "Paid" pill, the
// payment-state filter, the dashboard pending-payments card and the
// reference search all read ₱0 paid. These helpers rebuild the
// per-booking ledger from the payments/refunds subcollections the
// server actually writes to. See
// `admin-app/src/utils/bookingPaymentEntries.ts` for the full
// rationale.
import {
  buildBookingPaymentIndex,
  normalizeLedgerDoc,
  resolveBookingOnsitePayments,
  resolveBookingRefunds,
  sameLedgerPayments,
  type LedgerPayment,
  type PaymentLedgerDoc,
} from "../utils/bookingPaymentEntries";
import type { AudioRouting as AudioRoutingShape } from "@spark-inn/shared";

type StaffRole = "front-desk" | "admin";

const rtcConfiguration: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

// Per P1-STORAGE-404 (2026-10-22): the MISSES need a cache too.
//
// The janitor's storage sweep (`/api/janitor/storage-sweep`, now
// actually scheduled since the dead cron was fixed) deletes orphaned
// files under `bookings/`. A booking keeps its `paymentProofPath` after
// the file is gone, so the admin list asked the API to sign a file that
// no longer existed — 7 × HTTP 404 on every bookings-list load,
// repeated on every render, because only SUCCESSES were cached.
//
// The 404 is the correct answer (the file really is gone). The waste
// was asking again and again. The miss is cached for a shorter window
// than a hit, so a file that is uploaded later still appears promptly.
// The cache itself is a pure, unit-tested module
// (`admin-app/src/utils/privateStorageCache.ts`).
const privateStorageUrlCache = new PrivateStoragePathCache();

async function resolvePrivateStorageUrl(path: string): Promise<string> {
  const cached = privateStorageUrlCache.getHit(path);
  if (cached) return cached;
  if (privateStorageUrlCache.isKnownMissing(path)) return "";

  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return "";
    const response = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/storage/signed-url`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify({ path })
    });
    const result = await response.json();
    if (!response.ok || !result?.success || typeof result.data?.url !== "string") {
      // A 404 means the file is gone; a 5xx means the request failed.
      // Only a 404 is worth remembering — a transient failure must be
      // retried.
      if (response.status === 404) {
        privateStorageUrlCache.rememberMiss(path);
      }
      return "";
    }

    privateStorageUrlCache.rememberHit(path, result.data.url);
    return result.data.url;
  } catch {
    return "";
  }
}

interface AdminUser {
  uid: string;
  email: string;
  // Per decision #214 (2026-08-19): the staff's Firebase Auth
  // `displayName`, surfaced on `AdminUser` so the intercom call
  // claim transaction can write the staff attribution to
  // `calls/{roomId}.acceptedBy.name` and the call-answered system
  // message can prefix the audit trail with "Call answered by
  // {Name}". Falls through to email when the Firebase user has no
  // display name set (the common case for staff whose Google
  // account has no public name — the booking inbox still shows
  // their email which is equally identifiable).
  displayName: string | null;
  role: StaffRole;
}

export interface StaffMember {
  uid: string;
  fullName: string;
  email: string;
  phone: string;
  nationality: string;
  role: StaffRole;
  isActive: boolean;
  createdAt: string;
  disabledAt: string | null;
  createdBy: string;
  disabledBy: string;
}

// Interfaces aligning with plan/docs/TYPES.md
export interface Room {
  id: string;
  name: string;
  roomNumber: string;
  type: string;
  isActive: boolean;
  status: "available" | "occupied" | "blocked";
  housekeepingStatus: "clean" | "dirty" | "in-progress";
  blockReason: string;
  blockedFrom: string | null;
  blockedTo: string | null;
  remarks: string;
  qrToken: string;
  // `bedDefinition`, `description`, `amenities`, `maxCapacity`, and the
  // rate fields (`pricePerNight` / `weekendRate` / `corporateRate`) are
  // intentionally absent — they now live on the RoomType entry. See
  // `plan/features/RATE-MANAGEMENT.md §W3.6` and the W3.7 notes in
  // `plan/features/SETTINGS.md §Room Types`.
  //
  // Per ATR-03 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the
  // denormalized attribution fields. `updatedBy` is the LAST staff
  // member to touch the room's CONFIG; housekeeping gets its OWN
  // triple because it is the highest-frequency room write (a tap per
  // room per day) and would otherwise bury every other room change
  // under itself in `updatedBy`.
  //
  // The `*By` fields hold the staff Firebase Auth UID; the `*ByName`
  // fields hold the display name AT WRITE TIME (decision 5), so a
  // renamed or deleted staff account does not blank out the history
  // retroactively. Every field is OPTIONAL — a legacy room written
  // before ATR-03 simply has none of them, and the surfaces omit
  // the provenance line rather than rendering an empty attribution.
  updatedBy?: string | null;
  updatedByName?: string | null;
  statusChangedAt?: Date | string | null;
  statusChangedBy?: string | null;
  statusChangedByName?: string | null;
  housekeepingUpdatedAt?: Date | string | null;
  housekeepingUpdatedBy?: string | null;
  housekeepingUpdatedByName?: string | null;
  createdBy?: string | null;
  createdByName?: string | null;
}

export interface OnsitePayment {
  id: string;
  path?: string;
  bookingId?: string;
  type: "payment" | "refund";
  amount: number;
  method: string;
  note: string;
  /**
   * Per FIN-REFUND-LIABILITY (QA pass 2026-10-24): a refund's lifecycle
   * status. `"pending"` = the hotel has approved the refund but has NOT
   * paid it out yet — the money is still held and is a LIABILITY, not
   * collected money. `"paid"` = the money has left the till.
   *
   * `null`/absent means "no status on the doc", which the folio treats
   * as pending (the same convention the dashboard's pending-refunds
   * counter uses).
   */
  status?: string | null;
  transactionReference?: string | null;
  reason: string | null;
  approvedBy: string | null;
  voided?: boolean;
  voidedAt?: string | null;
  voidedBy?: string | null;
  voidReason?: string | null;
  replacedByPaymentId?: string | null;
  replacesPaymentId?: string | null;
  recordedBy: string;
  recordedAt: string;
  /**
   * Per BR-01 / decision #231 (2026-10-12, breakfast redesign): the
   * lifecycle this payment belongs to. Existing refund subcollection
   * writes carry `null` (legacy cancellation refunds); the read
   * helper `getOnsitePaymentCategory(p)` defaults `null` to
   * `"cancellation"` for back-compat. New breakfast-driven refunds
   * carry `"breakfast"` + a populated `breakfastRefundContext`.
   * `"payment"` is the guest-payment side (a positive amount) and
   * carries `null` for `category` since the concept doesn't apply.
   */
  category?: "cancellation" | "breakfast" | null;
  /**
   * Per BR-01: required when `category === "breakfast"`, null
   * otherwise. Snapshots the meal + slot + price at the moment the
   * refund was opened so a later menu change doesn't rewrite the
   * audit history. Shape is defined in
   * `shared/types/index.ts` (re-exported as
   * `import("@spark-inn/shared").BreakfastRefundContext`).
   */
  breakfastRefundContext?: import("@spark-inn/shared").BreakfastRefundContext | null;
}

export type IncidentalChargeCategory = "late-checkout" | "early-checkin" | "extra-person" | "damage" | "laundry" | "other";

export interface IncidentalCharge {
  id: string;
  label: string;
  amount: number;
  category: IncidentalChargeCategory;
  note: string;
  addedBy: string;
  addedAt: string;
  voidOf: string | null;
  bookingId?: string | null;
  ledgerOwner?: "booking" | "reservation";
  ledgerOwnerId?: string;
}

export interface Booking {
  id: string;
  bookingRef: string;
  roomId: string;
  roomNumber: string;
  roomType: string;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  numGuests: number;
  // Per CHD-01 (2026-08-01, per decision #144) +
  // EXB-01 (per decision #147) + EXB-07 (per decision #155):
  // the admin-side Booking view carries the adult/child split
  // + the extra bed count, matching the shared `Booking`
  // type. `numGuests` is the persisted total; the split is
  // optional so legacy bookings without these fields still
  // read. The walk-in form (per EXB-07) populates all three
  // on the create payload; the new-booking drawer reads them
  // back for the occupancy display.
  numAdults?: number;
  numChildren?: number;
  extraBedCount?: number;
  checkIn: string;
  checkOut: string;
  numNights: number;
  ratePerNight: number;
  totalPrice: number;
  rateBreakdown?: BookingRateBreakdown | null;
  /** Pre-discount room/add-on subtotal. New writers always set it; null is legacy-only. */
  originalTotalPrice: number | null;
  discountType: string;
  discountPct: number;
  discountIdPhotoUrl: string | null;
  discountIdPhotoPath?: string | null;
  discountVerified: boolean;
  discountVerifiedBy: string | null;
  discountRejected: boolean;
  discountRejectedBy: string | null;
  discountRejectionReason: string;
  voucherCode: string;
  voucherDiscount: number;
  appliedPromotion?: AppliedPromotionSnapshot | null;
  regularRoomSubtotal?: number | null;
  isCorporate: boolean;
  corporateCode: string;
  companyName: string;
  specialRequests: string;
  // Per SR-01..05 (2026-10-12): the per-room
  // bed-set-up snapshot. Guest-captured at
  // booking time on the public Step 2 radios.
  // `null` when the guest left the radios
  // untouched (the empty string on the wire
  // normalizes here). Server-validated
  // against the room type's `bedSetupValues`
  // subset at create time.
  bedSetup?: string | null;
  // Per feat/staff-special-requests-capture (2026-08-21):
  // the staff-captured request's last-edit metadata. Mirrors
  // the shared `Booking` type. The fields are optional so
  // pre-existing bookings without these fields still read;
  // the server stamps them on every staff write through
  // /api/bookings/set-special-requests.
  specialRequestsUpdatedAt?: string | null;
  specialRequestsUpdatedBy?: string | null;
  status: "pending" | "payment-uploaded" | "payment-confirmed" | "confirmed" | "checked-in" | "checked-out" | "cancelled";
  paymentMethod: string;
  // Per BF-45 (booking-flow audit 2026-06-26): canonical
  // "no payment proof" is `null` (not `""`).
  paymentProofUrl: string | null;
  paymentProofPath?: string | null;
  // Per H2 (hardening batch 2026-06-26): the email magic
  // link carries this token (not the raw email) in the
  // URL. See `shared/types/index.ts`.
  lookupToken: string;
  // Per NBS-03 (2026-07-31): widened from the historical union to
  // `string` so configured entries (e.g. "agoda" per CVQ-08) flow
  // through without a schema change. Mirrors the shared
  // `BookingSource` type — the duplicate inline definition is gone.
  source: string;
  notes: string;
  memberId: string | null;
  memberDiscountPct?: number;
  pointsRedeemed: number;
  pointsRedeemedValue: number;
  pointsRedeemedBy: string | null;
  pointsRedeemedAt: string | null;
  pointsAwarded?: number;
  pendingLoyaltyPoints?: number;
  loyaltyAwardStatus?: "pending-payment" | "awarded" | "ineligible";
  pointsAwardedAt?: string | null;
  checkedOutWithBalance?: number;
  checkedOutFolioTotal?: number;
  checkedOutCollectedTotal?: number;
  earlyCheckoutOriginalCheckOut?: string | null;
  // Per CWB (decision #122, 2026-07-23): four fields
  // stamped by `/api/bookings/confirm-with-balance` when
  // staff transition a `payment-uploaded` booking to
  // `confirmed` with a positive balance that will be
  // collected at check-in. Nullable; existing bookings
  // have all four as `null` (no migration).
  /** Original charge-inclusive balance at the moment the booking was confirmed with money owed. Never rewritten. */
  confirmedWithBalance?: number | null;
  /** Required staff reason (≤500 chars) for confirming with an outstanding balance. */
  confirmedWithBalanceReason?: string | null;
  /** Server timestamp set by the confirm-with-balance transaction. */
  confirmedWithBalanceAt?: string | null;
  /** Staff UID who approved the confirm-with-balance transition. */
  confirmedWithBalanceBy?: string | null;
  unpaidCheckoutReason?: string | null;
  unpaidCheckoutApprovedBy?: string | null;
  // Per BR-08 (decision #238, 2026-10-14 — close-out): the
  // legacy flat-rate `hasBreakfast: boolean` +
  // `breakfastRate: number` pair is deleted from the
  // admin-side `Booking` interface. The new meal-based
  // model reads `breakfastSelections: Record<key,
  // BreakfastSelectionEntry>` + `breakfastTotal: number`
  // instead — every read site (Reports, the booking
  // drawer, the dashboard, the bookings table) was
  // migrated in BR-08.
  // Per Phase 12 — Dashboard Payment Rejection & Reference
  // Verification (2026-07-15): stamped by the
  // `/api/bookings/reject-payment` handler.
  // The previous top-level `paymentReferenceNumber` was retired
  // 2026-07-24; the canonical reference now lives on each
  // payment ledger entry's `transactionReference` (see
  // `Booking.onsitePayments[]`).
  paymentRejectionReason?: string | null;
  paymentRejectedAt?: string | null;
  paymentRejectedBy?: string | null;
  // Per FOL-01 (2026-08-06, decision #197): the durable
  // "payment was verified" signal. ISO string (the
  // `parseDateTimeString` convention) — server writes a `Date`,
  // the admin mapper hydrates it to ISO. See the shared
  // `Booking.paymentConfirmedAt` doc for the full contract.
  // The shared `isPaymentVerified()` helper is the only
  // authoritative read; per-render `status === "payment-confirmed"`
  // checks are the bug this field fixes.
  paymentConfirmedAt?: string | null;
  // Per ATR-09 (2026-11-21): the payment VERIFIER's stamp — the staff
  // uid + display name, written by the server in the same write as
  // `paymentConfirmedAt` and never overwritten. `handledBy` cannot
  // answer this (it is overwritten by every later staff action), which
  // is why the history tab showed a bare "Staff".
  //
  // Both are OPTIONAL — a booking verified before ATR-09 has neither.
  paymentConfirmedBy?: string | null;
  paymentConfirmedByName?: string | null;
  // Per ATR-11 (2026-11-21): the booking CONFIRMATION stamp — when the
  // desk confirmed the booking and who did it. The server has always
  // written `confirmedAt` + `confirmedBy` (both confirm paths), but
  // nothing read them: the `Booking` type did not declare them, the
  // mapper did not hydrate them, and the drawer's timeline had no
  // milestone for them — so the confirmation was INVISIBLE in the
  // booking drawer's history (the desk reported exactly that).
  //
  // ISO string (the `parseDateTimeString` convention). `null` for a
  // booking created already-confirmed (an online booking that paid at
  // creation) — those carry the `created` milestone instead.
  confirmedAt?: string | null;
  confirmedBy?: string | null;
  rescheduleHistory?: any[];
  editHistory?: any[];
  emailResendHistory?: any[];
  discountVerifiedAt?: string | null;
  discountRejectedAt?: string | null;
  louReceived?: boolean;
  louReceivedAt?: string | null;
  louReceivedBy?: string | null;
  reminderSentAt: string | null;
  guestIdPhotoUrl: string | null;
  handledBy: string;
  cancellationReason: string;
  // Per ATR-04 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the
  // non-destructive booking attribution.
  //
  // `createdBy` / `createdByName` are stamped ONCE at create and NEVER
  // overwritten — "guest" for a public online booking, the staff uid
  // for a walk-in. This is what answers "kinsay nag walkin book?".
  //
  // `checkedInByName` / `checkedOutByName` are the display-name
  // companions to the `checkedInBy` / `checkedOutBy` uids the server
  // has stamped since the FOL-03 pass (those two were in no type and
  // no MD until ATR-04).
  //
  // Every field is OPTIONAL — a legacy booking written before ATR-04
  // has none of them, and the surfaces omit the provenance line
  // rather than rendering an empty attribution.
  createdBy?: string | null;
  createdByName?: string | null;
  checkedInAt?: string | null;
  checkedInBy?: string | null;
  checkedInByName?: string | null;
  checkedOutAt?: string | null;
  checkedOutBy?: string | null;
  checkedOutByName?: string | null;
  // Per CRL-02 (2026-08-02): mirror the shared `Booking.cancelledAt`
  // / `cancelledBy` / `cancellationSource` fields on the admin
  // view. Hydrated by the bookings mapper (see line 1281+).
  // Legacy null-`cancelledAt` bookings keep today's self-contained
  // behavior — pre-live TEST DATA is reset, not migrated. All
  // three are optional so the existing call sites that build a
  // `Booking` literal without them (walk-in / corporate
  // create flows) keep typing.
  cancelledAt?: string | null;
  cancelledBy?: string | null;
  cancellationSource?: "guest" | "staff" | "system" | null;
  // The policy in force when the guest booked. The listener has always
  // mapped this field; the type never declared it, so the booking
  // receipt could not quote the policy without a cast.
  cancellationPolicySnapshot?: import("@spark-inn/shared").CancellationPolicySnapshot | null;
  // Per CRL-07 (2026-08-03, per decision #173):
  // the durable refund-liability snapshot. Mirrors
  // `shared/types.Booking.cancellationLiability`.
  // The destructive cancel stamps this field on
  // the booking doc (per-child cancels) or on
  // the reservation header (reservation-scope
  // cancels — read separately via
  // `selectedReservationContext.cancellationLiability`).
  // Absence / `null` / `undefined` means "no
  // liability work to do" — typically because
  // `policyRefund === 0` or the booking was
  // cancelled before CRL-07 shipped.
  cancellationLiability?: import("@spark-inn/shared").CancellationLiability | null;
  // Per MRB-01 (2026-08-02, per decision #159): the reservation
  // header linkage. Mirror the shared `Booking.reservationId`
  // / `reservationRef` / `reservationPosition` /
  // `reservationRoomCount` so the admin view can render the
  // group ref / position badge on the bookings table. Legacy
  // null-`reservationId` bookings keep today's self-contained
  // behavior. MRB-02 now exposes `reservationId` +
  // `reservationRef` on the `/api/bookings/create` response
  // payload, so any code that hydrates fresh bookings from
  // create needs these fields on the local type. All four
  // are optional to match the shared type's `| null` shape
  // and keep existing literal builders typing.
  reservationId?: string | null;
  reservationRef?: string | null;
  reservationPosition?: number | null;
  reservationRoomCount?: number | null;
  createdAt: string;
  onsitePayments?: OnsitePayment[];
  guestRegistration?: {
    // Every field is optional on purpose: a booking can carry NO
    // registration at all, and the ID-verification attestation (below)
    // is written on its own — the desk can record "the physical ID was
    // sighted" before the full registry form is filled in.
    nationality?: string;
    address?: string;
    dateOfBirth?: string;
    gender?: string;
    // Per Decision #121 (2026-07-23): purpose of stay defaults to
    // "Leisure" at the front-desk form. Free-text `otherPurpose`
    // captures the actual reason when the staff picks "Other".
    purposeOfStay?: string;
    otherPurpose?: string;
    idType?: string;
    idNumber?: string;
    emergencyContact?: string;
    vehiclePlate?: string;
    signatureStatus?: "pending" | "signed";
    // Per Decision #338 (2026-11-22): the guest ID photo is OPTIONAL
    // at check-in. The mandatory ID evidence is the staff attestation
    // that the physical ID was sighted at the desk. `idSightNote` is
    // required ONLY when no photo is attached; `idSightBy` is the
    // acting staff member's NAME (never a raw uid) and `idSightAt`
    // the ISO timestamp of the attestation.
    idSightStatus?: string;
    idSightNote?: string;
    idSightBy?: string;
    idSightAt?: string;
  };
  isTestData?: boolean;
  testRunId?: string | null;
  // Per BR-05 (2026-10-13, decision #234): the new
  // rich `breakfastSelections` shape carries the meal
  // triple per slot (BR-01 §BreakfastSelectionEntry).
  // Legacy bookings written before BR-01 still hydrate
  // as `Record<string, string>` (the old string-id map);
  // the staff drawer renders empty selections for those
  // legacy rows + offers a "Refresh selections" surface
  // to migrate them. The richer type lives here so the
  // drawer component imports the canonical shape.
  breakfastSelections?: Record<string, string> | Record<string, BreakfastSelectionEntry>;
  // Per BR-01 + BR-05: the per-slot served map. Same
  // legacy-vs-rich story as `breakfastSelections`.
  breakfastServed?: Record<string, boolean> | Record<string, BreakfastServedEntry>;
  // Per BR-05: the per-booking breakfast liability
  // surface (entries from `bookings/{id}/refunds/`
  // where `category === "breakfast"`). The staff tab
  // renders the pending ones + a "Mark as paid" action.
  refunds?: Array<Record<string, any>>;
  // Per BR-05: the server-side recomputed breakfast
  // total (the BR-01 `recomputeBreakfastTotal` sum) —
  // the drawer header shows it alongside the slot count.
  breakfastTotal?: number;
  // Per BR-12 (Phase 14 — Other Add-Ons, decision #245
  // reserved, 2026-10-14): the admin-side view of the
  // per-day × per-add-on selection map. Mirrors the
  // shared `Booking.otherAddOnSelections` shape exactly —
  // the admin drawer is a read site, the writes are
  // through the new `handleStaffUpdateAddOns` /
  // `handleMarkServedAddOns` endpoints. `hasAnyOtherAddOns`
  // is the O(1) read mirror of
  // `recomputeOtherAddOnTotal(selections) > 0`.
  otherAddOnSelections?: Record<string, OtherAddOnSelectionEntry[]>;
  otherAddOnTotal?: number;
  hasAnyOtherAddOns?: boolean;
  /** Per BR-12: the served map keyed by `yyyy-mm-dd-{addOnId}`. */
  otherAddOnServed?: Record<string, { servedAt: any; servedBy: string }>;
  /** Per AOP (decision #348): operational prep state + staff logistics note keyed by `yyyy-mm-dd-{addOnId}`. */
  otherAddOnPrep?: Record<string, OtherAddOnPrepEntry>;
  // Per OCT-H4 (2026-10-20, decision #285): the O(1) read mirror
  // of "does this booking carry any breakfast". Declared on the
  // shared `Booking` type and written server-side alongside
  // `breakfastTotal`, but the admin mapper never read it, so the
  // Reports breakfast sub-tab and the drawer's "has breakfast"
  // read saw `false` for every booking.
  hasAnyBreakfast?: boolean;
  // Per OCT-H4 (2026-10-20, decision #285): the MRB-11 revenue
  // allocation snapshot (roomNet / breakfastNet / addOnNet /
  // deductionNet / totalNet). Without it the folio's revenue-stream
  // split falls back to the legacy proportional heuristic with
  // `breakfastGross = 0`, so the room KPI silently absorbs the
  // breakfast revenue. `null` for pre-MRB-11 bookings — which is
  // exactly what the shared helper's legacy path expects.
  revenueAllocation?: BookingRevenueAllocation | null;
  // Per BR-05: the timestamp + uid of the last meal /
  // served update so the header can display "Last edit".
  updatedBy?: string | null;
  paidAmount?: number;
  // Per EC-02 (2026-08-21): `confirmedTime` is the staff-approved
  // override of the guest's `requestedTime` — when staff
  // approves the request at the guest's original time, the
  // server falls back to `requestedTime` so this field is
  // null in that case. See `handleResolveEarlyCheckin` in
  // `guest-app/server/handlers/bookings.ts`.
  earlyCheckIn?: {
    source?: "guest-request" | "staff-granted";
    status: "requested" | "approved" | "declined";
    requestedTime: string;
    notes: string;
    requestedAt: string;
    resolvedAt: string | null;
    resolvedBy: string | null;
    staffNote: string | null;
    confirmedTime?: string | null;
  } | null;
}

export type { RoomBlock, StaffInventoryHold };

export interface PointsLog {
  id: string;
  type: "earn" | "redeem" | "manual" | "expire";
  points: number;
  description: string;
  reason: string;
  bookingId: string | null;
  by: string;
  at: string;
}

export interface Member {
  id: string;
  memberNumber: string;
  fullName: string;
  email: string;
  phone: string;
  photoUrl: string;
  authProvider: "google" | "email";
  isMember: boolean;
  memberSince: string;
  rewardsPoints: number;
  tier: "standard" | "silver" | "gold";
  isActive: boolean;
  pointsHistory: PointsLog[];
}

export interface Voucher {
  id: string;
  code: string;
  discountType: "percent" | "flat";
  discountValue: number;
  usageCap: number | null;
  usageCount: number;
  expiresAt: string | null;
  applicableRoomTypes: string[];
  isActive: boolean;
  createdBy: string;
  createdAt: string;
  // Per W4.4 / decision #104: when a voucher is issued to a
  // specific guest, their email is captured here and the
  // voucher-issued email is fired (server-rendered, with the
  // code in a large monospace block).
  guestEmail: string | null;
  // Per Phase 5 of the Spark Rewards tier system (2026-10-12,
  // decision pending): reward voucher discriminator + Phase 2
  // back-link fields. Pre-Phase-5 promo vouchers are missing
  // these (treated as `kind: "promo"`, `valueType:
  // discountType` on read) — non-breaking for existing
  // deployments.
  kind?: "promo" | "reward";
  valueType?: "percent" | "flat" | "free-night";
  memberId?: string | null;
  memberNumber?: string | null;
  rewardSource?: "free-night-tier" | "welcome" | null;
}

export interface CorporateCode {
  code: string;
  companyName: string;
  ratePerRoomType: Record<string, number>;
  expiresAt: string | null;
  usageCap: number | null;
  usageCount: number;
  linkedInquiryId: string;
  createdBy: string;
  createdAt: string;
  isActive: boolean;
}

export interface InquiryNote {
  text: string;
  by: string;
  at: string;
}

export interface CorporateInquiry {
  id: string;
  companyName: string;
  contactPerson: string;
  email: string;
  phone: string;
  numRooms: number;
  preferredDates: { from: string; to: string };
  specialRequirements: string;
  status: "new" | "contacted" | "negotiating" | "converted" | "declined";
  handler: string;
  notes: InquiryNote[];
  accessCodeId: string;
  createdAt: string;
}

export interface IntercomMessage {
  id: string;
  text: string;
  sender: "guest" | "front-desk" | "system";
  guestName: string;
  timestamp: string;
  isRead: boolean;
  isQuickRequest: boolean;
  isStoreOrder: boolean;
  orderRef?: string;
  isEarlyCheckInRequest?: boolean;
  currentStayId?: string;
  // Per PR-AUDIT-B3 (2026-10-20): the capability token of the session
  // collection this message lives in, when it is a session-scoped
  // message (`intercomSessions/{sessionToken}/messages/{id}`). The
  // desk needs it to mark the message read in the SAME collection the
  // guest's live listener is reading from — a legacy
  // `intercoms/{room}/messages/{id}` message has no token.
  sessionToken?: string;
  // Per `feat/call-history-messages`. Defined in the canonical
  // type at `@spark-inn/shared` (`shared/types/index.ts`) — these
  // fields are mirrored here only because the AdminContext uses a
  // local duplicate instead of importing the shared type. Consumers
  // (IntercomChatPanel) hit this shape via `import type { IntercomMessage
  // } from "../context/AdminContext"` and need the new fields.
  messageType?: "call-answered" | "call-missed" | "call-declined";
  callStartedAt?: string;
  callDuration?: number;
  // Per decision #206 (2026-08-19): the staff display name for
  // `messageType === "call-answered"` system messages. Mirrors the
  // `calls/{roomId}.acceptedBy.name` written by the claim
  // transaction so future renderers can surface "Answered by
  // {Name}" without parsing the free-text `text` field. Null on
  // pre-#206 messages, on missed/declined (no claim committed), or
  // when the staff member's display name was not available at
  // message-write time.
  callAnsweredByName?: string | null;
}

export interface IntercomThread {
  roomId: string;
  roomNumber: string;
  guestName: string;
  resolved: boolean;
  updatedAt: string;
  currentStayId?: string;
  // Per PR-AUDIT-B3 (2026-10-20): the capability token the server
  // issued for this room's current stay. The guest's chat thread and
  // call session live under paths that contain this token, so the
  // desk needs it to read the guest's thread and to reply into it.
  currentStayToken?: string;
}

// Per decision #206 (2026-08-19): when two front-desk staff race to
// accept the same incoming call, the first one to commit the
// `runTransaction` claim wins and writes `acceptedBy` to the call doc.
// The snapshot mapper hydrates `acceptedBy` for every tab so the
// loser's UI can render "Already answered by {Name}" instead of letting
// them click through to a half-built WebRTC connection. Absent on
// pre-#206 calls (the field never existed; harmless fallback is
// `null`).
export interface CallAcceptedBy {
  uid: string;
  name: string;
  claimedAt?: Date | null;
}

export interface IncomingCall {
  roomId: string;
  guestName: string;
  status: "ringing" | "active" | "ended";
  offer?: RTCSessionDescriptionInit;
  acceptedBy?: CallAcceptedBy | null;
  // Per PR-AUDIT-B4 (2026-10-20): the capability token that scopes
  // the call session. The call document lives at
  // `callSessions/{sessionToken}`, so the desk addresses the same
  // document the guest wrote.
  sessionToken?: string;
}

export interface StoreOrderItem {
  itemId: string;
  name: string;
  price: number;
  quantity: number;
}

export interface StoreItem {
  id: string;
  name: string;
  category: "drinks" | "snacks" | "toiletries" | "rentals" | "other";
  description: string;
  price: number;
  stock: number | null;
  imageUrl: string;
  isActive: boolean;
  createdAt: string;
}

type StoreItemInput = Omit<StoreItem, "id" | "createdAt"> & {
  imageFile?: File | null;
};

export interface StoreOrder {
  id: string;
  orderRef: string;
  roomId: string;
  roomNumber: string;
  bookingId: string | null;
  guestName: string;
  items: StoreOrderItem[];
  totalAmount: number;
  paymentMethod: "cod" | "add-to-bill" | "gcash" | (string & {});
  paymentProofUrl: string;
  paymentProofPath?: string;
  paymentReferenceNumber?: string;
  cashAmountReceived?: number | null;
  cashChangeAmount?: number | null;
  paymentConfirmedAt?: string | null;
  paymentConfirmedBy?: string;
  status: "placed" | "confirmed" | "out-for-delivery" | "delivered" | "cancelled";
  stockRestoredAt: string | null;
  stockDecrementedAt: string | null;
  deliveredAt: string | null;
  isBilled: boolean;
  billedAt: string | null;
  isTestData?: boolean;
  testRunId?: string | null;
  cancellationReason: string;
  handledBy: string;
  notes: string;
  createdAt: string;
}

export interface StoreOrderPaymentOptions {
  paymentConfirmed?: boolean;
  amountReceived?: number;
  paymentReferenceNumber?: string;
}

export interface AdminContextType {
  // Authentication
  authLoading: boolean;
  dashboardLoading: boolean;
  roomsLoading: boolean;
  ratesLoading: boolean;
  settingsLoading: boolean;
  currentUser: AdminUser | null;
  sendPasswordReset: (email: string) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;

  // Rooms
  rooms: Room[];
  toggleHousekeepingStatus: (roomId: string) => void | Promise<void>;
  updateRoomConfig: (roomId: string, updates: Partial<Room>) => Promise<{ success: boolean; error?: string }>;
  unblockRoom: (roomId: string) => Promise<{ success: boolean; cancelledBlocks: number; error?: string }>;
  addRoomBlock: (roomId: string, dates: { from: string; to: string }, reason: string) => void | Promise<void>;
  createRoom: (input: CreateRoomInput) => Promise<{ success: boolean; error?: string; roomId?: string }>;
  deleteRoom: (roomId: string) => Promise<{ success: boolean; error?: string; blockedByActiveBookings?: number }>;
  hasActiveBookings: (roomId: string) => number;

  // Bookings
  bookings: Booking[];
  // Per MRB-12 (2026-08-03, per decision #179 — proposed):
  // reservation headers + the reservation-scope paid-amount
  // aggregate. Hydrated by the AdminContext listener so the
  // Bookings table row can render the reservation-scope
  // total + balance without re-summing the filtered in-memory
  // children.
  reservations: Reservation[];
  reservationPaidAmount: Record<string, number>;
  updateBookingStatus: (
    bookingId: string,
    status: Booking["status"],
    details?: Partial<Booking>,
    // Per MRB-13 (2026-08-02, per decision #166):
    // optional request options. The cancel flow
    // uses `options.scope` to forward the
    // reservation-scope selector to the server.
    // Other status transitions ignore the field.
    options?: { scope?: "room" | "reservation" }
  // Per #11 (operator-reported 2026-08-20): the
  // returned object carries the `emailQueued`
  // flag for the `booking-confirmed` server
  // response. Other status transitions return
  // `null` or an object without `emailQueued`.
  // Back-compat safe — existing callers that
  // don't read the return value still work.
  ) => Promise<{ emailQueued?: boolean } | null>;
  resolveEarlyCheckin: (bookingId: string, status: "approved" | "declined", staffNote?: string, confirmedTime?: string) => Promise<{ success: boolean; error?: string }>;
  grantEarlyCheckin: (bookingId: string, confirmedTime: string, staffNote?: string) => Promise<{ success: boolean; error?: string }>;
  // Per RSQ-01 (2026-11-19): the reschedule + extend responses
  // carry the server's `emailQueued` flag, so the desk's toast can
  // branch on whether the guest-notification email actually went
  // out. `false` = the email failed (the `failed_emails` banner
  // lists it, and the drawer can re-send it manually).
  rescheduleBooking: (input: { bookingId: string; roomId: string; checkIn: string; checkOut: string; reason?: string }) => Promise<{ success: boolean; error?: string; data?: Partial<Booking> & { emailQueued?: boolean } }>;
  // Per EXT-01 (2026-01-27): the extend-stay path locks roomId + checkIn to the booking's current values.
  extendStayBooking: (input: { bookingId: string; checkOut: string; reason?: string }) => Promise<{ success: boolean; error?: string; data?: Partial<Booking> & { emailQueued?: boolean } }>;
  // Per RAR-01 (2026-11-19, decision #323): the pre-assigned room
  // OVERRIDE. Re-points a booking at a different room of the SAME
  // CATEGORY. The body carries no dates and no price — the server
  // reads both from the booking and carries them forward verbatim,
  // so the guest's total cannot move. The response echoes the
  // booking's `totalPrice` so the caller can show what stayed the
  // same, plus the new room identity.
  assignBookingRoom: (input: { bookingId: string; roomId: string; reason?: string }) => Promise<{ success: boolean; error?: string; data?: { roomId: string; roomNumber: string; roomType: string; totalPrice: number; unchanged: boolean } }>;
  bookingEditRequests: BookingEditRequest[];
  createBookingEditRequest: (input: CreateBookingEditRequestInput) => Promise<{ success: boolean; error?: string; data?: { requestId: string; status: string; appliedImmediately: boolean; emailQueued?: boolean } }>;
  withdrawBookingEditRequest: (requestId: string) => Promise<{ success: boolean; error?: string }>;
  approveBookingEditRequest: (input: { requestId: string; notifyGuest?: boolean }) => Promise<{ success: boolean; error?: string; data?: { status: string; emailQueued?: boolean } }>;
  rejectBookingEditRequest: (input: { requestId: string; rejectionReason: string }) => Promise<{ success: boolean; error?: string }>;
  addOnsitePayment: (bookingId: string, paymentId: string, amount: number, method: string, note: string, transactionReference?: string) => Promise<{ success: boolean; error?: string }>;
  // Per BR-05 (2026-10-13, decision #234): the staff
  // breakfast admin-context wrappers. Each wraps the
  // corresponding staff-token-gated server endpoint,
  // mirrors the `addOnsitePayment` `{ success, error }`
  // return shape, and pulls the staff token from
  // `auth.currentUser?.getIdToken(true)` so the call
  // site stays a one-liner. The shapes match the BR-04
  // + BR-05 spec additions to `OnsitePayment` so the
  // follow-up refund flow (BR-06) can read the entries
  // back without further admin-context shape changes.
  staffUpdateBreakfast: (input: {
    bookingId: string;
    add: Array<{ slotKey: string; mealId: string; mealName: string; price: number }>;
    change: Array<{ slotKey: string; mealId: string; mealName: string; price: number }>;
    remove: Array<{ slotKey: string }>;
    overrideCutoff: boolean;
    overrideReason: string | null;
  }) => Promise<{ success: boolean; error?: string; data?: any }>;
  markBreakfastServed: (input: {
    bookingId: string;
    slotKey: string;
    action: "serve" | "unserve";
    reason: string | null;
  }) => Promise<{ success: boolean; error?: string; data?: any }>;
  markBreakfastRefundPaid: (input: {
    bookingId: string;
    refundId: string;
    method: string;
    transactionReference?: string | null;
    note?: string | null;
  }) => Promise<{ success: boolean; error?: string; data?: any }>;
  // Per BR-12.1 (2026-10-15, decision #247 reserved):
  // the staff "other add-ons" admin-context wrapper.
  // Calls `/api/bookings/addons/staff-update` with the
  // staff's Bearer token. Mirrors `staffUpdateBreakfast`
  // shape (success/error + server data) so the
  // caller's toast + state-update flows stay uniform
  // with the rest of the admin booking-drawer.
  staffUpdateOtherAddOns: (input: {
    bookingId: string;
    add: Array<{
      selectionKey: string;
      addOnId: string;
      quantity: number;
      priceSnapshot: number;
      nameSnapshot: string;
      unitSnapshot: "per-person" | "per-stay";
      cutoffHoursBeforeCheckInSnapshot: number;
    }>;
    change: Array<{
      selectionKey: string;
      addOnId: string;
      quantity: number;
      priceSnapshot: number;
      nameSnapshot: string;
      unitSnapshot: "per-person" | "per-stay";
      cutoffHoursBeforeCheckInSnapshot: number;
    }>;
    remove: Array<{ selectionKey: string }>;
    overrideReason: string | null;
  }) => Promise<{ success: boolean; error?: string; data?: any }>;
  markOtherAddOnServed: (input: {
    bookingId: string;
    selectionKey: string;
  }) => Promise<{ success: boolean; error?: string; data?: any }>;
  updateOtherAddOnPrep: (input: {
    bookingId: string;
    selectionKey: string;
    status: OtherAddOnPrepStatus;
    note?: string | null;
  }) => Promise<{ success: boolean; error?: string; data?: any }>;
  // Per fix/walkin-split-name (2026-07-25): the walk-in modal
  // mirrors the guest `/book` page and collects `firstName` +
  // `lastName` as separate fields. The server combines them
  // into `Booking.guestName` for storage (matches the guest
  // page's wire shape). No more split-on-space kludge on the
  // client — single-name guests, compound names, and
  // non-Western name orders all round-trip cleanly.
  addWalkinBooking: (
    input: Omit<Booking, "id" | "bookingRef" | "createdAt" | "guestName"> & {
      firstName: string;
      lastName: string;
      totalPriceOverride?: number;
      // Per MRB-07 (2026-08-02, per decision #159): the reservation's
      // room stays, when the desk booked more than one room.
      rooms?: Array<{
        roomId: string;
        numAdults: number;
        numChildren: number;
        extraBedCount: number;
      }>;
      // Per NBS-2026-08-08 (F1, booking-flow audit 2026-08-08):
      // the optional client-preallocated `bookingId` +
      // `reservationId`. See the implementation JSDoc for
      // the retry-after-uncertain-response contract.
      preallocatedBookingId?: string;
      preallocatedReservationId?: string;
      staffHoldId?: string;
    }
  ) => Promise<{ success: boolean; error?: string }>;
  resendBookingEmail: (bookingId: string, action: string) => Promise<{ success: boolean; error?: string }>;
  // Per Phase 12 — Dashboard Payment Rejection & Reference
  // Verification (2026-07-15). Bounces a `payment-uploaded`
  // booking back to `pending` (room stays held), emails
  // the guest with the reason, and writes a `payment`
  // notification for the bell.
  verifyAndRecordPayment: (bookingId: string, paymentId: string, amount: number, method: string, transactionReference?: string, note?: string) => Promise<{ success: boolean; error?: string; siblingFlippedCount?: number }>;
  rejectPayment: (bookingId: string, reason: string) => Promise<{ success: boolean; error?: string; siblingRejectedCount?: number }>;
  // Per LOW-1 (reports audit 2026-08-10) + DECISIONS-FEATURES.md #99:
  // staff-toggled LOU (Letter of Undertaking) flag for
  // corporate chargeback bookings.
  setLouReceived: (bookingId: string, louReceived: boolean) => Promise<{ success: boolean; error?: string }>;
  // Per feat/staff-special-requests-capture (2026-08-21):
  // the staff-only closed-loop write for the booking's
  // `specialRequests` field. The public /book form no longer
  // collects a free-text value (see feat/special-requests-
  // redirect, commit 78a79f7); requests arrive via email or
  // phone and the front desk types them into the booking from
  // the drawer editor, the walk-in modal, or the calendar-
  // create modal. The server stamps the value + the last-edit
  // metadata (`specialRequestsUpdatedAt` + `...UpdatedBy`) in
  // a single transaction.
  updateBookingSpecialRequests: (bookingId: string, value: string) => Promise<{ success: boolean; error?: string }>;
  // Per CWB (decision #122, 2026-07-23): staff-triggered
  // transition from `payment-uploaded` to `confirmed` when
  // a positive balance will be collected at check-in. Server
  // enforces the same `unpaidCheckoutApprovalThreshold` /
  // admin gate as the unpaid-checkout flow and returns a
  // structured 403 with `thresholdExceeded: true` when the
  // balance is over the limit and the operator is
  // `front-desk` — the form handles the copy in that case.
  confirmBookingWithBalance: (bookingId: string, reason: string) => Promise<{ success: boolean; error?: string; thresholdExceeded?: boolean; threshold?: number; balance?: number }>;
  roomBlocks: RoomBlock[];
  createRoomBlock: (input: { roomId: string; startDate: string; endDate: string; reason: string; notes?: string }) => Promise<{ success: boolean; error?: string; blockId?: string }>;
  createBulkRoomBlocks: (input: { roomIds: string[]; startDate: string; endDate: string; reason: string; notes?: string }) => Promise<{ success: boolean; error?: string; blockIds?: string[] }>;
  updateRoomBlock: (input: { blockId: string; startDate: string; endDate: string; reason: string; notes?: string }) => Promise<{ success: boolean; error?: string }>;
  cancelRoomBlock: (blockId: string) => Promise<{ success: boolean; error?: string }>;
  staffInventoryHolds: StaffInventoryHold[];
  acquireStaffInventoryHold: (input: { roomIds: string[]; startDate: string; endDate: string }) => Promise<{ success: boolean; error?: string; hold?: StaffInventoryHold }>;
  extendStaffInventoryHold: (holdId: string) => Promise<{ success: boolean; error?: string; hold?: StaffInventoryHold }>;
  releaseStaffInventoryHold: (holdId: string) => Promise<{ success: boolean; error?: string }>;

  // Vouchers & Corporate Rates
  vouchers: Voucher[];
  addVoucher: (voucher: Omit<Voucher, "id" | "createdAt" | "usageCount">) => Promise<{ success: boolean; error?: string }>;
  updateVoucher: (voucherId: string, voucher: Omit<Voucher, "id" | "code" | "createdAt" | "createdBy" | "usageCount">) => Promise<{ success: boolean; error?: string }>;
  toggleVoucherActive: (voucherId: string) => void;
  promotions: Promotion[];
  promotionsLoading: boolean;
  createPromotion: (input: PromotionWriteInput) => Promise<{ success: boolean; id?: string; error?: string }>;
  updatePromotion: (id: string, input: Partial<PromotionWriteInput>) => Promise<{ success: boolean; error?: string }>;
  deletePromotion: (id: string) => Promise<{ success: boolean; error?: string }>;
  uploadPromotionPoster: (promoId: string, file: File) => Promise<string>;
  corporateCodes: CorporateCode[];
  addCorporateCode: (code: CorporateCode) => Promise<{ success: boolean; error?: string }>;
  updateCorporateCode: (code: string, updates: Omit<CorporateCode, "code" | "createdAt" | "createdBy" | "usageCount" | "linkedInquiryId">) => Promise<{ success: boolean; error?: string }>;
  toggleCorporateCodeActive: (code: string) => void;
  deleteCorporateCode: (code: string) => void;

  // Corporate Inquiries
  corporateInquiries: CorporateInquiry[];
  updateInquiryStatus: (inquiryId: string, status: CorporateInquiry["status"]) => Promise<void>;
  addInquiryNote: (inquiryId: string, text: string) => Promise<void>;
  // Per BR-08 (decision #238, 2026-10-14 — close-out):
  // the corporate-inquiry conversion no longer carries an
  // `hasBreakfast` toggle. Corporate groups negotiate their
  // own catering separately from the room rate; the server
  // `convert-inquiry` endpoint accepts no breakfast flag
  // (the booking is created with `breakfastTotal: 0` and
  // `hasAnyBreakfast: false`).
  convertInquiryToBooking: (input: {
    inquiryId: string;
    roomId: string;
    checkIn: string;
    checkOut: string;
    guests: number;
    paymentMethod: string;
    ratePerNightOverride?: number | null;
  }) => Promise<{ success: boolean; error?: string; bookingId?: string; bookingRef?: string; totalPrice?: number }>;

  // Members
  members: Member[];
  updateMemberPoints: (memberId: string, amount: number, type: PointsLog["type"], reason: string) => Promise<{ success: boolean; error?: string }>;
  toggleMemberActive: (memberId: string, isActive: boolean) => Promise<{ success: boolean; error?: string }>;
  linkBookingToMember: (memberUid: string, bookingId: string, reason: string) => Promise<{ success: boolean; error?: string; alreadyLinked?: boolean; bookingRef?: string }>;

  // Intercom Inbox
  intercoms: Record<string, IntercomMessage[]>;
  intercomThreads: Record<string, IntercomThread>;
  sendIntercomMessage: (roomId: string, text: string, sender?: "guest" | "front-desk") => void;
  markChatAsRead: (roomId: string) => void;
  setIntercomResolved: (roomId: string, resolved: boolean) => void | Promise<void>;
  incomingCall: IncomingCall | null;
  triggerIncomingCall: (roomId: string, guestName: string) => void | Promise<void>;
  acceptCall: () => void | Promise<void>;
  declineCall: () => void | Promise<void>;

  // Per-call mute state. Mirrors the "Mute" button on every phone /
  // conferencing app: scoped to the active call only and auto-resets
  // to unmuted on the next call. The active-call banner reads this
  // flag and shows Mute / Unmute accordingly; clicking toggles the
  // local MediaStreamTrack's `enabled` property so the remote end
  // hears silence while muted without disconnecting. We deliberately
  // do NOT persist this across calls — a stale mute on a fresh call
  // is a worse UX than asking the operator to reach for the button.
  // Owned by AdminContext because the MediaStream itself lives here
  // (set in acceptCall from getUserMedia). Implementation details in
  // the `toggleMicMute` and lifecycle reset below.
  isMicMuted: boolean;
  toggleMicMute: () => void;
  // Per decision #219 (2026-08-19): returns the LIVE `track.enabled`
  // state (the single source of truth for the mic). The banner
  // reads this on every render so the pill + button can never
  // disagree with the audio. `isMicMuted` is kept as a hint for
  // `toggleMicMute` but is no longer the displayed state.
  getActualMicMuted: () => boolean;

  // Per-staff intercom audio routing (see `plan/features/INTERCOM-AUDIO-ROUTING.md`).
  // The hook lives in `AdminProvider` so every consumer (call audio,
  // notification sound, Audio Settings page) sees the same live value.
  audioRouting: AudioRoutingShape;
  audioRoutingLoading: boolean;
  audioRoutingError: string | null;
  applyAudioSink: (el: HTMLMediaElement | null | undefined, surface: AudioSurface) => Promise<boolean>;
  updateAudioRouting: (next: Partial<AudioRoutingShape>) => Promise<void>;
  resetAudioRouting: () => Promise<void>;

  // Store Orders
  storeOrders: StoreOrder[];
  createStoreOrder: (input: {
    bookingId?: string | null;
    isWalkIn?: boolean;
    roomId: string;
    roomNumber: string;
    guestName: string;
    items: Array<{ itemId: string; quantity: number }>;
    paymentMethod: string;
    notes?: string;
  }) => Promise<{ success: boolean; orderId?: string; orderRef?: string; totalAmount?: number; error?: string }>;
  updateStoreOrderStatus: (
    orderId: string,
    status: StoreOrder["status"],
    cancellationReason?: string,
    paymentOptions?: StoreOrderPaymentOptions
  ) => void | Promise<void>;
  billStoreOrder: (orderId: string) => void | Promise<void>;
  storeItems: StoreItem[];
  addStoreItem: (item: StoreItemInput) => Promise<void>;
  updateStoreItem: (itemId: string, updates: Partial<StoreItemInput>) => Promise<void>;
  deleteStoreItem: (itemId: string) => Promise<void>;

  // Configurations
  hotelConfig: any;
  emailTriggers: EmailTriggersMap;
  seasonalRateOverrides: SeasonalRateOverride[];
  websiteContent: any;
  rewardsConfig: any;
  breakfastConfig: any;
  storeConfig: StoreConfig;
  // `true` until the first `settings/websiteContent` snapshot
  // arrives from Firestore. The Branding tab's asset previews
  // need this to avoid flashing the static fallback logo /
  // placeholder photo before the admin's custom upload is known
  // — see `usePublicSiteContent` for the same pattern in the
  // guest app's empty initial state. Set to `false` the first
  // time the `websiteContent` case fires in the settings
  // `onSnapshot` listener below.
  websiteContentLoading: boolean;
  seoSettings: import("@spark-inn/shared").SeoSettings;
  updateSettings: (section: "hotelConfig" | "websiteContent" | "rewardsConfig" | "breakfastConfig" | "storeConfig" | "seo" | "emailTriggers", data: any) => Promise<boolean>;

  // Staff Accounts
  staff: StaffMember[];
  createStaff: (input: { fullName: string; email: string; password: string; phone?: string; nationality?: string; role: StaffRole }) => Promise<{ success: boolean; error?: string; converted?: boolean; mode?: "converted" | "repaired" }>;
  disableStaff: (uid: string) => Promise<{ success: boolean; error?: string }>;
  updateStaff: (input: { uid: string; fullName: string; email: string; phone?: string; nationality?: string; role: StaffRole; password?: string }) => Promise<{ success: boolean; error?: string }>;

  // Room Types Config
  roomTypes: RoomTypeEntry[];
  addRoomType: (
    rt: {
      value: string;
      label: string;
      shortLabel: string;
      imageUrls?: string[];
      bedDefinition: string;
      description: string;
      amenities: string[];
      maxCapacity: number;
      // Per CHD-02 (2026-08-01, per decision #144): per-room-type
      // child cap. `maxCapacity` is now the ADULT cap (the
      // semantic shift is safe because every existing booking has
      // `numChildren = 0`). The default seed is keyed on
      // `maxCapacity` (a Single allows 0, a Family allows 2). Admins
      // can tune via the Room Types editor (CHD-03). Absent fields
      // normalize via `normalizeMaxChildren` so legacy settings hydrate.
      maxChildren?: number;
      maxTotalGuests?: number | null;
      includedBreakfastGuestsPerRoom?: number | null;
      pricePerNight: number;
      weekendRate: number;
      corporateRate: number;
      // Per EXB-01 (2026-07-31): extra-bed allowance + rate.
      // `maxExtraBeds` is 0 by default (no separate `allowsExtraBed`
      // boolean per the spec). Absent fields normalize to 0.
      maxExtraBeds?: number;
      extraBedRate?: number;
      // Per SR-01..05 (2026-10-12): the per-type subset of
      // `HotelConfig.bedSetups[].value` offered to the guest on
      // the booking Step 2 bed-set-up selector. Empty array means
      // "no set-up choice for this type" (the Step 2 selector is
      // hidden entirely). The runtime implementation intersects
      // this against the live catalog before write — see
      // `intersectBedSetupValues` below.
      bedSetupValues?: string[];
    }
  ) => Promise<void>;
  updateRoomType: (
    value: string,
    updates: Partial<
      Pick<
        RoomTypeEntry,
        | "label"
        | "shortLabel"
        | "imageUrls"
        | "bedDefinition"
        | "description"
        | "amenities"
        | "maxCapacity"
        | "maxChildren"
        | "maxTotalGuests"
        | "includedBreakfastGuestsPerRoom"
        | "pricePerNight"
        | "weekendRate"
        | "corporateRate"
        | "maxExtraBeds"
        | "extraBedRate"
        | "bedSetupValues"
      >
    >
  ) => Promise<void>;
  deleteRoomType: (value: string) => Promise<void>;
  // Bulk-replace the room types array in a single Firestore write.
  // Used by the Rates matrix save, where N concurrent single-type
  // writes would race on the shared array field (RTS-01 — see
  // `plan/project/ROADMAP.md §RTS-02`). Throws if the write fails;
  // rolls back the optimistic state on failure.
  saveRoomTypes: (types: RoomTypeEntry[]) => Promise<void>;
  uploadRoomTypePhoto: (typeValue: string, file: File) => Promise<{ success: boolean; error?: string; url?: string }>;
  removeRoomTypePhoto: (typeValue: string, url: string) => Promise<{ success: boolean; error?: string }>;
  reorderRoomTypePhotos: (typeValue: string, imageUrls: string[]) => Promise<{ success: boolean; error?: string }>;

  // Per SR-01..05 (2026-10-12): the admin-configurable
  // bed set-ups + additional preferences catalogs that
  // drive the guest booking Step 2 selectors. Both
  // functions do a full-replace write to
  // `settings/hotelConfig` + revalidate on the main
  // subscription; the rollback-on-failure pattern matches
  // `saveRoomTypes` above.
  bedSetupsCatalog: BedSetupOption[];
  bookingPreferencesCatalog: BookingPreferenceOption[];
  updateBedSetups: (next: BedSetupOption[]) => Promise<void>;
  updateBookingPreferences: (next: BookingPreferenceOption[]) => Promise<void>;

  // Branding assets (per-page hero photos + logo overrides). The
  // `key` is a dot-path inside `settings/websiteContent`, e.g.
  // "homepage.heroPhotoUrl" or "branding.logoNavbarOnDark". Each
  // upload overwrites the Firestore URL; `resetBrandingAsset` clears
  // it back to the empty default (so the guest app falls back to
  // the deploy-time `public/brand/` asset or the static fallback in
  // `guest-app/src/data/homepage.ts`).
  uploadBrandingAsset: (
    key: string,
    file: File
  ) => Promise<{ success: boolean; error?: string; url?: string }>;
  resetBrandingAsset: (key: string) => Promise<{ success: boolean; error?: string }>;

  // Payment Methods — dynamic CRUD + per-method QR upload. See
  // `plan/features/SETTINGS.md §Payment Methods` for the UX spec.
  paymentMethods: PaymentMethodConfig[];
  addPaymentMethod: (config: PaymentMethodConfig) => Promise<void>;
  updatePaymentMethod: (method: string, updates: Partial<PaymentMethodConfig>) => Promise<void>;
  reorderPaymentMethods: (next: PaymentMethodConfig[]) => Promise<void>;
  deletePaymentMethod: (method: string) => Promise<void>;
  // Per NBS-04 (2026-07-31): booking sources are admin-editable in
  // Settings. See `plan/features/SETTINGS.md §Booking Sources` for
  // the UX spec. Same shape as payment methods (add / update / delete
  // / reorder) with delete-protection for system-assigned sources
  // (`online` / `walk-in` / `corporate` per NBS-05).
  bookingSources: BookingSourceConfig[];
  addBookingSource: (config: BookingSourceConfig) => Promise<void>;
  updateBookingSource: (source: string, updates: Partial<Omit<BookingSourceConfig, "source">>) => Promise<void>;
  reorderBookingSources: (next: BookingSourceConfig[]) => Promise<void>;
  deleteBookingSource: (source: string) => Promise<void>;
  uploadPaymentMethodQr: (
    method: string,
    file: File
  ) => Promise<{ success: boolean; error?: string; url?: string }>;
  resetPaymentMethodQr: (method: string) => Promise<{ success: boolean; error?: string }>;

  // Per MBUX-04 (decision #256, 2026-10-15) — optional breakfast
  // meal thumbnails managed from Settings -> Dining. Both return the
  // new absolute URL / nothing rather than writing Firestore
  // themselves: the caller merges `imageUrl` into the meal row and
  // saves through the normal `handleSaveBreakfast` path, so the
  // Zod schema validates the row like any other edit.
  uploadBreakfastMealImage: (
    mealId: string,
    file: File
  ) => Promise<{ success: boolean; error?: string; url?: string }>;
  removeBreakfastMealImage: (
    mealId: string,
    previousUrl: string
  ) => Promise<{ success: boolean; error?: string }>;

  // Audio Notifications & Intercom Counts
  unreadIntercomCount: number;
  soundsEnabled: boolean;
  setSoundsEnabled: (enabled: boolean) => void;
  playSynthNotification: (type: "booking" | "payment" | "message" | "arrival" | "departure" | "early-checkin-request") => void;

  // Notification Center (Phase 12 — decision #120)
  notifications: Notification[];
  // Per #11 (operator-reported 2026-08-20): the
  // `failed_emails` collection listener surfaces
  // here so the dashboard's `FailedEmailsBanner`
  // can read the DLQ on every render. Admin-only —
  // front-desk staff reset the state on
  // non-admin sessions (see the listener
  // short-circuit).
  failedEmails: FailedEmail[];
  failedEmailsLoading: boolean;
  notificationsLoading: boolean;
  unreadNotificationCount: number;
  markNotificationRead: (notificationId: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;

  // Environment Test Runs (ETR)
  testRuns: TestRun[];
  testRunsLoading: boolean;
  createTestRun: (input: { name: string; environment: "staging" | "production"; durationMinutes: number }) => Promise<{ success: boolean; error?: string; token?: string }>;
  closeTestRun: (runId: string) => Promise<{ success: boolean; error?: string; manifest?: any }>;
  deleteTestRun: (runId: string) => Promise<{ success: boolean; error?: string }>;
  refreshTestRuns: () => Promise<void>;
}

const AdminContext = createContext<AdminContextType | undefined>(undefined);
const ADMIN_IDLE_TIMEOUT_MS = 8 * 60 * 60 * 1000;

function isStaffRole(role: unknown): role is StaffRole {
  return role === "admin" || role === "front-desk";
}

// FD-01 (E2E audit 2026-07-17): export the idle timeout constant
// so tests can reference it. AdminProvider accepts an optional
// idleTimeoutMs prop so the duration is injectable for testing
// without waiting 8 hours.
export const DEFAULT_ADMIN_IDLE_TIMEOUT_MS = ADMIN_IDLE_TIMEOUT_MS;

export function AdminProvider({ children, idleTimeoutMs }: { children: ReactNode; idleTimeoutMs?: number }) {
  // Auth State
  const [authLoading, setAuthLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<AdminContextType["currentUser"]>(null);
  // Per RPT-01 (2026-10-23 handoff §4): tracks the uid whose staff
  // `role` claim has already been force-refreshed, so the auth handler
  // refreshes the ID token ONCE per uid instead of on every auth event.
  // A forced refresh mints a new token, which fires
  // `onAuthStateChanged` again — forcing one on every event is a
  // feedback loop. Declared at the component level (never inside an
  // effect body) so it survives for the provider's lifetime.
  const forcedRoleForUidRef = useRef<string | null>(null);

  // Per-staff intercom audio routing (see `plan/features/INTERCOM-AUDIO-ROUTING.md`).
  // Subscribed once at the provider level so every consumer — the
  // Audio Settings page, the IntercomInboxPage notification sound,
  // and the WebRTC remote stream created in `acceptCall` — sees the
  // same live value without each opening its own Firestore listener.
  const audioRoutingState = useAudioRouting(currentUser?.uid ?? null);

  useEffect(() => {
    void setPersistence(auth, browserSessionPersistence).catch(() => undefined);

    // Per RPT-01 (QA pass 2026-10-21) + the 2026-10-23 handoff §4:
    // the staff `role` custom claim only reaches the client after a
    // forced token refresh, so the FIRST sign-in for a uid must force
    // one. Forcing it on EVERY auth event, however, is a feedback
    // loop: `getIdTokenResult(user, true)` mints a new ID token, the
    // SDK fires `onAuthStateChanged` again for the new token, and the
    // handler forces another refresh — forever. The observed symptom
    // was five forced refreshes in ~3ms at load, then one every 30s.
    //
    // That churn was the RPT-01 defect's engine: every firing built a
    // BRAND-NEW `currentUser` object, so every effect whose dependency
    // array listed `currentUser` was torn down and re-attached on each
    // refresh. The Bookings LIST's ledger listeners
    // (`collectionGroup("payments")` / `collectionGroup("refunds")`)
    // were re-subscribed before their first snapshot could land, so the
    // ledger index stayed EMPTY and every row read "₱0 paid". The
    // booking DRAWER was unaffected because its listener depends on
    // `selectedBooking?.id` — a stable primitive — so it stayed
    // attached. The live proof: the list reported Balance due 69 /
    // Needs attention 10 (exactly what an empty index produces) while
    // the drawer showed the real amounts, with NO console error.
    //
    // Two changes close it:
    //   1. force the token refresh only ONCE per uid (below), and
    //   2. keep `currentUser`'s identity STABLE across refreshes by
    //      returning the previous object when nothing meaningful
    //      changed (below). A stable identity means the listener
    //      effects are not re-subscribed at all.
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        forcedRoleForUidRef.current = null;
        setCurrentUser(null);
        setAuthLoading(false);
        return;
      }

      try {
        const needsForcedRefresh = forcedRoleForUidRef.current !== firebaseUser.uid;
        const tokenResult = await getIdTokenResult(firebaseUser, needsForcedRefresh);
        if (!isStaffRole(tokenResult.claims.role)) {
          await firebaseSignOut(auth);
          setCurrentUser(null);
          return;
        }
        const role = tokenResult.claims.role;
        forcedRoleForUidRef.current = firebaseUser.uid;

        const email = firebaseUser.email ?? "";
        const displayName = firebaseUser.displayName ?? null;

        // Keep the identity stable when nothing meaningful changed, so
        // the `[currentUser]`-dependency effects are not re-subscribed
        // on every token refresh. See the note above.
        setCurrentUser((prev) =>
          prev &&
          prev.uid === firebaseUser.uid &&
          prev.email === email &&
          prev.displayName === displayName &&
          prev.role === role
            ? prev
            : { uid: firebaseUser.uid, email, displayName, role }
        );
      } catch {
        setCurrentUser(null);
      } finally {
        setAuthLoading(false);
      }
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!currentUser) return;

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const resetIdleTimer = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      timeoutId = setTimeout(() => {
        void firebaseSignOut(auth).finally(() => {
          setCurrentUser(null);
        });
      }, idleTimeoutMs ?? ADMIN_IDLE_TIMEOUT_MS);
    };

    const events = ["click", "keydown", "mousemove", "scroll", "touchstart", "visibilitychange"];
    events.forEach((eventName) => window.addEventListener(eventName, resetIdleTimer, { passive: true }));
    resetIdleTimer();

    return () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      events.forEach((eventName) => window.removeEventListener(eventName, resetIdleTimer));
    };
  }, [currentUser, idleTimeoutMs]);

  const signIn = async (email: string, password: string) => {
    setAuthLoading(true);
    try {
      await setPersistence(auth, browserSessionPersistence);
      const credential = await signInWithEmailAndPassword(auth, email, password);
      const tokenResult = await getIdTokenResult(credential.user, true);
      if (!isStaffRole(tokenResult.claims.role)) {
        await firebaseSignOut(auth);
        setCurrentUser(null);
        throw new Error("This account is not authorized for the admin dashboard.");
      }
      const role = tokenResult.claims.role;

      setCurrentUser({
        uid: credential.user.uid,
        email: credential.user.email ?? email,
        displayName: credential.user.displayName ?? null,
        role
      });
    } finally {
      setAuthLoading(false);
    }
  };

  const signOut = async () => {
    await firebaseSignOut(auth);
    setCurrentUser(null);
  };

  const sendPasswordReset = async (email: string) => {
    await sendPasswordResetEmail(auth, email);
  };

  // Rooms Data State
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(true);

  useEffect(() => {
    if (!currentUser) {
      setRooms([]);
      setRoomsLoading(true);
      return;
    }
    setRoomsLoading(true);
    const roomsRef = collection(db, "rooms");
    const roomPrivateRef = collection(db, "roomPrivate");
    let latestRooms: Array<Room & { legacyRemarks?: string; legacyBlockReason?: string }> = [];
    let latestPrivate = new Map<string, { remarks: string; blockReason: string }>();

    const publishRooms = () => {
      const merged = latestRooms.map((room) => {
        const privateData = latestPrivate.get(room.id);
        return {
          ...room,
          remarks: privateData?.remarks ?? room.legacyRemarks ?? "",
          blockReason: privateData?.blockReason ?? room.legacyBlockReason ?? ""
        };
      });
      merged.sort((a, b) =>
        a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true })
      );
      setRooms(merged);
      setRoomsLoading(false);
    };

    const migrateLegacyPrivateFields = (roomId: string, data: any) => {
      const hasLegacyRemarks = typeof data.remarks === "string" && data.remarks.length > 0;
      const hasLegacyBlockReason = typeof data.blockReason === "string" && data.blockReason.length > 0;
      if (!hasLegacyRemarks && !hasLegacyBlockReason) return;

      void setDoc(doc(db, "roomPrivate", roomId), {
        ...(hasLegacyRemarks ? { remarks: data.remarks } : {}),
        ...(hasLegacyBlockReason ? { blockReason: data.blockReason } : {}),
        updatedAt: serverTimestamp()
      }, { merge: true }).then(() => updateDoc(doc(db, "rooms", roomId), {
        ...(hasLegacyRemarks ? { remarks: deleteField() } : {}),
        ...(hasLegacyBlockReason ? { blockReason: deleteField() } : {}),
        updatedAt: serverTimestamp()
      })).catch((error) => {
        console.error("Error migrating room private fields:", error);
      });
    };

    const unsubscribeRooms = onSnapshot(
      roomsRef,
      (snapshot) => {
        const roomsData: Array<Room & { legacyRemarks?: string; legacyBlockReason?: string }> = [];
        const parseDateString = (val: any) => {
          if (!val) return null;
          if (typeof val.toDate === "function") {
            return val.toDate().toISOString().split("T")[0];
          }
          if (val instanceof Date) {
            return val.toISOString().split("T")[0];
          }
          if (typeof val === "string") {
            return val.split("T")[0];
          }
          return null;
        };
        snapshot.forEach((doc) => {
          const data = doc.data();
          migrateLegacyPrivateFields(doc.id, data);
          roomsData.push({
            id: doc.id,
            name: data.name || "",
            roomNumber: data.roomNumber || "",
            type: data.type || "",
            isActive: data.isActive !== false,
            status: data.status || "available",
            housekeepingStatus: data.housekeepingStatus || "clean",
            blockedFrom: parseDateString(data.blockedFrom),
            blockedTo: parseDateString(data.blockedTo),
            blockReason: "",
            remarks: "",
            legacyBlockReason: data.blockReason || "",
            legacyRemarks: data.remarks || "",
            qrToken: data.qrToken || "",
            // Per ATR-03: the denormalized attribution fields, read
            // straight off the room document. They are OPTIONAL — a
            // legacy room written before ATR-03 has none of them, and
            // the inline surfaces omit the provenance line rather
            // than rendering an empty attribution.
            updatedBy: data.updatedBy || "",
            updatedByName: data.updatedByName || "",
            statusChangedAt: data.statusChangedAt || null,
            statusChangedBy: data.statusChangedBy || "",
            statusChangedByName: data.statusChangedByName || "",
            housekeepingUpdatedAt: data.housekeepingUpdatedAt || null,
            housekeepingUpdatedBy: data.housekeepingUpdatedBy || "",
            housekeepingUpdatedByName: data.housekeepingUpdatedByName || "",
            createdBy: data.createdBy || "",
            createdByName: data.createdByName || ""
          });
        });

        latestRooms = roomsData;
        publishRooms();
      },
      (error) => {
        console.error("Error listening to rooms collection:", error);
        setRoomsLoading(false);
      }
    );

    const unsubscribePrivate = onSnapshot(
      roomPrivateRef,
      (snapshot) => {
        latestPrivate = new Map(
          snapshot.docs.map((privateDoc) => {
            const data = privateDoc.data();
            return [privateDoc.id, {
              remarks: data.remarks || "",
              blockReason: data.blockReason || ""
            }];
          })
        );
        publishRooms();
      },
      (error) => {
        console.error("Error listening to roomPrivate collection:", error);
      }
    );

    return () => {
      unsubscribeRooms();
      unsubscribePrivate();
    };
  }, [currentUser]);

  // ── ATR-03: room attribution + the `rooms.*` audit rows ─────────
  //
  // Per `plan/features/AUDIT-TRAIL.md` ATR-03: the room record itself
  // carries WHO changed it (the denormalized `updatedBy` /
  // `statusChangedBy` / `housekeepingUpdatedBy` triples), and every
  // room mutation records a `rooms.*` row in `auditLogs`.
  //
  // TWO CONTRACT RULES:
  //
  //   1. THE AUDIT WRITE NEVER ROLLS BACK THE PRIMARY MUTATION. The
  //      row is a side-effect of the save, so a failed write is
  //      logged and swallowed and the operator still sees the success
  //      toast. (The BR-12.1 add-on writer already works this way —
  //      see `writeAddOnAuditLog` in `SettingsPage.tsx`.)
  //
  //   2. EVERY ROW GOES THROUGH `buildAuditEntry`. That is what
  //      applies the PII redaction list: a redacted field lands in
  //      `changedFields` BY NAME ONLY, never in `before` / `after`.

  /** The acting staff member's display name, AT WRITE TIME. */
  const currentStaffName = (): string =>
    currentUser?.displayName || currentUser?.email || "Staff";

  /** The acting staff member's uid, or "" when there is no session. */
  const currentStaffUid = (): string => currentUser?.uid || "";

  /** A human label for a room row — never guest PII. */
  const roomTargetLabel = (room: Room): string =>
    `Room ${room.roomNumber}${room.type ? ` — ${room.type}` : ""}`;

  /**
   * The difference between the room as it is NOW and the update that
   * is about to be applied, as `before` / `after` maps.
   *
   * Only the fields that ACTUALLY changed are listed, so the audit
   * row answers "what changed" rather than "what was written".
   */
  const diffRoomUpdates = (
    room: Room,
    updates: Partial<Room>
  ): {
    changed: string[];
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  } => {
    const changed: string[] = [];
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(updates)) {
      // `id` is not a document field, and `remarks` / `blockReason`
      // live on `roomPrivate` — they are audited separately, against
      // that document.
      if (key === "id" || key === "remarks" || key === "blockReason") continue;
      const previous = (room as unknown as Record<string, unknown>)[key];
      if (previous === value) continue;
      changed.push(key);
      before[key] = previous ?? null;
      after[key] = value ?? null;
    }
    return { changed, before, after };
  };

  /**
   * Write one `rooms.*` audit row.
   *
   * Never throws: a failed audit write is logged and swallowed so the
   * primary mutation is never rolled back.
   */
  const writeRoomAuditRow = async (input: {
    action: AuditAction;
    targetCollection: "rooms" | "roomPrivate";
    targetId: string;
    targetLabel?: string;
    changedFields: string[];
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    reason?: string | null;
  }) => {
    const actor = currentStaffUid();
    // No session → no attributable actor → no row. A row with an
    // empty actor is rejected by the rules anyway, and a row nobody
    // can be named against is worse than no row.
    if (!actor) return;
    try {
      const entry = buildAuditEntry({
        action: input.action,
        targetCollection: input.targetCollection,
        targetId: input.targetId,
        targetLabel: input.targetLabel,
        changedFields: input.changedFields,
        before: input.before ?? null,
        after: input.after ?? null,
        actor,
        actorName: currentStaffName(),
        source: "client",
        reason: input.reason ?? null
      });
      await addDoc(collection(db, "auditLogs"), {
        ...entry,
        timestamp: serverTimestamp()
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn("rooms audit row write failed", error);
    }
  };

  const toggleHousekeepingStatus = async (roomId: string) => {
    const room = rooms.find(r => r.id === roomId);
    if (!room) return;

    // Per W1.15 / decision #88 / DASHBOARD-OVERVIEW.md: cycle order is
    // clean -> dirty -> in-progress -> clean (a room is cleaned, gets
    // used and goes dirty, is then taken for cleaning which is in-progress,
    // and returns to clean when done).
    let nextHK: Room["housekeepingStatus"] = "clean";
    if (room.housekeepingStatus === "clean") {
      nextHK = "dirty";
    } else if (room.housekeepingStatus === "dirty") {
      nextHK = "in-progress";
    } else {
      nextHK = "clean";
    }

    try {
      const roomRef = doc(db, "rooms", roomId);
      await updateDoc(roomRef, {
        housekeepingStatus: nextHK,
        // Per ATR-03: housekeeping gets its OWN attribution triple,
        // because it is the highest-frequency room write (a tap per
        // room per day) and would otherwise bury every other room
        // change under the general `updatedBy` stamp.
        housekeepingUpdatedAt: serverTimestamp(),
        housekeepingUpdatedBy: currentStaffUid(),
        housekeepingUpdatedByName: currentStaffName(),
        updatedAt: serverTimestamp()
      });
      // Per ATR-03: the `rooms.housekeeping` audit row.
      await writeRoomAuditRow({
        action: "rooms.housekeeping",
        targetCollection: "rooms",
        targetId: roomId,
        targetLabel: roomTargetLabel(room),
        changedFields: ["housekeepingStatus"],
        before: { housekeepingStatus: room.housekeepingStatus },
        after: { housekeepingStatus: nextHK }
      });
    } catch (error) {
      console.error("Error updating housekeeping status in Firestore:", error);
    }
  };

  const updateRoomConfig = async (roomId: string, updates: Partial<Room>): Promise<{ success: boolean; error?: string }> => {
    try {
      const roomRef = doc(db, "rooms", roomId);
      const existingRoom = rooms.find((r) => r.id === roomId);
      const isClearingBlock =
        Boolean(updates.status && updates.status !== "blocked")
        && existingRoom?.status === "blocked";
      const privateUpdates: Record<string, any> = {};
      if ("remarks" in updates) {
        privateUpdates.remarks = updates.remarks || "";
      }
      if ("blockReason" in updates) {
        privateUpdates.blockReason = updates.blockReason || "";
      } else if (isClearingBlock) {
        privateUpdates.blockReason = "";
      }
      const dataToUpdate: Record<string, any> = {
        ...updates,
        // Per ATR-03: the denormalized "who touched this room's
        // config" stamp. The rules pin `updatedBy` to the CALLER's
        // own uid (`roomAttributionOwnedByCaller()`), so a forged
        // stamp is rejected at the database, not just discouraged in
        // the UI.
        updatedBy: currentStaffUid(),
        updatedByName: currentStaffName(),
        updatedAt: serverTimestamp()
      };
      delete dataToUpdate.id; // Exclude ID from updates payload
      delete dataToUpdate.remarks;
      delete dataToUpdate.blockReason;

      if (isClearingBlock) {
        dataToUpdate.blockedFrom = deleteField();
        dataToUpdate.blockedTo = deleteField();
      }

      // Per ATR-03: a STATUS change gets its own attribution triple,
      // so the room modal can answer "who blocked this room, and
      // when" without reading the general "last edited" stamp.
      const statusChanged =
        "status" in updates && existingRoom && updates.status !== existingRoom.status;
      if (statusChanged) {
        dataToUpdate.statusChangedAt = serverTimestamp();
        dataToUpdate.statusChangedBy = currentStaffUid();
        dataToUpdate.statusChangedByName = currentStaffName();
      }

      await updateDoc(roomRef, dataToUpdate);

      if (Object.keys(privateUpdates).length > 0) {
        await setDoc(doc(db, "roomPrivate", roomId), {
          ...privateUpdates,
          updatedAt: serverTimestamp()
        }, { merge: true });
      }

      // Per ATR-03: the `rooms.*` audit rows — one for the room
      // document, one for the private document when it was written.
      if (existingRoom) {
        const { changed, before, after } = diffRoomUpdates(existingRoom, updates);
        const statusFields = changed.filter((key) => key === "status");
        const otherFields = changed.filter((key) => key !== "status");
        if (statusFields.length > 0) {
          await writeRoomAuditRow({
            action: "rooms.status-change",
            targetCollection: "rooms",
            targetId: roomId,
            targetLabel: roomTargetLabel(existingRoom),
            changedFields: isClearingBlock ? ["status", "blockedFrom", "blockedTo"] : statusFields,
            before: { status: before.status ?? null },
            after: isClearingBlock
              ? { status: after.status ?? null, blockedFrom: null, blockedTo: null }
              : { status: after.status ?? null }
          });
        }
        if (otherFields.length > 0) {
          // The before/after maps carry ONLY the fields this row is
          // about, so `changedFields` and the snapshot always agree.
          const otherBefore: Record<string, unknown> = {};
          const otherAfter: Record<string, unknown> = {};
          for (const key of otherFields) {
            otherBefore[key] = before[key];
            otherAfter[key] = after[key];
          }
          await writeRoomAuditRow({
            action: "rooms.update",
            targetCollection: "rooms",
            targetId: roomId,
            targetLabel: roomTargetLabel(existingRoom),
            changedFields: otherFields,
            before: otherBefore,
            after: otherAfter
          });
        }
      }
      const privateChanged = Object.keys(privateUpdates);
      if (privateChanged.length > 0 && existingRoom) {
        // `remarks` is on the PII redaction list (free staff prose
        // that may quote a guest), so it is recorded BY NAME ONLY.
        // `blockReason` is the operational reason the room-management
        // UI already collects, so it travels in the row's `reason`
        // column — the deliberate channel for free text.
        await writeRoomAuditRow({
          action: "rooms.update",
          targetCollection: "roomPrivate",
          targetId: roomId,
          targetLabel: roomTargetLabel(existingRoom),
          changedFields: privateChanged,
          before: null,
          after: null,
          reason:
            typeof privateUpdates.blockReason === "string" && privateUpdates.blockReason
              ? privateUpdates.blockReason
              : null
        });
      }
      return { success: true };
    } catch (error: any) {
      console.error("Error updating room config in Firestore:", error);
      return {
        success: false,
        error: error?.message || "Failed to update room configuration."
      };
    }
  };

  const unblockRoom = async (
    roomId: string
  ): Promise<{ success: boolean; cancelledBlocks: number; error?: string }> => {
    try {
      const existingRoom = rooms.find((r) => r.id === roomId);
      if (existingRoom && existingRoom.status === "blocked") {
        const roomResult = await updateRoomConfig(roomId, {
          status: "available",
          blockReason: ""
        });
        if (!roomResult.success) {
          return {
            success: false,
            cancelledBlocks: 0,
            error: roomResult.error || "Failed to unblock room."
          };
        }
      }

      const activeBlocks = roomBlocks.filter(
        (b) => b.roomId === roomId && b.status !== "cancelled"
      );
      let cancelledBlocks = 0;
      for (const block of activeBlocks) {
        const res = await cancelRoomBlock(block.id);
        if (!res.success) {
          return {
            success: false,
            cancelledBlocks,
            error: res.error || "Failed to cancel one or more calendar blocks."
          };
        }
        cancelledBlocks += 1;
      }

      return { success: true, cancelledBlocks };
    } catch (error: any) {
      console.error("unblockRoom failed:", error);
      return {
        success: false,
        cancelledBlocks: 0,
        error: error?.message || "Failed to unblock room."
      };
    }
  };

  const addRoomBlock = async (roomId: string, dates: { from: string; to: string }, reason: string) => {
    try {
      const roomRef = doc(db, "rooms", roomId);
      const existingRoom = rooms.find((r) => r.id === roomId);
      const fromDate = new Date(`${dates.from}T00:00:00`);
      const toDate = new Date(`${dates.to}T23:59:59`);
      await updateDoc(roomRef, {
        status: "blocked",
        blockedFrom: Timestamp.fromDate(fromDate),
        blockedTo: Timestamp.fromDate(toDate),
        // Per ATR-03: a block IS a status change, so it carries the
        // status attribution triple as well as the general stamp.
        statusChangedAt: serverTimestamp(),
        statusChangedBy: currentStaffUid(),
        statusChangedByName: currentStaffName(),
        updatedBy: currentStaffUid(),
        updatedByName: currentStaffName(),
        updatedAt: serverTimestamp()
      });
      await setDoc(doc(db, "roomPrivate", roomId), {
        blockReason: reason,
        updatedAt: serverTimestamp()
      }, { merge: true });

      // Per ATR-03: two `rooms.block` rows — one for the room document
      // (the status + the date range) and one for the private
      // document (the reason prose, which travels in the row's
      // `reason` column — the deliberate channel for the free text
      // the UI already collects).
      await writeRoomAuditRow({
        action: "rooms.block",
        targetCollection: "rooms",
        targetId: roomId,
        targetLabel: existingRoom ? roomTargetLabel(existingRoom) : undefined,
        changedFields: ["status", "blockedFrom", "blockedTo"],
        before: existingRoom
          ? { status: existingRoom.status, blockedFrom: null, blockedTo: null }
          : null,
        after: { status: "blocked", blockedFrom: dates.from, blockedTo: dates.to }
      });
      await writeRoomAuditRow({
        action: "rooms.block",
        targetCollection: "roomPrivate",
        targetId: roomId,
        targetLabel: existingRoom ? roomTargetLabel(existingRoom) : undefined,
        changedFields: ["blockReason"],
        before: null,
        after: null,
        reason
      });
    } catch (error) {
      console.error("Error adding room block in Firestore:", error);
    }
  };

  // Per `plan/features/ROOM-MANAGEMENT.md §Create`. The room id is the
  // auto-generated Firestore document id; the modal is responsible for
  // surfacing the success/failure result to the staff member.
  const createRoom = async (input: CreateRoomInput): Promise<{ success: boolean; error?: string; roomId?: string }> => {
    try {
      const normalizedNumber = input.roomNumber.trim();
      const existing = rooms.find(
        (r) => r.roomNumber.trim().toLowerCase() === normalizedNumber.toLowerCase()
      );
      if (existing) {
        const error = `Room number ${normalizedNumber} is already in use.`;
        notify.error("Cannot create room", error);
        return { success: false, error };
      }

      const docRef = await addDoc(collection(db, "rooms"), {
        name: input.name.trim(),
        roomNumber: normalizedNumber,
        type: input.type,
        isActive: input.isActive,
        status: input.status,
        housekeepingStatus: input.housekeepingStatus,
        blockedFrom: null,
        blockedTo: null,
        qrToken: "",
        // Per ATR-03: the denormalized creator stamp. The rules pin
        // `createdBy` to the CALLER's own uid on create, so a forged
        // stamp is rejected at the database.
        createdBy: currentStaffUid(),
        createdByName: currentStaffName(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      if (input.remarks || (input.status === "blocked" && input.blockReason)) {
        await setDoc(doc(db, "roomPrivate", docRef.id), {
          remarks: input.remarks || "",
          blockReason: input.status === "blocked" ? (input.blockReason || "") : "",
          updatedAt: serverTimestamp()
        }, { merge: true });
      }

      // Per ATR-03: the `rooms.create` audit rows — one for the room
      // document, one for the private document when it was written.
      await writeRoomAuditRow({
        action: "rooms.create",
        targetCollection: "rooms",
        targetId: docRef.id,
        targetLabel: `Room ${normalizedNumber}${input.type ? ` — ${input.type}` : ""}`,
        changedFields: ["name", "roomNumber", "type", "isActive", "status", "housekeepingStatus"],
        before: null,
        after: {
          name: input.name.trim(),
          roomNumber: normalizedNumber,
          type: input.type,
          isActive: input.isActive,
          status: input.status,
          housekeepingStatus: input.housekeepingStatus
        }
      });
      if (input.remarks || (input.status === "blocked" && input.blockReason)) {
        await writeRoomAuditRow({
          action: "rooms.create",
          targetCollection: "roomPrivate",
          targetId: docRef.id,
          targetLabel: `Room ${normalizedNumber}${input.type ? ` — ${input.type}` : ""}`,
          changedFields: ["remarks", "blockReason"],
          before: null,
          after: null,
          reason: input.status === "blocked" ? (input.blockReason || "") || null : null
        });
      }

      return { success: true, roomId: docRef.id };
    } catch (error) {
      console.error("Error creating room in Firestore:", error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to create room", message);
      return { success: false, error: message };
    }
  };

  // Per `plan/features/ROOM-MANAGEMENT.md §Delete`. Hard delete with
  // cascade cleanup of: room photos in Storage (`rooms/{roomId}/*`),
  // intercom thread + messages (`intercoms/{roomNumber}/{document=**}`),
  // and call signaling doc + ICE candidates (`calls/{roomNumber}/{document=**}`).
  // The function is gated by `hasActiveBookings` — staff must first
  // cancel or check out any pending/confirmed/checked-in bookings
  // before a room can be removed. Historical bookings keep their
  // denormalized roomNumber/roomType so receipts and audit logs
  // remain readable; only the live `roomId` pointer is removed.
  const hasActiveBookings = (roomId: string): number => {
    return bookings.filter(
      (b) => b.roomId === roomId && (ACTIVE_BOOKING_STATUSES as readonly string[]).includes(b.status)
    ).length;
  };

  async function deleteSubcollection(parentPath: string) {
    const snap = await getDocs(collection(db, parentPath));
    await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
  }

  // Per RM-05 / decision #220 (2026-08-19): hard-delete of a `rooms/{id}`
  // document is destructive and only admins should be able to do it
  // from the admin app (Front Desk can still create / edit / toggle
  // status per `firestore.rules:22`). The server rule
  // (`allow delete: if isAdmin()` at `firestore.rules:23`) already
  // rejects Front Desk with `permission-denied`, but the wasted
  // round-trip + the misleading toast pushed the operator's report.
  // The handler-side gate mirrors the rule so the UI gets a clean
  // "Admins only" error and a future refactor can't accidentally
  // allow Front Desk through a different rules gap.
  const deleteRoom = async (roomId: string, reason = ""): Promise<{ success: boolean; error?: string; blockedByActiveBookings?: number }> => {
    if (currentUser?.role !== "admin") {
      const error = "Only administrators can delete rooms.";
      notify.error("Cannot delete room", error);
      return { success: false, error };
    }
    const room = rooms.find((r) => r.id === roomId);
    if (!room) {
      const error = "Room not found.";
      notify.error("Cannot delete room", error);
      return { success: false, error };
    }

    const activeCount = hasActiveBookings(roomId);
    if (activeCount > 0) {
      const error = `Room ${room.roomNumber} has ${activeCount} active booking${activeCount === 1 ? "" : "s"}. Cancel or check them out first.`;
      notify.warning("Cannot delete room", error);
      return { success: false, error, blockedByActiveBookings: activeCount };
    }

    try {
      // 1) Room photos in Storage — best-effort (don't fail the whole
      //    delete on Storage errors; the room is being removed anyway).
      try {
        const folderRef = storageRef(storage, `rooms/${roomId}`);
        const listed = await listAll(folderRef);
        await Promise.all(listed.items.map((item) => deleteObject(item).catch(() => undefined)));
      } catch (storageErr) {
        console.warn(`Storage cleanup for room ${roomId} skipped:`, storageErr);
      }

      // 2) Intercom thread + messages (keyed by roomNumber).
      if (room.roomNumber) {
        try {
          await deleteSubcollection(`intercoms/${room.roomNumber}/messages`);
        } catch (intercomErr) {
          console.warn(`Intercom messages cleanup for room ${room.roomNumber} skipped:`, intercomErr);
        }
        try {
          await deleteDoc(doc(db, "intercoms", room.roomNumber));
        } catch (intercomDocErr) {
          console.warn(`Intercom thread doc cleanup for room ${room.roomNumber} skipped:`, intercomDocErr);
        }

        // 3) Call signaling doc + ICE candidates.
        try {
          await deleteSubcollection(`calls/${room.roomNumber}/iceCandidates`);
        } catch (callErr) {
          console.warn(`Call ICE cleanup for room ${room.roomNumber} skipped:`, callErr);
        }
        try {
          await deleteDoc(doc(db, "calls", room.roomNumber));
        } catch (callDocErr) {
          console.warn(`Call doc cleanup for room ${room.roomNumber} skipped:`, callDocErr);
        }
      }

      await addDoc(collection(db, "roomDeletionAudit"), {
        roomId,
        roomNumber: room.roomNumber,
        roomType: room.type,
        reason: reason.trim(),
        deletedBy: currentUser?.uid || currentUser?.email || "staff",
        deletedAt: serverTimestamp()
      });

      // 4) Staff-only private room notes.
      try {
        await deleteDoc(doc(db, "roomPrivate", roomId));
      } catch (privateErr) {
        console.warn(`Private room notes cleanup for room ${roomId} skipped:`, privateErr);
      }

      // 5) Finally, the room document itself.
      await deleteDoc(doc(db, "rooms", roomId));

      // Per ATR-03: the `rooms.delete` audit row. The
      // `roomDeletionAudit` document above already records the
      // deletion for the room-management screen; the audit row is
      // what puts it in the same trail as every other room change.
      await writeRoomAuditRow({
        action: "rooms.delete",
        targetCollection: "rooms",
        targetId: roomId,
        targetLabel: roomTargetLabel(room),
        changedFields: ["name", "roomNumber", "type", "status", "isActive"],
        before: {
          name: room.name,
          roomNumber: room.roomNumber,
          type: room.type,
          status: room.status,
          isActive: room.isActive
        },
        after: null,
        reason: reason.trim() || null
      });

      return { success: true };
    } catch (error) {
      console.error("Error deleting room in Firestore:", error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to delete room", message);
      return { success: false, error: message };
    }
  };

  // Bookings Data State
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [bookingsLoading, setBookingsLoading] = useState(true);

  // Per MRB-12 (2026-08-03, per decision #179 — proposed): the
  // reservation headers are hydrated into memory so the Bookings
  // table row can read the reservation-scope aggregate
  // (`totalPrice`, `paymentStatus`, denormalized counters,
  // `aggregateRevenueAllocation`, `cancellationLiability`) WITHOUT
  // summing the filtered in-memory children. The old behaviour
  // (`admin-app/src/pages/BookingsPage.tsx:1701-1705`, summing
  // `child.totalPrice` and `getBookingFolio(child).balance`)
  // silently dropped any child hidden by an active filter —
  // a real bug at any scale where the desk filters by room type
  // or status. The header doesn't filter, so the bug is
  // impossible by construction. The listener is full-collection
  // (no query) because the reservation count is bounded (~14
  // active at this hotel) and the alternative — per-reservation
  // subcollection reads — would re-introduce the filter
  // dependence.
  const [reservations, setReservations] = useState<Reservation[]>([]);
  // Per MRB-12 (2026-08-03, per decision #179 — proposed):
  // the reservation-scope `paidAmount` aggregate. Computed
  // from a single `collectionGroup("payments")` listener that
  // filters in JS to the reservation subcollection paths
  // (`reservations/{id}/payments/{paymentId}`). Legacy
  // `bookings/{id}/payments/{paymentId}` entries do NOT match
  // the path regex and are excluded — they belong to the
  // per-child legacy adapter. With ~14 active reservations
  // and a few years of payment history, the collectionGroup
  // load is hundreds of small docs, well under any scale
  // concern. The `paidAmount` is the sum of positive-amount
  // entries (sign-aware: refunds are negative per CRL-01 and
  // reduce the paid total), matching the `paymentsTotal`
  // semantics `getReservationFolioSummary` exposes. Used by
  // the Bookings table reservation row for `listReservationBalance`.
  const [paymentLedgerDocs, setPaymentLedgerDocs] = useState<PaymentLedgerDoc[]>([]);
  const [refundLedgerDocs, setRefundLedgerDocs] = useState<PaymentLedgerDoc[]>([]);
  const reservationPaidAmount = useMemo<Record<string, number>>(() => {
    const paidByReservation: Record<string, number> = {};
    for (const entry of paymentLedgerDocs) {
      const match = entry.path.match(/^reservations\/([^/]+)\/payments\//);
      if (!match || entry.voided === true) continue;
      if (!Number.isFinite(entry.amount)) continue;
      paidByReservation[match[1]] = (paidByReservation[match[1]] || 0) + entry.amount;
    }
    for (const entry of refundLedgerDocs) {
      const match = entry.path.match(/^reservations\/([^/]+)\/refunds\//);
      if (!match || entry.voided === true || isUnpaidRefund(entry)) continue;
      if (!Number.isFinite(entry.amount)) continue;
      paidByReservation[match[1]] = (paidByReservation[match[1]] || 0) + entry.amount;
    }
    return paidByReservation;
  }, [paymentLedgerDocs, refundLedgerDocs]);
  const paymentIndex = useMemo(
    () => buildBookingPaymentIndex([...paymentLedgerDocs, ...refundLedgerDocs]),
    [paymentLedgerDocs, refundLedgerDocs]
  );
  // The mapper runs inside the bookings `onSnapshot` callback, which
  // cannot read React state that changes independently of it. The ref
  // carries the latest index into that callback; the re-hydration
  // effect below keeps the two in step.
  const paymentIndexRef = useRef<Record<string, OnsitePayment[]>>({});
  // The booking doc's own denormalized array, kept per booking as the
  // FALLBACK ledger for a booking whose payments are not in any
  // subcollection the index reads.
  const legacyOnsitePaymentsRef = useRef<Record<string, OnsitePayment[]>>({});

  useEffect(() => {
    if (!currentUser) {
      setBookings([]);
      setBookingsLoading(true);
      return;
    }
    let active = true;
    setBookingsLoading(true);
    const bookingsRef = collection(db, "bookings");
    const unsubscribe = onSnapshot(
      bookingsRef,
      async (snapshot) => {
        const bookingsData: Booking[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          
          const parseDateString = (val: any) => {
            if (!val) return "";
            if (typeof val.toDate === "function") {
              return val.toDate().toISOString().split("T")[0];
            }
            if (val instanceof Date) {
              return val.toISOString().split("T")[0];
            }
            if (typeof val === "string") {
              return val.split("T")[0];
            }
            return "";
          };

          const parseDateTimeString = (val: any) => {
            if (!val) return "";
            if (typeof val.toDate === "function") {
              return val.toDate().toISOString();
            }
            if (val instanceof Date) {
              return val.toISOString();
            }
            if (typeof val === "string") {
              return val;
            }
            return "";
          };

          // Per OCT-H4 (2026-10-20, decision #285): the BR-01
          // breakfast money fields + the BR-12 Other Add-Ons map,
          // its denormalized total and the O(1) mirrors — computed
          // ONCE so the mapper can use them in the object literal
          // below.
          //
          // The mirrors are DERIVED when the doc does not carry the
          // explicit flag (a booking written before the field
          // existed, or a hand-edited doc), so a read site never
          // reports "no breakfast" / "no add-ons" for a booking that
          // has them. The derivation reuses the SERVER's own
          // helpers (`recomputeBreakfastTotal`,
          // `recomputeOtherAddOnTotal`, `hasAnyOtherAddOns`) so
          // the admin read and the server write can never disagree.
          const breakfastSelectionsHydrated: Record<string, BreakfastSelectionEntry> =
            (data.breakfastSelections as Record<string, BreakfastSelectionEntry>) || {};
          const breakfastTotalHydrated = Number(
            data.breakfastTotal ?? recomputeBreakfastTotal(breakfastSelectionsHydrated)
          );
          const hasAnyBreakfastHydrated =
            data.hasAnyBreakfast === true ||
            (data.hasAnyBreakfast === undefined &&
              Object.values(breakfastSelectionsHydrated).some(
                (entry) => entry && (entry.removedAt === null || entry.removedAt === undefined)
              ));

          const otherAddOnSelectionsHydrated: Record<string, OtherAddOnSelectionEntry[]> =
            data.otherAddOnSelections
              ? Object.fromEntries(
                  Object.entries(data.otherAddOnSelections as Record<string, unknown>).map(
                    ([date, entries]) => [
                      date,
                      (Array.isArray(entries) ? entries : []) as OtherAddOnSelectionEntry[]
                    ]
                  )
                )
              : {};
          const otherAddOnTotalHydrated = Number(
            data.otherAddOnTotal ?? recomputeOtherAddOnTotal(otherAddOnSelectionsHydrated)
          );
          const hasAnyOtherAddOnsHydrated =
            data.hasAnyOtherAddOns === true ||
            (data.hasAnyOtherAddOns === undefined &&
              (otherAddOnTotalHydrated > 0 ||
                hasAnyOtherAddOns(otherAddOnSelectionsHydrated)));

          const bookingIndex = bookingsData.length;
          bookingsData.push({
            id: docSnap.id,
            bookingRef: data.bookingRef || "",
            roomId: data.roomId || "",
            roomNumber: data.roomNumber || "",
            roomType: data.roomType || "",
            guestName: data.guestName || "",
            guestEmail: data.guestEmail || "",
            guestPhone: data.guestPhone || "",
            numGuests: data.numGuests || 0,
            numAdults: typeof data.numAdults === "number" && Number.isFinite(data.numAdults) ? data.numAdults : undefined,
            numChildren: typeof data.numChildren === "number" && Number.isFinite(data.numChildren) ? data.numChildren : undefined,
            extraBedCount: typeof data.extraBedCount === "number" && Number.isFinite(data.extraBedCount) ? data.extraBedCount : undefined,
            checkIn: parseDateString(data.checkIn),
            checkOut: parseDateString(data.checkOut),
            numNights: data.numNights || 0,
            ratePerNight: data.ratePerNight || 0,
            totalPrice: data.totalPrice || 0,
            originalTotalPrice: data.originalTotalPrice !== undefined ? data.originalTotalPrice : null,
            discountType: data.discountType || "",
            discountPct: data.discountPct || 0,
            discountIdPhotoUrl: data.discountIdPhotoUrl || null,
            discountIdPhotoPath: data.discountIdPhotoPath || null,
            discountVerified: !!data.discountVerified,
            discountVerifiedAt: data.discountVerifiedAt ? parseDateTimeString(data.discountVerifiedAt) : null,
            discountVerifiedBy: data.discountVerifiedBy || null,
            discountRejected: !!data.discountRejected,
            discountRejectedAt: data.discountRejectedAt ? parseDateTimeString(data.discountRejectedAt) : null,
            discountRejectedBy: data.discountRejectedBy || null,
            discountRejectionReason: data.discountRejectionReason || "",
            voucherCode: data.voucherCode || "",
            voucherDiscount: data.voucherDiscount || 0,
            appliedPromotion: (data.appliedPromotion && typeof data.appliedPromotion === "object")
              ? (data.appliedPromotion as AppliedPromotionSnapshot)
              : null,
            regularRoomSubtotal: typeof data.regularRoomSubtotal === "number" && Number.isFinite(data.regularRoomSubtotal)
              ? data.regularRoomSubtotal
              : null,
            isCorporate: !!data.isCorporate,
            corporateCode: data.corporateCode || "",
            companyName: data.companyName || "",
            specialRequests: data.specialRequests || "",
            // Per SR-01..05 (2026-10-12): the per-room
            // bed-set-up snapshot. Empty string from
            // the wire normalizes to `null` (the
            // canonical "no preference" value).
            bedSetup: typeof data.bedSetup === "string" && data.bedSetup.trim()
              ? data.bedSetup.trim()
              : null,
            status: data.status || "pending",
            paymentMethod: data.paymentMethod || "",
            // Per BF-45 (booking-flow audit 2026-06-26):
            // canonical "absent" is `null`, not `""`.
            paymentProofUrl: data.paymentProofUrl || null,
            paymentProofPath: data.paymentProofPath || null,
            // Per FOL-01 (2026-08-06, decision #197): the
            // durable "payment was verified" signal. Hydrate
            // from the Firestore doc (server writes a `Date`;
            // admin convention is ISO string via
            // `parseDateTimeString`). `null` for legacy
            // bookings and any booking whose payment has not
            // been staff-verified. The shared
            // `isPaymentVerified()` helper is the only
            // authoritative read; the per-render `status ===
            // "payment-confirmed"` checks at BookingsPage.tsx
            // 4803-4811 + 5195-5208 are the bug this hydration
            // (and the helper) fixes. The other two rejection
            // fields (`paymentRejectionReason` / `paymentRejectedAt`)
            // are not hydrated here — they're populated via
            // the explicit reject-payment flow only and are
            // not needed for the verified-state read.
            paymentConfirmedAt: data.paymentConfirmedAt
              ? parseDateTimeString(data.paymentConfirmedAt)
              : null,
            // Per ATR-09 (2026-11-21): the verifier's stamp. Hydrated
            // here for the same reason `paymentConfirmedAt` is — a
            // field the type declares but the mapper drops is a field
            // the UI cannot read (FOL-02 / MRB-15-10).
            paymentConfirmedBy: data.paymentConfirmedBy || null,
            paymentConfirmedByName: data.paymentConfirmedByName || null,
            // Per ATR-11 (2026-11-21): the CONFIRMATION stamp. The
            // server writes `confirmedAt` + `confirmedBy` on both
            // confirm paths (`handleConfirmBooking` +
            // `handleConfirmBookingWithBalance`); this mapper read
            // NEITHER, so the drawer's timeline had no confirmation
            // milestone and the desk's report — "the booking
            // confirmation is not in the history" — was true. Same
            // bug class as FOL-01 / FOL-02 / ATR-10: the server
            // writes it, the type declares it, the mapper drops it.
            confirmedAt: data.confirmedAt ? parseDateTimeString(data.confirmedAt) : null,
            confirmedBy: data.confirmedBy || null,
            // Per Phase 12 — Dashboard Payment Rejection & Reference
            // Verification (2026-07-15): the reject-payment handler
            // stamps these three fields on the booking doc. The
            // admin `Booking` type already declares them but the
            // pre-FOL-02 mapper silently dropped all three on every
            // snapshot echo — same shape of bug as MRB-15-10 and
            // FOL-01 (the type declares a field, the mapper forgets
            // to read it from the snapshot). The dashboard's
            // reject-payment card reads `paymentRejectionReason`
            // from this hydrated field; the Folio's "Rejected"
            // badge reads the same field. `paymentRejectedAt` /
            // `paymentRejectedBy` are audit metadata for the
            // rejected-proof trail. Default to `null` / `""` so a
            // legacy booking without these fields reads as
            // "no rejection happened" (the type already declares
            // them nullable).
            paymentRejectionReason: data.paymentRejectionReason || null,
            paymentRejectedAt: data.paymentRejectedAt
              ? parseDateTimeString(data.paymentRejectedAt)
              : null,
            paymentRejectedBy: data.paymentRejectedBy || null,
            // Per H2 (hardening batch 2026-06-26): the
            // server generates this on create. The admin
            // app just hydrates the field for display /
            // re-issue flows.
            lookupToken: data.lookupToken || "",
            source: data.source || "online",
            notes: data.notes || "",
            memberId: data.memberId || null,
            pointsRedeemed: data.pointsRedeemed || 0,
            pointsRedeemedValue: data.pointsRedeemedValue || 0,
            pointsRedeemedBy: data.pointsRedeemedBy || null,
            pointsRedeemedAt: data.pointsRedeemedAt || null,
            // Per BR-08 (decision #238, 2026-10-14 — close-out):
            // the legacy `hasBreakfast: boolean` +
            // `breakfastRate: number` pair is removed from
            // the hydration path. The new meal-based model
            // hydrates `breakfastSelections: Record<key,
            // BreakfastSelectionEntry>` + `breakfastTotal:
            // number` directly from the booking doc (no
            // client-side recomputation).
            reminderSentAt: data.reminderSentAt ? parseDateTimeString(data.reminderSentAt) : null,
            guestIdPhotoUrl: data.guestIdPhotoUrl || null,
            handledBy: data.handledBy || "",
            // Per ATR-04 (2026-11-20): the non-destructive booking
            // attribution. Hydrated straight off the doc; every field
            // is optional, so a legacy booking simply carries none of
            // them and the surfaces omit the provenance line.
            createdBy: data.createdBy || null,
            createdByName: data.createdByName || null,
            checkedInAt: data.checkedInAt ? parseDateTimeString(data.checkedInAt) : null,
            checkedInBy: data.checkedInBy || null,
            checkedInByName: data.checkedInByName || null,
            checkedOutAt: data.checkedOutAt ? parseDateTimeString(data.checkedOutAt) : null,
            checkedOutBy: data.checkedOutBy || null,
            checkedOutByName: data.checkedOutByName || null,
            // Per ATR-10 (2026-11-21): the ROOM CHANGE trail.
            //
            // The server appends to `rescheduleHistory[]` inside the
            // same transaction that re-assigns the room
            // (`handleAssignBookingRoom`) or re-dates the stay
            // (`handleRescheduleBooking`). The WRITE was always
            // correct — but this mapper never read the field, so the
            // drawer saw `undefined` and the room change was
            // INVISIBLE in the drawer's history (the desk reported
            // exactly that). This is the same bug class as FOL-01 /
            // FOL-02: the type declares a field, the mapper forgets
            // to read it from the snapshot.
            //
            // The entries are kept in their RAW shape on purpose:
            // the drawer's Stay History panel renders the
            // before / after room numbers and the price delta, and
            // the shared History mapper (`shared/utils/
            // bookingHistory.ts`) reads the same fields. Floors at
            // `[]` so a booking without a room change reads as "no
            // change", never as `undefined`.
            rescheduleHistory: Array.isArray(data.rescheduleHistory)
              ? data.rescheduleHistory
              : [],
            editHistory: Array.isArray(data.editHistory)
              ? data.editHistory
              : [],
            emailResendHistory: Array.isArray(data.emailResendHistory)
              ? data.emailResendHistory
              : [],
            louReceived: data.louReceived === true,
            louReceivedAt: data.louReceivedAt ? parseDateTimeString(data.louReceivedAt) : null,
            louReceivedBy: data.louReceivedBy || null,
            cancellationReason: data.cancellationReason || "",
            // Per CRL-02 (2026-08-02): hydrate the full
            // cancellation audit metadata. `cancelledAt` is the
            // server-time stamp; `cancelledBy` is the staff UID
            // (for "staff" source) or the literal "guest" /
            // "system" (for the matching sources); `cancellationSource`
            // is the parallel discriminator. Legacy bookings
            // without these fields read as `null` (the type
            // already declares them as nullable). The hydration
            // is the read path that powers the booking drawer's
            // audit row in a follow-up CRL-09 UI pass.
            cancelledAt: data.cancelledAt ? parseDateTimeString(data.cancelledAt) : null,
            cancelledBy: data.cancelledBy || null,
            cancellationSource: data.cancellationSource || null,
            // Per CRL-07 (2026-08-03, per decision #173):
            // hydrate the liability snapshot from the
            // booking doc. The destructive cancel
            // stamps this field on the cancelled
            // entity; reservation-scope cancels stamp
            // it on the reservation header instead
            // (read separately via the header's own
            // hydration — the admin UI surfaces the
            // reservation's liability when the
            // selected booking is part of a
            // multi-room reservation). Absence reads
            // as `null` (the type already declares it
            // nullable).
            cancellationLiability: data.cancellationLiability || null,
            // Per MRB-01 (2026-08-02, per decision #159): the
            // reservation header linkage. The pre-FOL-02 mapper
            // silently dropped all four fields on every snapshot
            // echo — same shape of bug as MRB-15-10 and FOL-01
            // (the type declares a field, the mapper forgets
            // to read it from the snapshot). The downstream
            // consequences are visible in two places:
            //   1. The booking drawer's payments listener at
            //      `BookingsPage.tsx:1164-1224` gates on
            //      `selectedBooking.reservationId` to decide
            //      whether to subscribe to the post-MRB-01
            //      canonical path `reservations/{id}/payments/`
            //      OR the legacy `bookings/{id}/payments/`. With
            //      the field dropped, every booking fell through
            //      to the legacy path — so a verified payment
            //      written to the canonical subcollection was
            //      invisible to the Folio's "Payment history",
            //      and the "Collect <balance>" CTA stayed on
            //      screen even after the staff verified the
            //      full amount. The Folio summary read
            //      `paymentsTotal = 0` and "balance = grandTotal"
            //      even though `paymentConfirmedAt` was set and
            //      the verified record existed in the
            //      subcollection.
            //   2. The booking drawer's reservation strip, the
            //      Bookings table's group-row collapse, the
            //      MRB-12 reservation-scope payment-status pill,
            //      and the deep-link `?reservationId=` resolution
            //      all read these four fields. With the fields
            //      dropped, those surfaces silently fell through
            //      to the legacy null-reservationId shape.
            // Hydrating from the snapshot (with `String().trim()`
            // for the id / ref and `Number()` for the position /
            // count) matches the post-MRB-01 contract. Legacy
            // null-`reservationId` bookings have all four as
            // `null` (no migration; pre-live TEST DATA is reset,
            // not migrated).
            reservationId: data.reservationId ? String(data.reservationId).trim() || null : null,
            reservationRef: data.reservationRef ? String(data.reservationRef).trim() || null : null,
            reservationPosition: Number.isFinite(Number(data.reservationPosition))
              ? Number(data.reservationPosition)
              : null,
            reservationRoomCount: Number.isFinite(Number(data.reservationRoomCount))
              ? Number(data.reservationRoomCount)
              : null,
            // Per 2026-07-24 (refactor/unify-payment-reference-fields):
            // the canonical payment reference lives on each entry
            // in the booking's `onsitePayments[]` ledger as
            // `transactionReference`. The previous top-level
            // `Booking.paymentReferenceNumber` is retired. The
            // shared `getLatestPaymentReference()` reads from
            // this array; the Folio summary + the booking
            // table's "PAID" pill + the report exports + the
            // dashboard's pending-payment card all consume it.
            //
            // The pre-FOL-02 mapper declared the field on the
            // admin `Booking` type but never read it from the
            // snapshot, so the array was always `undefined` in
            // React state. The downstream consequences:
            //   1. The header's "Reference" line
            //      (`BookingDrawerWorkspace.tsx:170`) renders
            //      "Pending verification" forever for every
            //      booking — the helper returns `null` because
            //      the array is empty, and the staff sees
            //      "Pending verification" even after a verified
            //      payment. The fix is the same as FOL-01's
            //      paymentConfirmedAt: hydrate from the
            //      snapshot. (A complementary fix wires the
            //      live listener's results into the reference
            //      read at the call site — see the
            //      `getSelectedBookingLatestReference` helper
            //      below + the `BookingDrawerWorkspaceHeader`
            //      `latestPaymentReference` prop.)
            //   2. The Folio's "gcash · <reference>" line on
            //      the proof card shows "No reference" for the
            //      same reason.
            //   3. The Bookings table's "PAID" pill computes
            //      paid = `(row.onsitePayments ?? []).reduce(...)`
            //      (line 2074) — every row reads as ₱0 paid.
            //   4. The advanced filter's "Reference" search
            //      (line 1759) matches against the empty
            //      array — staff can't filter by reference.
            //
            // Defensive default: the field is always present
            // on the Firestore doc (server writes an empty
            // array on create), but legacy bookings from
            // before 2026-07-24 may have no `onsitePayments`
            // field at all — fall back to `[]` so the read is
            // never undefined.
            onsitePayments: Array.isArray(data.onsitePayments)
              ? data.onsitePayments.map((p: any) => ({
                  id: String(p.id || ""),
                  type: p.type === "refund" ? "refund" : "payment",
                  amount: Number(p.amount || 0),
                  method: String(p.method || ""),
                  note: String(p.note || ""),
                  transactionReference: p.transactionReference
                    ? String(p.transactionReference)
                    : null,
                  reason: p.reason ? String(p.reason) : null,
                  approvedBy: p.approvedBy ? String(p.approvedBy) : null,
                  recordedBy: String(p.recordedBy || "staff"),
                  recordedAt: p.recordedAt
                    ? (typeof p.recordedAt.toDate === "function"
                        ? p.recordedAt.toDate().toISOString()
                        : (p.recordedAt instanceof Date
                            ? p.recordedAt.toISOString()
                            : String(p.recordedAt)))
                    : ""
                }))
              : [],
            // Per ETR-05 (QA pass 2026-10-21): hydrate the
            // environment-test-run markers from the snapshot.
            //
            // The `Booking` type has declared `isTestData` and
            // `testRunId` since the ETR feature shipped, and the
            // badge components read them
            // (`BookingsPage.tsx:1788,2424,2501,2546,2623`,
            // `BookingDrawerWorkspace.tsx:221,7453`), but the mapper
            // NEVER read them off the Firestore doc. The field was
            // therefore always `undefined`, so the TEST DATA badge
            // could never render for any row — tagged or untagged.
            //
            // This matters operationally: without the badge, a
            // test-run booking is indistinguishable from a live one
            // in the admin UI, so the staff cannot tell which rows
            // are real guests. It also means the `isTestData` filter
            // had nothing to filter on.
            //
            // The server writes `isTestData: true` + `testRunId` on
            // every booking created inside a test run (guest create,
            // walk-in, and the admin walk-in endpoint all thread
            // `testRunId` through), so the source data is already
            // there — only the read was missing.
            isTestData: data.isTestData === true,
            testRunId: data.testRunId ? String(data.testRunId) : null,
            createdAt: parseDateTimeString(data.createdAt),
            guestRegistration: data.guestRegistration || null,
            breakfastSelections: breakfastSelectionsHydrated,
            // Per BSP-01 (fix/breakfast-served-persistence, 2026-07-25):
            // hydrate `breakfastServed` from the snapshot so the dashboard's
            // "Mark Served" toggle survives real-time refresh and is visible
            // to other signed-in staff sessions. Previously the mapper only
            // hydrated `breakfastSelections`; the served map was written
            // successfully to Firestore (and the security rule allows it)
            // but read back as `undefined`, so the dashboard re-rendered the
            // row as unserved after every snapshot update.
            //
            // Per OCT-H4 (2026-10-20, decision #285): the two
            // breakfast maps are now ADJACENT — the BSP-01 parity
            // guard asserts that the mapper reads both, and
            // keeping them side by side is what makes that
            // invariant legible (and testable) at a glance.
            breakfastServed: data.breakfastServed || {},
            // Per OCT-H4 (2026-10-20, decision #285): the BR-01 /
            // BR-05 breakfast money fields. The admin `Booking` type
            // declared `breakfastTotal` but the mapper never read it
            // from the snapshot — the exact bug class the mapper's
            // own `reservationId` comment (FOL-02, MRB-01) documents
            // for those four fields, reintroduced for the October
            // add-on fields.
            //
            // Consequences of the gap (all read-side misreporting —
            // the write path is field-scoped, so nothing was
            // destroyed):
            //   1. `ReportsPage.tsx:1528` / `:1914` / `:2258` read
            //      `booking.breakfastTotal` → `0`, so "total
            //      breakfast revenue" showed ₱0 (and the CSV export
            //      carried ₱0) while "Top meals" — computed from the
            //      per-entry `price` — showed real money. The report
            //      contradicted itself.
            //   2. `bookingFolio.ts:814-821` could not see the
            //      stored `revenueAllocation`, so the revenue-stream
            //      split fell back to the legacy proportional
            //      heuristic with `breakfastGross = 0` and the room
            //      KPI silently absorbed the breakfast revenue.
            //
            // `breakfastTotal` is the server-recomputed BR-01 sum
            // (the source of truth is the helper, not a client
            // recomputation), and `hasAnyBreakfast` is its O(1)
            // mirror. `0` / `false` for legacy bookings that never
            // had breakfast.
            breakfastTotal: breakfastTotalHydrated,
            hasAnyBreakfast: hasAnyBreakfastHydrated,
            // Per OCT-H4 (2026-10-20, decision #285): the MRB-11
            // revenue allocation snapshot. `null` for pre-MRB-11
            // bookings — which is exactly what
            // `getBookingRevenueStreams` expects to trigger its
            // legacy-heuristic fallback (and tag the export row
            // `allocation: "legacy-heuristic"`). The four nets are
            // coerced with `Number()` so a hand-edited doc cannot
            // poison the folio math with a string.
            revenueAllocation: data.revenueAllocation
              ? {
                  roomNet: Number(data.revenueAllocation.roomNet || 0),
                  breakfastNet: Number(data.revenueAllocation.breakfastNet || 0),
                  addOnNet: Number(data.revenueAllocation.addOnNet || 0),
                  deductionNet: Number(data.revenueAllocation.deductionNet || 0),
                  totalNet: Number(data.revenueAllocation.totalNet || 0)
                }
              : null,
            // Per OCT-H4 (2026-10-20, decision #285): the BR-12
            // Other Add-Ons map + its denormalized total + the O(1)
            // `hasAnyOtherAddOns` mirror.
            //
            // Consequences of the gap: `ReportsPage.tsx:843`
            // filtered `b.hasAnyOtherAddOns === true` to build the
            // whole BR-12.1 Add-Ons sub-tab (selections, revenue,
            // top add-ons, booking count, bar chart) — with the
            // field always `false`, the sub-tab showed ZERO for
            // every booking. And
            // `BookingDrawerWorkspace.tsx:2051` read
            // `booking.otherAddOnSelections || {}` → the drawer's
            // Other Add-Ons tab showed "no add-ons" (and "Total: ₱0"
            // at `:2303`) for a booking that had them.
            //
            // The entries are the BR-12 per-date × per-add-on
            // arrays. They are hydrated verbatim (the entries carry
            // their own snapshot fields); only the map's presence is
            // normalized to `{}` so a legacy booking reads as "no
            // add-ons" instead of `undefined`.
            otherAddOnSelections: otherAddOnSelectionsHydrated,
            otherAddOnTotal: otherAddOnTotalHydrated,
            hasAnyOtherAddOns: hasAnyOtherAddOnsHydrated,
            // Per BR-12: the per-add-on served map, keyed by
            // `yyyy-mm-dd-{addOnId}`. Hydrated so the drawer's
            // served state survives a snapshot echo.
            otherAddOnServed: data.otherAddOnServed || {},
            // Per AOP (decision #348): hydrate the 3-state prep map so the
            // Dashboard widget and Booking Drawer survive snapshot echoes.
            otherAddOnPrep: normalizeOtherAddOnPrepMap(data.otherAddOnPrep),
            // Per EC-01 (2026-08-21, fix shipped 2026-08-21):
            // hydrate `earlyCheckIn` from the snapshot. Same shape
            // of bug as FOL-02 (decision #198) — the admin
            // `Booking` type declared the field but the mapper
            // silently dropped it on every snapshot echo, so the
            // dashboard widget's `earlyCheckIn?.status ===
            // "requested"` filter was always false. The bell +
            // the `notifications` doc worked (they live on a
            // separate write path), so the bug presented as "I
            // see the bell alert but no widget" — exactly what
            // the operator reported on 2026-08-21. Default to
            // `null` (the type declares it nullable) so a
            // legacy booking without the field reads as "no
            // early check-in request". The `?.status` filter
            // on the dashboard widget short-circuits on `null`,
            // so non-member bookings never match.
            //
            // The defensive-coercion pattern (`?? null`) matches
            // FOL-02's `reservationId: data.reservationId ? ...
            // || null : null` shape — the same hydration
            // discipline across the mapper. The shared
            // `Booking` type on the guest-app side already
            // declares this field; only the admin extension
            // was missing the read.
            earlyCheckIn: data.earlyCheckIn ?? null,
            rateBreakdown: data.rateBreakdown ?? null,
            confirmedWithBalance: typeof data.confirmedWithBalance === "number" ? data.confirmedWithBalance : null,
            confirmedWithBalanceReason: typeof data.confirmedWithBalanceReason === "string" ? data.confirmedWithBalanceReason : null,
            confirmedWithBalanceAt: data.confirmedWithBalanceAt?.toDate ? data.confirmedWithBalanceAt.toDate().toISOString() : (typeof data.confirmedWithBalanceAt === "string" ? data.confirmedWithBalanceAt : null),
            confirmedWithBalanceBy: typeof data.confirmedWithBalanceBy === "string" ? data.confirmedWithBalanceBy : null,
            ...(typeof data.checkedOutWithBalance === "number" ? { checkedOutWithBalance: data.checkedOutWithBalance } : {}),
            ...(typeof data.checkedOutFolioTotal === "number" ? { checkedOutFolioTotal: data.checkedOutFolioTotal } : {}),
            ...(typeof data.checkedOutCollectedTotal === "number" ? { checkedOutCollectedTotal: data.checkedOutCollectedTotal } : {}),
            unpaidCheckoutReason: typeof data.unpaidCheckoutReason === "string" ? data.unpaidCheckoutReason : null,
            unpaidCheckoutApprovedBy: typeof data.unpaidCheckoutApprovedBy === "string" ? data.unpaidCheckoutApprovedBy : null,
            earlyCheckoutOriginalCheckOut: data.earlyCheckoutOriginalCheckOut?.toDate ? data.earlyCheckoutOriginalCheckOut.toDate().toISOString().split("T")[0] : (typeof data.earlyCheckoutOriginalCheckOut === "string" ? data.earlyCheckoutOriginalCheckOut : null),
            cancellationPolicySnapshot: data.cancellationPolicySnapshot ?? null,
            memberDiscountPct: typeof data.memberDiscountPct === "number" ? data.memberDiscountPct : 0,
            pointsAwarded: typeof data.pointsAwarded === "number" ? data.pointsAwarded : 0,
            pendingLoyaltyPoints: typeof data.pendingLoyaltyPoints === "number" ? data.pendingLoyaltyPoints : 0,
            ...(data.loyaltyAwardStatus === "pending-payment" || data.loyaltyAwardStatus === "awarded" || data.loyaltyAwardStatus === "ineligible"
              ? { loyaltyAwardStatus: data.loyaltyAwardStatus }
              : {}),
            pointsAwardedAt: data.pointsAwardedAt?.toDate ? data.pointsAwardedAt.toDate().toISOString() : (typeof data.pointsAwardedAt === "string" ? data.pointsAwardedAt : null),
            specialRequestsUpdatedAt: data.specialRequestsUpdatedAt?.toDate ? data.specialRequestsUpdatedAt.toDate().toISOString() : (typeof data.specialRequestsUpdatedAt === "string" ? data.specialRequestsUpdatedAt : null),
            specialRequestsUpdatedBy: typeof data.specialRequestsUpdatedBy === "string" ? data.specialRequestsUpdatedBy : null,
          });

          // Per RPT-01 (QA pass 2026-10-21): resolve the booking's
          // payment ledger from the CANONICAL source.
          //
          // The `onsitePayments` field hydrated above is the booking
          // doc's own denormalized array. The server never writes it
          // (0 of 67 production bookings carried it on 2026-10-21),
          // so it is always `[]` and every surface that reads it —
          // the row's "Paid" pill, the payment-state filter, the
          // dashboard's pending-payments card, the reference search —
          // reported ₱0 paid for every booking.
          //
          // The real ledger lives in the payments/refunds
          // subcollections, and the server stamps `bookingId` on every
          // entry precisely so a room can be attributed. The index
          // WINS whenever it has entries; the denormalized array is
          // only the fallback for a booking whose payments are not in
          // any subcollection the index reads.
          //
          // The denormalized array is stashed in a ref first so the
          // re-hydration effect can fall back to it later without
          // re-reading the booking doc.
          //
          // Per RPT-01b (QA pass 2026-10-23): only the FALLBACK is
          // captured here. The ledger itself is resolved at COMMIT time
          // (see below) and, decisively, by the re-hydration effect,
          // which now also depends on the rows so that no arrival
          // order can leave them stale.
          const mappedBooking = bookingsData[bookingIndex];
          legacyOnsitePaymentsRef.current[docSnap.id] = mappedBooking.onsitePayments ?? [];
        });

        await Promise.all(bookingsData.map(async (booking) => {
          if (booking.discountIdPhotoPath) {
            booking.discountIdPhotoUrl = await resolvePrivateStorageUrl(booking.discountIdPhotoPath) || null;
          }
          if (booking.paymentProofPath) {
            booking.paymentProofUrl = await resolvePrivateStorageUrl(booking.paymentProofPath) || null;
          }
        }));
        if (!active) return;

        // Per RPT-01b (QA pass 2026-10-23): resolve the payment ledger at
        // COMMIT time — after the `await` above, immediately before
        // the rows are written to state.
        //
        // This is a belt-and-braces improvement, not the fix: the
        // `await` above yields, and the payments listener can land
        // during it, so the index ref can be newer by the time the
        // rows are written than it was when the snapshot arrived.
        // Resolving here picks the freshest index up.
        //
        // THE fix is in the re-hydration effect below, which now also
        // depends on the rows - see the note on its dependency array.
        //
        // The two listeners are INDEPENDENT, so the ledger index and
        // the bookings rows can arrive in either order:
        //
        //   * rows first → the index is still empty here, the rows
        //     commit un-hydrated, and the re-hydration effect below
        //     re-derives them when the index lands.
        //   * index first → the rows arrive with a populated index and
        //     commit hydrated.
        //   * index lands DURING the `await` → resolving here (rather
        //     than before it) picks the fresh index up.
        //
        // `paymentIndexRef.current` is the latest index — the
        // re-hydration effect keeps it in step.
        bookingsData.forEach((booking) => {
          booking.onsitePayments = resolveBookingOnsitePayments(
            booking.id,
            legacyOnsitePaymentsRef.current[booking.id] ?? booking.onsitePayments ?? [],
            paymentIndexRef.current
          ) as OnsitePayment[];
          // Per §3.19 (AI-BROWSER-QA 2026-10-26): the drawer's
          // breakfast tab renders `booking.refunds` — the "Refunds due"
          // panel. The mapper never populated that field, so the panel
          // was ALWAYS empty and the staff could not see (or clear) a
          // guest's cancelled-breakfast refund liability.
          booking.refunds = resolveBookingRefunds(
            booking.id,
            paymentIndexRef.current
          ) as unknown as Array<Record<string, any>>;
        });

        // Natural sort by createdAt descending
        bookingsData.sort((a, b) => {
          const aTime = a.createdAt || "";
          const bTime = b.createdAt || "";
          if (aTime !== bTime) {
            return bTime.localeCompare(aTime);
          }
          return b.bookingRef.localeCompare(a.bookingRef);
        });

        setBookings((prev) => {
          if (isLoadedRef.current) {
            const prevIds = new Set(prev.map((b) => b.id));
            const prevStatusMap = new Map(prev.map((b) => [b.id, b.status]));

            let hasNewBooking = false;
            let hasPaymentPending = false;
            let hasNewArrival = false;
            let hasNewDeparture = false;

            bookingsData.forEach((b) => {
              const prevStatus = prevStatusMap.get(b.id);
              if (!prevIds.has(b.id)) {
                hasNewBooking = true;
                if (b.status === "pending") {
                  hasPaymentPending = true;
                }
              } else if (prevStatus !== b.status) {
                if (b.status === "pending") {
                  hasPaymentPending = true;
                }
                if (b.status === "checked-in") {
                  hasNewArrival = true;
                }
                if (b.status === "checked-out") {
                  hasNewDeparture = true;
                }
              }
            });

            if (hasNewBooking) {
              playSynthNotification("booking");
            } else if (hasPaymentPending) {
              playSynthNotification("payment");
            } else if (hasNewArrival) {
              playSynthNotification("arrival");
            } else if (hasNewDeparture) {
              playSynthNotification("departure");
            }
          }
          return bookingsData;
        });
        setBookingsLoading(false);
      },
      (error) => {
        console.error("Error listening to bookings collection:", error);
        setBookingsLoading(false);
      }
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [currentUser]);

  // Per RPT-01 (QA pass 2026-10-21): re-hydrate `onsitePayments`
  // whenever the canonical ledger changes.
  //
  // The mapper above resolves the ledger from `paymentIndexRef`, but
  // the bookings snapshot and the payments snapshot are INDEPENDENT
  // listeners — a payment recorded after the bookings snapshot landed
  // would not reach the booking row until the next booking write.
  // That is the normal case: the staff records a payment and the row
  // must flip to "Paid" immediately.
  //
  // This effect closes the gap. It also keeps the ref in step with
  // the derived index so the mapper picks up the freshest value on
  // the next snapshot.
  //
  // The write is a no-op when nothing changed (the resolver returns
  // the previous array identity), so this can never loop.
  useEffect(() => {
    if (!currentUser) {
      paymentIndexRef.current = {};
      return;
    }
    paymentIndexRef.current = paymentIndex;
    setBookings((prev) => {
      if (!prev.length) return prev;
      let changed = false;
      const next = prev.map((booking) => {
        const resolved = resolveBookingOnsitePayments(
          booking.id,
          legacyOnsitePaymentsRef.current[booking.id] ?? booking.onsitePayments ?? [],
          paymentIndex
        ) as OnsitePayment[];
        // Per §3.19 (AI-BROWSER-QA 2026-10-26): keep `booking.refunds`
        // in step with the ledger too — the drawer's "Refunds due"
        // panel reads it, and a liability created while the drawer is
        // open has to appear without a reload.
        const resolvedRefunds = resolveBookingRefunds(booking.id, paymentIndex);
        const currentRefunds = booking.refunds as LedgerPayment[] | undefined;
        if (
          sameLedgerPayments(resolved, booking.onsitePayments) &&
          sameLedgerPayments(resolvedRefunds, currentRefunds)
        ) {
          return booking;
        }
        changed = true;
        return { ...booking, onsitePayments: resolved, refunds: resolvedRefunds };
      });
      return changed ? next : prev;
    });
    // Per RPT-01b (QA pass 2026-10-23) — THE ROOT CAUSE.
    //
    // The effect used to depend on `[paymentIndex, currentUser]` ONLY.
    // The two listeners are independent, so there is an order in which
    // the effect can run BEFORE the rows arrive:
    //
    //   1. the payments listener delivers -> the index is built ->
    //      this effect runs -> `prev.length` is 0 -> it short-circuits
    //   2. the bookings listener delivers -> the rows are committed
    //      UNHYDRATED
    //   3. the index does not change again -> this effect never runs
    //      again -> nothing ever re-derives the rows
    //
    // The result was the zeroed ledger in production: every row read
    // "PHP 0 paid", the list reported "Balance due 69 / Needs attention
    // 10" instead of 55 / 6, and no "Fully paid" pill was rendered on
    // any of the 68 rows.
    //
    // Depending on the ROWS as well makes the effect order-independent:
    // whichever arrives last re-derives the rows.
    //
    // No render loop: the updater returns `prev` when nothing changed,
    // so React bails out and the effect does not run again.
  }, [paymentIndex, currentUser, bookings]);

  // Per MRB-12 (2026-08-03, per decision #179 — proposed):
  // subscribe to the `reservations` collection and hydrate
  // the headers into memory. The listener runs alongside
  // the bookings listener (same `currentUser` gate) and
  // has no `orderBy` because the Bookings table consumes
  // the data as a `Record<reservationId, Reservation>`
  // (the row is keyed by the booking's `reservationId`).
  // The full collection is cheap at this scale (~14 active
  // reservations at the hotel's current size; the cap is
  // bounded by room inventory, not bookings volume).
  //
  // Per MRB-15-09 (2026-08-03, per decision #182): the
  // `isStaff()` rule on `/reservations/{id}` requires the
  // current ID token to carry the `role` custom claim.
  // The auth gate above (`onAuthStateChanged` at L809)
  // calls `getIdTokenResult(firebaseUser, true)` to
  // validate the role, but the Firestore SDK uses its own
  // cached ID token for the listener handshake — if the
  // SDK's cache is one refresh behind the `currentUser`
  // state (e.g. the staff claim was just minted server-side
  // and the cached token still lacks it), the listener
  // attaches with the stale token and the server replies
  // `Missing or insufficient permissions` on the first
  // query. The fix is to force a token refresh inside this
  // effect, BEFORE `onSnapshot` is called, so the SDK
  // issues the listener request with the up-to-date claims.
  // The async IIFE is the same shape the bookings listener
  // uses; the `cancelled` flag protects against the
  // unmount-mid-refresh race (a stale refresh resolving
  // after cleanup must NOT re-attach the listener).
  useEffect(() => {
    if (!currentUser) {
      setReservations([]);
      return;
    }

    const parseDateOrNull = (val: any): Date | null => {
      if (!val) return null;
      if (typeof val?.toDate === "function") return val.toDate();
      if (val instanceof Date) return val;
      if (typeof val === "string") return new Date(val);
      if (typeof val === "object" && typeof val.seconds === "number") return new Date(val.seconds * 1000);
      return null;
    };
    // Coerce to a `Date` with epoch fallback for the
    // required fields (`checkIn`, `checkOut`, `createdAt`,
    // `updatedAt` are all `Date` in the `Reservation`
    // type — see `shared/types/index.ts:238`). The epoch
    // fallback satisfies the type; the row summary
    // (MRB-12-01) only reads `totalPrice`, so a bogus
    // date is harmless.
    const parseDateOrEpoch = (val: any): Date => parseDateOrNull(val) ?? new Date(0);

    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    // Force-refresh the ID token so the listener's
    // handshake carries the staff `role` custom claim.
    // `getIdToken(true)` is idempotent — if the cached
    // token is already fresh, the SDK returns it without
    // a network round-trip; if it's stale, the SDK
    // exchanges the refresh token for a fresh ID token
    // with the up-to-date claims. The await is what
    // makes the listener attach after the refresh.
    void auth.currentUser?.getIdToken(false).then(() => {
      if (cancelled) return;

      unsubscribe = onSnapshot(
        collection(db, "reservations"),
        (snapshot) => {
          const list: Reservation[] = snapshot.docs.map((docSnap) => {
            const data = docSnap.data() as any;
            return {
              id: docSnap.id,
              reservationRef: data.reservationRef || "",
              leadGuestName: data.leadGuestName || "",
              leadGuestEmail: data.leadGuestEmail || "",
              leadGuestPhone: data.leadGuestPhone || "",
              memberId: data.memberId ?? null,
              checkIn: parseDateOrEpoch(data.checkIn),
              checkOut: parseDateOrEpoch(data.checkOut),
              numNights: Number(data.numNights) || 0,
              originalSubtotal: Number(data.originalSubtotal) || 0,
              discountScopeSnapshot: data.discountScopeSnapshot ?? null,
              subtotal: Number(data.subtotal) || 0,
              totalPrice: Number(data.totalPrice) || 0,
              source: data.source || "online",
              isCorporate: !!data.isCorporate,
              corporateCode: data.corporateCode || "",
              companyName: data.companyName || "",
              voucherCode: data.voucherCode || "",
              memberDiscountPct: Number(data.memberDiscountPct) || 0,
              paymentMethod: data.paymentMethod || "",
              paymentProofUrl: data.paymentProofUrl ?? null,
              paymentProofPath: data.paymentProofPath ?? null,
              termsAccepted: !!data.termsAccepted,
              termsAcceptedAt: parseDateOrNull(data.termsAcceptedAt),
              termsVersion: data.termsVersion || "",
              privacyAccepted: !!data.privacyAccepted,
              privacyAcceptedAt: parseDateOrNull(data.privacyAcceptedAt),
              privacyVersion: data.privacyVersion || "",
              cancellationPolicySnapshot: data.cancellationPolicySnapshot ?? null,
              holdExpiresAt: parseDateOrNull(data.holdExpiresAt),
              requestFingerprint: data.requestFingerprint || "",
              createdAt: parseDateOrEpoch(data.createdAt),
              updatedAt: parseDateOrEpoch(data.updatedAt),
              createdBy: data.createdBy || "guest",
              cancellationLiability: data.cancellationLiability ?? null,
              aggregateRevenueAllocation: data.aggregateRevenueAllocation ?? null,
              // Per BAR-02 (2026-08-08, per decision #203):
              // the five aggregate counter fields +
              // `paymentStatus` are no longer written to
              // the reservation header. Consumers derive
              // them via `deriveReservationCounters` +
              // `computeReservationAggregatePaymentStatus`
              // over the children at read time. The
              // back-compat reads below surface `undefined`
              // for post-BAR-02 reservations (the fields
              // are absent) and the historical values for
              // pre-BAR-02 reservations that still carry
              // them in Firestore. The pre-BAR-02
              // byte-equivalence at the read boundary is
              // preserved (consumers that haven't migrated
              // to the derivation helpers still see the
              // same values).
              paymentStatus: data.paymentStatus,
              roomCount: data.roomCount,
              activeRoomCount: data.activeRoomCount,
              cancelledRoomCount: data.cancelledRoomCount,
              checkedInRoomCount: data.checkedInRoomCount,
              checkedOutRoomCount: data.checkedOutRoomCount,
              // Per MRB-14 (2026-08-03, per decision #180
              // — proposed): the `actualDateRange` field.
              // Pre-MRB-14 reservations have no field
              // (`undefined` falls through to the legacy
              // per-child read in the UI + email).
              // Post-MRB-14 reservations always carry
              // the field. The admin surfaces + email
              // switch to per-child dates when
              // `isDivergent: true`.
              actualDateRange: (() => {
                const raw = (data as any).actualDateRange;
                if (!raw || typeof raw !== "object") return null;
                const earliestCheckIn = parseDateOrNull(raw.earliestCheckIn);
                const latestCheckOut = parseDateOrNull(raw.latestCheckOut);
                if (!earliestCheckIn || !latestCheckOut) return null;
                return {
                  earliestCheckIn,
                  latestCheckOut,
                  isDivergent: Boolean(raw.isDivergent)
                };
              })(),
              // Per SR-01..05 (2026-10-12): the
              // reservation-level guest-captured
              // special-requests fields. Hydrate with
              // the same "absent → empty default"
              // permissive pattern used for every
              // other optional reservation field.
              // `additionalPreferences` is deduped
              // to `string[]`; `expectedArrivalTime`
              // is either a `HH:MM` string or `null`
              // for the "I don't know" sentinel.
              additionalPreferences: Array.isArray((data as any).additionalPreferences)
                ? ((data as any).additionalPreferences as unknown[])
                    .filter((v): v is string => typeof v === "string")
                : [],
              additionalRequest: typeof (data as any).additionalRequest === "string"
                ? (data as any).additionalRequest
                : "",
              expectedArrivalTime:
                typeof (data as any).expectedArrivalTime === "string" &&
                /^([01]\d|2[0-3]):[0-5]\d$/.test((data as any).expectedArrivalTime)
                  ? (data as any).expectedArrivalTime
                  : null
            } satisfies Reservation;
          });
          setReservations(list);
        },
        (error) => {
          console.error("Error listening to reservations collection:", error);
        }
      );
    }).catch((refreshError) => {
      // If the refresh itself fails (e.g. network down or
      // refresh token revoked), surface it — the listener
      // never attached, so the UI just stays on its last
      // known state. A future refresh + sign-in will retry.
      if (cancelled) return;
      console.error("Error refreshing auth token before reservations listener:", refreshError);
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [currentUser]);

  // Per MRB-12 (2026-08-03, per decision #179 — proposed):
  // the reservation-scope `paidAmount` aggregate. A single
  // `collectionGroup("payments")` listener scans the
  // reservation payment subcollection paths and sums positive
  // amounts (refunds are negative per CRL-01 and reduce the
  // paid total — sign-aware sum, same as
  // `getReservationFolioSummary` does in the helper). The
  // listener does NOT include `bookings/{id}/payments/...`
  // (the legacy adapter) — those belong to the per-child
  // legacy flow and stay summed from the in-memory
  // `bookings` array. Used by the Bookings table reservation
  // row so `listReservationBalance` is independent of the
  // active filter (MRB-12-01).
  useEffect(() => {
    // Per RPT-01 (2026-10-23 handoff §4): depend on the staff UID, not
    // the `currentUser` OBJECT. The object's identity used to change on
    // every ID-token refresh, which re-subscribed this listener before
    // its first snapshot could land — so the ledger index stayed EMPTY
    // and every list row read "₱0 paid" while the booking DRAWER (whose
    // listener depends on a stable `selectedBooking?.id`) showed the
    // real amounts. A UID is a stable primitive.
    const staffUid = currentUser?.uid;
    if (!staffUid) {
      setPaymentLedgerDocs([]);
      return;
    }

    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    // Per SD-4 (QA pass 2026-10-23): the attach is a named function so
    // it can be RETRIED. A rejected token refresh used to leave the
    // subscription NEVER created — and an unhandled promise rejection is
    // not a `console.error`, so it was invisible: the ledger simply
    // stayed empty and every row read "₱0 paid".
    const attachPaymentsLedger = () => {
      if (cancelled) return;

      // One-shot hydration. `onSnapshot` delivers its first snapshot
      // asynchronously, so a listener that is re-subscribed before that
      // snapshot lands can leave the index empty. A single `getDocs`
      // read is immune to that timing — one round trip that always
      // returns the docs. The listener below then keeps it live.
      void getDocs(collectionGroup(db, "payments"))
        .then((snap) => {
          if (cancelled) return;
          setPaymentLedgerDocs(
            snap.docs.map((paymentDoc) =>
              normalizeLedgerDoc(paymentDoc.ref.path, paymentDoc.data() as Record<string, unknown>)
            )
          );
        })
        .catch((error) => {
          console.error("Error hydrating the reservation payments ledger:", error);
        });

      unsubscribe = onSnapshot(
        collectionGroup(db, "payments"),
        (snapshot) => {
          setPaymentLedgerDocs(
            snapshot.docs.map((paymentDoc) =>
              normalizeLedgerDoc(paymentDoc.ref.path, paymentDoc.data() as Record<string, unknown>)
            )
          );
        },
        (error) => {
          console.error("Error listening to reservation payments collectionGroup:", error);
        }
      );
    };

    // Force-refresh the ID token so the listener attaches with a token
    // that definitely carries the staff `role` custom claim — the same
    // handshake the reservations listener above uses (MRB-12).
    void auth.currentUser?.getIdToken(false)
      .then(attachPaymentsLedger)
      .catch((error) => {
        console.error("Error attaching the reservation payments ledger listener:", error);
        // Retry with the SDK's CACHED token. The auth handler has
        // already validated the staff `role` claim on it, so the
        // listener can still attach — and a ledger that never attaches
        // is a ledger that reads "₱0 paid" for every booking.
        void auth.currentUser?.getIdToken(false)
          .then(attachPaymentsLedger)
          .catch((retryError) => {
            console.error(
              "Error attaching the reservation payments ledger listener (retry):",
              retryError
            );
          });
      });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [currentUser?.uid]);

  // Per RPT-01 (QA pass 2026-10-21): the refunds collection group.
  //
  // Refunds are the OTHER half of the ledger. Per CRL-01 they are
  // NEGATIVE-amount entries, so a booking that was paid ₱5,400 and
  // refunded ₱1,000 is ₱4,400 collected — and the row's "Paid" pill
  // has to see the negative entry or it would report the guest as
  // overpaid. The canonical refund source is
  // `reservations/{id}/refunds/` (the `handleAddRefund` writer);
  // the legacy path is `bookings/{id}/refunds/`. Both are read.
  //
  // The `refunds` collection group has its own staff-read rule in
  // `firebase/firestore.rules` (the `match /{path=**}/refunds/...`
  // group rule), so the admin client can read it directly.
  useEffect(() => {
    // Per RPT-01 (2026-10-23 handoff §4): same stable-UID dependency
    // and the same one-shot hydration as the payments listener above.
    const staffUid = currentUser?.uid;
    if (!staffUid) {
      setRefundLedgerDocs([]);
      return;
    }

    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    // Per SD-4 (QA pass 2026-10-23): named attach function so a
    // rejected token refresh can be RETRIED instead of leaving the
    // subscription never created — silently, because an unhandled
    // promise rejection is not a `console.error`.
    const attachRefundsLedger = () => {
      if (cancelled) return;

      void getDocs(collectionGroup(db, "refunds"))
        .then((snap) => {
          if (cancelled) return;
          setRefundLedgerDocs(
            snap.docs.map((refundDoc) =>
              normalizeLedgerDoc(refundDoc.ref.path, refundDoc.data() as Record<string, unknown>)
            )
          );
        })
        .catch((error) => {
          console.error("Error hydrating the refunds ledger:", error);
        });

      unsubscribe = onSnapshot(
        collectionGroup(db, "refunds"),
        (snapshot) => {
          setRefundLedgerDocs(
            snapshot.docs.map((refundDoc) =>
              normalizeLedgerDoc(refundDoc.ref.path, refundDoc.data() as Record<string, unknown>)
            )
          );
        },
        (error) => {
          console.error("Error listening to refunds collectionGroup:", error);
        }
      );
    };

    void auth.currentUser?.getIdToken(false)
      .then(attachRefundsLedger)
      .catch((error) => {
        console.error("Error attaching the refunds ledger listener:", error);
        void auth.currentUser?.getIdToken(false)
          .then(attachRefundsLedger)
          .catch((retryError) => {
            console.error("Error attaching the refunds ledger listener (retry):", retryError);
          });
      });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [currentUser?.uid]);

  const [roomBlocks, setRoomBlocks] = useState<RoomBlock[]>([]);

  useEffect(() => {
    if (!currentUser) {
      setRoomBlocks([]);
      return;
    }

    const parseDateString = (val: any) => {
      if (!val) return "";
      if (typeof val.toDate === "function") return val.toDate().toISOString().split("T")[0];
      if (val instanceof Date) return val.toISOString().split("T")[0];
      if (typeof val === "string") return val.split("T")[0];
      return "";
    };
    const parseDateTimeString = (val: any) => {
      if (!val) return "";
      if (typeof val.toDate === "function") return val.toDate().toISOString();
      if (val instanceof Date) return val.toISOString();
      if (typeof val === "string") return val;
      return "";
    };

    const unsubscribe = onSnapshot(
      collection(db, "roomBlocks"),
      (snapshot) => {
        const blocks = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            roomId: data.roomId || "",
            roomNumber: data.roomNumber || "",
            roomType: data.roomType || "",
            startDate: parseDateString(data.startDate),
            endDate: parseDateString(data.endDate),
            reason: data.reason || "",
            notes: data.notes || "",
            status: data.status === "cancelled" ? "cancelled" : "active",
            createdBy: data.createdBy || "",
            createdAt: parseDateTimeString(data.createdAt),
            updatedAt: parseDateTimeString(data.updatedAt),
            cancelledAt: data.cancelledAt ? parseDateTimeString(data.cancelledAt) : null,
            cancelledBy: data.cancelledBy || null
          } satisfies RoomBlock;
        });
        setRoomBlocks(blocks);
      },
      (error) => {
        console.error("Error listening to roomBlocks collection:", error);
      }
    );

    return unsubscribe;
  }, [currentUser]);

  const [staffInventoryHolds, setStaffInventoryHolds] = useState<StaffInventoryHold[]>([]);

  useEffect(() => {
    if (!currentUser) {
      setStaffInventoryHolds([]);
      return;
    }
    const toIso = (value: any) => {
      if (!value) return "";
      if (typeof value.toDate === "function") return value.toDate().toISOString();
      if (value instanceof Date) return value.toISOString();
      return String(value);
    };
    const unsubscribe = onSnapshot(
      query(collection(db, "staffInventoryHolds"), where("status", "==", "active")),
      (snapshot) => {
        setStaffInventoryHolds(snapshot.docs.map((snap) => {
          const data = snap.data();
          const expiresAt = toIso(data.expiresAt);
          const expired = data.status === "active" && expiresAt && new Date(expiresAt).getTime() <= Date.now();
          return {
            id: snap.id,
            roomIds: Array.isArray(data.roomIds) ? data.roomIds.map(String) : [],
            roomNumbers: Array.isArray(data.roomNumbers) ? data.roomNumbers.map(String) : [],
            startDate: toIso(data.startDate).slice(0, 10),
            endDate: toIso(data.endDate).slice(0, 10),
            status: expired ? "expired" : (data.status || "active"),
            createdBy: String(data.createdBy || ""),
            createdAt: toIso(data.createdAt),
            updatedAt: toIso(data.updatedAt),
            expiresAt,
            consumedAt: data.consumedAt ? toIso(data.consumedAt) : null,
            releasedAt: data.releasedAt ? toIso(data.releasedAt) : null
          } satisfies StaffInventoryHold;
        }));
      },
      (error) => console.error("Error listening to staffInventoryHolds collection:", error)
    );
    return unsubscribe;
  }, [currentUser]);

  const resolveEarlyCheckin = async (bookingId: string, status: "approved" | "declined", staffNote?: string, confirmedTime?: string) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/early-checkin-resolve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId, status, staffNote, confirmedTime })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to resolve early check-in." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("resolveEarlyCheckin failed:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const grantEarlyCheckin = async (bookingId: string, confirmedTime: string, staffNote?: string) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/early-checkin-resolve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId, status: "approved", staffNote, confirmedTime, grantIfMissing: true })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to grant early check-in." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("grantEarlyCheckin failed:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const rescheduleBooking = async (input: { bookingId: string; roomId: string; checkIn: string; checkOut: string; reason?: string }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/reschedule`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify(input)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to move booking." };
      }
      return { success: true, data: data.data };
    } catch (err: any) {
      console.error("rescheduleBooking failed:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  // Per EXT-01 (2026-01-27): the extend-stay path re-uses the
  // reschedule endpoint with `mode: "extend"`. The room and
  // check-in are locked to the booking's current values; only
  // the check-out can be extended. The server enforces the lock.
  const extendStayBooking = async (input: { bookingId: string; checkOut: string; reason?: string }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/reschedule`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          bookingId: input.bookingId,
          // Locked to current room + check-in by the server (mode: "extend")
          roomId: "__EXTEND_LOCKED__",
          checkIn: "__EXTEND_LOCKED__",
          checkOut: input.checkOut,
          reason: input.reason || "Extend stay",
          mode: "extend"
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to extend stay." };
      }
      return { success: true, data: data.data };
    } catch (err: any) {
      console.error("extendStayBooking failed:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  // Per RAR-01 (2026-11-19, decision #323): the pre-assigned room
  // OVERRIDE. Posts ONLY `{ bookingId, roomId, reason }` — no dates
  // and no price — because the server reads the stay window and the
  // money from the booking and carries both forward verbatim. That
  // is what guarantees "the price stays the same": the request
  // physically cannot express a price change.
  const assignBookingRoom = async (input: { bookingId: string; roomId: string; reason?: string }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/assign-room`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          bookingId: input.bookingId,
          roomId: input.roomId,
          reason: input.reason || ""
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to re-assign the room." };
      }
      return { success: true, data: data.data };
    } catch (err: any) {
      console.error("assignBookingRoom failed:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  // Per Milestone D (#11 Booking Edit, Rate Override & Payment Correction):
  const [bookingEditRequests, setBookingEditRequests] = useState<BookingEditRequest[]>([]);
  const editStaffUid = currentUser?.uid ?? null;
  useEffect(() => {
    if (!editStaffUid) {
      setBookingEditRequests([]);
      return;
    }
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    void auth.currentUser
      ?.getIdToken(false)
      .then(() => {
        if (cancelled) return;
        const ref = collection(db, "bookingEditRequests");
        unsubscribe = onSnapshot(
          ref,
          (snapshot) => {
            const items: BookingEditRequest[] = [];
            snapshot.forEach((docSnap) => {
              const d = docSnap.data();
              items.push({
                id: docSnap.id,
                kind: d.kind === "payment-correction" ? "payment-correction" : "booking-edit",
                bookingId: String(d.bookingId || ""),
                bookingRef: String(d.bookingRef || ""),
                reservationId: d.reservationId ? String(d.reservationId) : null,
                reservationRef: d.reservationRef ? String(d.reservationRef) : null,
                roomNumber: d.roomNumber ? String(d.roomNumber) : null,
                status: d.status || "pending",
                reason: String(d.reason || ""),
                before: d.before || {},
                after: d.after || {},
                changes: d.changes || {},
                priceDelta: Number(d.priceDelta || 0),
                requestedBy: String(d.requestedBy || ""),
                requestedByName: String(d.requestedByName || "Staff"),
                requestedAt:
                  typeof d.requestedAt === "string"
                    ? d.requestedAt
                    : d.requestedAt && typeof d.requestedAt.toDate === "function"
                    ? d.requestedAt.toDate().toISOString()
                    : "",
                resolvedBy: d.resolvedBy ? String(d.resolvedBy) : null,
                resolvedByName: d.resolvedByName ? String(d.resolvedByName) : null,
                resolvedAt: d.resolvedAt ? String(d.resolvedAt) : null,
                rejectionReason: d.rejectionReason ? String(d.rejectionReason) : null,
                notifyGuest: Boolean(d.notifyGuest),
              });
            });
            items.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
            setBookingEditRequests(items);
          },
          (err) => {
            console.error("Error listening to bookingEditRequests:", err);
          }
        );
      })
      .catch((err) => {
        console.error("Failed to refresh token for bookingEditRequests:", err);
      });
    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [editStaffUid]);

  const callBookingEditApi = async (path: string, payload: unknown) => {
    try {
      const token = await auth.currentUser?.getIdToken(false);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : "",
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Booking edit request failed." };
      }
      return { success: true, data: data.data };
    } catch (err: any) {
      console.error(`${path} failed:`, err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const createBookingEditRequest = (input: CreateBookingEditRequestInput) =>
    callBookingEditApi("/api/bookings/edit-request", input);

  const withdrawBookingEditRequest = (requestId: string) =>
    callBookingEditApi("/api/bookings/edit-request/withdraw", { requestId });

  const approveBookingEditRequest = (input: { requestId: string; notifyGuest?: boolean }) =>
    callBookingEditApi("/api/bookings/edit-request/approve", input);

  const rejectBookingEditRequest = (input: { requestId: string; rejectionReason: string }) =>
    callBookingEditApi("/api/bookings/edit-request/reject", input);

  const createRoomBlock = async (input: { roomId: string; startDate: string; endDate: string; reason: string; notes?: string }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/room-blocks/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify(input)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to block dates." };
      }
      return { success: true, blockId: data.blockId as string | undefined };
    } catch (err: any) {
      console.error("createRoomBlock failed:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const createBulkRoomBlocks = async (input: { roomIds: string[]; startDate: string; endDate: string; reason: string; notes?: string }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/room-blocks/create-bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": token ? `Bearer ${token}` : "" },
        body: JSON.stringify(input)
      });
      const data = await res.json();
      if (!res.ok || !data.success) return { success: false, error: data.error || "Failed to block dates." };
      return { success: true, blockIds: Array.isArray(data.blockIds) ? data.blockIds : [] };
    } catch (err: any) {
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const acquireStaffInventoryHold = async (input: { roomIds: string[]; startDate: string; endDate: string }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/staff-inventory-holds/acquire`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": token ? `Bearer ${token}` : "" },
        body: JSON.stringify(input)
      });
      const data = await res.json();
      if (!res.ok || !data.success) return { success: false, error: data.error || "Failed to hold rooms." };
      return { success: true, hold: data.data as StaffInventoryHold };
    } catch (err: any) {
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const extendStaffInventoryHold = async (holdId: string) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/staff-inventory-holds/extend`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": token ? `Bearer ${token}` : "" },
        body: JSON.stringify({ holdId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) return { success: false, error: data.error || "Failed to extend hold." };
      return { success: true, hold: data.data as StaffInventoryHold };
    } catch (err: any) {
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const releaseStaffInventoryHold = async (holdId: string) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/staff-inventory-holds/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": token ? `Bearer ${token}` : "" },
        body: JSON.stringify({ holdId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) return { success: false, error: data.error || "Failed to release hold." };
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const updateRoomBlock = async (input: { blockId: string; startDate: string; endDate: string; reason: string; notes?: string }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/room-blocks/update`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify(input)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to update block." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("updateRoomBlock failed:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const cancelRoomBlock = async (blockId: string) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/room-blocks/cancel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ blockId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to unblock dates." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("cancelRoomBlock failed:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const updateBookingStatus = async (
    bookingId: string,
    status: Booking["status"],
    details?: Partial<Booking>,
    // Per MRB-13 (2026-08-02, per decision #166): the
    // cancel scope. The admin BookingsPage cancel
    // modal surfaces a `This room` / `All N rooms`
    // selector when the selected booking is part of
    // a multi-room reservation. The default `"room"`
    // preserves byte-compatible single-child behavior
    // — the server's Zod schema also defaults
    // `scope` to `"room"` (see
    // `guestCancelSchema` in `bookings.ts`), so a
    // caller that omits `options.scope` lands on the
    // legacy per-child branch. Only the `"cancelled"`
    // status honours `options.scope`; other status
    // transitions ignore it (the field is silently
    // dropped on the wire).
    options?: { scope?: "room" | "reservation" }
    // Per Decision #345 (2026-11-25): the promise resolves with an
    // OBJECT on success and `null` on FAILURE. The old contract
    // returned `null` for BOTH — a successful client-side write and a
    // refused server write were indistinguishable, so a caller could
    // not tell the desk "saved" from "refused" without a second
    // channel. `emailQueued` is only present on the server-transition
    // branches (a client-side write never sends an email).
  ): Promise<{ emailQueued?: boolean } | null> => {
    try {
      const currentBooking = bookings.find((b) => b.id === bookingId);
      const isStatusChanging = currentBooking ? currentBooking.status !== status : true;
      const bookingDocRef = doc(db, "bookings", bookingId);

      const isReservationConfirm = status === "confirmed" && options?.scope === "reservation";

      if (!isStatusChanging) {
        if (!isReservationConfirm) {
          await updateDoc(bookingDocRef, {
            ...details,
            updatedAt: serverTimestamp(),
            // Per ATR-07 / finding 7: the CALLER's own uid, never an
            // email — the `bookings` update rule pins `handledBy` to
            // `request.auth.uid`.
            handledBy: currentUser?.uid || ""
          });
          // Per Decision #345 (2026-11-25): the promise resolves with an
          // OBJECT on success and `null` on failure, so a caller can tell
          // "saved" from "failed" without a second channel. There is no
          // server round-trip here, so there is no `emailQueued` flag to
          // surface — the caller can ignore it.
          return {};
        }
      }

      if (status === "cancelled") {
        const token = await auth.currentUser?.getIdToken(true);
        // Per MRB-13: forward the scope to the server.
        // Default to `"room"` (the schema default) so a
        // caller that never opts in still cancels a
        // single child — byte-equivalent to pre-MRB-13.
        const cancelScope: "room" | "reservation" = options?.scope === "reservation" ? "reservation" : "room";
        const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/cancel`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify({
            bookingId,
            reason: details?.cancellationReason || "",
            scope: cancelScope
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Failed to cancel booking via server API.");
        }
        return data?.data ?? {};
      } else if (status === "confirmed") {
        const token = await auth.currentUser?.getIdToken(true);
        const confirmScope: "room" | "reservation" = options?.scope === "reservation" ? "reservation" : "room";
        const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/confirm`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify({ bookingId, scope: confirmScope })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Failed to confirm booking via server API.");
        }
        // Per #11 (operator-reported 2026-08-20, tracked in
        // `plan/project/ROADMAP.md §Open Operator-Reported Bugs →
        // #11 row`): the `handleConfirmBooking` server
        // response now carries `emailQueued: boolean` so
        // the desk's confirm-booking UI can branch on the
        // email state (toast reads "Booking confirmed,
        // email queued" / "Booking confirmed, email failed
        // — see banner"). The AdminContext surfaces
        // this flag through the function's return value
        // so `BookingsPage.handleConfirmBooking` can
        // pick it up without re-fetching the server.
        return data?.data ?? {};
      } else if (status === "payment-confirmed") {
        const token = await auth.currentUser?.getIdToken(true);
        const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/mark-payment-confirmed`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify({ bookingId })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Failed to confirm payment via server API.");
        }
        return data?.data ?? {};
      } else if (status === "checked-out") {
        const token = await auth.currentUser?.getIdToken(true);
        const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/checkout`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify({
            bookingId,
            unpaidCheckoutReason: details?.unpaidCheckoutReason || null
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          if (data.thresholdExceeded) {
            throw new Error(data.message || data.error);
          }
          throw new Error(data.error || "Failed to checkout booking via server API.");
        }
        return data?.data ?? {};
      } else if (status === "checked-in") {
        const token = await auth.currentUser?.getIdToken(true);
        const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/checkin`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify({ bookingId })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Failed to check in booking via server API.");
        }
        return data?.data ?? {};
      } else {
        throw new Error(`Unsupported client-side booking status transition: ${status}`);
      }
      // Unreachable: every branch above either
      // returns or throws. The `return` here
      // satisfies the Promise<… | null> return
      // type for the strict TS compiler; the
      // `throw new Error(...)` above is the only
      // way to land in the catch block.
      return null;
    } catch (error) {
      console.error("Error updating booking status:", error);
      notify.error("Failed to update booking status", error instanceof Error ? error.message : String(error));
      // The error path always returns null (no
      // emailQueued flag to surface).
      return null;
    }
  };

  const addOnsitePayment = async (bookingId: string, paymentId: string, amount: number, method: string, note: string, transactionReference?: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/add-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          bookingId,
          paymentId,
          amount,
          method,
          note,
          transactionReference
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to record payment" };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error recording onsite payment:", err);
      return { success: false, error: err.message };
    }
  };

  // Per BR-05 (2026-10-13, decision #234): the
  // staff breakfast admin-context wrapper. Calls
  // `/api/bookings/breakfast/staff-update` with the
  // staff's Bearer token. Mirrors the `addOnsitePayment`
  // shape (success/error + server data) so the
  // caller's toast + state-update flows stay uniform
  // with the rest of the admin booking-drawer.
  const staffUpdateBreakfast = async (input: {
    bookingId: string;
    add: Array<{ slotKey: string; mealId: string; mealName: string; price: number }>;
    change: Array<{ slotKey: string; mealId: string; mealName: string; price: number }>;
    remove: Array<{ slotKey: string }>;
    overrideCutoff: boolean;
    overrideReason: string | null;
  }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(
        `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/breakfast/staff-update`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // Per `getApiBaseUrl` convention: the
            // staff-update endpoint is the gated path
            // that needs the staff's Firebase ID
            // token. The `Bearer` prefix matches the
            // existing `authenticateStaff` reader.
            //
            // Per P0-STAFF-TURNSTILE (2026-10-24): NO
            // Turnstile token is sent. The server
            // skips the bot gate for an AUTHENTICATED
            // staff write (`enforceBotGate` in
            // `guest-app/server/apiRouter.ts`) — the
            // request already carries a signature-
            // verified ID token with a staff role
            // claim. The Turnstile echo header this
            // used to send was never read by the
            // server, and the placeholder body field
            // made every one of these six staff
            // mutations fail with HTTP 400 "Bot
            // verification token is missing."
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify(input)
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        return {
          success: false,
          error: data.error || "Failed to update breakfast selections"
        };
      }
      return { success: true, data: data.data || null };
    } catch (err: any) {
      console.error("Error updating breakfast selections:", err);
      return { success: false, error: err?.message || String(err) };
    }
  };

  // Per BR-05: the staff mark-served wrapper.
  // Calls `/api/bookings/breakfast/mark-served`.
  const markBreakfastServed = async (input: {
    bookingId: string;
    slotKey: string;
    action: "serve" | "unserve";
    reason: string | null;
  }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(
        `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/breakfast/mark-served`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify(input)
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        return {
          success: false,
          error: data.error || "Failed to update kitchen visibility"
        };
      }
      return { success: true, data: data.data || null };
    } catch (err: any) {
      console.error("Error marking breakfast served:", err);
      return { success: false, error: err?.message || String(err) };
    }
  };

  // Per BR-05: the staff refund-liability "Mark as paid"
  // wrapper. Calls
  // `/api/bookings/breakfast/mark-refund-paid`. Reuses
  // the same `{ success, error, data }` shape as
  // `addOnsitePayment`. The function intentionally
  // doesn't fall back to `handleAddRefund` — the
  // BR-05 spec keeps breakfast refunds on a separate
  // endpoint so the kitchen list's "Refund activity"
  // feed (BR-07) can subscribe to one stream.
  const markBreakfastRefundPaid = async (input: {
    bookingId: string;
    refundId: string;
    method: string;
    transactionReference?: string | null;
    note?: string | null;
  }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(
        `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/breakfast/mark-refund-paid`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify(input)
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        return {
          success: false,
          error: data.error || "Failed to mark refund as paid"
        };
      }
      return { success: true, data: data.data || null };
    } catch (err: any) {
      console.error("Error marking breakfast refund as paid:", err);
      return { success: false, error: err?.message || String(err) };
    }
  };

  // Per BR-12.1 (2026-10-15, decision #247 reserved):
  // the staff other-add-ons admin-context wrapper.
  // Calls `/api/bookings/addons/staff-update` with the
  // staff's Bearer token. Mirrors `staffUpdateBreakfast`
  // exactly (success/error + server data). The
  // `overrideReason` field is required when the
  // selection is past its per-add-on cutoff.
  const staffUpdateOtherAddOns = async (input: {
    bookingId: string;
    add: Array<{
      selectionKey: string;
      addOnId: string;
      quantity: number;
      priceSnapshot: number;
      nameSnapshot: string;
      unitSnapshot: "per-person" | "per-stay";
      cutoffHoursBeforeCheckInSnapshot: number;
    }>;
    change: Array<{
      selectionKey: string;
      addOnId: string;
      quantity: number;
      priceSnapshot: number;
      nameSnapshot: string;
      unitSnapshot: "per-person" | "per-stay";
      cutoffHoursBeforeCheckInSnapshot: number;
    }>;
    remove: Array<{ selectionKey: string }>;
    overrideReason: string | null;
  }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(
        `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/addons/staff-update`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // Per P0-STAFF-TURNSTILE (2026-10-24): no Turnstile
            // token — the server skips the bot gate for an
            // AUTHENTICATED staff write. See the note on
            // `staffUpdateBreakfast` above.
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify(input)
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        return {
          success: false,
          error: data.error || "Failed to update other add-on selections"
        };
      }
      return { success: true, data: data.data || data };
    } catch (err: any) {
      console.error("Error updating other add-on selections:", err);
      return { success: false, error: err?.message || String(err) };
    }
  };

  // Per BR-12.1: the staff mark-served wrapper for
  // other add-ons. Calls
  // `/api/bookings/addons/mark-served`. The selection
  // key is `${date}-${addOnId}` (composite of the
  // per-day × per-add-on slot). Single-action per
  // call — the drawer submits one selection at a time.
  const markOtherAddOnServed = async (input: {
    bookingId: string;
    selectionKey: string;
  }) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(
        `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/addons/mark-served`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify(input)
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        return {
          success: false,
          error: data.error || "Failed to mark other add-on as served"
        };
      }
      return { success: true, data: data.data || null };
    } catch (err: any) {
      console.error("Error marking other add-on as served:", err);
      return { success: false, error: err?.message || String(err) };
    }
  };

  // Per AOP-04 (decision #348): update operational prep status (`pending` |
  // `arranged` | `done`) and optional staff logistics note (`note`) via
  // `POST /api/bookings/addons/prep-update`, with optimistic local state and
  // automatic rollback on failure.
  const updateOtherAddOnPrep = async (input: {
    bookingId: string;
    selectionKey: string;
    status: OtherAddOnPrepStatus;
    note?: string | null;
  }) => {
    const previousBooking = bookings.find((b) => b.id === input.bookingId);
    const previousPrep = previousBooking?.otherAddOnPrep ? { ...previousBooking.otherAddOnPrep } : undefined;
    const previousServed = previousBooking?.otherAddOnServed ? { ...previousBooking.otherAddOnServed } : undefined;

    const trimmedNote = typeof input.note === "string" ? input.note.trim().slice(0, 300) : "";
    const normalizedNote = trimmedNote.length > 0 ? trimmedNote : null;
    const nowIso = new Date().toISOString();
    const actorUid = currentUser?.uid || "staff";
    const actorName = currentUser?.displayName || currentUser?.email || "Staff";

    if (previousBooking) {
      setBookings((prev) =>
        prev.map((b) => {
          if (b.id !== input.bookingId) return b;
          const nextPrep: Record<string, OtherAddOnPrepEntry> = {
            ...(b.otherAddOnPrep || {}),
            [input.selectionKey]: {
              status: input.status,
              note: normalizedNote,
              updatedAt: nowIso,
              updatedBy: actorUid,
              updatedByName: actorName
            }
          };
          const nextServed = { ...(b.otherAddOnServed || {}) };
          if (input.status === "done") {
            if (!nextServed[input.selectionKey]) {
              nextServed[input.selectionKey] = { servedAt: nowIso, servedBy: actorUid };
            }
          } else {
            delete nextServed[input.selectionKey];
          }
          return { ...b, otherAddOnPrep: nextPrep, otherAddOnServed: nextServed };
        })
      );
    }

    const rollback = () => {
      if (!previousBooking) return;
      setBookings((prev) =>
        prev.map((b) =>
          b.id === input.bookingId
            ? {
                ...b,
                otherAddOnPrep: previousPrep || {},
                otherAddOnServed: previousServed || {}
              }
            : b
        )
      );
    };

    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch(
        `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/addons/prep-update`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": token ? `Bearer ${token}` : ""
          },
          body: JSON.stringify({
            bookingId: input.bookingId,
            selectionKey: input.selectionKey,
            status: input.status,
            note: normalizedNote
          })
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        rollback();
        return {
          success: false,
          error: data.error || "Failed to update add-on prep status."
        };
      }
      return { success: true, data: data.data || null };
    } catch (err: any) {
      rollback();
      console.error("Error updating add-on prep status:", err);
      return { success: false, error: err?.message || String(err) };
    }
  };

  const addWalkinBooking = async (
    input: Omit<Booking, "id" | "bookingRef" | "createdAt" | "guestName"> & {
      firstName: string;
      lastName: string;
      totalPriceOverride?: number;
      // Per MRB-07 (2026-08-02, per decision #159): the reservation's
      // room stays, when the desk booked more than one room.
      rooms?: Array<{
        roomId: string;
        numAdults: number;
        numChildren: number;
        extraBedCount: number;
      }>;
      // Per NBS-2026-08-08 (F1, booking-flow audit 2026-08-08):
      // the optional client-preallocated `bookingId` and
      // `reservationId`. The historical auto-mint path
      // (both fields freshly generated on every submit)
      // silently created a duplicate booking on a
      // retry-after-uncertain-response — the user clicks
      // Confirm, the request times out, the user clicks
      // again, the server's auto-mint gives each call a
      // new id, and the second submit lands as a separate
      // booking against the same guest. The preallocation
      // contract matches the public `/api/bookings/create`
      // path (MRB-02): the call site preallocates both
      // ids in a `useState` lazy init, reuses them across
      // retries inside the same modal session, and resets
      // them after the success toast. When absent, the
      // server auto-mints (back-compat with the existing
      // caller that does not preallocate).
      preallocatedBookingId?: string;
      preallocatedReservationId?: string;
      staffHoldId?: string;
    }
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      // Per NBS-2026-08-08 (F1): the call site may preallocate
      // both ids; when absent, we auto-mint (legacy behavior).
      // The preallocation is what makes a retry-after-uncertain-
      // response safe — the server's transaction reads the
      // reservation header first and either replays the
      // original commit (same `reservationId` + same
      // `requestFingerprint`) or returns a 409 (different
      // `requestFingerprint`). Without preallocation each
      // retry races the auto-mint and produces a duplicate.
      const bookingId = input.preallocatedBookingId || doc(collection(db, "bookings")).id;
      const reservationId = input.preallocatedReservationId || generateReservationId();

      // Per fix/walkin-split-name (2026-07-25): the walk-in
      // modal now collects `firstName` + `lastName` separately
      // (matching the guest `/book` page). The previous
      // on-the-wire name-split (a single combined string split
      // on the first space) silently produced a generic
      // placeholder for single-name guests, mangled compound
      // names, and reversed "Last, First" inputs. The server
      // combines firstName + lastName into `Booking.guestName`
      // for storage; both fields are sent over the wire
      // as-collected.
      const trimmedFirst = String(input.firstName || "").trim();
      const trimmedLast = String(input.lastName || "").trim();
      if (!trimmedFirst || !trimmedLast) {
        return { success: false, error: "First name and last name are required." };
      }

      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/create-walkin`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          bookingId,
          // Per NBS-2026-08-08 (F1): the optional
          // client-preallocated `reservationId` for
          // reservation-level idempotency. The server's
          // `WalkinBookingSchema` already accepts the
          // field (decision #164 / MRB-02.x); the
          // auto-mint path stays as the back-compat
          // default for any caller that does not
          // preallocate.
          ...(reservationId ? { reservationId } : {}),
          ...(input.staffHoldId ? { staffHoldId: input.staffHoldId } : {}),
          roomId: input.roomId,
          // Per MRB-07 (2026-08-02, per decision #159): the New Booking
          // modal can create a reservation covering N rooms. When
          // present this is the canonical room list — the server prices
          // each room against its own type and writes one booking doc
          // per room under one reservation header. Omitted for a
          // single-room booking, which keeps the historical body shape.
          ...(input.rooms && input.rooms.length > 1 ? { rooms: input.rooms } : {}),
          ...((input as any).promotionId ? { promotionId: String((input as any).promotionId).trim() } : {}),
          checkIn: input.checkIn,
          checkOut: input.checkOut,
          guests: input.numGuests,
          // Per CHD-01 + EXB-01: the desk's adult/child split and
          // extra-bed count. These were collected by the modal but not
          // forwarded, so the server fell back to "all adults, no extra
          // beds" and priced every staff-created booking without them.
          numAdults: input.numAdults,
          numChildren: input.numChildren,
          extraBedCount: input.extraBedCount,
          // Per BR-08 (decision #238, 2026-10-14 — close-out):
          // the legacy `hasBreakfast: boolean` is gone. The
          // walk-in modal's `WalkinBreakfastGrid` captures the
          // rich `breakfastSelections: Record<key,
          // BreakfastSelectionEntry>` shape directly when the
          // desk picks a meal — the `input.hasBreakfast` flag
          // (a boolean for the legacy flat-rate flow) is no
          // longer written.
          guestDetails: {
            firstName: trimmedFirst,
            lastName: trimmedLast,
            email: input.guestEmail,
            phone: input.guestPhone,
            requests: input.specialRequests
          },
          paymentMethod: input.paymentMethod,
          status: input.status,
          totalPriceOverride: input.totalPriceOverride,
          discountType: input.discountType,
          voucherCode: input.voucherCode,
          testRunId: (input as any).testRunId || null
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to create walk-in booking." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error creating walkin booking:", err);
      return { success: false, error: err.message };
    }
  };

  const resendBookingEmail = async (bookingId: string, action: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/email/${action}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || `Failed to resend email trigger ${action}.` };
      }
      return { success: true };
    } catch (err: any) {
      console.error(`Error resending email trigger ${action}:`, err);
      return { success: false, error: err.message };
    }
  };

  // Per Phase 12 — Dashboard Payment Rejection & Reference
  // Verification (2026-07-15). Bounces a `payment-uploaded`
  // booking back to `pending` via
  // `/api/bookings/reject-payment`. The server emails the
  // guest + writes a `payment` notification; the local
  // `bookings` snapshot updates via the existing
  // `onSnapshot` listener so the dashboard card flips to
  // `pending` on the next frame.
  const verifyAndRecordPayment = async (
    bookingId: string,
    paymentId: string,
    amount: number,
    method: string,
    transactionReference?: string,
    note?: string
  ): Promise<{ success: boolean; error?: string; siblingFlippedCount?: number }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/verify-and-record-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId, paymentId, amount, method, transactionReference, note })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to verify and record payment." };
      }
      // Per FOL-05 (2026-08-07, per decision #201): surface
      // the server-computed sibling-flip count to the admin
      // UI so the dashboard's per-room coverage preview can
      // mirror what the server actually cleared. Falls back
      // to 0 when the server is pre-FOL-05 (no field) so the
      // admin app stays forward-compatible.
      const siblingFlippedCount = typeof data?.data?.siblingFlippedCount === "number"
        ? data.data.siblingFlippedCount
        : 0;
      return { success: true, siblingFlippedCount };
    } catch (err: any) {
      console.error("Error verifying and recording payment:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  const rejectPayment = async (bookingId: string, reason: string): Promise<{ success: boolean; error?: string; siblingRejectedCount?: number }> => {
    const safeReason = String(reason || "").trim().slice(0, 500);
    if (!safeReason) {
      return { success: false, error: "A rejection reason is required so the guest can fix the issue." };
    }
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/reject-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId, reason: safeReason })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to reject payment." };
      }
      // Per FOL-05 (2026-08-07, per decision #201): surface
      // the server-computed sibling-rejection count to the
      // admin UI for symmetry with the verify path. Falls
      // back to 0 when the server is pre-FOL-05 (no field).
      const siblingRejectedCount = typeof data?.data?.siblingRejectedCount === "number"
        ? data.data.siblingRejectedCount
        : 0;
      return { success: true, siblingRejectedCount };
    } catch (err: any) {
      console.error("Error rejecting payment:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  // Per LOW-1 (reports audit 2026-08-10) +
  // `DECISIONS-FEATURES.md #99` (LOU workflow):
  // the staff-toggled LOU (Letter of Undertaking) flag
  // for corporate chargeback bookings. The desk calls
  // this when the company's LOU arrives by email
  // (per `plan/features/CORPORATE-BOOKING.md` §LOU).
  // The server stamps `louReceived` +
  // `louReceivedAt` + `louReceivedBy` on the booking
  // doc and the receivables widget picks up the
  // change via the standard onSnapshot subscription.
  // Un-marking is supported (pass `false`) so the
  // rare "we marked it but the company withdrew"
  // case is reversible.
  const setLouReceived = async (bookingId: string, louReceived: boolean): Promise<{ success: boolean; error?: string }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/set-lou-received`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId, louReceived })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to update the LOU flag." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error setting LOU flag:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  // Per feat/staff-special-requests-capture (2026-08-21):
  // the staff-only closed-loop write for `specialRequests`.
  // Mirrors the setLouReceived shape exactly (single-token
  // POST to /api/bookings/set-special-requests, JSON body,
  // success/error return). The server stamps the last-edit
  // metadata so the drawer's "Last edited by" line can
  // render without a second read.
  const updateBookingSpecialRequests = async (
    bookingId: string,
    value: string
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/set-special-requests`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId: bookingId.trim(), value })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to update special requests." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error updating special requests:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  // Per CWB-01 / decision #122 (2026-07-23): staff-triggered
  // confirm-with-balance transition. Server is the source of
  // truth for the threshold + role check; on 403 the response
  // carries `thresholdExceeded: true` so the form can surface
  // the structured message without re-deriving it.
  const confirmBookingWithBalance = async (bookingId: string, reason: string): Promise<{ success: boolean; error?: string; thresholdExceeded?: boolean; threshold?: number; balance?: number }> => {
    const safeReason = String(reason || "").trim().slice(0, 500);
    if (!safeReason) {
      return { success: false, error: "A reason is required when confirming a booking with a balance owed." };
    }
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/confirm-with-balance`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId, reason: safeReason })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return {
          success: false,
          error: data.error || "Failed to confirm with balance.",
          thresholdExceeded: Boolean(data.thresholdExceeded),
          threshold: typeof data.threshold === "number" ? data.threshold : undefined,
          balance: typeof data.balance === "number" ? data.balance : undefined
        };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error confirming with balance:", err);
      return { success: false, error: err.message || "An unexpected error occurred." };
    }
  };

  // Vouchers — live from Firestore
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [vouchersLoading, setVouchersLoading] = useState(true);

  useEffect(() => {
    if (!currentUser) {
      setVouchers([]);
      setVouchersLoading(true);
      return;
    }
    setVouchersLoading(true);
    const vouchersRef = collection(db, "vouchers");
    const unsubscribe = onSnapshot(
      vouchersRef,
      (snapshot) => {
        const voucherData: Voucher[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          voucherData.push({
            id: docSnap.id,
            code: data.code || "",
            discountType: data.discountType || "flat",
            discountValue: data.discountValue || 0,
            usageCap: data.usageCap ?? null,
            usageCount: data.usageCount || 0,
            expiresAt: data.expiresAt ? (typeof data.expiresAt.toDate === "function" ? data.expiresAt.toDate().toISOString() : String(data.expiresAt)) : null,
            applicableRoomTypes: data.applicableRoomTypes || [],
            isActive: data.isActive !== false,
            createdBy: data.createdBy || "",
            createdAt: data.createdAt ? (typeof data.createdAt.toDate === "function" ? data.createdAt.toDate().toISOString() : String(data.createdAt)) : "",
            guestEmail: data.guestEmail || null,
            // Per Phase 5 (2026-10-12): reward voucher fields.
            // Pre-Phase-5 promo vouchers are missing these —
            // treat as the legacy "promo" kind with valueType
            // matching their discountType.
            kind: data.kind || "promo",
            valueType: data.valueType || data.discountType || "flat",
            memberId: data.memberId || null,
            memberNumber: data.memberNumber || null,
            rewardSource: data.rewardSource || null,
          });
        });

        voucherData.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setVouchers(voucherData);
        setVouchersLoading(false);
      },
      (error) => {
        console.error("Error listening to vouchers collection:", error);
        setVouchersLoading(false);
      }
    );

    return unsubscribe;
  }, [currentUser]);

  const addVoucher = async (voucher: Omit<Voucher, "id" | "createdAt" | "usageCount">): Promise<{ success: boolean; error?: string }> => {
    try {
      const staff = currentUser;
      const voucherCode = voucher.code.trim().toUpperCase();
      const legacyDuplicate = await getDocs(query(collection(db, "vouchers"), where("code", "==", voucherCode)));
      if (!legacyDuplicate.empty) {
        return { success: false, error: "Voucher code already exists. Choose a different code." };
      }
      const voucherRef = doc(db, "vouchers", voucherCode);
      await runTransaction(db, async (transaction) => {
        const existing = await transaction.get(voucherRef);
        if (existing.exists()) {
          throw new Error("Voucher code already exists. Choose a different code.");
        }
        transaction.set(voucherRef, {
          ...voucher,
          code: voucherCode,
          usageCount: 0,
          createdBy: staff?.uid || "unknown",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      // Per W4.4 / decision #104: when a voucher is issued with
      // a non-empty guestEmail, fire the voucher-issued email so
      // the guest knows the code. The server validates the email
      // + room types and renders the template; the client cannot
      // override the recipient.
      if (voucher.guestEmail && voucher.guestEmail.trim()) {
        try {
          const token = await auth.currentUser?.getIdToken(true);
          await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/email/voucher-issued`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": token ? `Bearer ${token}` : ""
            },
            body: JSON.stringify({
              voucher: {
                code: voucherCode,
                discountType: voucher.discountType,
                discountValue: voucher.discountValue,
                expiresAt: voucher.expiresAt,
                applicableRoomTypes: voucher.applicableRoomTypes || [],
                guestEmail: voucher.guestEmail
              }
            })
          });
        } catch (emailErr) {
          console.error("Failed to send voucher-issued email:", emailErr);
        }
      }
      return { success: true };
    } catch (error) {
      console.error("Error adding voucher:", error);
      return { success: false, error: error instanceof Error ? error.message : "Failed to add voucher." };
    }
  };

  const toggleVoucherActive = async (voucherId: string) => {
    try {
      const vchRef = doc(db, "vouchers", voucherId);
      const vch = vouchers.find(v => v.id === voucherId);
      if (vch) {
        await updateDoc(vchRef, { isActive: !vch.isActive, updatedAt: serverTimestamp() });
      }
    } catch (error) {
      console.error("Error toggling voucher active:", error);
    }
  };

  const updateVoucher = async (
    voucherId: string,
    voucher: Omit<Voucher, "id" | "code" | "createdAt" | "createdBy" | "usageCount">
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      await updateDoc(doc(db, "vouchers", voucherId), {
        discountType: voucher.discountType,
        discountValue: voucher.discountValue,
        usageCap: voucher.usageCap,
        expiresAt: voucher.expiresAt,
        applicableRoomTypes: voucher.applicableRoomTypes,
        isActive: voucher.isActive,
        guestEmail: voucher.guestEmail,
        updatedAt: serverTimestamp()
      });
      return { success: true };
    } catch (error) {
      console.error("Error updating voucher:", error);
      return { success: false, error: error instanceof Error ? error.message : "Failed to update voucher." };
    }
  };

  // Corporate Codes — live from Firestore
  const [corporateCodes, setCorporateCodes] = useState<CorporateCode[]>([]);

  useEffect(() => {
    if (!currentUser) return;
    const corpCodesRef = collection(db, "corporateCodes");
    const unsubscribe = onSnapshot(
      corpCodesRef,
      (snapshot) => {
        const codes: CorporateCode[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          codes.push({
            code: docSnap.id,
            companyName: data.companyName || "",
            ratePerRoomType: data.ratePerRoomType || {},
            expiresAt: data.expiresAt ? (typeof data.expiresAt.toDate === "function" ? data.expiresAt.toDate().toISOString() : String(data.expiresAt)) : null,
            usageCap: data.usageCap ?? null,
            usageCount: data.usageCount || 0,
            linkedInquiryId: data.linkedInquiryId || "",
            createdBy: data.createdBy || "",
            createdAt: data.createdAt ? (typeof data.createdAt.toDate === "function" ? data.createdAt.toDate().toISOString() : String(data.createdAt)) : "",
            isActive: data.isActive !== false,
          });
        });

        codes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setCorporateCodes(codes);
      },
      (error) => {
        console.error("Error listening to corporateCodes collection:", error);
      }
    );

    return unsubscribe;
  }, [currentUser]);

  const addCorporateCode = async (code: CorporateCode): Promise<{ success: boolean; error?: string }> => {
    try {
      const { code: codeValue, ...rest } = code;
      const codeRef = doc(db, "corporateCodes", codeValue);
      await runTransaction(db, async (transaction) => {
        const existing = await transaction.get(codeRef);
        if (existing.exists()) {
          throw new Error("Corporate code already exists. Choose a different code.");
        }
        transaction.set(codeRef, {
          ...rest,
          isActive: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      });
      return { success: true };
    } catch (error) {
      console.error("Error adding corporate code:", error);
      return { success: false, error: error instanceof Error ? error.message : "Failed to add corporate code." };
    }
  };

  const toggleCorporateCodeActive = async (code: string) => {
    try {
      const codeRef = doc(db, "corporateCodes", code);
      const existing = corporateCodes.find(c => c.code === code);
      if (existing) {
        await updateDoc(codeRef, { isActive: !existing.isActive, updatedAt: serverTimestamp() });
      }
    } catch (error) {
      console.error("Error toggling corporate code active:", error);
    }
  };

  const updateCorporateCode = async (
    code: string,
    updates: Omit<CorporateCode, "code" | "createdAt" | "createdBy" | "usageCount" | "linkedInquiryId">
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      await updateDoc(doc(db, "corporateCodes", code), {
        companyName: updates.companyName,
        ratePerRoomType: updates.ratePerRoomType,
        expiresAt: updates.expiresAt,
        usageCap: updates.usageCap,
        isActive: updates.isActive,
        updatedAt: serverTimestamp()
      });
      return { success: true };
    } catch (error) {
      console.error("Error updating corporate code:", error);
      return { success: false, error: error instanceof Error ? error.message : "Failed to update corporate code." };
    }
  };

  const deleteCorporateCode = async (code: string) => {
    try {
      await deleteDoc(doc(db, "corporateCodes", code));
    } catch (error) {
      console.error("Error deleting corporate code:", error);
    }
  };

  // Corporate Inquiries — live from Firestore
  const [corporateInquiries, setCorporateInquiries] = useState<CorporateInquiry[]>([]);

  // Promotional Campaigns — live from Firestore (PRM-05)
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [promotionsLoading, setPromotionsLoading] = useState(true);

  useEffect(() => {
    const uid = currentUser?.uid;
    if (!uid) {
      setPromotions([]);
      setPromotionsLoading(false);
      return;
    }
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    setPromotionsLoading(true);
    void auth.currentUser?.getIdToken(false)
      .then(() => {
        if (cancelled) return;
        unsubscribe = onSnapshot(
          collection(db, "promotions"),
          (snapshot) => {
            const list: Promotion[] = [];
            snapshot.forEach((docSnap) => {
              const parsed = normalizePromotion(docSnap.id, docSnap.data());
              if (parsed) list.push(parsed);
            });
            list.sort((a, b) => {
              if (b.priority !== a.priority) return b.priority - a.priority;
              const ua = typeof a.updatedAt === "string" ? a.updatedAt : "";
              const ub = typeof b.updatedAt === "string" ? b.updatedAt : "";
              return ub.localeCompare(ua);
            });
            setPromotions(list);
            setPromotionsLoading(false);
          },
          (error) => {
            console.error("Error listening to promotions collection:", error);
            setPromotionsLoading(false);
          }
        );
      })
      .catch((err) => {
        if (!cancelled) {
          console.error("Promotions token refresh failed:", err);
          setPromotionsLoading(false);
        }
      });
    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [currentUser?.uid]);

  const writePromotionAudit = async (
    action: Extract<AuditAction, "promotions.create" | "promotions.update" | "promotions.delete">,
    targetId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null
  ) => {
    try {
      const entry = buildAuditEntry({
        action,
        targetCollection: "promotions",
        targetId,
        before,
        after,
        actor: currentUser?.uid || "staff",
        actorName: currentStaffName(),
        source: "client",
        reason: null,
      });
      await addDoc(collection(db, "auditLogs"), {
        ...entry,
        timestamp: serverTimestamp(),
      });
    } catch (err) {
      console.warn("promotions audit row write failed", err);
    }
  };

  const createPromotion = async (
    input: PromotionWriteInput
  ): Promise<{ success: boolean; id?: string; error?: string }> => {
    const parsed = PromotionWriteSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || "Invalid promotion fields." };
    }
    const existingSlug = promotions.some((p) => p.slug === parsed.data.slug);
    if (existingSlug) {
      return { success: false, error: `A promotion with slug "${parsed.data.slug}" already exists.` };
    }
    try {
      const uid = currentUser?.uid || "admin";
      const sanitized = Object.fromEntries(
        Object.entries({
          ...parsed.data,
          posterImageUrl: parsed.data.posterImageUrl || "",
          discountValue: parsed.data.discountValue ?? null,
          extraBedRateOverride: parsed.data.extraBedRateOverride ?? null,
          minNights: parsed.data.minNights ?? null,
          applicableDaysOfWeek: parsed.data.applicableDaysOfWeek ?? [],
          blackoutDates: parsed.data.blackoutDates ?? [],
          usageCap: parsed.data.usageCap ?? null,
          usageCount: 0,
        }).filter(([, value]) => value !== undefined)
      );
      const payload = {
        ...sanitized,
        createdAt: serverTimestamp(),
        createdBy: uid,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      };
      const ref = await addDoc(collection(db, "promotions"), payload);
      await writePromotionAudit("promotions.create", ref.id, null, {
        name: parsed.data.name,
        slug: parsed.data.slug,
        status: parsed.data.status,
      });
      return { success: true, id: ref.id };
    } catch (err: any) {
      return { success: false, error: err?.message || "Failed to create promotion." };
    }
  };

  const updatePromotion = async (
    id: string,
    input: Partial<PromotionWriteInput>
  ): Promise<{ success: boolean; error?: string }> => {
    const existing = promotions.find((p) => p.id === id);
    if (!existing) return { success: false, error: "Promotion not found." };
    const merged: PromotionWriteInput = {
      name: input.name ?? existing.name,
      slug: input.slug ?? existing.slug,
      tagline: input.tagline ?? existing.tagline,
      badgeLabel: input.badgeLabel ?? existing.badgeLabel,
      termsText: input.termsText ?? existing.termsText,
      posterImageUrl: input.posterImageUrl !== undefined ? input.posterImageUrl : (existing.posterImageUrl ?? ""),
      status: input.status ?? existing.status,
      showOnHomepage: input.showOnHomepage ?? existing.showOnHomepage,
      applicationMode: input.applicationMode ?? existing.applicationMode,
      bookingStartDate: input.bookingStartDate ?? existing.bookingStartDate,
      bookingEndDate: input.bookingEndDate ?? existing.bookingEndDate,
      stayStartDate: input.stayStartDate ?? existing.stayStartDate,
      stayEndDate: input.stayEndDate ?? existing.stayEndDate,
      pricingType: input.pricingType ?? existing.pricingType,
      rateByRoomType: input.rateByRoomType ?? existing.rateByRoomType,
      discountValue: input.discountValue !== undefined ? input.discountValue : existing.discountValue,
      applicableRoomTypes: input.applicableRoomTypes ?? existing.applicableRoomTypes,
      extraBedRateOverride:
        input.extraBedRateOverride !== undefined ? input.extraBedRateOverride : existing.extraBedRateOverride ?? null,
      includedBreakfastGuestsPerRoom:
        input.includedBreakfastGuestsPerRoom ?? existing.includedBreakfastGuestsPerRoom,
      allowVoucherStacking: input.allowVoucherStacking ?? existing.allowVoucherStacking,
      allowMemberDiscountStacking: input.allowMemberDiscountStacking ?? existing.allowMemberDiscountStacking,
      allowWalkIn: input.allowWalkIn ?? existing.allowWalkIn,
      beatsSeasonalOverride: input.beatsSeasonalOverride ?? existing.beatsSeasonalOverride,
      repriceOnRescheduleOutsideWindow:
        input.repriceOnRescheduleOutsideWindow ?? existing.repriceOnRescheduleOutsideWindow,
      priority: input.priority ?? existing.priority,
      minNights: input.minNights !== undefined ? input.minNights : (existing.minNights ?? null),
      applicableDaysOfWeek: input.applicableDaysOfWeek ?? (existing.applicableDaysOfWeek ?? []),
      blackoutDates: input.blackoutDates ?? (existing.blackoutDates ?? []),
      usageCap: input.usageCap !== undefined ? input.usageCap : (existing.usageCap ?? null),
    };
    const parsed = PromotionWriteSchema.safeParse(merged);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || "Invalid promotion fields." };
    }
    const slugConflict = promotions.some((p) => p.id !== id && p.slug === parsed.data.slug);
    if (slugConflict) {
      return { success: false, error: `A promotion with slug "${parsed.data.slug}" already exists.` };
    }
    try {
      const sanitized = Object.fromEntries(
        Object.entries({
          ...parsed.data,
          posterImageUrl: parsed.data.posterImageUrl || "",
          discountValue: parsed.data.discountValue ?? null,
          extraBedRateOverride: parsed.data.extraBedRateOverride ?? null,
          minNights: parsed.data.minNights ?? null,
          applicableDaysOfWeek: parsed.data.applicableDaysOfWeek ?? [],
          blackoutDates: parsed.data.blackoutDates ?? [],
          usageCap: parsed.data.usageCap ?? null,
        }).filter(([, value]) => value !== undefined)
      );
      await updateDoc(doc(db, "promotions", id), {
        ...sanitized,
        updatedAt: serverTimestamp(),
        updatedBy: currentUser?.uid || "admin",
      });
      await writePromotionAudit(
        "promotions.update",
        id,
        { name: existing.name, status: existing.status },
        { name: parsed.data.name, status: parsed.data.status }
      );
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || "Failed to update promotion." };
    }
  };

  const deletePromotion = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const existing = promotions.find((p) => p.id === id);
    if (!existing) return { success: false, error: "Promotion not found." };
    const referenced = bookings.some((b) => b.appliedPromotion?.promotionId === id);
    if (referenced) {
      return {
        success: false,
        error: "This promotion is referenced by existing bookings. Pause it instead of deleting.",
      };
    }
    try {
      await deleteDoc(doc(db, "promotions", id));
      await writePromotionAudit(
        "promotions.delete",
        id,
        { name: existing.name, slug: existing.slug, status: existing.status },
        null
      );
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || "Failed to delete promotion." };
    }
  };

  const uploadPromotionPoster = async (promoId: string, file: File): Promise<string> => {
    const compressed = await compressImageFile(file, {
      maxWidth: 1600,
      maxHeight: 1600,
      quality: 0.85,
    });
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const ref = storageRef(storage, `promotions/${promoId}/${Date.now()}-${safeName}`);
    await uploadBytes(ref, compressed.file);
    return await getDownloadURL(ref);
  };

  useEffect(() => {
    if (!currentUser) return;
    const inquiriesRef = collection(db, "corporateInquiries");
    const unsubscribe = onSnapshot(
      inquiriesRef,
      (snapshot) => {
        const inquiries: CorporateInquiry[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          inquiries.push({
            id: docSnap.id,
            companyName: data.companyName || "",
            contactPerson: data.contactPerson || "",
            email: data.email || "",
            phone: data.phone || "",
            numRooms: data.numRooms || 0,
            // C-03 (E2E audit 2026-07-17): normalize legacy string
            // records and nulls to structured { from, to } shape.
            preferredDates: !data.preferredDates
              ? { from: "", to: "" }
              : typeof data.preferredDates === "string"
                ? (() => {
                    const parts = data.preferredDates.split(" to ");
                    return { from: parts[0] || data.preferredDates, to: parts[1] || "" };
                  })()
                : data.preferredDates,
            specialRequirements: data.specialRequirements || "",
            status: data.status || "new",
            handler: data.handler || "",
            notes: data.notes || [],
            accessCodeId: data.accessCodeId || "",
            createdAt: data.createdAt ? (typeof data.createdAt.toDate === "function" ? data.createdAt.toDate().toISOString() : String(data.createdAt)) : "",
          });
        });

        inquiries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setCorporateInquiries(inquiries);
      },
      (error) => {
        console.error("Error listening to corporateInquiries collection:", error);
      }
    );

    return unsubscribe;
  }, [currentUser]);

  const updateInquiryStatus = async (inquiryId: string, status: CorporateInquiry["status"]) => {
    try {
      await updateDoc(doc(db, "corporateInquiries", inquiryId), {
        status,
        updatedAt: serverTimestamp()
      });
    } catch (error) {
      console.error("Error updating inquiry status:", error);
    }
  };

  const addInquiryNote = async (inquiryId: string, text: string) => {
    try {
      const inquiryRef = doc(db, "corporateInquiries", inquiryId);
      const staffLabel = staff.find((member) => member.uid === currentUser?.uid)?.fullName
        || currentUser?.email?.split("@")[0]
        || "Staff";
      const newNote = { text, by: staffLabel, at: new Date().toISOString() };
      await updateDoc(inquiryRef, {
        notes: arrayUnion(newNote),
        updatedAt: serverTimestamp()
      });
    } catch (error) {
      console.error("Error adding inquiry note:", error);
    }
  };

  // Per W2.14 / decision #102 / audit S4.2: convert a corporate
  // inquiry into a real bookings document via the server-side
  // /api/corporate/convert-inquiry route. The handler is
  // staff-only, transactionally creates the booking with
  // linkedInquiryId + isCorporate (server-derived) + source:
  // "corporate", flips the inquiry status to "converted", and
  // appends a back-link note. We pre-allocate the bookingId
  // here so the booking is at a known doc id.
  const convertInquiryToBooking = async (input: {
    inquiryId: string;
    roomId: string;
    checkIn: string;
    checkOut: string;
    guests: number;
    paymentMethod: string;
    ratePerNightOverride?: number | null;
  }): Promise<{ success: boolean; error?: string; bookingId?: string; bookingRef?: string; totalPrice?: number }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const bookingId = doc(collection(db, "bookings")).id;
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the body no longer carries `hasBreakfast`. Corporate
      // groups negotiate catering separately; the conversion
      // creates a breakfast-free booking by default.
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/corporate/convert-inquiry`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          inquiryId: input.inquiryId,
          bookingId,
          roomId: input.roomId,
          checkIn: input.checkIn,
          checkOut: input.checkOut,
          guests: input.guests,
          paymentMethod: input.paymentMethod,
          ratePerNightOverride: input.ratePerNightOverride ?? null
        })
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        return { success: false, error: data?.error || "Failed to convert inquiry into a booking." };
      }
      return {
        success: true,
        bookingId: data.data?.bookingId || bookingId,
        bookingRef: data.data?.bookingRef,
        totalPrice: data.data?.totalPrice
      };
    } catch (err: any) {
      console.error("Convert inquiry failed:", err);
      return { success: false, error: err?.message || "Failed to convert inquiry into a booking." };
    }
  };

  // Members Data State
  // Per W1.12 / decision #85: real `onSnapshot` listener on the `members`
  // collection. Replaces the hardcoded `useState<Member[]>([fake entry])`
  // mock that hid all real members from the admin UI. Cleanup on unmount.
  //
  // Per MRB-15-09 / decision #219 (2026-08-19): the listener was
  // missing the `auth.currentUser?.getIdToken(true)` force-refresh
  // wrapper that the reservations listener (line 1832) and the
  // post-NOTIF-01 notifications listener adopted. Without the
  // refresh, a fresh sign-in / long-idle session / first load
  // after a role mint attached the listener with a stale SDK
  // token and the `isStaff()` rule on `/members/{userId}`
  // (`firestore.rules:229`) returned `Missing or insufficient
  // permissions`. The error was logged at the `.catch` site but
  // never surfaced to the UI — `members` stayed `[]`, the page
  // rendered the empty-state card ("No members match the current
  // search.") which the operator reported as "blank white screen"
  // (bugs #20 + #21). The fix mirrors the reservations pattern
  // exactly: await the refresh before attaching the snapshot,
  // guard the unmount-mid-refresh race with `cancelled`, and
  // keep the unsubscribe arrow in the cleanup branch.
  const [members, setMembers] = useState<Member[]>([]);
  useEffect(() => {
    if (!currentUser) return;
    const membersRef = collection(db, "members");
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void auth.currentUser?.getIdToken(false)
      .then(() => {
        if (cancelled) return;
        unsubscribe = onSnapshot(
          membersRef,
          (snapshot) => {
            const membersData: Member[] = [];
            snapshot.forEach((doc) => {
              const data = doc.data();
              membersData.push({
                id: doc.id,
                memberNumber: data.memberNumber || "",
                fullName: data.fullName || "",
                email: data.email || "",
                phone: data.phone || "",
                photoUrl: data.photoUrl || "",
                authProvider: data.authProvider || "email",
                isMember: data.isMember !== false,
                // Per decision #226 (2026-08-20): the server's
                // `/api/members/register` handler writes `memberSince:
                // new Date()` (`guest-app/server/handlers/members.ts:243,258,285`),
                // and the Admin SDK auto-converts `Date` to a Firestore
                // `Timestamp` on store. The TS contract says `Member.memberSince:
                // string` but the runtime shape is `{seconds, nanoseconds,
                // toDate()}` — the pre-#226 raw pass-through leaked the
                // Timestamp onto React state and React error #31 fired when
                // `MembersPage.tsx:225,326` rendered `{row.memberSince}` /
                // `{selectedMember.memberSince}` as a JSX child ("object
                // with keys {seconds, nanoseconds}"). Convert via the
                // `toDate()` guard (mirrors `MembersPage.tsx:58-60` for the
                // drawer's `pointsHistory` and `IntercomPage.tsx:495` for
                // `intercomMessages.timestamp`); fall back to the raw value
                // for legacy docs that already have `memberSince` as a
                // string.
                // Per decision #226 (2026-08-20): the server's
                // `/api/members/register` handler writes `memberSince:
                // new Date()` (`guest-app/server/handlers/members.ts:243,258,285`),
                // and the Admin SDK auto-converts `Date` to a Firestore
                // `Timestamp` on store. The TS contract says `Member.memberSince:
                // string` but the runtime shape is `{seconds, nanoseconds,
                // toDate()}` — the pre-#226 raw pass-through leaked the
                // Timestamp onto React state and React error #31 fired when
                // `MembersPage.tsx:225,326` rendered `{row.memberSince}` /
                // `{selectedMember.memberSince}` as a JSX child ("object
                // with keys {seconds, nanoseconds}"). Convert via the
                // `toDate()` guard (mirrors `MembersPage.tsx:58-60` for the
                // drawer's `pointsHistory` and `IntercomPage.tsx:495` for
                // `intercomMessages.timestamp`); fall back to the raw value
                // for legacy docs that already have `memberSince` as a
                // string.
                memberSince: data.memberSince?.toDate
                  ? data.memberSince.toDate().toISOString()
                  : (data.memberSince || ""),
                rewardsPoints: data.rewardsPoints || 0,
                tier: data.tier || "standard",
                isActive: data.isActive !== false,
                pointsHistory: data.pointsHistory || []
              });
            });
            // Sort by member number for stable display
            membersData.sort((a, b) => a.memberNumber.localeCompare(b.memberNumber));
            setMembers(membersData);
          },
          (error) => {
            console.error("Error listening to members collection:", error);
          }
        );
      })
      .catch((refreshErr) => {
        console.error("Failed to force-refresh ID token for members listener:", refreshErr);
      });
    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [currentUser]);

  const updateMemberPoints = async (
    memberId: string,
    amount: number,
    type: PointsLog["type"],
    reason: string
  ): Promise<{ success: boolean; error?: string }> => {
    if (!currentUser) {
      return { success: false, error: "Sign in before adjusting member points." };
    }
    if (!Number.isFinite(amount) || amount === 0) {
      return { success: false, error: "Enter a non-zero points adjustment." };
    }
    if (!reason.trim()) {
      return { success: false, error: "A reason is required for points adjustments." };
    }
    // Per Spark Rewards audit 2026-07-18 MED-1: manual points
    // adjustment now lives server-side (Admin SDK). The server
    // `runTransaction` couples the `rewardsPoints` write with a
    // `pointsHistory` entry in a single commit, and the Firestore
    // rule drops `rewardsPoints` from the staff update allowlist
    // so the only way to mutate a member's balance is through the
    // /api/members/* endpoint set. The `type` parameter is kept
    // on the client for backward-compat with the existing UI but
    // the server hardcodes `type: "manual"` (no client can inject
    // an "earn" / "redeem" row through this path).
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/members/manual-adjust`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ memberId, amount, reason })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        return { success: false, error: data?.error || "Failed to adjust member points." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error adjusting member points:", err);
      return { success: false, error: err?.message || "Failed to adjust member points." };
    }
  };

  const toggleMemberActive = async (memberId: string, isActive: boolean): Promise<{ success: boolean; error?: string }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/members/set-active`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ uid: memberId, isActive })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to update member account status." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error updating member account status:", err);
      return { success: false, error: err?.message || "Failed to update member account status." };
    }
  };

  // Per Spark Rewards audit 2026-07-18 MED-3 (decision #135):
  // front-desk manual link of an existing booking to a member when
  // the member's account email differs from the email on an earlier
  // anonymous booking. Admin-only on the server (the rate limit +
  // role gate are server-enforced; this client just forwards the
  // ID token). Returns `alreadyLinked: true` when the booking is
  // already linked to this member (idempotent re-link) so the UI
  // can show a softer "already linked" message instead of a
  // success toast that looks like a new action.
  const linkBookingToMember = async (
    memberUid: string,
    bookingId: string,
    reason: string
  ): Promise<{ success: boolean; error?: string; alreadyLinked?: boolean; bookingRef?: string }> => {
    if (!currentUser) {
      return { success: false, error: "Sign in before linking a booking to a member." };
    }
    if (!memberUid?.trim() || !bookingId?.trim()) {
      return { success: false, error: "Both a member and a booking are required." };
    }
    if (!reason.trim()) {
      return { success: false, error: "A reason is required for booking links." };
    }
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/members/link-booking`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ memberUid, bookingId, reason })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        return { success: false, error: data?.error || "Failed to link booking to member." };
      }
      return {
        success: true,
        alreadyLinked: Boolean(data?.data?.alreadyLinked),
        bookingRef: data?.data?.bookingRef
      };
    } catch (err: any) {
      console.error("Error linking booking to member:", err);
      return { success: false, error: err?.message || "Failed to link booking to member." };
    }
  };

  // Intercom log (inbox) state — live from Firestore, keyed by room number
  const [intercoms, setIntercoms] = useState<Record<string, IntercomMessage[]>>({});
  const [intercomThreads, setIntercomThreads] = useState<Record<string, IntercomThread>>({});

  // Audio Notifications State
  const [soundsEnabled, setSoundsEnabledState] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("staybase_admin_sounds_enabled") !== "false";
    }
    return true;
  });
  const soundsEnabledRef = useRef(soundsEnabled);
  useEffect(() => {
    soundsEnabledRef.current = soundsEnabled;
  }, [soundsEnabled]);

  const setSoundsEnabled = useCallback((enabled: boolean) => {
    setSoundsEnabledState(enabled);
    if (typeof window !== "undefined") {
      localStorage.setItem("staybase_admin_sounds_enabled", String(enabled));
    }
  }, []);

  const isLoadedRef = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      isLoadedRef.current = true;
    }, 3000);
    return () => clearTimeout(timer);
  }, []);

  const audioContextRef = useRef<AudioContext | null>(null);
  // Chrome rejects `new AudioContext()` outside a user-gesture handler:
  //   "The AudioContext was not allowed to start. It must be resumed
  //    (or created) after a user gesture on the page."
  // The Firestore `onSnapshot` callbacks for bookings + intercoms call
  // `playSynthNotification` on first load hydration *and* on every
  // network-driven update, which runs outside any gesture. If we let
  // that path construct the AudioContext, Chrome logs the autoplay
  // warning to the console (and the context stays suspended —
  // `oscillator.start()` is silent). Gate the constructor on this
  // boolean, which only the gesture handler (below) flips.
  const audioGestureUnlockedRef = useRef(false);

  useEffect(() => {
    const unlockAudio = () => {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      if (audioContextRef.current.state === "suspended") {
        void audioContextRef.current.resume();
      }
      audioGestureUnlockedRef.current = true;
    };
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    window.addEventListener("keydown", unlockAudio, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
  }, []);

  const playSynthNotification = useCallback((type: "booking" | "payment" | "message" | "arrival" | "departure" | "early-checkin-request") => {
    if (!soundsEnabledRef.current) return;
    // Bail before touching the AudioContext. The gesture handler above is
    // the only place that constructs it — if the staff signed in via deep
    // link (no prior click on the admin chrome), the first few snapshot
    // notifications will be silent, which is correct: Chrome requires the
    // user to interact with the page before audio plays.
    if (!audioGestureUnlockedRef.current) return;
    const ctx = audioContextRef.current;
    if (!ctx) return;
    try {

      const now = ctx.currentTime;

      if (type === "message") {
        const notes = [1567.98, 2093.00, 1567.98, 2093.00];
        notes.forEach((freq, index) => {
          const start = now + index * 0.14;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.09, start);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.12);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(start);
          osc.stop(start + 0.12);
        });
      } else if (type === "booking") {
        const notes = [261.63, 329.63, 392.00, 523.25];
        notes.forEach((freq, index) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(freq, now + index * 0.12);
          gain.gain.setValueAtTime(0.1, now + index * 0.12);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.12 + 0.3);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + index * 0.12);
          osc.stop(now + index * 0.12 + 0.3);
        });
      } else if (type === "payment") {
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.type = "sine";
        osc1.frequency.setValueAtTime(659.25, now);
        gain1.gain.setValueAtTime(0.1, now);
        gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
        osc1.connect(gain1);
        gain1.connect(ctx.destination);
        osc1.start(now);
        osc1.stop(now + 0.25);

        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.type = "sine";
        osc2.frequency.setValueAtTime(440.00, now + 0.15);
        gain2.gain.setValueAtTime(0.1, now + 0.15);
        gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.15 + 0.35);
        osc2.connect(gain2);
        gain2.connect(ctx.destination);
        osc2.start(now + 0.15);
        osc2.stop(now + 0.15 + 0.35);
      } else if (type === "arrival") {
        const notes = [698.46, 880.00];
        notes.forEach((freq, index) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + index * 0.1);
          gain.gain.setValueAtTime(0.08, now + index * 0.1);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.1 + 0.25);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + index * 0.1);
          osc.stop(now + index * 0.1 + 0.25);
        });
      } else if (type === "departure") {
        const notes = [880.00, 698.46];
        notes.forEach((freq, index) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + index * 0.1);
          gain.gain.setValueAtTime(0.08, now + index * 0.1);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.1 + 0.25);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + index * 0.1);
          osc.stop(now + index * 0.1 + 0.25);
        });
        // Per EC-01 (2026-08-21): the Spark Rewards
        // early-check-in waveform. Two soft ascending
        // sine tones with a short pause — reads as
        // "time-sensitive, awaiting your call" and is
        // distinct from `arrival` (no pause, higher
        // pitch pair) and `booking` (triangle wave,
        // longer arpeggio). Triangle base distinguishes
        // it from the message chime too.
      } else if (type === "early-checkin-request") {
        const notes = [523.25, 698.46];
        notes.forEach((freq, index) => {
          const start = now + index * 0.18;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.09, start);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(start);
          osc.stop(start + 0.22);
        });
      }
    } catch (e) {
      console.warn("Failed to play synth notification audio:", e);
    }
  }, []);

  const unreadIntercomCount = useMemo(() => {
    return Object.values(intercoms).reduce((count, messages) => {
      const guestUnread = messages.filter((m) => m.sender === "guest" && !m.isRead);
      return count + guestUnread.length;
    }, 0);
  }, [intercoms]);

  const formatIntercomTimestamp = (value: any) => {
    if (!value) return "";
    const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString(config.locale, { hour: "2-digit", minute: "2-digit" });
  };

  useEffect(() => {
    if (!currentUser) {
      setIntercomThreads({});
      return;
    }
    const unsubscribe = onSnapshot(
      collection(db, "intercoms"),
      (snapshot) => {
        const threads: Record<string, IntercomThread> = {};
        snapshot.docs.forEach((docSnap) => {
          const data = docSnap.data();
          const roomNumber = data.roomNumber || docSnap.id;
          threads[roomNumber] = {
            roomId: data.roomId || docSnap.id,
            roomNumber,
            guestName: data.guestName || "",
            resolved: !!data.resolved,
            updatedAt: formatIntercomTimestamp(data.updatedAt),
            currentStayId: data.currentStayId || undefined,
            currentStayToken: data.currentStayToken || undefined
          };
        });
        setIntercomThreads(threads);
      },
      (error) => {
        console.error("Error listening to intercom thread metadata:", error);
      }
    );

    return unsubscribe;
  }, [currentUser]);

  useEffect(() => {
    if (!currentUser) {
      setIntercoms({});
      return;
    }
    // Per PR-AUDIT-B3 (2026-10-20): a guest's chat thread now lives
    // under `intercomSessions/{sessionToken}/messages` (the path
    // carries the capability token the server issued at verification),
    // while the desk's existing history lives under the legacy
    // `intercoms/{roomNumber}/messages`. A single COLLECTION-GROUP
    // query spans both, so the desk sees the whole thread regardless
    // of which path a given message was written to.
    //
    // No `orderBy` is applied on purpose: an ordered collection-group
    // query needs a dedicated collection-group index, and the desk
    // sorts a 14-room hotel's threads in memory without noticing.
    // (The guest's own query is a single-collection query, which the
    // automatic single-field index covers.)
    const messagesQuery = query(collectionGroup(db, "messages"));

    const unsubscribe = onSnapshot(
      messagesQuery,
      (snapshot) => {
        // Group by room. Session-scoped documents carry `roomNumber`;
        // legacy documents do not, so fall back to the path
        // (`intercoms/{roomNumber}/messages/{messageId}`).
        const grouped: Record<string, { raw: number; message: IntercomMessage }[]> = {};
        snapshot.docs.forEach((docSnap) => {
          const data = docSnap.data();
          // Session-scoped documents carry `roomNumber`; legacy
          // documents do not, so fall back to the path
          // (`intercoms/{roomNumber}/messages/{messageId}`).
          const legacyRoomId = docSnap.ref.parent?.parent?.id || "";
          const roomNumber = String(data.roomNumber || legacyRoomId || "");
          // Per PR-AUDIT-B3 (2026-10-20): a session-scoped message lives
          // at `intercomSessions/{sessionToken}/messages/{id}`; the
          // collection name is two levels up from the document. The desk
          // needs the token to mark the message read in the same
          // collection the guest is reading.
          const isSessionScoped = docSnap.ref.parent?.parent?.parent?.id === "intercomSessions";
          const sessionToken = isSessionScoped ? docSnap.ref.parent?.parent?.id || undefined : undefined;
          if (!roomNumber) return;
          const rawTimestamp = data.timestamp?.toMillis
            ? data.timestamp.toMillis()
            : (data.timestamp?.seconds ? data.timestamp.seconds * 1000 : 0);
          const message: IntercomMessage = {
              id: docSnap.id,
              text: data.text || "",
              sender: data.sender || "guest",
              guestName: data.guestName || "",
              timestamp: formatIntercomTimestamp(data.timestamp),
              isRead: !!data.isRead,
              isQuickRequest: !!data.isQuickRequest,
              isStoreOrder: !!data.isStoreOrder,
              orderRef: data.orderRef || undefined,
              isEarlyCheckInRequest: !!data.isEarlyCheckInRequest,
              currentStayId: data.currentStayId || undefined,
              // Per FOL-02 (2026-08-07, per `GOTCHAS.md` line 30) and
              // decision #214 (2026-08-19): the snapshot mapper must
              // preserve every field the `IntercomMessage` contract
              // guarantees. The pre-#214 surface silently dropped
              // `messageType`, `callStartedAt`, and `callDuration` —
              // the chat panel couldn't render the centered "Call
              // answered" footer row without `messageType`. The #214
              // fix closed the drops alongside adding the new
              // `callAnsweredByName` field; the per-field test pins
              // (one per field) live in
              // `admin-app/src/__tests__/call-staff-claim-transaction.test.ts`
              // so a future refactor that drops any of the four
              // breaks the test instead of silently regressing
              // (FOL-02 contract enforcement pattern).
              messageType: data.messageType || undefined,
              callStartedAt: data.callStartedAt?.toMillis
                ? new Date(data.callStartedAt.toMillis()).toISOString()
                : undefined,
              callDuration: typeof data.callDuration === "number" ? data.callDuration : undefined,
            callAnsweredByName: typeof data.callAnsweredByName === "string"
              ? data.callAnsweredByName
              : null,
            // Per PR-AUDIT-B3 (2026-10-20): carry the session token so
            // `markChatAsRead` can update the SAME collection the guest
            // is reading from.
            sessionToken
          };
          (grouped[roomNumber] ||= []).push({ raw: rawTimestamp, message });
        });

        const byRoom: Record<string, IntercomMessage[]> = {};
        Object.entries(grouped).forEach(([roomNumber, entries]) => {
          byRoom[roomNumber] = entries
            .sort((a, b) => a.raw - b.raw)
            .map((entry) => entry.message);
        });

        setIntercoms((prev) => {
          if (isLoadedRef.current) {
            const hasNewGuestMsg = Object.entries(byRoom).some(([roomNumber, messages]) => {
              const prevIds = new Set((prev[roomNumber] || []).map((m) => m.id));
              return messages.some(
                (m) => m.sender === "guest" && !m.isRead && !prevIds.has(m.id)
              );
            });
            if (hasNewGuestMsg) {
              playSynthNotification("message");
            }
          }

          const next = { ...prev };
          Object.keys(next).forEach((roomNumber) => {
            if (!byRoom[roomNumber]) delete next[roomNumber];
          });
          Object.entries(byRoom).forEach(([roomNumber, messages]) => {
            next[roomNumber] = messages;
          });
          return next;
        });
      },
      (error) => {
        console.error("Error listening to intercom messages:", error);
      }
    );

    return unsubscribe;
  }, [currentUser]);

  const sendIntercomMessage = async (roomId: string, text: string, sender: "guest" | "front-desk" = "front-desk") => {
    try {
      await setDoc(doc(db, "intercoms", roomId), {
        roomId,
        roomNumber: roomId,
        currentStayId: intercomThreads[roomId]?.currentStayId || null,
        resolved: false,
        updatedAt: serverTimestamp()
      }, { merge: true });

      // Per PR-AUDIT-B3 (2026-10-20): the reply must land in the
      // SESSION-scoped collection so the guest — who now reads only
      // `intercomSessions/{sessionToken}/messages` — actually sees it.
      // When no token exists (the guest has not verified since the
      // capability rollout) the reply falls back to the legacy path:
      // the desk keeps the history, and the guest cannot read it.
      const sessionToken = intercomThreads[roomId]?.currentStayToken;
      const messagesCollection = sessionToken
        ? collection(db, "intercomSessions", sessionToken, "messages")
        : collection(db, "intercoms", roomId, "messages");

      await addDoc(messagesCollection, {
        text,
        sender,
        guestName: sender === "guest" ? "Guest" : "Front Desk",
        timestamp: serverTimestamp(),
        isRead: sender === "front-desk",
        isQuickRequest: false,
        isStoreOrder: false,
        isEarlyCheckInRequest: false,
        currentStayId: intercomThreads[roomId]?.currentStayId || null,
        roomNumber: roomId
      });
    } catch (error) {
      console.error("Error sending intercom message:", error);
    }
  };

  // Per `feat/call-history-messages`. Records a single
  // system-message doc in `intercoms/{roomNumber}/messages` for
  // every call lifecycle event. The doc carries the structured
  // `messageType: "call-answered" | "call-missed" | "call-declined"`
  // discriminator plus a human-readable `text` body so legacy
  // clients (or readers that don't yet know about messageType)
  // still see a sensible line in the chat thread.
  //
  // Inputs are computed by `cleanupAdminCall` and read directly
  // from the three telemetry refs the call lifecycle writes into.
  // We deliberately do NOT take duration from the persisted
  // `calls/{roomId}.startedAt` / `endedAt` Firestore timestamps
  // because:
  //   1. Reading them back would race the cleanup, and
  //   2. The duration is a client-relative measurement that the
  //      server timestamp deltas would over-engineer.
  // millisAtStart is recorded on acceptCall; millisAtEnd on
  // cleanup. For a missed call, millisAtStart is the moment the
  // call transitioned to ringing in the snapshot listener —
  // `recordCallHistory` reads that from `incomingCall.startedAt`
  // if available (which the existing snapshot mapper already
  // produces).
  const recordCallHistory = async (
    roomId: string,
    outcome: "call-answered" | "call-missed" | "call-declined" | "call-failed",
    durationMs: number | null,
    wasLocallyAccepted: boolean = adminCallLocalAcceptRef.current
  ) => {
    try {
      // Format helpers local to the doc — kept inline so the
      // system message reads identically across the admin
      // web app without importing a shared formatter.
      const fmtClock = (ms: number) => {
        const d = new Date(ms);
        return d.toLocaleTimeString(config.locale, {
          hour: "numeric",
          minute: "2-digit"
        });
      };
      const fmtDuration = (ms: number) => {
        const totalSec = Math.max(0, Math.round(ms / 1000));
        const m = Math.floor(totalSec / 60);
        const s = totalSec % 60;
        if (m === 0) return `${s}s`;
        return `${m}m ${s.toString().padStart(2, "0")}s`;
      };

      const durationMsSafe =
        typeof durationMs === "number" && durationMs >= 0 ? durationMs : 0;
      const durationSec = Math.round(durationMsSafe / 1000);

      let text: string;
      // The "started at" wall-clock for the system message comes
      // from the appropriate signal:
      //   answered → millisAtEnd - durationMs (caller passes
      //               the actual start wall clock)
      //   missed/declined → currentClockAtRinging, captured by
      //               the snapshot mapper on incomingCall.startedAt
      //               and stored in adminCallRingingStartedAtRef
      //               (set in the snapshot effect below)
      const startedAtMs =
        outcome === "call-answered"
          ? Math.max(0, Date.now() - durationMsSafe)
          : adminCallRingingStartedAtRef.current ?? Date.now() - durationMsSafe;
      const clockStr = fmtClock(startedAtMs);

      if (outcome === "call-answered") {
        // Per decision #206 (2026-08-19): when this tab is the
        // claimer, prefix the system message with the staff's
        // display name so the chat thread audit-trail tells the
        // desk who answered. Falls through to the legacy
        // un-attributed text when the ref is false (older call
        // docs without an acceptedBy stamp, or staff not signed
        // in at hangup time).
        const staffName = wasLocallyAccepted
          ? (currentUser?.displayName || currentUser?.email || "Front Desk")
          : null;
        text = staffName
          ? `Call answered by ${staffName} at ${clockStr} · ${fmtDuration(durationMsSafe)}`
          : `Call answered at ${clockStr} · ${fmtDuration(durationMsSafe)}`;
      } else if (outcome === "call-missed") {
        text = `Missed call at ${clockStr} · rang ${fmtDuration(durationMsSafe)}`;
      } else if (outcome === "call-failed") {
        // Per decision #217 (2026-08-19): staff pressed Accept and
        // the claim transaction committed, but the post-claim
        // audio plumbing (getUserMedia / createAnswer / writeDoc)
        // failed. The call-failed system message surfaces this in
        // the chat thread so the audit trail says "the staff TRIED
        // to answer" instead of "the staff MISSED it". durationMs
        // is the wall-clock from ringing start to failure, which
        // is typically <500ms (mic permission denial is instant);
        // the duration is omitted from the text because the
        // failure happened during connect, not during a
        // sustained call. If durationMs is 0 or null, drop the
        // "after Ns" clause.
        text = durationMsSafe > 0
          ? `Call failed at ${clockStr} · after ${fmtDuration(durationMsSafe)}`
          : `Call failed at ${clockStr}`;
      } else {
        text = `Call declined at ${clockStr}`;
      }

      // Persist alongside the regular thread state so the room
      // surfaces the call banner / last-message preview correctly.
      await setDoc(doc(db, "intercoms", roomId), {
        roomId,
        roomNumber: roomId,
        currentStayId: intercomThreads[roomId]?.currentStayId ?? null,
        resolved: false,
        updatedAt: serverTimestamp()
      }, { merge: true });

      // Per PR-AUDIT-B3 (2026-10-20): same session-scoped target as
      // the desk's normal reply — the guest reads only the session
      // collection.
      const sessionToken = intercomThreads[roomId]?.currentStayToken;
      const messagesCollection = sessionToken
        ? collection(db, "intercomSessions", sessionToken, "messages")
        : collection(db, "intercoms", roomId, "messages");

      await addDoc(messagesCollection, {
        text,
        sender: "system",
        guestName: "Front Desk",
        timestamp: serverTimestamp(),
        isRead: true,
        isQuickRequest: false,
        isStoreOrder: false,
        isEarlyCheckInRequest: false,
        currentStayId: intercomThreads[roomId]?.currentStayId ?? null,
        roomNumber: roomId,
        messageType: outcome,
        callStartedAt: outcome === "call-answered"
          ? Timestamp.fromMillis(startedAtMs)
          : null,
        // The Firestore rules cap timestamp==request.time, but
        // they do NOT cap number-valued optional fields, so we can
        // send duration in seconds without a Timestamp shim.
        callDuration: durationSec,
        // Per decision #206 (2026-08-19): the staff display name
        // for `call-answered` messages, so future renderers can
        // surface "Answered by Maria" without parsing the free-
        // text `text` field. Mirrors the claim transaction's
        // `acceptedBy.name` — null when this tab did not claim
        // (older call docs) so the renderer can fall back to the
        // un-attributed text.
        callAnsweredByName: outcome === "call-answered" && wasLocallyAccepted
          ? (currentUser?.displayName || currentUser?.email || "Front Desk")
          : null
      });
    } catch (error) {
      // Best-effort — never let the audit-trail write break the
      // call cleanup flow. A failure here means the chat history
      // is missing one entry; the active-call banner / hang-up
      // already succeeded by the time recordCallHistory is
      // called.
      //
      // Defense-in-depth — FCH-01 (decision #263, 2026-10-16):
      // the toast is the staff-facing PRIMARY signal; the
      // console.warn is the SECONDARY diagnostic for the
      // operator's devtools. Pre-#263 the catch was silent from
      // the staff member's perspective — the exact shape that
      // hid #216's rule-rejection bug. Now any future write
      // failure (Firestore quota, network blip, a new rule
      // field mismatch, missing parent doc, etc.) surfaces in
      // the UI immediately so the staff can flag it instead of
      // finding a missing "Call answered by {Name}" entry after
      // the fact.
      notify.error(
        "Call history not recorded",
        `The call-history entry for room ${roomId} could not be saved. See the browser console for details.`
      );
      console.warn(`[call-history] failed to record ${outcome} for ${roomId}:`, error);
    }
  };

  const markChatAsRead = async (roomId: string) => {
    const unreadGuestMessages = (intercoms[roomId] || []).filter((message) => message.sender === "guest" && !message.isRead);
    if (unreadGuestMessages.length === 0) return;

    try {
      await Promise.all(
        unreadGuestMessages.map((message) =>
          // Per PR-AUDIT-B3 (2026-10-20): a session-scoped message lives
          // under `intercomSessions/{sessionToken}/messages/{id}`. Marking
          // the legacy copy read would leave the desk's unread badge
          // stuck, because the badge is computed from the collection-group
          // listener that reads the SESSION copy.
          updateDoc(
            message.sessionToken
              ? doc(db, "intercomSessions", message.sessionToken, "messages", message.id)
              : doc(db, "intercoms", roomId, "messages", message.id),
            { isRead: true }
          )
        )
      );
    } catch (error) {
      console.error("Error marking intercom messages as read:", error);
    }
  };

  const setIntercomResolved = async (roomId: string, resolved: boolean) => {
    if (!roomId) return;

    try {
      await setDoc(doc(db, "intercoms", roomId), {
        roomId,
        roomNumber: roomId,
        resolved,
        resolvedAt: resolved ? serverTimestamp() : null,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (error) {
      console.error("Error updating intercom resolved status:", error);
    }
  };

  // Call Signaling state — live from Firestore calls/{roomId}
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const ringtoneIntervalIdRef = useRef<any>(null);
  // Per `plan/features/INTERCOM-AUDIO-ROUTING.md`: the call ringtone
  // (the looping double trill before the staff answers) is rendered
  // once to a WAV Blob and played through a hidden `<audio>` element
  // so the staff's `ringtoneOutputDeviceId` (typically the built-in
  // speaker) is honoured via `setSinkId`. Pre-rendering once and
  // re-seeking on each interval is cheaper than rebuilding the
  // oscillator graph every 3 s and routes the same sound that the
  // previous Web Audio API tree produced.
  const ringtoneAudioUrlRef = useRef<string | null>(null);
  const ringtoneAudioElRef = useRef<HTMLAudioElement | null>(null);

  const stopCallRingtone = useCallback(() => {
    if (ringtoneIntervalIdRef.current) {
      clearInterval(ringtoneIntervalIdRef.current);
      ringtoneIntervalIdRef.current = null;
    }
    const audio = ringtoneAudioElRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
  }, []);

  const playCallRingtone = useCallback(async () => {
    if (!soundsEnabledRef.current) return;
    try {
      const url = await renderRingtoneWav();
      if (!url) return;
      let audio = ringtoneAudioElRef.current;
      if (!audio) {
        audio = new Audio(url);
        audio.preload = "auto";
        ringtoneAudioElRef.current = audio;
        // Pin to the staff's chosen ringtone output device. No-op when
        // routing is disabled or the runtime doesn't support setSinkId.
        void audioRoutingState.applyToElement(audio, "ringtone").catch(() => undefined);
      }
      try {
        audio.currentTime = 0;
        void audio.play().catch(() => undefined);
      } catch {
        // Some browsers throw when the source isn't fully buffered yet;
        // the next interval tick will retry with the same element.
      }
    } catch (e) {
      console.warn("Failed to play ringtone audio:", e);
    }
  }, [renderRingtoneWav, audioRoutingState]);

  // Re-route the call ringtone element when the routing preference
  // changes (e.g. operator picks a new ringtone device).
  useEffect(() => {
    const audio = ringtoneAudioElRef.current;
    if (!audio) return;
    void audioRoutingState.applyToElement(audio, "ringtone").catch(() => undefined);
  }, [audioRoutingState.routing, audioRoutingState]);

  useEffect(() => {
    const isRinging = incomingCall?.status === "ringing";
    if (isRinging && soundsEnabled) {
      if (!ringtoneIntervalIdRef.current) {
        void playCallRingtone();
        ringtoneIntervalIdRef.current = setInterval(() => {
          void playCallRingtone();
        }, 3000);
      }
    } else {
      stopCallRingtone();
    }

    return () => {
      stopCallRingtone();
    };
  }, [incomingCall?.status, soundsEnabled, playCallRingtone, stopCallRingtone]);

  const adminPeerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const adminMediaStreamRef = useRef<MediaStream | null>(null);
  const adminRemoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const adminIceUnsubscribeRef = useRef<(() => void) | null>(null);
  const adminProcessedIceIdsRef = useRef<Set<string>>(new Set());
  const adminPreviousCallRoomIdRef = useRef<string | null>(null);
  // Per PR-AUDIT-B4 (2026-10-20): the capability token of the call
  // session the desk is currently serving, so the "second call wins"
  // supersede write addresses the right session document.
  const adminPreviousCallSessionTokenRef = useRef<string | null>(null);
  const adminCallSessionTokenRef = useRef<string | null>(null);

  // Per-call-history-messages telemetry. Three refs the call
  // dispatch helper reads at cleanup time to determine the
  // outcome:
  //
  //   adminCallAnsweredRef      — true after acceptCall successfully
  //                                established the peer connection.
  //                                False for ringing → ended (missed)
  //                                and ringing → declined (declined).
  //   adminCallStartedAtRef     — wall-clock millis at which acceptCall
  //                                succeeded; used to compute the
  //                                call-duration seconds on hang-up.
  //                                Null when never answered.
  //   adminCallExplicitDeclineRef — true when declineCall was the
  //                                trigger for cleanup (staff pressed
  //                                Ignore). False when the snap-
  //                                shot listener's nextCall watcher
  //                                ended the call automatically
  //                                (second-call-wins supersede) or
  //                                when the call simply timed out.
  //   adminCallRingingStartedAtRef — wall-clock millis at which
  //                                the snapshot listener first saw
  //                                the new call as `status: "ringing"`.
  //                                Used to compute "the call rang
  //                                for N seconds" on the missed /
  //                                declined system message.
  //
  // These refs are the only state needed to write the correct
  // `messageType` system doc — no extra context, no global store.
  // Reset by `cleanupAdminCall` (every disconnect path) so the
  // next call starts with a clean slate.
  const adminCallAnsweredRef = useRef<boolean>(false);
  const adminCallStartedAtRef = useRef<number | null>(null);
  const adminCallExplicitDeclineRef = useRef<boolean>(false);
  const adminCallRingingStartedAtRef = useRef<number | null>(null);
  // Room number the call-history message should be attached to
  // — the snapshot listener sets this on every fresh ringing
  // call; acceptCall / declineCall override it before calling
  // cleanup so the dispatcher always knows which thread to
  // write to, even after `incomingCall` has been cleared.
  const adminCallRoomIdRef = useRef<string | null>(null);

  // Per decision #206 (2026-08-19): tracks whether THIS tab is the
  // staff member that won the `runTransaction` claim for the current
  // call. Set to `true` the instant the claim transaction commits —
  // BEFORE getUserMedia — so the inbox banner can keep rendering the
  // "Connected · {duration}" UI even if the local mic permission fails
  // and the catch path forces the call to "ended". Reset to `false`
  // on every cleanup (next call starts clean) and on every snapshot
  // tick that lands on a different roomId. The IntercomInboxPage
  // banner reads this through `incomingCall` state shape to decide
  // which surface to render: "Connected" (we claimed) vs
  // "Already answered by {Name}" (someone else did).
  const adminCallLocalAcceptRef = useRef<boolean>(false);
  const adminCallAttemptIdRef = useRef<number>(0);

  // Per decision #217 (2026-08-19): gates the cleanupAdminCall IIFE
  // dispatch so it fires EXACTLY ONCE per call lifecycle, not twice.
  // Without this gate, React 18 StrictMode double-invokes effect
  // cleanups in dev (and any future double-call to cleanupAdminCall
  // from non-terminal paths would double-dispatch). Set to true the
  // moment the IIFE calls recordCallHistory; reset to false at the
  // tail of cleanupAdminCall so the NEXT call lifecycle starts fresh.
  const adminCallHistoryDispatchedRef = useRef<boolean>(false);

  // Per-call microphone mute flag. `false` = mic hot, `true` =
  // track.enabled = false on the local outbound audio. Auto-resets
  // to false on every new call (acceptCall, status → active) and on
  // every cleanup (declineCall / disconnect / tab close). Lives in
  // AdminContext state (not a ref) so the IntercomInboxPage banner
  // can read isMicMuted through useAdmin() and re-render the button
  // label/icon reactively.
  const [isMicMuted, setIsMicMuted] = useState<boolean>(false);

  const toggleMicMute = useCallback(() => {
    // Flip the local track's `enabled` property on every audio track
    // in the stream. The active call's MediaStream lives in
    // adminMediaStreamRef (set in `acceptCall` from getUserMedia)
    // and may contain more than one track in the future (e.g.
    // echo-cancelling mic + speaker). Setting `enabled = false` on
    // the outbound track is what makes the remote end hear silence
    // — the local mic is still physically hot, just the network
    // packets stop carrying audio. This matches the behaviour of
    // every conferencing UI: the indicator in the room UI is the
    // local handle, not a server-side muting of the other party.
    const stream = adminMediaStreamRef.current;
    if (!stream) {
      // No active call — fall through to the state flip anyway so
      // the UI stays in sync if the call ends mid-click. The next
      // call will ignore the stale state via the lifecycle reset.
      setIsMicMuted((prev) => !prev);
      return;
    }
    const tracks = stream.getAudioTracks();
    // Per decision #219 (2026-08-19): the next-enabled value is
    // derived from the CURRENT TRACK STATE (`track.enabled`),
    // not from the React `isMicMuted` state. Pre-#219 the code
    // read `!isMicMuted` which could drift from `track.enabled`
    // if the track was replaced mid-call (WebRTC renegotiation
    // can swap the outbound track — the new track arrives with
    // `enabled = true` by default but the operator's previous
    // Mute click left the OLD track at `enabled = false`; the
    // new track's `enabled = true` made the audio audible but
    // `isMicMuted` still read `true` from the prior render, so
    // the next Mute click would set the new track to `false`
    // (silencing it again) and the displayed state would lag
    // reality by one click). Reading from `track.enabled` makes
    // the displayed state and the actual track state converge
    // to the same source of truth.
    const currentTrackEnabled =
      tracks.length > 0 ? tracks[0].enabled : true;
    const nextEnabled = !currentTrackEnabled;
    tracks.forEach((track) => {
      track.enabled = nextEnabled;
    });
    setIsMicMuted(!nextEnabled);
  }, []);

  // Per decision #219 (2026-08-19): the UI label MUST be driven
  // by the actual `track.enabled` state, NOT by the React
  // `isMicMuted` state. Operator-reported 2026-08-19 (post-#218):
  // the pill said "MIC OPEN" but the audio was muted. Root cause:
  // something OTHER than `toggleMicMute` set `track.enabled =
  // false` (WebRTC track renegotiation, browser tab mute, the
  // OS audio subsystem, or a stale closure in an early render)
  // and `isMicMuted` didn't follow. The displayed state and
  // the actual audio desynced, so the operator saw "Mic open"
  // but the guest heard silence. The fix: every render of the
  // banner reads the live `track.enabled` value, so the pill
  // and the button can never disagree with the audio. `useState`
  // is no longer the source of truth for the displayed state —
  // it's only a hint to `toggleMicMute` about the user's last
  // intent (so double-clicks don't oscillate). The track is
  // the truth.
  const getActualMicMuted = useCallback((): boolean => {
    const stream = adminMediaStreamRef.current;
    if (!stream) return false;
    const tracks = stream.getAudioTracks();
    if (tracks.length === 0) return false;
    // The convention: muted = track.enabled === false. Read the
    // FIRST audio track's state — getUserMedia requests a single
    // audio track today, so tracks[0] is the only outbound track
    // in practice. Multi-track callers would need a per-track UI
    // surface (out of scope for this fix).
    return !tracks[0].enabled;
  }, []);

  const cleanupAdminCall = () => {
    // Per-call-history-messages: dispatch the system message
    // BEFORE we tear down refs / release the peer connection, so
    // `recordCallHistory` can read the four outcome refs.
    //
    // Outcome resolution:
    //   adminCallAnsweredRef === true
    //     → "call-answered"; duration = Date.now() - adminCallStartedAtRef
    //   adminCallAnsweredRef === false AND adminCallExplicitDeclineRef === true
    //     → "call-declined"; no duration recorded (decline is instantaneous)
    //   adminCallAnsweredRef === false AND adminCallExplicitDeclineRef === false
    //     → "call-missed"; duration = Date.now() - adminCallRingingStartedAtRef
    //
    // We also gate on adminCallRoomIdRef being set — without a
    // room we have no thread to attach the message to. That can
    // happen if the snapshot effect clears the room before any
    // ringing happened (e.g. race on logout). Skip silently.
    //
    // Per decision #217 (2026-08-19): gate the IIFE dispatch with
    // adminCallHistoryDispatchedRef so it fires EXACTLY ONCE per
    // call lifecycle. Without this gate, React 18 StrictMode
    // double-invokes effect cleanups in dev (and any future
    // double-call to cleanupAdminCall from non-terminal paths
    // would double-dispatch a "call-missed" / "call-answered" /
    // "call-declined" message into the chat thread). The flag
    // is reset at the tail of cleanupAdminCall so the NEXT call
    // lifecycle starts fresh.
    const snapshotRoomId = adminCallRoomIdRef.current;
    const snapshotAnswered = adminCallAnsweredRef.current === true;
    const snapshotExplicitDecline = adminCallExplicitDeclineRef.current === true;
    const snapshotLocalAccept = adminCallLocalAcceptRef.current === true;
    const snapshotStartedAt = adminCallStartedAtRef.current;
    const snapshotRingingStartedAt = adminCallRingingStartedAtRef.current;
    const snapshotAlreadyDispatched = adminCallHistoryDispatchedRef.current;
    if (!snapshotAlreadyDispatched && snapshotRoomId) {
      adminCallHistoryDispatchedRef.current = true;
      (async () => {
        let outcome: "call-answered" | "call-missed" | "call-declined" | "call-failed" | null = null;
        let durationMs: number | null = null;
        if (snapshotAnswered) {
          outcome = "call-answered";
          durationMs = snapshotStartedAt === null ? 0 : Math.max(0, Date.now() - snapshotStartedAt);
        } else if (snapshotExplicitDecline) {
          outcome = "call-declined";
          durationMs = null;
        } else if (snapshotLocalAccept) {
          outcome = "call-failed";
          durationMs = snapshotRingingStartedAt === null ? 0 : Math.max(0, Date.now() - snapshotRingingStartedAt);
        } else {
          outcome = "call-missed";
          durationMs = snapshotRingingStartedAt === null ? 0 : Math.max(0, Date.now() - snapshotRingingStartedAt);
        }
        if (!outcome) return;
        await recordCallHistory(snapshotRoomId, outcome, durationMs, snapshotLocalAccept);
      })().catch((err) => {
        console.warn("[call-history] dispatch hook threw:", err);
      });
    }

    adminCallAttemptIdRef.current += 1;

    adminIceUnsubscribeRef.current?.();
    adminIceUnsubscribeRef.current = null;
    adminProcessedIceIdsRef.current.clear();
    adminPeerConnectionRef.current?.close();
    adminPeerConnectionRef.current = null;
    adminMediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    adminMediaStreamRef.current = null;
    if (adminRemoteAudioRef.current) {
      adminRemoteAudioRef.current.pause();
      adminRemoteAudioRef.current.srcObject = null;
      adminRemoteAudioRef.current = null;
    }
    // Reset the per-call mute flag. Every disconnect path (operator
    // pressed Disconnect, the guest hung up, a second call superseded
    // this one, the tab is closing) goes through cleanupAdminCall, so
    // a single line here ensures the next call always starts unmuted.
    // Mirrors the "Mute resets on every new call" UX of phone /
    // conferencing apps — see isMicMuted docs above for rationale.
    setIsMicMuted(false);
    // Per-call-history-messages: clear the four outcome refs at the
    // END so the next call starts with a clean slate. Note that
    // setIsMicMuted is in the same "reset" category but uses
    // useState because the UI subscribes to it; the call-history
    // refs aren't observed by React (the dispatcher reads them
    // once at hangup) so plain refs work and stay cheap.
    adminCallAnsweredRef.current = false;
    adminCallStartedAtRef.current = null;
    adminCallExplicitDeclineRef.current = false;
    adminCallRingingStartedAtRef.current = null;
    adminCallRoomIdRef.current = null;
    // Per decision #206 (2026-08-19): the "this tab is the claimer"
    // flag is reset on every cleanup. If a future call arrives and
    // a different staff claims it, this tab's ref stays false so
    // the inbox banner correctly shows "Already answered by {Name}"
    // instead of the "Connected" surface. The new claim (if any)
    // sets the ref back to true at the moment its runTransaction
    // commits.
    adminCallLocalAcceptRef.current = false;
    // Per decision #217 (2026-08-19): reset the dispatch-once gate
    // so the NEXT call lifecycle can fire its call-history system
    // message. The gate was set true at the moment recordCallHistory
    // was called inside the IIFE above.
    adminCallHistoryDispatchedRef.current = false;
  };

  // Per decision #217 (2026-08-19): clearCallRefsOnly is the
  // NON-DISPATCHING sibling of cleanupAdminCall. It zeroes the
  // outcome refs and tears down the peer connection without firing
  // the call-history system message. It exists because
  // cleanupAdminCall's dispatch hook fires exactly-once per call
  // lifecycle (gated by adminCallHistoryDispatchedRef), and the
  // accept path needs to clear stale refs from any prior call
  // without consuming the dispatch slot for the NEW call.
  //
  // Use cases:
  //   1. acceptCall (before setting the new call's refs) — was the
  //      source of decision #217. Before #217 this site called
  //      cleanupAdminCall, which dispatched a "call-missed" message
  //      against the in-flight ringing call's refs (answered=false),
  //      producing a phantom "Missed call at HH:MM · rang 2s" entry
  //      in the chat thread on EVERY accepted call.
  //   2. Future call-site additions that need to reset refs
  //      without writing a system message (e.g. test harnesses,
  //      state reconciliation paths).
  //
  // Do NOT use this for terminal lifecycle states (operator
  // disconnect, guest hang up, second-call-wins supersede, explicit
  // decline, logout) — those still go through cleanupAdminCall so
  // the call-history system message is written.
  const clearCallRefsOnly = () => {
    adminIceUnsubscribeRef.current?.();
    adminIceUnsubscribeRef.current = null;
    adminProcessedIceIdsRef.current.clear();
    adminPeerConnectionRef.current?.close();
    adminPeerConnectionRef.current = null;
    adminMediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    adminMediaStreamRef.current = null;
    if (adminRemoteAudioRef.current) {
      adminRemoteAudioRef.current.pause();
      adminRemoteAudioRef.current.srcObject = null;
      adminRemoteAudioRef.current = null;
    }
    setIsMicMuted(false);
    adminCallAnsweredRef.current = false;
    adminCallStartedAtRef.current = null;
    adminCallExplicitDeclineRef.current = false;
    adminCallRingingStartedAtRef.current = null;
    adminCallRoomIdRef.current = null;
    adminCallLocalAcceptRef.current = false;
  };

  // Per IFS-01 (2026-11-20, decision #318): the hotel-wide voice-call
  // switch, mirrored into a ref.
  //
  // The call-snapshot listener below is registered ONCE, so reading
  // `hotelConfig` inside its callback would capture a stale closure —
  // the desk would keep ringing for calls after the hotel switched the
  // feature off. The ref is the current value on every snapshot.
  const intercomCallsEnabledRef = useRef(true);

  useEffect(() => {
    if (!currentUser) {
      setIncomingCall(null);
      cleanupAdminCall();
      adminPreviousCallRoomIdRef.current = null;
      return;
    }
    const unsubscribe = onSnapshot(
      // Per PR-AUDIT-B4 (2026-10-20): call sessions live in their own
      // top-level collection whose document id IS the capability token
      // the server issued for the guest's stay. The legacy
      // `calls/{roomId}` path is now staff-only, so the client SDK can
      // no longer read or forge a call document. A collection-group
      // query is used because the session document is a direct child
      // of `callSessions`.
      collectionGroup(db, "callSessions"),
      (snapshot) => {
        // Per IFS-01 (2026-11-20, decision #318): when the hotel has
        // switched the in-room VOICE CALL off, the desk does not ring
        // for incoming calls — no banner, no ringtone, nothing to
        // accept. The guest's "Call Desk" button is hidden on their
        // side too, so this only catches a guest on a stale screen.
        //
        // The gate is applied to the LIST, not to `nextCall`, so the
        // `const nextCall = activeCalls[0] || null` line keeps its
        // literal shape (decision #94's supersede tripwire anchors on
        // it). With an empty list `nextCall` is null, which also skips
        // the "second call wins" supersede write below: the desk does
        // not end other rooms' calls for a feature it is no longer
        // serving.
        const activeCalls: Array<IncomingCall & { startedAt: number }> =
          intercomCallsEnabledRef.current
            ? snapshot.docs
                .map((docSnap): IncomingCall & { startedAt: number } => {
            const data = docSnap.data();
            // Per decision #206 (2026-08-19): when the call doc carries
            // `acceptedBy` (the runTransaction claim in `acceptCall`
            // wrote it), surface it on the mapped IncomingCall so the
            // IntercomInboxPage banner can render "Already answered
            // by {Name}" for the staff member that lost the race. The
            // field is absent on pre-#206 docs and on calls that
            // haven't been claimed yet (status === "ringing"); both
            // map to `null` so the rest of the render path can
            // treat it as a single shape.
            const rawAcceptedBy = data.acceptedBy;
            const acceptedBy: CallAcceptedBy | null =
              rawAcceptedBy && typeof rawAcceptedBy === "object" && typeof rawAcceptedBy.uid === "string"
                ? {
                    uid: rawAcceptedBy.uid,
                    name: typeof rawAcceptedBy.name === "string" ? rawAcceptedBy.name : "Front Desk",
                    claimedAt: rawAcceptedBy.claimedAt?.toMillis ? new Date(rawAcceptedBy.claimedAt.toMillis()) : null
                  }
                : null;
            return {
              // The session document's id is the capability token; the
              // room it belongs to is carried on the document.
              roomId: data.roomNumber || docSnap.id,
              sessionToken: docSnap.id,
              guestName: data.guestName || "Guest",
              status: data.status || "ended",
              offer: data.offer || undefined,
              acceptedBy,
              startedAt: data.startedAt?.toMillis ? data.startedAt.toMillis() : 0
            };
          })
          .filter((call) =>
            (call.status === "ringing" || call.status === "active") && !!call.roomId
          )
          .sort((a, b) => b.startedAt - a.startedAt)
            : [];

        const nextCall = activeCalls[0] || null;
        // Per W2.6 / decision #94: "second wins" — if a new active
        // call arrives while a previous one was being shown, write
        // status: "ended" to the old call doc so the previous guest's
        // UI sees the call end via its snapshot listener. The new
        // call is the only one shown in the inbox.
        const previousRoomId = adminPreviousCallRoomIdRef.current;
        if (nextCall && previousRoomId && nextCall.roomId !== previousRoomId) {
          void updateDoc(
            adminPreviousCallSessionTokenRef.current
              ? doc(db, "callSessions", adminPreviousCallSessionTokenRef.current)
              : doc(db, "calls", previousRoomId),
            {
            status: "ended",
            endedAt: serverTimestamp(),
            endedReason: "superseded-by-other-call"
          }).catch((err) => {
            console.error("Error ending superseded call:", err);
          });
          cleanupAdminCall();
        }
        // Per-call-history-messages: capture the wall-clock millis at
// which the incoming call's `status: "ringing"` first showed up
// in the snapshot. We capture on EVERY snapshot tick where the
// incoming-call roomId differs from the previous one we served
// (covers the natural new-call case AND the second-call-wins
// supersede case — both store the correct start for the newly
// active call). The ref is read by `recordCallHistory` to format
// the "Missed call at HH:MM · rang Ns" text on the missed path.
if (nextCall && nextCall.roomId !== previousRoomId) {
  adminCallRingingStartedAtRef.current = Date.now();
}
if (!nextCall) {
  cleanupAdminCall();
  adminCallRoomIdRef.current = null;
  adminCallSessionTokenRef.current = null;
  adminPreviousCallRoomIdRef.current = null;
  adminPreviousCallSessionTokenRef.current = null;
  setIncomingCall(null);
} else {
  adminCallRoomIdRef.current = nextCall.roomId ?? null;
  adminCallSessionTokenRef.current = nextCall.sessionToken ?? null;
  adminPreviousCallRoomIdRef.current = nextCall.roomId ?? null;
  adminPreviousCallSessionTokenRef.current = nextCall.sessionToken ?? null;
  setIncomingCall(nextCall);
}
      },
      (error) => {
        console.error("Error listening to WebRTC calls:", error);
      }
    );

    return () => {
      unsubscribe();
      cleanupAdminCall();
    };
  }, [currentUser]);

  const triggerIncomingCall = async (roomId: string, guestName: string) => {
    if (!roomId) return;
    // Per PR-AUDIT-B4 (2026-10-20): the desk rings the guest on the
    // session document when the guest has an active capability token
    // (they have verified their stay). Without one there is no
    // session to ring, so the legacy path is used.
    const sessionToken = intercomThreads[roomId]?.currentStayToken;
    const callRef = sessionToken
      ? doc(db, "callSessions", sessionToken)
      : doc(db, "calls", roomId);
    await setDoc(callRef, {
      answer: null,
      status: "ringing",
      guestName,
      roomNumber: roomId,
      startedAt: serverTimestamp(),
      endedAt: null
    }, { merge: true });
  };

  const acceptCall = async () => {
    if (!incomingCall) return;
    const roomId = incomingCall.roomId;
    // Per PR-AUDIT-B4 (2026-10-20): the call document lives at
    // `callSessions/{sessionToken}`; the legacy `calls/{roomId}` path
    // is staff-only for the client SDK, and the desk still writes it
    // directly when a call predates the capability rollout.
    const sessionToken = incomingCall.sessionToken;
    const callRef = sessionToken
      ? doc(db, "callSessions", sessionToken)
      : doc(db, "calls", roomId);

    // Per decision #206 (2026-08-19): the call claim is the FIRST step
    // of acceptCall. Two front-desk staff may both click Accept within
    // the same ~200ms getUserMedia window, and the pre-#206
    // `updateDoc` write was a best-effort last-write-wins race that
    // left the wrong staff with a half-built peer connection. The
    // `runTransaction` claim atomically reads the call doc, checks
    // `status === "ringing"`, and writes `status: "active"` plus
    // `acceptedBy: { uid, name, claimedAt }` in one commit. The first
    // staff to commit wins; every subsequent staff that tries the
    // same room hits the `data.status !== "ringing"` branch and the
    // transaction aborts with `FirebaseError: Transaction failed all
    // retries.` — we catch and surface a friendly toast instead of
    // silently no-op-ing the half-built peer connection.
    let claimCommitted = false;
    try {
      await runTransaction(db, async (transaction) => {
        const callSnap = await transaction.get(callRef);
        const data = callSnap.data();
        if (!data || data.status !== "ringing") {
          // Either the call doc disappeared (guest hung up before we
          // could accept) or another staff already claimed it. Either
          // way, we lose — the snapshot listener will surface the new
          // state to the inbox banner via `acceptedBy`. The thrown
          // error aborts the transaction (no writes), the outer
          // `catch` toasts the staff, and we return without building
          // a WebRTC connection.
          throw new Error("call-already-claimed");
        }
        transaction.update(callRef, {
          status: "active",
          endedAt: null,
          acceptedBy: {
            uid: currentUser?.uid ?? "unknown",
            name: currentUser?.displayName || currentUser?.email || "Front Desk",
            claimedAt: serverTimestamp()
          }
        });
      });
      claimCommitted = true;
      // Set the local-accept ref IMMEDIATELY after the claim commits
      // — BEFORE any async work (getUserMedia) — so even if a later
      // step throws, the inbox state still attributes the call to
      // this tab. The ref is also useful for the call-history
      // message write (it carries `staffName`).
      adminCallLocalAcceptRef.current = true;
    } catch (claimError) {
      // The claim transaction is the gate — if it didn't commit,
      // nothing else runs. The toast tells the staff they lost the
      // race; the snapshot listener will follow up with the
      // `acceptedBy` payload for the "Already answered by {Name}"
      // banner.
      const existingName = incomingCall.acceptedBy?.name;
      if (existingName) {
        notify.info("Call taken", `Already answered by ${existingName}.`);
      } else {
        notify.info("Call no longer available", "The guest hung up or another staff member answered first.");
      }
      void claimError; // already logged by Firestore SDK
      return;
    }

    try {
      if (!incomingCall.offer) {
        // No peer connection is built in this branch (the call
        // doc has no offer). The claim transaction already flipped
        // status to "active" + stamped acceptedBy; the no-offer
        // branch just needs to mark the local answered refs so
        // recordCallHistory writes the "call-answered" audit message
        // with whatever elapsed time the eventual hangup reports
        // (probably <1s; still useful as a "staff pressed accept
        // but no audio" audit trail).
        adminCallAnsweredRef.current = true;
        adminCallStartedAtRef.current = Date.now();
        adminCallRoomIdRef.current = roomId;
        return;
      }

      // Per decision #217 (2026-08-19): clearCallRefsOnly is the
      // non-dispatching sibling of cleanupAdminCall. We use it here
      // (instead of cleanupAdminCall) so the call-history system
      // message dispatch hook does NOT fire at the moment the staff
      // clicks Accept. The dispatch hook is gated by
      // adminCallHistoryDispatchedRef and is reserved for TERMINAL
      // lifecycle events (operator disconnect, guest hangup, second-
      // call-wins supersede, explicit decline, logout). The accept
      // path is a LIFECYCLE BEGIN event — the call-history message
      // for it lands at the terminal event, not here.
      //
      // Pre-#217 this line called cleanupAdminCall(), which
      // dispatched a "call-missed" system message against the
      // ringing call's refs (adminCallAnsweredRef was still false,
      // because line 4106 hasn't run yet). Every accepted call
      // produced a phantom "Missed call at HH:MM · rang Ns"
      // entry in the chat thread (operator-reported 2026-08-19
      // with screenshot showing paired Missed + Answered messages).
      clearCallRefsOnly();
      // Per-call-history-messages: re-pin the room + started-at
      // for THIS new accepted call (clearCallRefsOnly cleared all
      // six refs at its tail, including the new local-accept ref
      // — we need to re-set the room, the answered flag, AND the
      // local-accept flag so the dispatcher can attribute the
      // future call-answered message to this call, not to whatever
      // the previous one was). Set adminCallLocalAcceptRef back to
      // true here even though the claim transaction already set it
      // — clearCallRefsOnly's tail reset it.
      adminCallLocalAcceptRef.current = true;
      adminCallRoomIdRef.current = roomId;
      const attemptId = ++adminCallAttemptIdRef.current;
      const callIceCutoffMs = Date.now() - 30_000;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (attemptId !== adminCallAttemptIdRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      adminMediaStreamRef.current = stream;

      const peerConnection = new RTCPeerConnection(rtcConfiguration);
      adminPeerConnectionRef.current = peerConnection;
      stream.getTracks().forEach((track) => peerConnection.addTrack(track, stream));

      // Per-call-history-messages: mark this call as answered
      // and capture the wall-clock start the moment the local
      // stream is wired into the peer connection. This timestamp
      // is what `recordCallHistory` subtracts from Date.now()
      // at hangup time to compute the answered-call duration in
      // seconds. Keep the assignment right after the
      // `addTrack` loop so the ref is set BEFORE any
      // `cleanupAdminCall` from a later error path can race
      // it — every cleanup that runs after this point will see
      // `adminCallAnsweredRef.current === true`.
      adminCallAnsweredRef.current = true;
      adminCallStartedAtRef.current = Date.now();

      // Per PR-AUDIT-B4 (2026-10-20): ICE candidates go to the session
      // collection when the call has a capability token, and to the
      // legacy path otherwise. The token is captured in a local const so
      // the handler never builds a path with an empty segment.
      const iceCollection = sessionToken
        ? collection(db, "callSessions", sessionToken, "iceCandidates")
        : collection(db, "calls", roomId, "iceCandidates");

      peerConnection.onicecandidate = (event) => {
        if (!event.candidate) return;
        void addDoc(iceCollection, {
          candidate: event.candidate.toJSON(),
          from: "staff",
          createdAt: serverTimestamp()
        });
      };
      peerConnection.ontrack = (event) => {
        const [remoteStream] = event.streams;
        if (!remoteStream) return;
        const remoteAudio = adminRemoteAudioRef.current ?? new Audio();
        remoteAudio.autoplay = true;
        remoteAudio.srcObject = remoteStream;
        adminRemoteAudioRef.current = remoteAudio;
        // Pin the remote stream to the staff's chosen call output device
        // (typically a USB headset). `applyAudioSink` is a no-op when
        // audio routing is disabled or the runtime doesn't support
        // setSinkId, so the call still works on the default output.
        void audioRoutingState.applyToElement(remoteAudio, "call").catch(() => undefined);
        void remoteAudio.play().catch(() => {
          // Browser autoplay policy can still require staff interaction.
        });
      };

      await peerConnection.setRemoteDescription(new RTCSessionDescription(incomingCall.offer));
      const answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);
      if (attemptId !== adminCallAttemptIdRef.current) {
        peerConnection.close();
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      adminIceUnsubscribeRef.current = onSnapshot(
        iceCollection,
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type !== "added") return;
            const data = change.doc.data();
            if (data.from !== "guest" || adminProcessedIceIdsRef.current.has(change.doc.id)) return;
            const createdMs = typeof data.createdAt?.toMillis === "function" ? data.createdAt.toMillis() : null;
            if (createdMs !== null && createdMs < callIceCutoffMs) return;
            adminProcessedIceIdsRef.current.add(change.doc.id);
            if (data.candidate) {
              void peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => undefined);
            }
          });
        }
      );

      // Per decision #206: the claim transaction already set
      // `status: "active" + endedAt: null + acceptedBy`. This final
      // write only carries the SDP answer — no need to re-flip
      // status (the transaction already did, atomically). The
      // `endedAt: null` re-stamp is also redundant; kept out so the
      // call doc reflects the claim transaction as the single source
      // of truth for the active state.
      await updateDoc(callRef, {
        answer: {
          type: answer.type,
          sdp: answer.sdp
        }
      });
    } catch (error) {
      console.error("Error accepting WebRTC call:", error);
      // Per decision #217 (2026-08-19): cleanupAdminCall now
      // dispatches a "call-failed" (not "call-missed") system
      // message for this path. The previous wording was wrong:
      // the staff DID press Accept, the claim transaction
      // committed (adminCallLocalAcceptRef === true), but the
      // post-claim audio plumbing (getUserMedia / createAnswer /
      // writeDoc) failed. The new "call-failed" outcome
      // distinguishes "the staff tried to answer and the audio
      // stack failed" from "the call rang and no one pressed
      // Accept" — both produce a system message but with
      // semantically different content. The chat thread audit
      // trail now says "Call failed at HH:MM" instead of
      // "Missed call at HH:MM · rang 2s" when the operator's
      // mic permission was denied.
      cleanupAdminCall();
      // If the claim committed but a later step (getUserMedia,
      // createAnswer, writeDoc) failed, we have to end the call for
      // the guest too — otherwise the call would be stuck at
      // `status: "active"` with no working peer connection. The
      // `acceptedBy` field stays on the call doc as the audit
      // trail of who tried to answer; recordCallHistory dispatched
      // the "call-failed" system message in the cleanup IIFE above
      // because `adminCallLocalAcceptRef.current === true` AND
      // `adminCallAnsweredRef.current === false` at the moment
      // the IIFE resolved the outcome.
      if (claimCommitted) {
        await updateDoc(callRef, {
          status: "ended",
          endedAt: serverTimestamp(),
          endedReason: "accept-failed"
        }).catch(() => undefined);
      }
    }
  };

  const declineCall = async () => {
    if (!incomingCall) return;
    // Per-call-history-messages: flag this cleanup as "the staff
    // explicitly clicked Ignore" so the dispatcher in
    // cleanupAdminCall writes a "call-declined" (not
    // "call-missed") entry. The roomId ref is also pinned here
    // — the snapshot effect may have already cleared it if
    // decline happened immediately after the second-call-wins
    // supersede fired.
    adminCallExplicitDeclineRef.current = true;
    adminCallRoomIdRef.current = incomingCall.roomId;
    cleanupAdminCall();
    await updateDoc(
      incomingCall.sessionToken
        ? doc(db, "callSessions", incomingCall.sessionToken)
        : doc(db, "calls", incomingCall.roomId),
      {
        status: "ended",
        endedAt: serverTimestamp()
      }
    );
  };

  // ── Notification Center (Phase 12 — decision #120) ──────────
  // Live `onSnapshot` on `notifications`, bounded to the most
  // recent 50 docs. Merges with the existing live-derived
  // unread guest-message count from the `intercoms` listener
  // (B1) so the bell badge sums both sources. The retention
  // cron (`/api/notifications/prune`) hard-deletes docs
  // older than 30 days so the collection stays bounded.
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [notificationsLoading, setNotificationsLoading] = useState(true);

  useEffect(() => {
    if (!currentUser) {
      setNotifications([]);
      setNotificationsLoading(true);
      return;
    }
    setNotificationsLoading(true);
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    // Per MRB-15-09 (force-refresh pattern for staff-gated
    // listeners): the `notifications` collection is
    // `isStaff()`-gated, which reads the `role` custom
    // claim. The Firestore SDK uses its OWN cached ID
    // token for the listener handshake — if the cache is
    // one refresh behind the auth-state callback's
    // token (a long-idle session, a fresh tab, or a
    // just-minted role claim), the listener attaches with
    // a stale token and `Missing or insufficient
    // permissions` silently empties the bell badge.
    // `getIdToken(true)` is idempotent — returns the
    // cached token if fresh, exchanges the refresh token
    // if stale. The `await` (via `.then`) makes the
    // listener attach AFTER the refresh. The `cancelled`
    // flag handles the unmount-mid-refresh race.
    void auth.currentUser?.getIdToken(false).then(() => {
      if (cancelled) return;
      // Bounded query — never the whole collection. Firestore
      // requires an `orderBy` on the same field as any range
      // filter; the retention cron reads with a range filter
      // and orders ascending (see guest-app/server/lib/
      // notifications.ts). The composite index `(createdAt
      // desc)` is the only one this listener needs.
      const notifRef = collection(db, "notifications");
      const notifQuery = query(notifRef, orderBy("createdAt", "desc"), limit(50));
      unsubscribe = onSnapshot(
        notifQuery,
        (snapshot) => {
          const docs: Notification[] = snapshot.docs.map((docSnap) => {
            const data = docSnap.data();
            const readBy: Record<string, Date | null> = {};
            if (data.readBy && typeof data.readBy === "object") {
              Object.entries(data.readBy).forEach(([uid, ts]) => {
                if (ts && typeof (ts as any).toDate === "function") {
                  readBy[uid] = (ts as any).toDate();
                } else if (ts instanceof Date) {
                  readBy[uid] = ts;
                } else if (ts === null) {
                  readBy[uid] = null;
                } else {
                  readBy[uid] = null;
                }
              });
            }
            return {
              id: docSnap.id,
              type: (data.type as NotificationType) || "booking",
              title: String(data.title || ""),
              entityType: data.entityType || "booking",
              entityId: String(data.entityId || ""),
              roomNumber: data.roomNumber || null,
              bookingRef: data.bookingRef || null,
              readBy,
              createdBy: "system",
              createdAt: data.createdAt && typeof (data.createdAt as any).toDate === "function"
                ? (data.createdAt as any).toDate()
                : new Date(0)
            };
          });
          setNotifications(docs);
          setNotificationsLoading(false);
        },
        (error) => {
          console.error("Error listening to notifications collection:", error);
          setNotificationsLoading(false);
        }
      );
    }).catch((refreshErr) => {
      // The refresh itself failed (e.g. network down or
      // refresh-token revoked). Don't block the operator
      // from seeing the rest of the dashboard — just log
      // and let the next user interaction retry.
      console.error("Failed to force-refresh ID token for notifications listener:", refreshErr);
      setNotificationsLoading(false);
    });

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [currentUser]);

  // ── #11 Failed Emails Banner (operator-reported 2026-08-20) ───
  // The `failed_emails` Firestore collection is the
  // DLQ for every Resend send failure (per the spec
  // at `plan/project/ROADMAP.md §Open Operator-Reported
  // Bugs → #11 row`). The desk-facing surface is the
  // `FailedEmailsBanner` rendered on the dashboard
  // — the banner reads "N emails failed to send"
  // + a click-through to a list of `{ recipient,
  // subject, error, lastAttemptAt, retryCount }`
  // rows. The collection is `isAdmin()`-gated
  // (front-desk staff should not see failed
  // emails — they can't resolve them without
  // Resend credentials), so this listener
  // short-circuits on non-admin roles. The MRB-15-09
  // force-refresh pattern (below) is borrowed
  // verbatim from the `notifications` listener
  // because the same `role`-claim-staleness risk
  // applies.
  //
  // Pre-#11 surface: the `failed_emails` collection
  // existed (the DLQ write happened in the server's
  // `sendEmail` wrapper) but nothing in the admin app
  // read it. The desk only saw the failure via the
  // `emailQueued: false` toast (the synchronous
  // surface, shipped in the prior PR). The banner
  // is the persistent "did we miss anything?"
  // surface for the desk to scan on dashboard load.
  const [failedEmails, setFailedEmails] = useState<FailedEmail[]>([]);
  const [failedEmailsLoading, setFailedEmailsLoading] = useState(true);

  useEffect(() => {
    // Front-desk staff cannot see the banner
    // (the `failed_emails` collection is
    // `isAdmin()`-gated). Reset the state on
    // logout / role change so a previous
    // admin's failures don't linger in a
    // non-admin session.
    if (!currentUser || currentUser.role !== "admin") {
      setFailedEmails([]);
      setFailedEmailsLoading(true);
      return;
    }
    setFailedEmailsLoading(true);
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    // Force-refresh pattern (MRB-15-09): the
    // `failed_emails` collection is `isAdmin()`-gated,
    // which reads the `role` custom claim. The
    // Firestore SDK uses its OWN cached ID token
    // for the listener handshake — if the cache
    // is one refresh behind the auth-state callback
    // (long-idle session, fresh tab, or just-minted
    // role claim), the listener attaches with a
    // stale token and `Missing or insufficient
    // permissions` silently empties the banner.
    void auth.currentUser?.getIdToken(false).then(() => {
      if (cancelled) return;
      // Bounded query — never the whole
      // collection. 100 is enough for the desk
      // to scan the last few days of failures;
      // older failures are operational, not
      // desk-facing. The composite index
      // `(lastAttemptAt desc)` is the only
      // one this listener needs. The orderBy
      // + limit pins the listener to a bounded
      // shape (Firestore requires an orderBy on
      // any range/limit query).
      const failedRef = collection(db, "failed_emails");
      const failedQuery = query(failedRef, orderBy("lastAttemptAt", "desc"), limit(100));
      unsubscribe = onSnapshot(
        failedQuery,
        (snapshot) => {
          const docs: FailedEmail[] = snapshot.docs.map((docSnap) => {
            const data = docSnap.data() || {};
            // Defensive coercion: the DLQ is
            // server-side + admin-SDK, so the
            // shape is canonical. The defensive
            // parsing handles any future
            // shape-drift from a manual write
            // (operator audit trail).
            return {
              id: docSnap.id,
              recipient: String(data.recipient || ""),
              subject: String(data.subject || ""),
              error: String(data.error || ""),
              lastAttemptAt: data.lastAttemptAt && typeof (data.lastAttemptAt as any).toDate === "function"
                ? (data.lastAttemptAt as any).toDate()
                : new Date(0),
              retryCount: Number(data.retryCount || 0)
            };
          });
          setFailedEmails(docs);
          setFailedEmailsLoading(false);
        },
        (error) => {
          console.error("Error listening to failed_emails collection:", error);
          setFailedEmailsLoading(false);
        }
      );
    }).catch((refreshErr) => {
      console.error("Failed to force-refresh ID token for failed_emails listener:", refreshErr);
      setFailedEmailsLoading(false);
    });

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [currentUser]);

  const unreadNotificationCount = useMemo(() => {
    if (!currentUser) return 0;
    const myUid = currentUser.uid;
    return notifications.reduce((count, n) => {
      return !n.readBy[myUid] ? count + 1 : count;
    }, 0);
  }, [notifications, currentUser]);

  // Per Phase 12 — Notification Center (decision #120):
  // best-effort client-side mark-read. The Firestore rule
  // restricts updates to the `readBy` field only, so a
  // single-field `updateDoc` is the only legal write from
  // the client. Failures are logged + swallowed — the bell
  // re-renders on the next snapshot, so a missed write just
  // shows the entry as unread for one more tick.
  const markNotificationRead = useCallback(async (notificationId: string) => {
    if (!currentUser) return;
    try {
      await updateDoc(doc(db, "notifications", notificationId), {
        [`readBy.${currentUser.uid}`]: serverTimestamp()
      });
    } catch (err) {
      console.error("Failed to mark notification read:", err);
    }
  }, [currentUser]);

  const markAllNotificationsRead = useCallback(async () => {
    if (!currentUser) return;
    const myUid = currentUser.uid;
    const unread = notifications.filter((n) => !n.readBy[myUid]);
    if (unread.length === 0) return;
    try {
      await Promise.all(unread.map((n) =>
        updateDoc(doc(db, "notifications", n.id), {
          [`readBy.${myUid}`]: serverTimestamp()
        })
      ));
    } catch (err) {
      console.error("Failed to mark all notifications read:", err);
    }
  }, [notifications, currentUser]);

  // Store Orders State — live from Firestore
  const [storeOrders, setStoreOrders] = useState<StoreOrder[]>([]);

  const formatStoreDate = (value: any) => {
    if (!value) return "";
    const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toISOString();
  };

  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    const storeOrdersQuery = query(collection(db, "storeOrders"), orderBy("createdAt", "desc"));
    const unsubscribe = onSnapshot(
      storeOrdersQuery,
      async (snapshot) => {
        const nextOrders = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            orderRef: data.orderRef || "",
            roomId: data.roomId || "",
            roomNumber: data.roomNumber || "",
            bookingId: data.bookingId || null,
            guestName: data.guestName || "",
            items: Array.isArray(data.items) ? data.items : [],
            totalAmount: Number(data.totalAmount || 0),
            paymentMethod: data.paymentMethod || "cod",
            paymentProofUrl: data.paymentProofUrl || "",
            paymentProofPath: data.paymentProofPath || "",
            paymentReferenceNumber: typeof data.paymentReferenceNumber === "string" ? data.paymentReferenceNumber : "",
            cashAmountReceived: typeof data.cashAmountReceived === "number" ? data.cashAmountReceived : null,
            cashChangeAmount: typeof data.cashChangeAmount === "number" ? data.cashChangeAmount : null,
            paymentConfirmedAt: data.paymentConfirmedAt ? formatStoreDate(data.paymentConfirmedAt) : null,
            paymentConfirmedBy: typeof data.paymentConfirmedBy === "string" ? data.paymentConfirmedBy : "",
            status: data.status || "placed",
            stockRestoredAt: data.stockRestoredAt ? formatStoreDate(data.stockRestoredAt) : null,
            stockDecrementedAt: data.stockDecrementedAt ? formatStoreDate(data.stockDecrementedAt) : null,
            deliveredAt: data.deliveredAt ? formatStoreDate(data.deliveredAt) : null,
            isBilled: !!data.isBilled,
            billedAt: data.billedAt ? formatStoreDate(data.billedAt) : null,
            // Per ETR-05 (QA pass 2026-10-21): same gap as the
            // booking mapper — the `StoreOrder` type declared
            // `isTestData` / `testRunId` but the snapshot mapper
            // never read them, so a test-run store order was
            // indistinguishable from a live one.
            isTestData: data.isTestData === true,
            testRunId: data.testRunId ? String(data.testRunId) : null,
            cancellationReason: data.cancellationReason || "",
            handledBy: data.handledBy || "",
            notes: data.notes || "",
            createdAt: formatStoreDate(data.createdAt)
          } satisfies StoreOrder;
        });
        await Promise.all(nextOrders.map(async (order) => {
          if (order.paymentProofPath) {
            order.paymentProofUrl = await resolvePrivateStorageUrl(order.paymentProofPath);
          }
        }));
        if (active) setStoreOrders(nextOrders);
      },
      (error) => {
        console.error("Error listening to store orders:", error);
      }
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [currentUser]);

  const updateStoreOrderStatus = async (
    orderId: string,
    status: StoreOrder["status"],
    cancellationReason = "",
    paymentOptions?: StoreOrderPaymentOptions
  ) => {
    // Per QA §3.7 (2026-10-26): every staff status transition goes
    // through the SERVER now.
    //
    // The desk's actions used to be a raw client-side `updateDoc` on
    // `storeOrders/{orderId}`, so the state machine existed only as UI
    // BUTTONS — nothing enforced it. Any staff client could write any
    // status onto any order, including cancelling a DELIVERED order
    // whose direct payment had already been collected: the result was
    // a cancelled order still holding a cash tender, and a
    // reconciliation delta that never closed.
    //
    // The server owns the transitions, and it refuses any transition on
    // an order that holds a tender (the money is already collected —
    // that is a REFUND, not a cancellation).
    const token = await auth.currentUser?.getIdToken(true);
    const apiBase = getApiBaseUrl().replace(/\/$/, "");
    const post = async (path: string, body: Record<string, unknown>, fallbackError: string) => {
      const response = await fetch(`${apiBase}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify(body)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.success) {
        throw new Error(data?.error || fallbackError);
      }
      return data;
    };

    if (status === "delivered") {
      await post(
        "/api/store/deliver-order",
        {
          orderId,
          ...(paymentOptions?.paymentConfirmed !== undefined
            ? { paymentConfirmed: paymentOptions.paymentConfirmed }
            : {}),
          ...(paymentOptions?.amountReceived !== undefined
            ? { amountReceived: paymentOptions.amountReceived }
            : {}),
          ...(paymentOptions?.paymentReferenceNumber
            ? { paymentReferenceNumber: paymentOptions.paymentReferenceNumber }
            : {})
        },
        "Failed to mark store order delivered."
      );
      return;
    }

    if (status === "confirmed") {
      // `confirm-order` is the staff endpoint that owns the stock
      // decrement — it stamps `stockDecrementedAt`, which the cancel
      // path reads before restoring — and it fires the guest's
      // "store order confirmed" email, which the old client-side
      // transition never did.
      //
      // It checks the caller's room number and order reference against
      // the stored order, so they are read fresh from Firestore rather
      // than from a possibly stale snapshot.
      const orderSnap = await getDoc(doc(db, "storeOrders", orderId));
      if (!orderSnap.exists()) {
        throw new Error("Store order not found.");
      }
      const orderData = orderSnap.data();
      await post(
        "/api/store/confirm-order",
        {
          orderId,
          roomNumber: orderData?.roomNumber || "",
          orderRef: orderData?.orderRef || "",
          ...(paymentOptions?.paymentReferenceNumber
            ? { paymentReferenceNumber: paymentOptions.paymentReferenceNumber }
            : {})
        },
        "Failed to confirm store order."
      );
      return;
    }

    // "out-for-delivery" and "cancelled"
    await post(
      "/api/store/update-order-status",
      { orderId, status, cancellationReason },
      status === "cancelled" ? "Failed to cancel store order." : "Failed to update store order."
    );
  };

  const billStoreOrder = async (orderId: string) => {
    await updateDoc(doc(db, "storeOrders", orderId), {
      isBilled: true,
      billedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      handledBy: currentUser?.uid || ""
    });
  };

  const createStoreOrder: AdminContextType["createStoreOrder"] = async (input) => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const apiBase = getApiBaseUrl().replace(/\/$/, "");
      const response = await fetch(`${apiBase}/api/store/create-order`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          bookingId: input.isWalkIn ? undefined : (input.bookingId || undefined),
          isWalkIn: Boolean(input.isWalkIn),
          roomId: input.roomId,
          roomNumber: input.roomNumber,
          guestName: input.guestName,
          items: input.items,
          paymentMethod: input.paymentMethod,
          notes: input.notes || ""
        })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.success) {
        return { success: false, error: payload?.error || "Unable to place store order." };
      }
      return {
        success: true,
        orderId: payload.data?.orderId,
        orderRef: payload.data?.orderRef,
        totalAmount: payload.data?.totalAmount
      };
    } catch (err: any) {
      return { success: false, error: err?.message || "Network error while placing store order." };
    }
  };

  // Store Catalog State — live from Firestore
  const [storeItems, setStoreItems] = useState<StoreItem[]>([]);

  const normalizeStoreCategory = (category: unknown): StoreItem["category"] => {
    return ["drinks", "snacks", "toiletries", "rentals", "other"].includes(String(category))
      ? String(category) as StoreItem["category"]
      : "other";
  };

  const uploadStoreItemImage = async (itemId: string, file: File) => {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const fileRef = storageRef(storage, `store-items/${itemId}/${Date.now()}-${safeName}`);
    await uploadBytes(fileRef, file);
    return getDownloadURL(fileRef);
  };

  useEffect(() => {
    if (!currentUser) return;
    const storeItemsQuery = query(collection(db, "storeItems"), orderBy("createdAt", "desc"));
    const unsubscribe = onSnapshot(
      storeItemsQuery,
      (snapshot) => {
        setStoreItems(snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            name: data.name || "Store item",
            category: normalizeStoreCategory(data.category),
            description: data.description || "",
            price: Number(data.price || 0),
            stock: data.stock === null ? null : Math.max(0, Number(data.stock || 0)),
            imageUrl: data.imageUrl || "",
            isActive: data.isActive !== false,
            createdAt: formatStoreDate(data.createdAt)
          } satisfies StoreItem;
        }));
      },
      (error) => {
        console.error("Error listening to store items:", error);
      }
    );

    return unsubscribe;
  }, [currentUser]);

  const migratedStoreItemPhotoIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!currentUser || storeItems.length === 0) return;
    storeItems.forEach((item) => {
      if (!item.imageUrl.startsWith("data:image/")) return;
      if (migratedStoreItemPhotoIdsRef.current.has(item.id)) return;
      migratedStoreItemPhotoIdsRef.current.add(item.id);
      void (async () => {
        try {
          const response = await fetch(item.imageUrl);
          const blob = await response.blob();
          const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
          const file = new File([blob], `migrated-store-item.${ext}`, { type: blob.type || "image/jpeg" });
          const url = await uploadStoreItemImage(item.id, file);
          await updateDoc(doc(db, "storeItems", item.id), {
            imageUrl: url,
            migratedImageUrlFromDataUrlAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            updatedBy: currentUser.uid || currentUser.email || ""
          });
        } catch (error) {
          console.error("Error migrating store item image to Storage:", error);
        }
      })();
    });
  }, [currentUser, storeItems]);

  const addStoreItem = async (item: StoreItemInput) => {
    try {
      const { imageFile, ...itemFields } = item;
      const itemRef = doc(collection(db, "storeItems"));
      const imageUrl = imageFile ? await uploadStoreItemImage(itemRef.id, imageFile) : itemFields.imageUrl;
      await setDoc(itemRef, {
        ...itemFields,
        imageUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: currentUser?.uid || currentUser?.email || ""
      });
    } catch (error) {
      console.error("Error adding store item:", error);
      notify.error("Failed to add store item", error instanceof Error ? error.message : "Unknown error");
    }
  };

  const updateStoreItem = async (itemId: string, updates: Partial<StoreItemInput>) => {
    try {
      const { imageFile, ...updateFields } = updates;
      const imageUrl = imageFile ? await uploadStoreItemImage(itemId, imageFile) : updateFields.imageUrl;
      await updateDoc(doc(db, "storeItems", itemId), {
        ...updateFields,
        ...(imageUrl !== undefined ? { imageUrl } : {}),
        updatedAt: serverTimestamp(),
        updatedBy: currentUser?.uid || currentUser?.email || ""
      });
    } catch (error) {
      console.error("Error updating store item:", error);
      notify.error("Failed to update store item", error instanceof Error ? error.message : "Unknown error");
    }
  };

  const deleteStoreItem = async (itemId: string) => {
    try {
      await updateDoc(doc(db, "storeItems", itemId), {
        isActive: false,
        deletedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        updatedBy: currentUser?.uid || currentUser?.email || ""
      });
    } catch (error) {
      console.error("Error disabling store item:", error);
      notify.error("Failed to disable store item", error instanceof Error ? error.message : "Unknown error");
    }
  };

  // Settings Mock States
  const [hotelConfig, setHotelConfig] = useState({
    // Per HC-01 (decision #328): the deploy-time contact is seeded
    // through the SHARED resolver, so the admin's pre-snapshot state
    // carries the same four fields (and the same address shape) the
    // runtime document does. The Firestore snapshot overwrites these
    // with the hotel's live values.
    address: formatHotelAddress(config.address),
    frontDeskPhone: config.frontDeskPhone,
    supportEmail: config.supportEmail,
    replyToEmail: config.replyToEmail,
    dpoEmail: config.dpoEmail,
    facebookUrl: `https://facebook.com/${config.brandName}`,
    messengerUrl: config.messengerUrl,
    instagramUrl: `https://instagram.com/${config.brandName}`,
    twitterHandle: config.twitterHandle,
    checkInTime: "2:00 PM",
    checkOutTime: "12:00 PM",
    intercomQuickRequests: ["Extra Towels", "Bottled Water", "Room Cleaning", "Do Not Disturb"],
    notificationSoundUrl: "",
    roomTypes: [...DEFAULT_ROOM_TYPES],
    seasonalRateOverrides: [],
    // Per DSC-01..05 (2026-08-01, per CVQ-06): per-class discount
    // scope. Defaults to the broad scope (all classes apply to
    // room + breakfast + extra bed) so the live preview / server
    // math is byte-equivalent to the pre-DSC-01 behavior. The
    // Settings → Discounts tab exposes a 3×3 checkbox editor
    // (senior row admin-only per DSC-03). Legacy settings without
    // the field read as the broad default via `normalizeDiscountScope`.
    discountScope: BROAD_DISCOUNT_SCOPE,
    // Per PEX-01 (2026-08-01, per CVQ-12 + decision #147): the
    // window (in hours) a `pending` booking holds its room before
    // the hold auto-expires. Snapshotted onto each booking at
    // create time — a later Settings change never shortens or
    // lengthens an existing guest's promise. Default 24h per the
    // decision. The admin can shorten for large groups via the
    // Settings UI; the per-booking `holdExpiresAt` is the only
    // field the rest of the system reads.
    paymentHoldWindowHours: 24,
    // Per the IFH-01.2 (settings-routing) follow-up: the
    // window (in minutes) the in-flow hold banner shows
    // on the public booking flow's Steps 2 + 3.
    // Snapshotted onto the `bookingHolds/{id}` doc at
    // start time as `holdMinutes` — a later Settings
    // change never shortens or lengthens an existing
    // guest's promise. Default 15 min per
    // `IN_FLOW_HOLD_MINUTES` (industry norm for in-checkout
    // holds: 10..20 min, Booking.com ~20, Expedia ~30).
    // Bounded 5..30 via `normalizeInFlowHoldMinutes`.
    // Mirrors the `paymentHoldWindowHours` pattern (PEX-01).
    inFlowHoldMinutes: 15,
    // Per VAT-01 (2026-10-12): the hotel's VAT-registration
    // status. `enabled: true` (default) = VAT-registered,
    // render the 12% breakdown everywhere. `enabled: false`
    // = below the BIR threshold, hide the breakdown entirely.
    // Legacy settings without the field hydrate to the
    // default via `normalizeVatConfig` in the onSnapshot
    // merge below — byte-equivalent to pre-VAT-01 behavior.
    vatConfig: { ...DEFAULT_VAT_CONFIG },
    // Per MSL-01 (2026-10-15): the hotel's maximum stay length, in
    // nights. The historical value (and the fallback for legacy docs
    // with no field) is 30 — the constant `MAX_STAY_NIGHTS` used to
    // hardcode. `0` in Firestore means "no limit"; this state holds
    // the RESOLVED value, so `Infinity` here is the admin's explicit
    // unlimited choice and must never be written back verbatim.
    maxStayNights: DEFAULT_MAX_STAY_NIGHTS,
    // Per EXB-10 (2026-08-01, per decision #157): the
    // hotel-wide rollaway-bed inventory. The server-side
    // `handleCreateBooking` / `handleCreateWalkin` /
    // `handleRescheduleBooking` transactions read this
    // field and reject bookings that would push the
    // overlapping-stay total above the configured cap.
    // `0` = "no constraint" (the historical "any number"
    // behavior) so legacy settings without the field and
    // freshly bootstrapped projects get the
    // pre-EXB-10 semantics for free. A positive integer
    // is the count of rollaway beds the hotel physically
    // owns; the create / walkin / reschedule
    // transactions enforce
    // `inUseAcrossOverlappingStays + requestedCount <=
    // extraBedInventory` inside the same Firestore
    // transaction that assigns the room. The Settings
    // UI exposes a numeric input (deferred to a future
    // PR — out of EXB-10's scope, which is the server
    // invariant).
    extraBedInventory: 0,
    // Per OCT-M1 (2026-10-20, decision #295): the hotel-wide
    // "Add-ons enabled" master switch. `true` (the default) = other
    // add-ons are on sale across the guest site. `false` = the
    // public `/api/bookings/addons/config` endpoint returns an empty
    // catalog and every guest-facing add-ons surface shows the
    // "Add-ons are currently disabled" state.
    //
    // The default is `true` so a legacy settings doc without the
    // field never silently switches a hotel's revenue stream off.
    otherAddOnsEnabled: true,
    // Per IFS-01 (2026-11-20, decision #318): the hotel-wide in-room
    // feature switches for the intercom — the guest CHAT and the
    // intercom VOICE CALL. `true` (the default) = the feature is on.
    //
    // The defaults are `true` so a legacy settings doc without the
    // fields never silently switches a guest service off. Only an
    // explicit `false` disables one — the same rule the Other
    // Add-Ons master switch uses (OCT-M1 / decision #295).
    intercomChatEnabled: true,
    intercomCallsEnabled: true,
    // Per Addendum No. 1 (#13, 2026-12): separate public & corporate
    // online booking switches + optional maintenance notice.
    onlineBookingEnabled: true,
    corporateBookingEnabled: true,
    onlineBookingDisabledMessage: "",
    // Per Addendum No. 1 (#4, 2026-12): guest self-cancellation switch
    // on /my-booking (default true; staff cancellation always stays on).
    guestCancellationEnabled: true,
    // Per QA-2026-10-23 §3.2 (2026-10-25): the hotel-wide
    // bot-protection mode. `"turnstile"` (the default) = the bot gate
    // is ON for every public guest write endpoint. `"disabled"` = the
    // gate is open (a testing window).
    //
    // The default is `"turnstile"` so a legacy settings doc without the
    // field never silently opens every guest write endpoint.
    botProtectionMode: BOT_PROTECTION_MODE_DEFAULT,
    // The audit trail for a disabled gate: WHICH admin turned it off,
    // WHEN, and WHY. Written by the Settings → Environment Testing tab
    // and cleared when the gate is switched back on.
    botProtectionDisabledBy: "",
    botProtectionDisabledAt: "",
    botProtectionReason: "",
    // Hotel-wide outbound email toggle (`settings/hotelConfig.outboundEmailsEnabled`).
    // Defaults to `true` (emails enabled); setting to `false` pauses Resend delivery
    // cleanly during QA/Playwright runs without DLQ noise.
    outboundEmailsEnabled: true,
    outboundEmailsDisabledBy: "",
    outboundEmailsDisabledAt: "",
    outboundEmailsReason: ""
  });

  // Per IFS-01 (2026-11-20, decision #318): mirror the hotel-wide
  // voice-call switch into the ref the call-snapshot callback reads,
  // and drop an in-flight call the moment the hotel switches the
  // feature off.
  //
  // `clearCallRefsOnly` (not `cleanupAdminCall`) is deliberate: the
  // desk did not MISS that call — the feature was switched off — so
  // no "Call missed" system message is written to the guest's thread.
  useEffect(() => {
    const enabled = hotelConfig.intercomCallsEnabled !== false;
    intercomCallsEnabledRef.current = enabled;
    if (!enabled) {
      setIncomingCall(null);
      clearCallRefsOnly();
      adminPreviousCallRoomIdRef.current = null;
    }
  }, [hotelConfig.intercomCallsEnabled]);

  // Tracks whether the first `settings/websiteContent` snapshot
  // has been delivered. Used by the Branding tab to render a
  // skeleton for the asset previews instead of the static
  // fallback logo / "no asset yet" placeholder, which would
  // otherwise flash before the admin's custom upload is known
  // (more pronounced on mobile where the snapshot delivery
  // is slower). Set to `false` inside the `onSnapshot` callback
  // the first time the `websiteContent` case fires.
  const [websiteContentLoading, setWebsiteContentLoading] = useState(true);
  const [settingsLoading, setSettingsLoading] = useState(true);

  const [websiteContent, setWebsiteContent] = useState({
    homepage: {
      heroHeading: "Boutique Comfort in Bohol",
      heroSubtext: "Peaceful stays near tourist landmarks.",
      heroPhotoUrl: "",
      amenities: [
        { title: "Consistent comfort", description: "Quiet rooms, crisp linens, and the essentials guests expect every time.", icon: "bed", isEnabled: true },
        { title: "Easy city access", description: "A practical Tagbilaran base for tours, meetings, errands, and onward travel.", icon: "map", isEnabled: true },
        { title: "Warm front desk care", description: "Helpful support for arrivals, local questions, and small travel details.", icon: "users", isEnabled: true }
      ],
      featuredTypeValues: ["executive", "standard-double", "family"],
      services: [
        { title: "Tour Packages", description: "Ask our team for help arranging Bohol countryside tours, island plans, and local experiences.", icon: "palmtree", isEnabled: true },
        { title: "Car Rentals", description: "Coordinate simple transportation support for business trips, family errands, or day tours.", icon: "car", isEnabled: true }
      ],
      sparkRewards: {
        isEnabled: true,
        heading: "Stay often, feel known",
        description: "Join the loyalty program built for repeat guests, corporate travelers, and anyone who wants a smoother next stay.",
        perks: [
          { title: "Earn points on completed stays", description: "", icon: "sparkles", isEnabled: true },
          { title: "Member-only stay offers", description: "", icon: "tag", isEnabled: true },
          { title: "Request early check-in", description: "", icon: "clock", isEnabled: true }
        ]
      },
      sectionHeaders: {
        roomsEyebrow: "",
        roomsHeading: "",
        roomsSubtext: "",
        amenitiesEyebrow: "",
        amenitiesHeading: "",
        amenitiesSubtext: "",
        servicesEyebrow: "",
        servicesHeading: "",
        servicesSubtext: ""
      }
    },
    about: {
      heroHeading: "about us",
      heroPhotoUrl: "",
      missionStatement: "",
      visionStatement: "",
      hotelStory: ""
    },
    roomsCatalog: {
      heroEyebrow: "",
      heroHeading: "",
      heroSubtext: "",
      heroPhotoUrl: ""
    },
    contact: {
      heroEyebrow: "",
      heroHeading: "",
      heroSubtext: "",
      heroPhotoUrl: ""
    },
    notFound: {
      heroEyebrow: "",
      heroHeading: "",
      heroSubtext: "",
      heroPhotoUrl: ""
    },
    corporate: {
      heroEyebrow: "Curated hospitality for executive comfort",
      heroHeading: "Corporate Boardrooms",
      heroSubtext: "Flexible spaces.",
      heroPhotoUrl: "",
      perks: [
        { title: "Negotiated Rates", description: "Discounted room charges.", icon: "coins", isEnabled: true }
      ],
      // Rooms overview + retreat CTA copy. Empty strings in
      // the initial useState shape mean "use the shared
      // `DEFAULT_CORPORATE_PAGE_CONTENT` fallback" — populated
      // by the Settings editor on mount and by the one-time
      // Firestore backfill below.
      roomsOverviewEyebrow: "",
      roomsOverviewHeading: "",
      roomsOverviewDescription: "",
      retreatHeading: "",
      retreatDescription: "",
      retreatCtaLabel: ""
    },
    rewards: {
      heroEyebrow: "Loyalty Program",
      heroHeading: "Earn Every Stay",
      heroSubtext:
        "Join Spark Rewards and unlock a world of exclusive benefits and heartfelt hospitality. Experience the pinnacle of boutique comfort with personalized rewards tailored just for you.",
      heroPhotoUrl: ""
    },
    branding: {
      logoNavbar: "",
      logoNavbarOnDark: "",
      logoFooter: ""
    }
  });

  // Normalize a websiteContent snapshot from Firestore into the
  // complete shape consumers expect. Older documents that pre-date
  // the Branding feature (no `rewards` / `branding` / `about.heroHeading`
  // / `corporate.heroEyebrow` sub-objects) would otherwise replace
  // the full state with a partial object and crash every consumer
  // that reaches into `websiteContent.rewards.heroEyebrow`. Each
  // missing sub-object falls back to the seed value used above so
  // the Settings page renders and the guest app keeps its fallbacks.
  function mergeWebsiteContent(raw: Record<string, unknown> | null | undefined) {
    const seed = {
      homepage: {
        heroHeading: "Boutique Comfort in Bohol",
        heroSubtext: "Peaceful stays near tourist landmarks.",
        heroPhotoUrl: "",
        amenities: [
          { title: "Consistent comfort", description: "Quiet rooms, crisp linens, and the essentials guests expect every time.", icon: "bed", isEnabled: true },
          { title: "Easy city access", description: "A practical Tagbilaran base for tours, meetings, errands, and onward travel.", icon: "map", isEnabled: true },
          { title: "Warm front desk care", description: "Helpful support for arrivals, local questions, and small travel details.", icon: "users", isEnabled: true }
        ],
      featuredTypeValues: ["executive", "standard-double", "family"],
        services: [
          { title: "Tour Packages", description: "Ask our team for help arranging Bohol countryside tours, island plans, and local experiences.", icon: "palmtree", isEnabled: true },
          { title: "Car Rentals", description: "Coordinate simple transportation support for business trips, family errands, or day tours.", icon: "car", isEnabled: true }
        ],
        sparkRewards: {
          isEnabled: true,
          heading: "Stay often, feel known",
          description: "Join the loyalty program built for repeat guests, corporate travelers, and anyone who wants a smoother next stay.",
          perks: [
            { title: "Earn points on completed stays", description: "", icon: "sparkles", isEnabled: true },
            { title: "Member-only stay offers", description: "", icon: "tag", isEnabled: true },
            { title: "Request early check-in", description: "", icon: "clock", isEnabled: true }
          ]
        },
        sectionHeaders: {
          roomsEyebrow: "",
          roomsHeading: "",
          roomsSubtext: "",
          amenitiesEyebrow: "",
          amenitiesHeading: "",
          amenitiesSubtext: "",
          servicesEyebrow: "",
          servicesHeading: "",
          servicesSubtext: ""
        }
      },
      about: {
        heroHeading: "about us",
        heroPhotoUrl: "",
        missionStatement: "",
        visionStatement: "",
        hotelStory: ""
      },
      roomsCatalog: {
        heroEyebrow: "",
        heroHeading: "",
        heroSubtext: "",
        heroPhotoUrl: ""
      },
      contact: {
        heroEyebrow: "",
        heroHeading: "",
        heroSubtext: "",
        heroPhotoUrl: ""
      },
      notFound: {
        heroEyebrow: "",
        heroHeading: "",
        heroSubtext: "",
        heroPhotoUrl: ""
      },
    corporate: {
      heroEyebrow: "Curated hospitality for executive comfort",
      heroHeading: "Corporate Boardrooms",
      heroSubtext: "Flexible spaces.",
      heroPhotoUrl: "",
      // Seed the full set of perks (sourced from the shared
      // `DEFAULT_CORPORATE_PERKS` constant) so the Website
      // Content → Corporate page editor shows the same set
      // guests see on a fresh deploy. If a Firestore doc
      // already carries a `corporate.perks[]` it overrides
      // this seed below in the merge.
      perks: DEFAULT_CORPORATE_PERKS.map((p) => ({
        title: p.title,
        description: p.description,
        icon: p.icon,
        isEnabled: p.isEnabled !== false
      })),
      // Rooms overview + retreat CTA copy. Empty strings in
      // the initial useState shape mean "use the shared
      // `DEFAULT_CORPORATE_PAGE_CONTENT` fallback" — populated
      // by the Settings editor on mount and by the one-time
      // Firestore backfill below.
      roomsOverviewEyebrow: "",
      roomsOverviewHeading: "",
      roomsOverviewDescription: "",
      retreatHeading: "",
      retreatDescription: "",
      retreatCtaLabel: ""
    },
      rewards: {
        heroEyebrow: "Loyalty Program",
        heroHeading: "Earn Every Stay",
        heroSubtext:
          "Join Spark Rewards and unlock a world of exclusive benefits and heartfelt hospitality. Experience the pinnacle of boutique comfort with personalized rewards tailored just for you.",
        heroPhotoUrl: ""
      },
      branding: {
        logoNavbar: "",
        logoNavbarOnDark: "",
        logoFooter: ""
      }
    };
    if (!raw || typeof raw !== "object") return seed;
    const r = raw as Record<string, Record<string, unknown>>;
    const homepageRaw = (r.homepage as Record<string, unknown>) || {};
    const sparkRewardsRaw =
      homepageRaw.sparkRewards && typeof homepageRaw.sparkRewards === "object"
        ? (homepageRaw.sparkRewards as Record<string, unknown>)
        : null;
    return {
      homepage: {
        ...seed.homepage,
        ...homepageRaw,
        amenities: Array.isArray(homepageRaw.amenities)
          ? (homepageRaw.amenities as typeof seed.homepage.amenities)
          : seed.homepage.amenities,
        services: Array.isArray(homepageRaw.services)
          ? (homepageRaw.services as typeof seed.homepage.services)
          : seed.homepage.services,
        featuredTypeValues: (() => {
          const validTypeValues = roomTypes.length > 0 ? new Set(roomTypes.map((t) => t.value)) : null;
          const filterValid = (vals: string[]) =>
            validTypeValues ? vals.filter((v, i) => validTypeValues.has(v) && vals.indexOf(v) === i) : vals;
          // Prefer the new `featuredTypeValues` field. If absent
          // and the doc still carries the legacy
          // `featuredRoomIds` (pre-migration), map each id to its
          // room type via the `roomTypes` already loaded into
          // context, dedupe, and seed the new field. This is a
          // one-time migration — the next admin save writes the
          // new field and the old one is dropped.
          if (Array.isArray(homepageRaw.featuredTypeValues)) {
            return filterValid(
              (homepageRaw.featuredTypeValues as unknown[]).filter((v): v is string => typeof v === "string")
            );
          }
          if (Array.isArray(homepageRaw.featuredRoomIds) && roomTypes.length > 0) {
            const typeByValue = new Map(roomTypes.map((t) => [t.value, t.value]));
            const derived: string[] = [];
            for (const id of homepageRaw.featuredRoomIds as unknown[]) {
              if (typeof id !== "string") continue;
              const matched = rooms.find((r) => r.id === id);
              if (!matched) continue;
              const typeValue = typeByValue.get(matched.type);
              if (typeValue && !derived.includes(typeValue)) {
                derived.push(typeValue);
              }
            }
            if (derived.length > 0) return derived;
          }
          return filterValid(seed.homepage.featuredTypeValues);
        })(),
        sectionHeaders: {
          ...seed.homepage.sectionHeaders,
          ...((homepageRaw.sectionHeaders as Record<string, unknown>) || {})
        },
        sparkRewards: {
          ...seed.homepage.sparkRewards,
          ...(sparkRewardsRaw || {}),
          perks: Array.isArray(sparkRewardsRaw?.perks)
            ? (sparkRewardsRaw!.perks as typeof seed.homepage.sparkRewards.perks)
            : seed.homepage.sparkRewards.perks
        }
      },
      about: { ...seed.about, ...(r.about || {}) },
      roomsCatalog: { ...seed.roomsCatalog, ...(r.roomsCatalog || {}) },
      contact: { ...seed.contact, ...(r.contact || {}) },
      notFound: { ...seed.notFound, ...(r.notFound || {}) },
      corporate: {
        ...seed.corporate,
        ...(r.corporate || {}),
        perks: Array.isArray(r.corporate?.perks) ? r.corporate!.perks : seed.corporate.perks
      },
      rewards: { ...seed.rewards, ...(r.rewards || {}) },
      branding: { ...seed.branding, ...(r.branding || {}) }
    };
  }

  const [rewardsConfig, setRewardsConfig] = useState({
    pointsEnabled: true,
    earningMode: "per-spend",
    pointsPerBooking: 50,
    pointsPerHundred: 10,
    memberDiscountEnabled: true,
    memberDiscountPct: 10,
    pointsRedemptionRate: 100
  });

  // Per BR-08 (decision #238, 2026-10-14 — close-out): the
  // legacy flat-rate `ratePerPersonPerNight: number` +
  // `breakfastIncludesChildrenDefault: boolean` +
  // `silogItems[]` fields are deleted from the
  // `breakfastConfig` default state. The new meal-based
  // model reads the per-meal catalog from
  // `breakfastConfig.meals[]` (added in BR-02). The
  // Settings page writes the new shape; legacy code
  // paths that read `ratePerPersonPerNight` /
  // `silogItems` are gone.
  const [breakfastConfig, setBreakfastConfig] = useState<{
    isEnabled: boolean;
    meals: Array<{ id: string; name: string; description?: string; price: number; displayOrder?: number; isActive?: boolean }>;
    cutoffTime: string;
    cutoffTimezone: string;
    servedGraceMinutes: number;
    defaultIncludedBreakfastGuestsPerRoom?: number;
  }>({
    isEnabled: true,
    meals: [
      { id: "sl-1", name: "Tapsilog", description: "Beef tapa with garlic rice and fried egg.", price: 250, displayOrder: 1, isActive: true },
      { id: "sl-2", name: "Longsilog", description: "Sweet longaniza with garlic rice and fried egg.", price: 250, displayOrder: 2, isActive: true },
      { id: "sl-3", name: "Tocilog", description: "Sweet tocino with garlic rice and fried egg.", price: 250, displayOrder: 3, isActive: true }
    ],
    cutoffTime: "20:00",
    cutoffTimezone: "Asia/Manila",
    servedGraceMinutes: 15,
    defaultIncludedBreakfastGuestsPerRoom: 0
  });

  const [storeConfig, setStoreConfig] = useState<StoreConfig>({
    isEnabled: true,
    lowStockThreshold: 3,
    paymentMethods: [
      { method: "cod", label: "Cash on Delivery", isEnabled: true },
      { method: "add-to-bill", label: "Room Bill", isEnabled: true },
      { method: "gcash", label: "GCash Wallet", isEnabled: true, qrUrl: "", accountInfo: "" }
    ],
    useBookingPaymentMethods: false
  });

  const [seoSettings, setSeoSettings] = useState<import("@spark-inn/shared").SeoSettings>({
    draft: {
      metaDescription: config.metaDescription,
      priceRange: config.priceRange,
      ogImage: config.ogImage
    }
  });

  const [emailTriggers, setEmailTriggers] = useState<EmailTriggersMap>(() => normalizeEmailTriggersMap(null));

  // Subscribe to all settings documents from Firestore
  useEffect(() => {
    if (!currentUser) {
      setSettingsLoading(true);
      setWebsiteContentLoading(true);
      return;
    }
    setSettingsLoading(true);
    setWebsiteContentLoading(true);
    const settingsRef = collection(db, "settings");
    const unsubscribe = onSnapshot(
      settingsRef,
      (snapshot) => {
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          const docId = docSnap.id;
          switch (docId) {
            case "hotelConfig":
              setHotelConfig((prev) => ({ ...prev, ...(data as Partial<typeof hotelConfig>), discountScope: normalizeDiscountScope((data as Partial<typeof hotelConfig>)?.discountScope), paymentHoldWindowHours: normalizePaymentHoldWindowHours((data as Partial<typeof hotelConfig>)?.paymentHoldWindowHours), inFlowHoldMinutes: normalizeInFlowHoldMinutes((data as Partial<typeof hotelConfig>)?.inFlowHoldMinutes), vatConfig: normalizeVatConfig((data as Partial<typeof hotelConfig>)?.vatConfig), maxStayNights: resolveMaxStayNights((data as Partial<typeof hotelConfig>)?.maxStayNights), otherAddOnsEnabled: normalizeOtherAddOnsEnabled((data as Partial<typeof hotelConfig>)?.otherAddOnsEnabled), intercomChatEnabled: normalizeIntercomChatEnabled((data as Partial<typeof hotelConfig>)?.intercomChatEnabled), intercomCallsEnabled: normalizeIntercomCallsEnabled((data as Partial<typeof hotelConfig>)?.intercomCallsEnabled), onlineBookingEnabled: normalizeOnlineBookingEnabled((data as Partial<typeof hotelConfig>)?.onlineBookingEnabled), corporateBookingEnabled: normalizeCorporateBookingEnabled((data as Partial<typeof hotelConfig>)?.corporateBookingEnabled), onlineBookingDisabledMessage: normalizeOnlineBookingDisabledMessage((data as Partial<typeof hotelConfig>)?.onlineBookingDisabledMessage), guestCancellationEnabled: normalizeGuestCancellationEnabled((data as Partial<typeof hotelConfig>)?.guestCancellationEnabled), botProtectionMode: normalizeBotProtectionMode((data as Partial<typeof hotelConfig>)?.botProtectionMode), botProtectionDisabledBy: String((data as Partial<typeof hotelConfig>)?.botProtectionDisabledBy || ""), botProtectionDisabledAt: String((data as Partial<typeof hotelConfig>)?.botProtectionDisabledAt || ""), botProtectionReason: String((data as Partial<typeof hotelConfig>)?.botProtectionReason || ""), outboundEmailsEnabled: (data as Partial<typeof hotelConfig>)?.outboundEmailsEnabled !== false, outboundEmailsDisabledBy: String((data as Partial<typeof hotelConfig>)?.outboundEmailsDisabledBy || ""), outboundEmailsDisabledAt: String((data as Partial<typeof hotelConfig>)?.outboundEmailsDisabledAt || ""), outboundEmailsReason: String((data as Partial<typeof hotelConfig>)?.outboundEmailsReason || "") })); // Per DSC-01..05 (2026-08-01, per CVQ-06): always normalize the incoming scope so legacy settings without the field (or a partial scope object) hydrate to the broad default. The Settings tab is the only editor; the source of truth is `settings/hotelConfig.discountScope`. // Per PEX-01 (2026-08-01): always normalize the incoming window so legacy settings (or values outside the admin-allowed 1..72h range) hydrate to the 24h default. The per-booking `holdExpiresAt` is the only field the rest of the system reads; the Settings window is just the input. // Per VAT-01 (2026-10-12): always normalize the incoming `vatConfig` so legacy settings without the field hydrate to the BIR-compliant default (`enabled: true`); the 12% breakdown keeps showing everywhere until the admin opts out via the Settings → Discounts tab Tax card. // Per OCT-M1 (2026-10-20, decision #295): always normalize the incoming `otherAddOnsEnabled` so a legacy doc without the field hydrates to `true` and a hand-edited `"false"` string is read as the boolean it spells. // Per QA-2026-10-23 §3.2 (2026-10-25): always normalize the incoming `botProtectionMode` so a legacy doc without the field hydrates to `"turnstile"` (the bot gate ON) and a hand-edited typo never opens the gate. // The three audit fields are mirrored explicitly so the admin state mirrors the doc exactly — a doc that no longer carries them (the gate was switched back on) hydrates to an EMPTY audit trail instead of keeping the previous window's values.
              break;
            case "websiteContent":
              setWebsiteContent(mergeWebsiteContent(data as Record<string, unknown>));
              setWebsiteContentLoading(false);
              break;
            case "rewardsConfig":
              // Legacy source-shape note: case "rewardsConfig": setRewardsConfig(data as typeof rewardsConfig)
              setRewardsConfig((prev) => ({ ...prev, ...(data as Partial<typeof rewardsConfig>) }));
              break;
            case "breakfastConfig":
              setBreakfastConfig((prev) => ({ ...prev, ...(data as Partial<typeof breakfastConfig>) }));
              break;
            case "storeConfig":
              setStoreConfig((prev) => ({ ...prev, ...(data as Partial<typeof storeConfig>) }));
              break;
            case "seo":
              setSeoSettings((prev) => ({ ...prev, ...(data as import("@spark-inn/shared").SeoSettings) }));
              break;
            case "emailTriggers":
              setEmailTriggers(normalizeEmailTriggersMap((data as { triggers?: unknown })?.triggers));
              break;
          }
        });
        setSettingsLoading(false);
        setWebsiteContentLoading(false);
      },
      (error) => {
        console.error("Error listening to settings collection:", error);
        setSettingsLoading(false);
        setWebsiteContentLoading(false);
      }
    );
    return unsubscribe;
  }, [currentUser]);

  const updateSettings = async (section: string, data: any) => {
    try {
      const docRef = doc(db, "settings", section);
      // Per OCT-H5 (2026-10-20, decision #283): strip
      // `undefined`-valued keys before the write. The Firestore SDK
      // throws `Unsupported field value: undefined` on them (the app
      // never sets `ignoreUndefinedProperties`), and because the
      // offending key sits inside a larger payload, ONE bad key made
      // EVERY save of that section fail. `null` is preserved — it is
      // a legal Firestore value.
      await setDoc(docRef, stripUndefinedValues(data), { merge: true });
      // The public site caches `settings/websiteContent` +
      // `settings/hotelConfig` for 5 minutes per returning visitor.
      // Bump the cross-tab invalidation key so a parallel guest tab
      // refetches the new value immediately (see
      // `bustPublicSiteContentCache` in `shared/utils/publicSiteCache.ts`).
      if (section === "websiteContent" || section === "hotelConfig") {
        bustPublicSiteContentCache();
      }
      return true;
    } catch (error) {
      console.error(`Error updating ${section}:`, error);
      notify.error("Failed to save settings", error instanceof Error ? error.message : "Unknown error");
      return false;
    }
  };

  // One-time corporate backfill. Runs once per admin session
  // (gated by a ref) after the initial Firestore snapshot delivers
  // `websiteContent`. For each of the 9 corporate text fields that
  // is empty (`""` or missing), write the corresponding value from
  // `DEFAULT_CORPORATE_PAGE_CONTENT` to
  // `settings/websiteContent.corporate` via the existing
  // `updateSettings` (which uses `setDoc(..., { merge: true })`).
  //
  // Why: the new text fields added in `feat/corporate-content-editable`
  // would otherwise rely on the guest app's `||` fallback forever.
  // Backfilling once on first admin load locks the page to the
  // same copy the deploy-time fallback provides, so the admin
  // editor and the guest site agree without a manual save.
  // Idempotent — subsequent loads see the backfilled values and
  // the `if (!corporate.X)` check short-circuits, so no extra
  // writes happen. The ref prevents re-runs when `websiteContent`
  // updates for unrelated reasons (e.g. any other settings doc
  // changes).
  //
  // `corporate.heroPhotoUrl` is intentionally NOT backfilled.
  // Unlike text, the photo URL has a binary "no custom upload"
  // semantic: the guest app's `pickString` falls back to the
  // static `corporateHeroImage` in `data/homepage.ts` when the
  // Firestore value is empty. Persisting the default URL into
  // Firestore would (a) undo the admin's Reset action on the
  // very next dashboard load, and (b) freeze the hero image
  // to whatever URL was in `DEFAULT_CORPORATE_PAGE_CONTENT.hero
  // .photoUrl` at the moment of first load — preventing future
  // edits to the static `corporateHeroImage` from ever reaching
  // the public site. The admin editor's pre-population still
  // works because `mergeWebsiteContent` keeps the in-editor
  // `heroPhotoUrl` field empty when no custom upload exists.
  const hasBackfilledCorporateRef = useRef(false);
  useEffect(() => {
    if (!currentUser || currentUser.role !== "admin") return;
    if (hasBackfilledCorporateRef.current) return;
    // Wait until the initial Firestore snapshot has delivered
    // `websiteContent` with at least the homepage sub-object
    // (the seed guarantees this is always present).
    if (!websiteContent || !websiteContent.homepage) return;
    const corporate = websiteContent.corporate;
    if (!corporate) {
      hasBackfilledCorporateRef.current = true;
      return;
    }
    const updates: Record<string, string> = {};
    if (!corporate.heroEyebrow) updates.heroEyebrow = DEFAULT_CORPORATE_PAGE_CONTENT.hero.eyebrow;
    if (!corporate.heroHeading) updates.heroHeading = DEFAULT_CORPORATE_PAGE_CONTENT.hero.heading;
    if (!corporate.heroSubtext) updates.heroSubtext = DEFAULT_CORPORATE_PAGE_CONTENT.hero.subtext;
    if (!corporate.roomsOverviewEyebrow) updates.roomsOverviewEyebrow = DEFAULT_CORPORATE_PAGE_CONTENT.roomsOverview.eyebrow;
    if (!corporate.roomsOverviewHeading) updates.roomsOverviewHeading = DEFAULT_CORPORATE_PAGE_CONTENT.roomsOverview.heading;
    if (!corporate.roomsOverviewDescription) updates.roomsOverviewDescription = DEFAULT_CORPORATE_PAGE_CONTENT.roomsOverview.description;
    if (!corporate.retreatHeading) updates.retreatHeading = DEFAULT_CORPORATE_PAGE_CONTENT.retreat.heading;
    if (!corporate.retreatDescription) updates.retreatDescription = DEFAULT_CORPORATE_PAGE_CONTENT.retreat.description;
    if (!corporate.retreatCtaLabel) updates.retreatCtaLabel = DEFAULT_CORPORATE_PAGE_CONTENT.retreat.ctaLabel;
    hasBackfilledCorporateRef.current = true;
    if (Object.keys(updates).length > 0) {
      void updateSettings("websiteContent", { corporate: updates });
    }
  }, [websiteContent, updateSettings, currentUser]);

  // Payment Methods State — sourced from
  // `settings/hotelConfig.paymentMethods[]`. Per
  // `plan/features/SETTINGS.md §Payment Methods` the booking payment
  // list is a fully dynamic admin-managed array. The admin can add,
  // remove, reorder, enable/disable, and edit any method — including
  // "Pay at Hotel" which is just another method (no separate global
  // `payAtHotelEnabled` flag anymore). QR images live in Firebase
  // Storage at `assets/payment-methods/{method}/{fileName}` (public
  // read, staff write — see `firebase/storage.rules`).
  //
  // One-time read migration: if the doc carries the legacy
  // `bookingPaymentMethods` key (the pre-feature field name) and no
  // `paymentMethods` key, the entries are reshaped in place:
  //   - `accountInfo` (single free-text field) → split into
  //     `accountName` (first line) + `accountNumber` (the rest, or
  //     empty when only one line). If the new field is already
  //     present on the entry, the legacy value is dropped (avoids
  //     silent data loss when the admin typed one and the code split
  //     it the other way).
  //   - default `label` to the method key when missing
  //   - default `qrUrl` to "" when missing
  //   - default `isEnabled` to true when missing
  // The reshaped array is then written back via
  // `setDoc(..., { paymentMethods: reshaped }, { merge: true })`.
  // The legacy `bookingPaymentMethods` key is left in place on the
  // doc — Firestore `merge: true` cannot remove fields, and the
  // few KB of dead data are harmless. The migration is gated by a
  // ref so it runs at most once per session and is idempotent.
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodConfig[]>(() => [
    { method: "gcash", label: "GCash", accountName: "Spark Inn Hotel Corp", accountNumber: "0917-000-0000", qrUrl: "", isEnabled: true, showInStore: true, showInCorporate: true },
    { method: "bank", label: "Bank Transfer", accountName: "BDO", accountNumber: "00-000-000", qrUrl: "", isEnabled: true, showInStore: true, showInCorporate: true },
    { method: "paypal", label: "PayPal", accountName: "paypal@sparkinn.com", accountNumber: "", qrUrl: "", isEnabled: true, showInStore: true, showInCorporate: false },
    { method: "pay-at-hotel", label: "Pay at Hotel", accountName: "", accountNumber: "", qrUrl: "", isEnabled: true, showInStore: false, showInCorporate: false },
    { method: "cod", label: "Cash on Delivery", accountName: "", accountNumber: "", qrUrl: "", isEnabled: false, showInStore: true, showInCorporate: false },
    { method: "add-to-bill", label: "Add to Room Bill", accountName: "", accountNumber: "", qrUrl: "", isEnabled: false, showInStore: true, showInCorporate: false }
  ]);

  // Per NBS-04 (2026-07-31): booking sources are admin-editable in
  // Settings. The seed list is `DEFAULT_BOOKING_SOURCES` (the existing
  // 5 + "agoda" per CVQ-08). `online` / `walk-in` / `corporate` are
  // system-assigned (`selectableAtFrontDesk: false`) and never appear
  // in the New Booking modal's source selector. The first-time loader
  // mirrors the paymentMethods pattern: a one-time backfill appends
  // any missing seed entries to the persisted list and re-writes the
  // array (idempotent, gated by a `useRef`).
  const [bookingSources, setBookingSources] = useState<BookingSourceConfig[]>(() => DEFAULT_BOOKING_SOURCES);

  const hasMigratedPaymentMethodsRef = useRef(false);
  const hasMigratedBookingSourcesRef = useRef(false);

  const normalizePaymentMethodConfig = (entry: any): PaymentMethodConfig => {
    const method = typeof entry?.method === "string" ? entry.method.trim() : "";
    const label = typeof entry?.label === "string" && entry.label.trim() ? entry.label.trim() : method;
    const accountInfo = typeof entry?.accountInfo === "string" ? entry.accountInfo : "";
    const explicitName = typeof entry?.accountName === "string" ? entry.accountName : "";
    const explicitNumber = typeof entry?.accountNumber === "string" ? entry.accountNumber : "";
    let accountName = explicitName;
    let accountNumber = explicitNumber;
    if (!explicitName && !explicitNumber && accountInfo) {
      const [firstLine, ...rest] = accountInfo.split("\n");
      accountName = (firstLine || "").trim();
      accountNumber = rest.join("\n").trim();
    }
    return {
      method,
      label,
      accountName,
      accountNumber,
      qrUrl: typeof entry?.qrUrl === "string" ? entry.qrUrl : "",
      isEnabled: entry?.isEnabled !== false,
      showInStore: typeof entry?.showInStore === "boolean"
        ? entry.showInStore
        : method === "pay-at-hotel"
          ? false
          : method === "cod" || method === "add-to-bill"
            ? true
            : undefined,
      showInCorporate: typeof entry?.showInCorporate === "boolean"
        ? entry.showInCorporate
        : method === "pay-at-hotel" || method === "cod" || method === "add-to-bill"
          ? false
          : undefined,
      requireReferenceNumber: typeof entry?.requireReferenceNumber === "boolean"
        ? entry.requireReferenceNumber
        : true
    };
  };

  useEffect(() => {
    if (!currentUser) return;
    if (hasMigratedPaymentMethodsRef.current) return;
    const raw = (hotelConfig as Record<string, unknown>) || {};
    const next = raw.paymentMethods;
    const legacy = raw.bookingPaymentMethods;
    if (!Array.isArray(next) && Array.isArray(legacy)) {
      const reshaped: PaymentMethodConfig[] = (legacy as any[]).map(normalizePaymentMethodConfig);
      hasMigratedPaymentMethodsRef.current = true;
      setPaymentMethods(reshaped);
      // Write the new shape. The legacy `bookingPaymentMethods` key
      // is intentionally left in place — see the comment above.
      void updateSettings("hotelConfig", { paymentMethods: reshaped });
      return;
    }
    if (Array.isArray(next)) {
      setPaymentMethods((next as any[]).map(normalizePaymentMethodConfig));
      hasMigratedPaymentMethodsRef.current = true;
    }
  }, [hotelConfig, currentUser, updateSettings]);

  // One-shot backfill for protected payment methods. Deployments
  // that configured their `paymentMethods[]` before "Pay at Hotel"
  // was added to the default seed (per the 2026-07-01 `feature/
  // payment-methods` rollout) do not have a `pay-at-hotel` entry
  // and would silently lose the walk-in default on the next
  // admin load. This effect appends the default entry to any
  // existing array that is missing it, then persists via merged
  // `setDoc`. Gated by `hasBackfilledProtectedPaymentMethodsRef`
  // so it runs at most once per session and is idempotent.
  //
  // IMPORTANT — depends on `hotelConfig`, NOT on the
  // `paymentMethods` state. The `paymentMethods` state is seeded
  // with the legacy 4-method default (which already includes
  // `pay-at-hotel`), so a useEffect that reads from it would
  // see "nothing missing" on the very first render and close
  // the ref gate BEFORE the Firestore snapshot arrives. By the
  // time the snapshot replaces the state with the actual
  // Firestore data (e.g. `[gcash, paypal]` for a deployment
  // that was configured before `pay-at-hotel` existed), the ref
  // is already `true` and the backfill never runs. Reading
  // `hotelConfig.paymentMethods` directly avoids the seed
  // pollution — the effect only fires once the real Firestore
  // data has loaded.
  //
  // Only `pay-at-hotel` is backfilled — `maya` and `bank` are
  // NOT, so an admin who previously removed them keeps their
  // decision. To add more backfill entries, add to the
  // `PROTECTED_PAYMENT_METHODS` array in `shared/constants` AND
  // extend the `BACKFILL_DEFAULTS` map below.
  const hasBackfilledProtectedPaymentMethodsRef = useRef(false);
  const BACKFILL_DEFAULTS: Record<ProtectedPaymentMethod, PaymentMethodConfig> = {
    "pay-at-hotel": {
      method: "pay-at-hotel",
      label: "Pay at Hotel",
      accountName: "",
      accountNumber: "",
      qrUrl: "",
      isEnabled: true,
      showInStore: false,
      showInCorporate: false
    },
    "add-to-bill": {
      method: "add-to-bill",
      label: "Add to Room Bill",
      accountName: "",
      accountNumber: "",
      qrUrl: "",
      isEnabled: false,
      showInStore: true,
      showInCorporate: false
    }
  };
  const STORE_PAYMENT_BACKFILL_DEFAULTS: Record<string, PaymentMethodConfig> = {
    cod: {
      method: "cod",
      label: "Cash on Delivery",
      accountName: "",
      accountNumber: "",
      qrUrl: "",
      isEnabled: false,
      showInStore: true,
      showInCorporate: false
    }
  };
  // Per WPM-04 (2026-07-31): the walk-in modal used to hardcode `card`
  // as one of three options. After WPM-01 it sources the list from
  // `settings/hotelConfig.paymentMethods[]`. The hotel takes cards
  // (CVQ-07), so the `card` method must exist under Settings or the
  // desk silently loses the option on the day WPM lands. This is NOT
  // a protected method (the admin can delete it) and NOT store-only —
  // it is a staff-onsite tender, which is its own backfill category.
  // Existing records are safe either way: the legacy labels render
  // historical `card` bookings as "Credit Card" without this backfill.
  const STAFF_ONSITE_TENDER_BACKFILL_DEFAULTS: Record<string, PaymentMethodConfig> = {
    card: {
      method: "card",
      label: "Credit Card",
      accountName: "",
      accountNumber: "",
      qrUrl: "",
      isEnabled: true,
      showInStore: false,
      showInCorporate: false
    }
  };
  useEffect(() => {
    if (!currentUser) return;
    if (hasBackfilledProtectedPaymentMethodsRef.current) return;
    const raw = (hotelConfig as Record<string, unknown>) || {};
    const persisted = raw.paymentMethods;
    if (!Array.isArray(persisted)) return; // wait for the Firestore snapshot
    const missingProtected = PROTECTED_PAYMENT_METHODS.filter(
      (key) => !persisted.some((p: unknown) => typeof (p as { method?: unknown })?.method === "string" && (p as { method: string }).method === key)
    );
    const missingStore = Object.keys(STORE_PAYMENT_BACKFILL_DEFAULTS).filter(
      (key) => !persisted.some((p: unknown) => typeof (p as { method?: unknown })?.method === "string" && (p as { method: string }).method === key)
    );
    const missingStaffOnsite = Object.keys(STAFF_ONSITE_TENDER_BACKFILL_DEFAULTS).filter(
      (key) => !persisted.some((p: unknown) => typeof (p as { method?: unknown })?.method === "string" && (p as { method: string }).method === key)
    );
    if (missingProtected.length === 0 && missingStore.length === 0 && missingStaffOnsite.length === 0) {
      hasBackfilledProtectedPaymentMethodsRef.current = true;
      return;
    }
    const next = [
      ...persisted,
      ...missingProtected.map((key) => BACKFILL_DEFAULTS[key]),
      ...missingStore.map((key) => STORE_PAYMENT_BACKFILL_DEFAULTS[key]),
      ...missingStaffOnsite.map((key) => STAFF_ONSITE_TENDER_BACKFILL_DEFAULTS[key])
    ];
    hasBackfilledProtectedPaymentMethodsRef.current = true;
    setPaymentMethods((next as any[]).map(normalizePaymentMethodConfig));
    void updateSettings("hotelConfig", { paymentMethods: next });
  }, [hotelConfig, currentUser, updateSettings]);

  // Per NBS-04 (2026-07-31): booking sources backfill. On first admin
  // load, if `settings/hotelConfig.bookingSources[]` is missing or
  // shorter than the seed list, append the missing seed entries and
  // re-write the array. Idempotent, gated by a `useRef` so it runs
  // at most once per session. Does NOT downgrade entries an admin
  // already removed — append-only.
  useEffect(() => {
    if (!currentUser) return;
    if (hasMigratedBookingSourcesRef.current) return;
    const raw = (hotelConfig as Record<string, unknown>) || {};
    const persisted = raw.bookingSources;
    if (!Array.isArray(persisted)) return; // wait for the Firestore snapshot
    const missing = DEFAULT_BOOKING_SOURCES.filter(
      (seed) => !persisted.some((p: unknown) => typeof (p as { source?: unknown })?.source === "string" && (p as { source: string }).source === seed.source)
    );
    if (missing.length === 0) {
      hasMigratedBookingSourcesRef.current = true;
      return;
    }
    const next = [...persisted, ...missing];
    hasMigratedBookingSourcesRef.current = true;
    setBookingSources(next.map((entry: any) => normalizeBookingSourceConfig(entry)));
    void updateSettings("hotelConfig", { bookingSources: next });
  }, [hotelConfig, currentUser, updateSettings]);

  const normalizeBookingSourceConfig = (entry: any): BookingSourceConfig => {
    const source = typeof entry?.source === "string" ? entry.source.trim() : "";
    const label = typeof entry?.label === "string" && entry.label.trim() ? entry.label.trim() : source;
    const isEnabled = typeof entry?.isEnabled === "boolean" ? entry.isEnabled : true;
    const selectableAtFrontDesk = typeof entry?.selectableAtFrontDesk === "boolean"
      ? entry.selectableAtFrontDesk
      : !PROTECTED_BOOKING_SOURCES.includes(source as ProtectedBookingSource);
    return { source, label, isEnabled, selectableAtFrontDesk };
  };

  const persistBookingSources = async (next: BookingSourceConfig[]) => {
    const previous = bookingSources;
    setBookingSources(next);
    try {
      const success = await updateSettings("hotelConfig", {
        bookingSources: next,
        updatedAt: serverTimestamp()
      });
      if (!success) throw new Error("The booking source changes were not saved.");
    } catch (error) {
      setBookingSources(previous);
      throw error;
    }
  };

  const addBookingSource = async (config: BookingSourceConfig) => {
    const normalized = normalizeBookingSourceConfig(config);
    if (bookingSources.some((s) => s.source === normalized.source)) {
      throw new Error(`A booking source with key "${normalized.source}" already exists.`);
    }
    await persistBookingSources([...bookingSources, normalized]);
  };

  const updateBookingSource = async (source: string, updates: Partial<Omit<BookingSourceConfig, "source">>) => {
    const next = bookingSources.map((s) =>
      s.source === source ? { ...s, ...updates, source: s.source } : s
    );
    await persistBookingSources(next);
  };

  const reorderBookingSources = async (next: BookingSourceConfig[]) => {
    // Same shape as `reorderPaymentMethods` — caller passes the new
    // full array in the desired order; we just persist. The Settings
    // UI is responsible for enforcing the "up arrow disabled on first
    // row, down arrow disabled on last row" rule.
    await persistBookingSources(next);
  };

  const deleteBookingSource = async (source: string) => {
    // Per NBS-05: protected sources cannot be deleted. `online` /
    // `walk-in` / `corporate` are written by server code paths and
    // deleting any of them breaks booking creation outright.
    if (PROTECTED_BOOKING_SOURCES.includes(source as ProtectedBookingSource)) {
      throw new Error(`"${source}" is a protected booking source and cannot be deleted.`);
    }
    // Also block deletion if any booking uses the source (second
    // line of defense, same posture as `deletePaymentMethod`).
    const attached = bookings.filter((b) => b.source === source);
    if (attached.length > 0) {
      throw new Error(
        `${attached.length} booking${attached.length === 1 ? "" : "s"} reference this source. Reassign those bookings or disable this source instead.`
      );
    }
    await persistBookingSources(bookingSources.filter((s) => s.source !== source));
  };

  const persistPaymentMethods = async (next: PaymentMethodConfig[]) => {
    const sanitized = next.map((method) => {
      const clean: PaymentMethodConfig = {
        method: method.method,
        label: method.label,
        accountName: method.accountName,
        accountNumber: method.accountNumber,
        qrUrl: method.qrUrl,
        isEnabled: method.isEnabled
      };
      if (typeof method.showInStore === "boolean") clean.showInStore = method.showInStore;
      if (typeof method.showInCorporate === "boolean") clean.showInCorporate = method.showInCorporate;
      if (typeof method.requireReferenceNumber === "boolean") clean.requireReferenceNumber = method.requireReferenceNumber;
      return clean;
    });
    setPaymentMethods(sanitized);
    try {
      await updateSettings("hotelConfig", { paymentMethods: sanitized });
    } catch (error) {
      console.error("Failed to save payment methods:", error);
      notify.error("Failed to save payment methods", error instanceof Error ? error.message : "Unknown error");
    }
  };

  const addPaymentMethod = async (config: PaymentMethodConfig) => {
    const normalized: PaymentMethodConfig = {
      method: config.method.trim(),
      label: config.label.trim(),
      accountName: config.accountName.trim(),
      accountNumber: config.accountNumber.trim(),
      qrUrl: config.qrUrl,
      isEnabled: config.isEnabled,
      showInStore: config.showInStore,
      showInCorporate: config.showInCorporate,
      requireReferenceNumber: config.requireReferenceNumber
    };
    if (!normalized.method) {
      notify.error("Cannot add payment method", "Method key is required.");
      return;
    }
    if (paymentMethods.some((p) => p.method === normalized.method)) {
      notify.error("Method key already exists", `A payment method with key "${normalized.method}" is already configured.`);
      return;
    }
    await persistPaymentMethods([...paymentMethods, normalized]);
  };

  const updatePaymentMethod = async (method: string, updates: Partial<PaymentMethodConfig>) => {
    const next = paymentMethods.map((p) => (p.method === method ? { ...p, ...updates, method: p.method } : p));
    await persistPaymentMethods(next);
  };

  const reorderPaymentMethods = async (next: PaymentMethodConfig[]) => {
    await persistPaymentMethods(next);
  };

  // Count bookings that reference a given payment method key so
  // the admin UI can block deletion with a clear message. One-shot
  // `getDocs` — not subscribed, since the count is only read when
  // the admin clicks Delete.
  const countBookingsUsingPaymentMethod = async (method: string): Promise<number> => {
    try {
      const match = query(collection(db, "bookings"), where("paymentMethod", "==", method));
      const snap = await getDocs(match);
      return snap.size;
    } catch (error) {
      console.error("Failed to count bookings for payment method:", error);
      return 0;
    }
  };

  // Best-effort Storage cleanup of the QR for a given method. The
  // listing catches every file under
  // `assets/payment-methods/{method}/`. Failures are non-fatal —
  // the file just becomes orphaned.
  const deletePaymentMethodQrStorage = async (method: string) => {
    try {
      const folderRef = storageRef(storage, `assets/payment-methods/${method}`);
      const listed = await listAll(folderRef);
      await Promise.all(listed.items.map((item) => deleteObject(item).catch(() => undefined)));
    } catch (storageErr) {
      console.warn(`Storage cleanup for payment method ${method} QR skipped:`, storageErr);
    }
  };

  const deletePaymentMethod = async (method: string) => {
    // Defense-in-depth: protected methods (currently `pay-at-hotel`)
    // cannot be deleted at all, regardless of how many bookings
    // reference them. The UI hides the Delete button for these
    // methods; this guard catches any future code path that calls
    // `deletePaymentMethod` directly (e.g. a bulk import, a
    // devtools session, etc.). See `PROTECTED_PAYMENT_METHODS` in
    // `shared/constants` for the full list and rationale.
    if ((PROTECTED_PAYMENT_METHODS as readonly string[]).includes(method)) {
      notify.error(
        "Cannot delete payment method",
        `"${method}" is required and cannot be removed. Use the on/off toggle to hide it from guests.`
      );
      return;
    }
    const bookingCount = await countBookingsUsingPaymentMethod(method);
    if (bookingCount > 0) {
      notify.error(
        "Cannot delete payment method",
        `${bookingCount} ${bookingCount === 1 ? "booking references" : "bookings reference"} "${method}". Reassign or close those bookings first.`
      );
      return;
    }
    await deletePaymentMethodQrStorage(method);
    await persistPaymentMethods(paymentMethods.filter((p) => p.method !== method));
  };

  // Per `plan/features/SETTINGS.md §Payment Methods` — upload (or
  // replace) a QR code image for a single payment method. Compresses
  // client-side via `compressImageFile` (PNG, max 800x800, quality
  // 0.9 — QR codes are sharp monochrome and JPEG artifacts destroy
  // scannability, so the default JPEG path is explicitly overridden).
  // The download URL is written into
  // `settings/hotelConfig.paymentMethods[i].qrUrl` via merged
  // `setDoc`. The previous QR is best-effort deleted from Storage.
  // Per MBUX-04 (decision #256, 2026-10-15): upload the optional
  // thumbnail for one breakfast meal.
  //
  // Deliberately does NOT write Firestore. The Settings meal editor
  // owns the catalog row, so the URL is returned to the caller, which
  // merges it into the local meal state and saves through the ordinary
  // `handleSaveBreakfast` path. That keeps one writer for the catalog
  // (no second code path that can bypass `BreakfastConfigSchema`) and
  // keeps the Zod strip behaviour I had to fix in one place.
  //
  // Shape follows `uploadPaymentMethodQr`: compress -> upload ->
  // resolve download URL -> best-effort delete of the superseded
  // object. The delete is AFTER a successful upload, so a failed
  // upload never leaves the meal pointing at a deleted file.
  const uploadBreakfastMealImage = async (
    mealId: string,
    file: File
  ): Promise<{ success: boolean; error?: string; url?: string }> => {
    if (!BREAKFAST_MEAL_IMAGE_ACCEPTED_TYPES.includes(file.type)) {
      const err = "Choose a JPEG, PNG, or WebP image.";
      notify.error("Upload failed", err);
      return { success: false, error: err };
    }
    if (file.size > MAX_BREAKFAST_MEAL_IMAGE_BYTES) {
      const err = `Image must be smaller than ${Math.round(MAX_BREAKFAST_MEAL_IMAGE_BYTES / 1024 / 1024)} MB.`;
      notify.error("Upload failed", err);
      return { success: false, error: err };
    }
    try {
      // Re-encode to JPEG at 1200x1200 / q0.82. The guest menu strip
      // renders a small 4:3 thumbnail, so 1200px is already generous
      // and keeps the download light on a phone connection.
      const compressed = await compressImageFile(file, {
        maxWidth: 1200,
        maxHeight: 1200,
        quality: 0.82
      });
      const safeName = compressed.file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const fileRef = storageRef(storage, `breakfast-meals/${mealId}/${Date.now()}-${safeName}`);
      await uploadBytes(fileRef, compressed.file);
      const url = await getDownloadURL(fileRef);
      // Per OCT-H10 (2026-10-20, decision #284): the success toast
      // moved to the CALLER. The upload alone is not the outcome the
      // admin cares about — the catalog row must also be repointed
      // and PERSISTED. Toasting here announced "Meal image uploaded"
      // before the write even happened, which is exactly the
      // "looks saved but the guest still sees no photo" failure the
      // audit flagged. The caller toasts only after the row is
      // safely in Firestore.
      return { success: true, url };
    } catch (uploadErr) {
      const err = uploadErr instanceof Error ? uploadErr.message : "Unable to upload the image.";
      notify.error("Upload failed", err);
      return { success: false, error: err };
    }
  };

  // Per MBUX-04: delete a meal's superseded thumbnail. Callers pass
  // the PREVIOUS url and only invoke this once the catalog row already
  // points at the replacement (or no longer points at any image), so
  // the guest menu can never be left referencing a deleted object.
  // Best-effort: a Storage failure logs and is swallowed, because the
  // orphaned object is a cleanup nit, not a broken booking path.
  const removeBreakfastMealImage = async (
    mealId: string,
    previousUrl: string
  ): Promise<{ success: boolean; error?: string }> => {
    if (!previousUrl) return { success: true };
    try {
      await deleteObject(storageRef(storage, previousUrl));
      return { success: true };
    } catch (storageErr) {
      console.warn(`Storage delete for previous meal image ${previousUrl} skipped:`, storageErr);
      return { success: true };
    }
  };

  const uploadPaymentMethodQr = async (
    method: string,
    file: File
  ): Promise<{ success: boolean; error?: string; url?: string }> => {
    const target = paymentMethods.find((p) => p.method === method);
    if (!target) {
      const err = `Unknown payment method: ${method}`;
      notify.error("Upload failed", err);
      return { success: false, error: err };
    }
    if (!file.type.startsWith("image/")) {
      const err = "Please choose an image file.";
      notify.error("Upload failed", err);
      return { success: false, error: err };
    }
    if (file.size > MAX_PAYMENT_METHOD_QR_BYTES) {
      const err = `Image must be smaller than ${Math.round(MAX_PAYMENT_METHOD_QR_BYTES / 1024 / 1024)} MB.`;
      notify.error("File too large", err);
      return { success: false, error: err };
    }
    const previousUrl = target.qrUrl;
    try {
      const compressed = await compressImageFile(file, {
        maxWidth: 800,
        maxHeight: 800,
        quality: 0.9,
        mimeType: "image/png"
      });
      const safeName = compressed.file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const path = `assets/payment-methods/${method}/${Date.now()}-${safeName}`;
      const fileRef = storageRef(storage, path);
      await uploadBytes(fileRef, compressed.file);
      const url = await getDownloadURL(fileRef);
      await updatePaymentMethod(method, { qrUrl: url });
      if (previousUrl) {
        try {
          await deleteObject(storageRef(storage, previousUrl));
        } catch (storageErr) {
          console.warn(`Storage delete for previous QR ${previousUrl} skipped:`, storageErr);
        }
      }
      notify.success("QR uploaded", `${target.label} QR code updated.`);
      return { success: true, url };
    } catch (error) {
      console.error("Error uploading payment method QR:", error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to upload QR", message);
      return { success: false, error: message };
    }
  };

  // Reset the QR for a given method — clear the URL in Firestore and
  // best-effort delete the previous Storage object. Mirrors
  // `resetBrandingAsset` semantics. The guest booking page falls
  // back to the per-method `accountName` / `accountNumber` text
  // (and the global `config.legalName` / `config.frontDeskPhone`
  // fallbacks) when the QR is empty.
  const resetPaymentMethodQr = async (method: string): Promise<{ success: boolean; error?: string }> => {
    const target = paymentMethods.find((p) => p.method === method);
    if (!target) {
      const err = `Unknown payment method: ${method}`;
      notify.error("Reset failed", err);
      return { success: false, error: err };
    }
    const previousUrl = target.qrUrl;
    try {
      await updatePaymentMethod(method, { qrUrl: "" });
      if (previousUrl) {
        try {
          await deleteObject(storageRef(storage, previousUrl));
        } catch (storageErr) {
          console.warn(`Storage delete for QR ${previousUrl} skipped:`, storageErr);
        }
      }
      notify.success("QR cleared", `${target.label} QR code removed.`);
      return { success: true };
    } catch (error) {
      console.error("Error resetting payment method QR:", error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to clear QR", message);
      return { success: false, error: message };
    }
  };

  // Room Types State — sourced from settings/hotelConfig.roomTypes
  // (per W3.3). The hotelConfig onSnapshot writes to the local
  // state when the field is present; the admin save handler below
  // persists back to Firestore. Each entry carries its own
  // `imageUrls[]` (per W3.5) AND the type-level pricing + capacity
  // model (per W3.6) so all rooms of a type share the same gallery,
  // occupancy cap, and rate matrix.
  const [roomTypes, setRoomTypes] = useState<RoomTypeEntry[]>(() => {
    return DEFAULT_ROOM_TYPES.map((t) => ({ ...t, imageUrls: [...t.imageUrls] }));
  });
  // Per RTS-06 (2026-08-01): distinguish "not loaded yet" from "loaded
  // and legitimately empty". The previous `roomTypes.length > 0` guard
  // meant that a hotel which had deleted every room type would, on the
  // next page load, see the snapshot's `[]` value, skip the effect, and
  // fall back to the DEFAULT_ROOM_TYPES initializer — silently resurrecting
  // all 8 deleted types. The flag flips to `true` after the first sync
  // (whatever the length), and from then on the effect always syncs.
  const [roomTypesLoaded, setRoomTypesLoaded] = useState(false);

  useEffect(() => {
    if (Array.isArray(hotelConfig.roomTypes)) {
      setRoomTypes(
        hotelConfig.roomTypes.map((t: any) => ({
          value: t.value,
          label: t.label || t.value,
          shortLabel: t.shortLabel || t.label || t.value,
          imageUrls: Array.isArray(t.imageUrls) ? t.imageUrls : [],
          bedDefinition: t.bedDefinition || "",
          description: t.description || "",
          amenities: Array.isArray(t.amenities) ? t.amenities : [],
          maxCapacity: Number(t.maxCapacity) || 1,
          pricePerNight: Number(t.pricePerNight) || 0,
          weekendRate: Number(t.weekendRate) || 0,
          corporateRate: Number(t.corporateRate) || 0,
          // Per MRB-15-10 (2026-08-03, per decision #183):
          // the previous hydration mapping dropped the
          // three CHD-03 / EXB-01 fields below, which
          // silently reset them to `?? 0` on every snapshot
          // echo. The Edit form's `defaultValue={editType
          // .maxChildren ?? 0}` then rendered 0 in the
          // input even when Firestore held a non-zero
          // value, the table's `{type.maxChildren ?? 0}`
          // always showed 0 children, and a save that
          // DIDN'T touch the field would overwrite the
          // stored value with the form's 0. Preserve
          // every field the type's contract guarantees.
          maxChildren: Math.max(0, Math.floor(Number(t.maxChildren) || 0)),
          maxTotalGuests: normalizeMaxTotalGuests(t.maxTotalGuests),
          includedBreakfastGuestsPerRoom: normalizeRoomTypeIncludedBreakfastOverride(
            t.includedBreakfastGuestsPerRoom
          ),
          maxExtraBeds: Math.max(0, Math.floor(Number(t.maxExtraBeds) || 0)),
          extraBedRate: Math.max(0, Number(t.extraBedRate) || 0),
          // Per SR-01..05 (2026-10-12): the per-type
          // bed-set-up subset. Hydrate to `[]` when the
          // snapshot doesn't carry it (legacy doc pre-SR
          // shipped) — same permissive pattern used for
          // the EXB-01 + CHD-02 surface flags above.
          bedSetupValues: Array.isArray(t.bedSetupValues)
            ? t.bedSetupValues.filter((v: unknown): v is string => typeof v === "string")
            : []
        }))
      );
      setRoomTypesLoaded(true);
    }
  }, [hotelConfig.roomTypes]);

  // Per SR-01..05 (2026-10-12): the admin-configurable bed
  // set-ups + additional preferences catalogs. Hydrate
  // from `hotelConfig.bedSetups` + `hotelConfig.bookingPreferences`
  // with the same "absent → seed default" permissive
  // pattern used for roomTypes. Settings writes use the
  // `updateBedSetups` + `updateBookingPreferences` helpers
  // below — both go through `updateSettings("hotelConfig", ...)`
  // for the one-write-per-save guarantee.
  const [bedSetupsCatalog, setBedSetupsCatalog] = useState<BedSetupOption[]>(
    () => DEFAULT_BED_SETUPS.map((o) => ({ ...o }))
  );
  const [bookingPreferencesCatalog, setBookingPreferencesCatalog] = useState<
    BookingPreferenceOption[]
  >(() => DEFAULT_BOOKING_PREFERENCES.map((o) => ({ ...o })));

  // Per SR-01 follow-up (2026-11-18): the "loaded" flags now flip from
  // the LIVE SNAPSHOT — not only after an admin write.
  //
  // THE DEFECT THIS FIXES
  // ---------------------
  // `bedSetupsLoaded` / `bookingPreferencesLoaded` were flipped ONLY
  // inside `updateBedSetups` / `updateBookingPreferences` (i.e. after
  // the admin had already saved something). Nothing in the
  // `settings/hotelConfig` subscription ever flipped them, so the
  // hydration effect below bailed out on EVERY fresh page load and the
  // Booking Preferences tab rendered the SEED catalogs
  // (`DEFAULT_BED_SETUPS` / `DEFAULT_BOOKING_PREFERENCES`) instead of
  // the hotel's live lists.
  //
  // Measured on production (2026-11-18): the live
  // `hotelConfig.bookingPreferences` held 7 entries (two had been
  // deleted) and `hotelConfig.bedSetups` was `[]` (both had been
  // deleted), while the tab showed the 9 seeded preferences and the 2
  // seeded bed set-ups.
  //
  // Consequences:
  //   1. The delete filtered the SEED list, not the live one, so the
  //      write replaced the hotel's catalog with a seed-derived list --
  //      a previously deleted entry RESURRECTED and any custom entry
  //      was silently dropped.
  //   2. On the next page load the seed rendered again, so the deleted
  //      row came back: "I can't delete entries".
  //
  // THE FIX
  // -------
  // Mirror the room-types pattern (RTS-06, `roomTypesLoaded` — the
  // flag flips INSIDE the snapshot effect): the flag flips as soon as
  // the live field is an array — whatever its length, INCLUDING `[]`.
  // An explicitly empty array means "the admin cleared this catalog",
  // so the tab renders the empty state instead of resurrecting the
  // seed. An ABSENT field (a fresh project) keeps the seed.
  const [bedSetupsLoaded, setBedSetupsLoaded] = useState(false);
  const [bookingPreferencesLoaded, setBookingPreferencesLoaded] = useState(false);

  // A catalog write in flight OWNS the local state. The Firestore
  // snapshot that echoes the PRE-write value can land while the write
  // is still in flight; hydrating from it would resurrect the row the
  // admin just deleted (the classic "the toast fired and the row came
  // back"). While the flag is set the snapshot is ignored — the
  // optimistic local state IS the written value.
  const bedSetupsWriteInFlight = useRef(false);
  const bookingPreferencesWriteInFlight = useRef(false);

  const liveBedSetups = (hotelConfig as Record<string, unknown>).bedSetups;
  const liveBookingPreferences = (hotelConfig as Record<string, unknown>)
    .bookingPreferences;

  useEffect(() => {
    if (!Array.isArray(liveBedSetups)) return;
    if (bedSetupsWriteInFlight.current) return;
    setBedSetupsCatalog(
      liveBedSetups
        .filter((v: unknown): v is BedSetupOption =>
          typeof v === "object" && v !== null &&
          typeof (v as BedSetupOption).value === "string" &&
          typeof (v as BedSetupOption).label === "string"
        )
        .map((v: BedSetupOption) => ({
          value: v.value,
          label: v.label,
          icon: typeof v.icon === "string" ? v.icon : undefined
        }))
    );
    setBedSetupsLoaded(true);
  }, [liveBedSetups]);

  useEffect(() => {
    if (!Array.isArray(liveBookingPreferences)) return;
    if (bookingPreferencesWriteInFlight.current) return;
    setBookingPreferencesCatalog(
      liveBookingPreferences
        .filter((v: unknown): v is BookingPreferenceOption =>
          typeof v === "object" && v !== null &&
          typeof (v as BookingPreferenceOption).value === "string" &&
          typeof (v as BookingPreferenceOption).label === "string"
        )
        .map((v: BookingPreferenceOption) => ({
          value: v.value,
          label: v.label,
          icon: typeof v.icon === "string" ? v.icon : undefined,
          surchargeNote:
            typeof v.surchargeNote === "string" ? v.surchargeNote : undefined
        }))
    );
    setBookingPreferencesLoaded(true);
  }, [liveBookingPreferences]);

  // Per SR-01..05 (2026-10-12): dedupe + intersect the per-type
  // `bedSetupValues` subset against the live catalog. Used by
  // `addRoomType` + `updateRoomType` so a stale value (a
  // set-up option that was deleted from the catalog) doesn't
  // survive in the room type's subset.
  const intersectBedSetupValues = (
    values: string[],
    catalog: BedSetupOption[]
  ): string[] => {
    if (!Array.isArray(values) || values.length === 0) return [];
    const allowed = new Set(catalog.map((o) => o.value));
    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of values) {
      if (typeof v !== "string") continue;
      if (!allowed.has(v)) continue;
      if (seen.has(v)) continue;
      seen.add(v);
      out.push(v);
    }
    return out;
  };

  const saveRoomTypes = async (newTypes: RoomTypeEntry[]) => {
    // Capture the prior state so we can roll back on a failed write.
    // Previously the optimistic `setRoomTypes(newTypes)` ran before
    // the Firestore write and was never rolled back — a failed write
    // would leave the UI showing a delete/add/update that never
    // persisted, and the row would silently come back on the next
    // snapshot. That swallowed failures is RTS-04.
    const previousTypes = roomTypes;
    setRoomTypes(newTypes);
    try {
      // Fresh-project safe replacement for the old updateDoc(doc(db, "settings", "hotelConfig")) write.
      const success = await updateSettings("hotelConfig", {
        roomTypes: newTypes,
        updatedAt: serverTimestamp()
      });
      if (!success) {
        // `updateSettings` caught its own error, fired the toast, and
        // returned `false` — roll back and surface the failure so the
        // caller can react (e.g. the Settings delete handler shows its
        // own error and keeps the row armed).
        setRoomTypes(previousTypes);
        throw new Error("Failed to persist room types to settings.");
      }
    } catch (error) {
      setRoomTypes(previousTypes);
      console.error("Failed to save room types to Firestore:", error);
      throw error;
    }
  };

  // Per SR-01..05 (2026-10-12): replace the bed set-ups
  // catalog. Same rollback-on-failure pattern as
  // `saveRoomTypes` above. Validates each row against
  // `bedSetupOptionSchema` before write so a malformed
  // admin input can't corrupt the live catalog. The
  // schema is the same one the guest app reads against
  // to validate the per-booking `bedSetup` choice.
  const updateBedSetups = async (next: BedSetupOption[]) => {
    const previous = bedSetupsCatalog;
    // Per SR-01 follow-up (2026-11-18): the in-flight flag is set
    // BEFORE the optimistic update so a snapshot that lands mid-write
    // cannot clobber the local state with the pre-write value (that
    // is what made a deleted row reappear).
    bedSetupsWriteInFlight.current = true;
    setBedSetupsCatalog(next);
    try {
      const success = await updateSettings("hotelConfig", {
        bedSetups: next,
        updatedAt: serverTimestamp()
      });
      if (!success) {
        setBedSetupsCatalog(previous);
        throw new Error("Failed to persist bed set-ups to settings.");
      }
    } catch (error) {
      setBedSetupsCatalog(previous);
      console.error("Failed to save bed set-ups to Firestore:", error);
      throw error;
    } finally {
      bedSetupsWriteInFlight.current = false;
    }
  };

  // Per SR-01..05 (2026-10-12): replace the additional
  // preferences catalog. Same rollback-on-failure pattern
  // as `saveRoomTypes` + `updateBedSetups` above. Also
  // prunes any per-room-type `bedSetupValues` entries
  // — wait, no, that's a different catalog. The
  // preferences catalog is independent.
  const updateBookingPreferences = async (next: BookingPreferenceOption[]) => {
    const previous = bookingPreferencesCatalog;
    // Per SR-01 follow-up (2026-11-18): same in-flight guard as
    // `updateBedSetups` above.
    bookingPreferencesWriteInFlight.current = true;
    setBookingPreferencesCatalog(next);
    try {
      const success = await updateSettings("hotelConfig", {
        bookingPreferences: next,
        updatedAt: serverTimestamp()
      });
      if (!success) {
        setBookingPreferencesCatalog(previous);
        throw new Error("Failed to persist booking preferences to settings.");
      }
    } catch (error) {
      setBookingPreferencesCatalog(previous);
      console.error("Failed to save booking preferences to Firestore:", error);
      throw error;
    } finally {
      bookingPreferencesWriteInFlight.current = false;
    }
  };

  const addRoomType = async (
    rt: {
      value: string;
      label: string;
      shortLabel: string;
      imageUrls?: string[];
      bedDefinition: string;
      description: string;
      amenities: string[];
      maxCapacity: number;
      // Per CHD-02 (2026-08-01, per decision #144): per-type child
      // cap. `maxCapacity` is the ADULT cap. `maxChildren` is the
      // CHILD cap (0 = no children allowed, e.g. a Single).
      maxChildren?: number;
      maxTotalGuests?: number | null;
      includedBreakfastGuestsPerRoom?: number | null;
      pricePerNight: number;
      weekendRate: number;
      corporateRate: number;
      // Per EXB-01 (2026-07-31): extra-bed allowance + rate.
      maxExtraBeds?: number;
      extraBedRate?: number;
      // Per SR-01..05 (2026-10-12): the per-type subset of
      // `HotelConfig.bedSetups[].value` offered to the guest on
      // the booking Step 2 bed-set-up selector. Empty array
      // means "no set-up choice for this type" (the Step 2
      // selector is hidden entirely).
      bedSetupValues?: string[];
    }
  ) => {
    const newType: RoomTypeEntry = {
      value: rt.value,
      label: rt.label,
      shortLabel: rt.shortLabel,
      imageUrls: Array.isArray(rt.imageUrls) ? rt.imageUrls : [],
      bedDefinition: rt.bedDefinition.trim(),
      description: rt.description || "",
      amenities: Array.isArray(rt.amenities) ? rt.amenities.filter((a) => a && a.trim()) : [],
      maxCapacity: Math.max(1, Math.floor(rt.maxCapacity)),
      // Per CHD-02: child cap. The seed (0/1/1/1/2) lives in
      // `DEFAULT_ROOM_TYPES` for the initial population; the
      // admin can tune per-type here. The Add form's default
      // reads from the type's existing record when editing.
      maxChildren: Math.max(0, Math.floor(Number(rt.maxChildren) || 0)),
      maxTotalGuests: normalizeMaxTotalGuests(rt.maxTotalGuests),
      includedBreakfastGuestsPerRoom: normalizeRoomTypeIncludedBreakfastOverride(
        rt.includedBreakfastGuestsPerRoom
      ),
      pricePerNight: Math.max(0, rt.pricePerNight),
      weekendRate: Math.max(0, rt.weekendRate),
      corporateRate: Math.max(0, rt.corporateRate),
      // Per EXB-01 (2026-07-31): extra-bed allowance + rate.
      // `maxExtraBeds` of 0 means the type does not allow extra
      // beds (no separate `allowsExtraBed` boolean per the spec).
      maxExtraBeds: Math.max(0, Math.floor(Number(rt.maxExtraBeds) || 0)),
      extraBedRate: Math.max(0, Number(rt.extraBedRate) || 0),
      // Per SR-01..05 (2026-10-12): the per-type bed-set-up
      // subset. We dedupe + intersect against the live
      // `bedSetups` catalog so an admin who deletes a global
      // option doesn't leave a dangling reference here.
      bedSetupValues: intersectBedSetupValues(
        Array.isArray(rt.bedSetupValues) ? rt.bedSetupValues : [],
        bedSetupsCatalog
      )
    };
    const updated = [...roomTypes, newType];
    await saveRoomTypes(updated);
  };

  const updateRoomType = async (
    value: string,
    updates: Partial<
      Pick<
        RoomTypeEntry,
        | "label"
        | "shortLabel"
        | "imageUrls"
        | "bedDefinition"
        | "description"
        | "amenities"
        | "maxCapacity"
        | "maxChildren"
        | "maxTotalGuests"
        | "includedBreakfastGuestsPerRoom"
        | "pricePerNight"
        | "weekendRate"
        | "corporateRate"
        | "maxExtraBeds"
        | "extraBedRate"
        | "bedSetupValues"
      >
    >
  ) => {
    // Per SR-01..05 (2026-10-12): if the admin updates
    // `bedSetupValues`, intersect the update against the live
    // catalog so a stale value (e.g. a set-up option that was
    // removed earlier) is filtered out before write.
    const sanitizedUpdates = {
      ...updates,
      ...(Array.isArray(updates.bedSetupValues)
        ? { bedSetupValues: intersectBedSetupValues(updates.bedSetupValues, bedSetupsCatalog) }
        : {}),
      ...("maxTotalGuests" in updates
        ? { maxTotalGuests: normalizeMaxTotalGuests(updates.maxTotalGuests) }
        : {}),
      ...("includedBreakfastGuestsPerRoom" in updates
        ? {
            includedBreakfastGuestsPerRoom: normalizeRoomTypeIncludedBreakfastOverride(
              updates.includedBreakfastGuestsPerRoom
            )
          }
        : {})
    };
    const updated = roomTypes.map((t) => (t.value === value ? { ...t, ...sanitizedUpdates } : t));
    await saveRoomTypes(updated);
  };

  const deleteRoomType = async (value: string) => {
    const attachedRooms = rooms.filter((room) => room.type === value);
    if (attachedRooms.length > 0) {
      const message = `${attachedRooms.length} room${attachedRooms.length === 1 ? "" : "s"} still use this type. Reassign those rooms before deleting the type.`;
      notify.error("Cannot delete room type", message);
      throw new Error(message);
    }
    // Best-effort cleanup of the type's photos in Storage. The room
    // type may already be detached from any room; orphaned files
    // do not block the type deletion.
    try {
      const folderRef = storageRef(storage, `room-types/${value}`);
      const listed = await listAll(folderRef);
      await Promise.all(listed.items.map((item) => deleteObject(item).catch(() => undefined)));
    } catch (storageErr) {
      console.warn(`Storage cleanup for room type ${value} skipped:`, storageErr);
    }
    const updated = roomTypes.filter((t) => t.value !== value);
    await saveRoomTypes(updated);
  };

  // Per `plan/features/SETTINGS.md §Room Types` — upload a single
  // photo for a room type, append its download URL to the type's
  // `imageUrls[]`, and persist. Enforces `MAX_ROOM_TYPE_PHOTOS`.
  // Per MRB-15-11 (2026-08-04, per decision #188): the
  // read-modify-write is wrapped in `runTransaction` so the
  // multi-photo upload race is eliminated. The pre-MRB-15-11
  // shape read from the in-memory `roomTypes` cache (a
  // React-side copy of the Firestore snapshot) and wrote the
  // full array via `updateRoomType` → `saveRoomTypes`; a
  // `for (const file of accepted) { await uploadRoomTypePhoto(...) }`
  // loop in the SettingsPage handler would read stale
  // in-memory state between iterations because the
  // subscription hadn't fired the previous write locally yet,
  // so the (N+1)th call would overwrite the array with a
  // single-element array `[url(N+1)]`. The transaction reads
  // from Firestore (`tx.get(hotelConfigRef)`) so every call
  // sees the latest committed state. The Storage upload
  // stays OUTSIDE the transaction (Storage ops can't be in a
  // Firestore tx); the cap check moves INSIDE the transaction
  // so a parallel admin's append can't slip past the cap;
  // the on-cap-reject cleanup deletes the just-uploaded
  // Storage object so it doesn't become an orphan.
  const uploadRoomTypePhoto = async (typeValue: string, file: File): Promise<{ success: boolean; error?: string; url?: string }> => {
    // Client-side UX hint: disable the upload button when
    // the in-memory state already shows the cap reached.
    // The transaction-side cap check is the source of truth.
    const type = roomTypes.find((t) => t.value === typeValue);
    if (!type) return { success: false, error: "Room type not found." };
    if (type.imageUrls.length >= MAX_ROOM_TYPE_PHOTOS) {
      const error = `Maximum ${MAX_ROOM_TYPE_PHOTOS} photos per room type.`;
      notify.warning("Photo limit reached", error);
      return { success: false, error };
    }
    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const path = `room-types/${typeValue}/${Date.now()}-${safeName}`;
      const fileRef = storageRef(storage, path);
      await uploadBytes(fileRef, file);
      const url = await getDownloadURL(fileRef);
      const hotelConfigRef = doc(db, "settings", "hotelConfig");
      // Set by the transaction body when the cap is exceeded
      // (a parallel admin landed between the client-side
      // check and the transaction commit). The transaction
      // returns normally without writing when this fires, so
      // no Firestore retries are spent on a terminal reject.
      let capRejected = false;
      try {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(hotelConfigRef);
          const data = snap.data();
          const currentRoomTypes = Array.isArray(data?.roomTypes) ? data.roomTypes : [];
          const idx = currentRoomTypes.findIndex((t) => t.value === typeValue);
          if (idx < 0) {
            // The type was deleted between the client check
            // and the transaction. Treat as a cap-reject
            // path (cleanup + return false) — the user can
            // refresh and re-pick.
            throw new Error("Room type not found in settings document.");
          }
          const current = currentRoomTypes[idx];
          const currentImageUrls = Array.isArray(current.imageUrls) ? current.imageUrls : [];
          if (currentImageUrls.length >= MAX_ROOM_TYPE_PHOTOS) {
            capRejected = true;
            // Don't write — return normally so the
            // transaction commits a no-op.
            return;
          }
          const newRoomTypes = [...currentRoomTypes];
          newRoomTypes[idx] = { ...current, imageUrls: [...currentImageUrls, url] };
          tx.update(hotelConfigRef, {
            roomTypes: newRoomTypes,
            updatedAt: serverTimestamp()
          });
        });
      } catch (txErr) {
        // Non-cap-reject failure (type deleted, network,
        // permission). Best-effort cleanup of the
        // just-uploaded Storage object.
        await deleteObject(fileRef).catch((cleanupErr) => {
          console.warn(`Storage cleanup for failed upload ${path} skipped:`, cleanupErr);
        });
        throw txErr;
      }
      if (capRejected) {
        await deleteObject(fileRef).catch((cleanupErr) => {
          console.warn(`Storage cleanup for capped upload ${path} skipped:`, cleanupErr);
        });
        const error = `Maximum ${MAX_ROOM_TYPE_PHOTOS} photos per room type.`;
        notify.warning("Photo limit reached", error);
        return { success: false, error };
      }
      return { success: true, url };
    } catch (error) {
      console.error("Error uploading room type photo:", error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to upload photo", message);
      return { success: false, error: message };
    }
  };

  // Remove a single photo: drop the URL from the type's array and
  // best-effort delete the underlying Storage object. The list
  // update always runs even if the Storage delete fails (the file
  // becomes orphaned but the type stays consistent).
  // Per MRB-15-11: same `runTransaction` wrap as upload — the
  // pre-MRB-15-11 read-modify-write on the in-memory
  // `roomTypes` cache had the same race as the upload path
  // (the SettingsPage handler at `SettingsPage.tsx:5660`
  // triggers this on the per-photo delete click; a
  // concurrent reorder or upload could clobber the in-memory
  // read).
  const removeRoomTypePhoto = async (typeValue: string, url: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const hotelConfigRef = doc(db, "settings", "hotelConfig");
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(hotelConfigRef);
        const data = snap.data();
        const currentRoomTypes = Array.isArray(data?.roomTypes) ? data.roomTypes : [];
        const idx = currentRoomTypes.findIndex((t) => t.value === typeValue);
        if (idx < 0) {
          throw new Error("Room type not found in settings document.");
        }
        const current = currentRoomTypes[idx];
        const currentImageUrls: string[] = Array.isArray(current.imageUrls) ? current.imageUrls : [];
        const newImageUrls = currentImageUrls.filter((u: string) => u !== url);
        const newRoomTypes = [...currentRoomTypes];
        newRoomTypes[idx] = { ...current, imageUrls: newImageUrls };
        tx.update(hotelConfigRef, {
          roomTypes: newRoomTypes,
          updatedAt: serverTimestamp()
        });
      });
      // Best-effort Storage cleanup after the Firestore write
      // commits. The list update always runs even if the
      // Storage delete fails (the file becomes orphaned but
      // the type stays consistent).
      try {
        const fileRef = storageRef(storage, url);
        await deleteObject(fileRef);
      } catch (storageErr) {
        console.warn(`Storage delete for ${url} skipped:`, storageErr);
      }
      return { success: true };
    } catch (error) {
      console.error("Error removing room type photo:", error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to remove photo", message);
      return { success: false, error: message };
    }
  };

  // Persist a new ordering of `imageUrls[]` for a room type.
  // Per MRB-15-11: same `runTransaction` wrap as upload +
  // remove — the pre-MRB-15-11 read-modify-write on the
  // in-memory `roomTypes` cache had the same race (drag-to-
  // reorder is a single-user action, lower race surface, but
  // using the same pattern keeps the contract consistent and
  // gets the same atomicity guarantee).
  const reorderRoomTypePhotos = async (typeValue: string, imageUrls: string[]): Promise<{ success: boolean; error?: string }> => {
    try {
      const hotelConfigRef = doc(db, "settings", "hotelConfig");
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(hotelConfigRef);
        const data = snap.data();
        const currentRoomTypes = Array.isArray(data?.roomTypes) ? data.roomTypes : [];
        const idx = currentRoomTypes.findIndex((t) => t.value === typeValue);
        if (idx < 0) {
          throw new Error("Room type not found in settings document.");
        }
        const current = currentRoomTypes[idx];
        const newRoomTypes = [...currentRoomTypes];
        newRoomTypes[idx] = { ...current, imageUrls };
        tx.update(hotelConfigRef, {
          roomTypes: newRoomTypes,
          updatedAt: serverTimestamp()
        });
      });
      return { success: true };
    } catch (error) {
      console.error("Error reordering room type photos:", error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to save photo order", message);
      return { success: false, error: message };
    }
  };

  // Per `plan/features/SETTINGS.md §Branding`: upload (or reset) a
  // single branding asset (per-page hero photo or logo override).
  // The `key` is a dot-path inside `settings/websiteContent` — e.g.
  // "homepage.heroPhotoUrl", "about.heroPhotoUrl",
  // "corporate.heroPhotoUrl", "rewards.heroPhotoUrl",
  // "branding.logoNavbar", "branding.logoNavbarOnDark",
  // "branding.logoFooter". Uploaded to Firebase Storage at
  // `assets/branding/{key-as-path}/{timestamp}-{safeName}` (the
  // `match /assets/branding/{fileName}` rule already exists with
  // public read + staff write — see `firebase/storage.rules`).
  // The download URL is written back to Firestore via a merged
  // `setDoc` on the `settings/websiteContent` document so the
  // existing `onSnapshot` listener updates the admin UI in place.
  const BRANDING_KEY_RE = /^(homepage|about|corporate|rewards)\.hero(PhotoUrl|Heading|Subtext|Eyebrow)$|^branding\.(logoNavbar|logoNavbarOnDark|logoFooter)$/;

  function parseBrandingKey(key: string): { section: string; field: string } | null {
    if (!BRANDING_KEY_RE.test(key)) return null;
    const [section, ...rest] = key.split(".");
    return { section, field: rest.join(".") };
  }

  const uploadBrandingAsset = async (
    key: string,
    file: File
  ): Promise<{ success: boolean; error?: string; url?: string }> => {
    const parsed = parseBrandingKey(key);
    if (!parsed) {
      const err = `Invalid branding key: ${key}`;
      notify.error("Upload failed", err);
      return { success: false, error: err };
    }
    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      // `key` is safe (BRANDING_KEY_RE restricts it to known paths) so
      // it can be embedded directly in the storage path.
      const path = `assets/branding/${key.replace(/\./g, "/")}/${Date.now()}-${safeName}`;
      const fileRef = storageRef(storage, path);
      await uploadBytes(fileRef, file);
      const url = await getDownloadURL(fileRef);
      await setDoc(
        doc(db, "settings", "websiteContent"),
        { [parsed.section]: { [parsed.field]: url } },
        { merge: true }
      );
      notify.success("Uploaded", `${key} updated.`);
      return { success: true, url };
    } catch (error) {
      console.error(`Error uploading branding asset ${key}:`, error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to upload", message);
      return { success: false, error: message };
    }
  };

  // Reset a branding asset: write an empty string so the guest app
  // falls back to the deploy-time static logo (from
  // `hotel.config.ts → logos.*`) or the static image fallback in
  // `guest-app/src/data/homepage.ts`. Best-effort deletes the
  // underlying Storage object — failures here are non-fatal since
  // the URL is no longer referenced.
  const resetBrandingAsset = async (key: string): Promise<{ success: boolean; error?: string }> => {
    const parsed = parseBrandingKey(key);
    if (!parsed) {
      const err = `Invalid branding key: ${key}`;
      notify.error("Reset failed", err);
      return { success: false, error: err };
    }
    try {
      const current = (websiteContent as Record<string, unknown>)?.[parsed.section] as
        | Record<string, unknown>
        | undefined;
      const previousUrl = typeof current?.[parsed.field] === "string" ? (current?.[parsed.field] as string) : "";
      await setDoc(
        doc(db, "settings", "websiteContent"),
        { [parsed.section]: { [parsed.field]: "" } },
        { merge: true }
      );
      if (previousUrl) {
        try {
          const fileRef = storageRef(storage, previousUrl);
          await deleteObject(fileRef);
        } catch (storageErr) {
          console.warn(`Storage delete for ${previousUrl} skipped:`, storageErr);
        }
      }
      notify.success("Reset", `${key} reverted to default.`);
      return { success: true };
    } catch (error) {
      console.error(`Error resetting branding asset ${key}:`, error);
      const message = error instanceof Error ? error.message : "Unknown error";
      notify.error("Failed to reset", message);
      return { success: false, error: message };
    }
  };

  // Staff Accounts — live from `guests/{uid}` where role is staff (front-desk | admin).
  // Per SETTINGS.md §4 + audit S5.2: this is the source of truth for the Staff
  // Accounts tab. The /api/admin/create-staff and /api/admin/disable-staff
  // handlers write here transactionally; Firestore listeners refresh the UI.
  const [staff, setStaff] = useState<StaffMember[]>([]);

  // Test Runs (ETR)
  const [testRuns, setTestRuns] = useState<TestRun[]>([]);
  const [testRunsLoading, setTestRunsLoading] = useState(false);

  const refreshTestRuns = useCallback(async () => {
    if (!currentUser) return;
    try {
      setTestRunsLoading(true);
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/test-runs/list`, {
        method: "GET",
        headers: {
          "Authorization": token ? `Bearer ${token}` : ""
        }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setTestRuns(data.data || []);
      }
    } catch (err: any) {
      console.error("Error fetching test runs:", err);
    } finally {
      setTestRunsLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    if (currentUser) {
      refreshTestRuns();
      const interval = setInterval(refreshTestRuns, 30000);
      return () => clearInterval(interval);
    }
  }, [currentUser, refreshTestRuns]);

  const createTestRun = async (input: {
    name: string;
    environment: "staging" | "production";
    durationMinutes: number;
  }): Promise<{ success: boolean; error?: string; token?: string }> => {
    try {
      setTestRunsLoading(true);
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/test-runs/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify(input)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to create test run." };
      }
      await refreshTestRuns();
      return { success: true, token: data.data?.token };
    } catch (err: any) {
      console.error("Error creating test run:", err);
      return { success: false, error: err?.message || "Failed to create test run." };
    } finally {
      setTestRunsLoading(false);
    }
  };

  const closeTestRun = async (runId: string): Promise<{ success: boolean; error?: string; manifest?: any }> => {
    try {
      setTestRunsLoading(true);
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/test-runs/close`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ runId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to close test run." };
      }
      await refreshTestRuns();
      return { success: true, manifest: data.data?.manifest };
    } catch (err: any) {
      console.error("Error closing test run:", err);
      return { success: false, error: err?.message || "Failed to close test run." };
    } finally {
      setTestRunsLoading(false);
    }
  };

  const deleteTestRun = async (runId: string): Promise<{ success: boolean; error?: string }> => {
    try {
      setTestRunsLoading(true);
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/test-runs/delete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ runId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to delete test run data." };
      }
      await refreshTestRuns();
      return { success: true };
    } catch (err: any) {
      console.error("Error deleting test run data:", err);
      return { success: false, error: err?.message || "Failed to delete test run data." };
    } finally {
      setTestRunsLoading(false);
    }
  };

  useEffect(() => {
    if (!currentUser) return;
    const staffRef = query(
      collection(db, "guests"),
      where("role", "in", ["front-desk", "admin"])
    );
    const unsubscribe = onSnapshot(
      staffRef,
      (snapshot) => {
        const staffData: StaffMember[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          const createdAt = data.createdAt
            ? (typeof data.createdAt.toDate === "function"
                ? data.createdAt.toDate().toISOString()
                : String(data.createdAt))
            : "";
          const disabledAt = data.disabledAt
            ? (typeof data.disabledAt.toDate === "function"
                ? data.disabledAt.toDate().toISOString()
                : String(data.disabledAt))
            : null;
          staffData.push({
            uid: docSnap.id,
            fullName: data.fullName || "",
            email: data.email || "",
            phone: data.phone || "",
            nationality: data.nationality || "",
            role: data.role === "admin" ? "admin" : "front-desk",
            isActive: data.isActive !== false,
            createdAt,
            disabledAt,
            createdBy: data.createdBy || "",
            disabledBy: data.disabledBy || ""
          });
        });

        staffData.sort((a, b) => {
          if (a.role !== b.role) return a.role === "admin" ? -1 : 1;
          return a.email.localeCompare(b.email);
        });
        setStaff(staffData);
      },
      (error) => {
        console.error("Error listening to staff collection:", error);
      }
    );

    return unsubscribe;
  }, [currentUser]);

  const createStaff = async (input: {
    fullName: string;
    email: string;
    password: string;
    phone?: string;
    nationality?: string;
    role: StaffRole;
  }): Promise<{ success: boolean; error?: string; converted?: boolean; mode?: "converted" | "repaired" }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/admin/create-staff`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          fullName: input.fullName,
          email: input.email,
          password: input.password,
          phone: input.phone || "",
          nationality: input.nationality || "",
          role: input.role
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to create staff account." };
      }
      // `converted` = the email already owned a guest account and it was
      // promoted to staff instead of creating a second account (AUTH-01).
      // `mode` = "converted" (plain guest → staff) or "repaired" (an
      // earlier attempt failed partway and this call completed it).
      return {
        success: true,
        converted: data.data?.converted === true,
        mode: data.data?.mode === "repaired" ? "repaired" : "converted"
      };
    } catch (err: any) {
      console.error("Error creating staff account:", err);
      return { success: false, error: err?.message || "Failed to create staff account." };
    }
  };

  const disableStaff = async (uid: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/admin/disable-staff`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ uid })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to disable staff account." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error disabling staff account:", err);
      return { success: false, error: err?.message || "Failed to disable staff account." };
    }
  };

  const updateStaff = async (input: {
    uid: string;
    fullName: string;
    email: string;
    phone?: string;
    nationality?: string;
    role: StaffRole;
    password?: string;
  }): Promise<{ success: boolean; error?: string }> => {
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/admin/update-staff`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          uid: input.uid,
          fullName: input.fullName,
          email: input.email,
          phone: input.phone || "",
          nationality: input.nationality || "",
          role: input.role,
          password: input.password || ""
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || "Failed to update staff account." };
      }
      return { success: true };
    } catch (err: any) {
      console.error("Error updating staff account:", err);
      return { success: false, error: err?.message || "Failed to update staff account." };
    }
  };

  const seasonalRateOverrides = normalizeSeasonalRateOverrides(hotelConfig.seasonalRateOverrides);

  return (
    <AdminContext.Provider
      value={{
        currentUser,
        authLoading,
        dashboardLoading: roomsLoading || bookingsLoading,
        roomsLoading,
        ratesLoading: settingsLoading || vouchersLoading,
        settingsLoading,
        promotions,
        promotionsLoading,
        createPromotion,
        updatePromotion,
        deletePromotion,
        uploadPromotionPoster,
        sendPasswordReset,
        signIn,
        signOut,
        rooms,
        toggleHousekeepingStatus,
        updateRoomConfig,
        unblockRoom,
        addRoomBlock,
        createRoom,
        deleteRoom,
        hasActiveBookings,
        bookings,
        reservations,
        reservationPaidAmount,
        updateBookingStatus,
        resolveEarlyCheckin,
        grantEarlyCheckin,
        rescheduleBooking,
        extendStayBooking,
        assignBookingRoom,
        bookingEditRequests,
        createBookingEditRequest,
        withdrawBookingEditRequest,
        approveBookingEditRequest,
        rejectBookingEditRequest,
        addOnsitePayment,
        staffUpdateBreakfast,
        markBreakfastServed,
        markBreakfastRefundPaid,
        staffUpdateOtherAddOns,
        markOtherAddOnServed,
        updateOtherAddOnPrep,
        addWalkinBooking,
        resendBookingEmail,
        verifyAndRecordPayment,
        rejectPayment,
        setLouReceived,
        updateBookingSpecialRequests,
        confirmBookingWithBalance,
        roomBlocks,
        createRoomBlock,
        createBulkRoomBlocks,
        updateRoomBlock,
        cancelRoomBlock,
        staffInventoryHolds,
        acquireStaffInventoryHold,
        extendStaffInventoryHold,
        releaseStaffInventoryHold,
        vouchers,
        addVoucher,
        updateVoucher,
        toggleVoucherActive,
        corporateCodes,
        addCorporateCode,
        updateCorporateCode,
        toggleCorporateCodeActive,
        deleteCorporateCode,
        corporateInquiries,
        updateInquiryStatus,
        addInquiryNote,
        convertInquiryToBooking,
        members,
        updateMemberPoints,
        toggleMemberActive,
        linkBookingToMember,
        intercoms,
        intercomThreads,
        sendIntercomMessage,
        markChatAsRead,
        setIntercomResolved,
        incomingCall,
        triggerIncomingCall,
        acceptCall,
        declineCall,
        isMicMuted,
        toggleMicMute,
        getActualMicMuted,
        audioRouting: audioRoutingState.routing,
        audioRoutingLoading: audioRoutingState.loading,
        audioRoutingError: audioRoutingState.error,
        applyAudioSink: audioRoutingState.applyToElement,
        updateAudioRouting: audioRoutingState.updateRouting,
        resetAudioRouting: audioRoutingState.resetToDefault,
        emailTriggers,
        storeOrders,
        createStoreOrder,
        updateStoreOrderStatus,
        billStoreOrder,
        storeItems,
        addStoreItem,
        updateStoreItem,
        deleteStoreItem,
        hotelConfig,
        seasonalRateOverrides,
        websiteContent,
        websiteContentLoading,
        rewardsConfig,
        breakfastConfig,
        storeConfig,
        seoSettings,
        updateSettings,
        roomTypes,
        addRoomType,
        updateRoomType,
        deleteRoomType,
        saveRoomTypes,
        uploadRoomTypePhoto,
        removeRoomTypePhoto,
        reorderRoomTypePhotos,
        // Per SR-01..05 (2026-10-12): the admin-configurable
        // bed set-ups + additional preferences catalogs.
        bedSetupsCatalog,
        bookingPreferencesCatalog,
        updateBedSetups,
        updateBookingPreferences,
        uploadBrandingAsset,
        resetBrandingAsset,
        paymentMethods,
        addPaymentMethod,
        updatePaymentMethod,
        reorderPaymentMethods,
        deletePaymentMethod,
        uploadPaymentMethodQr,
        uploadBreakfastMealImage,
        removeBreakfastMealImage,
        resetPaymentMethodQr,
        bookingSources,
        addBookingSource,
        updateBookingSource,
        reorderBookingSources,
        deleteBookingSource,
        staff,
        createStaff,
        disableStaff,
        updateStaff,
        unreadIntercomCount,
        soundsEnabled,
        setSoundsEnabled,
        playSynthNotification,
        notifications,
        notificationsLoading,
        unreadNotificationCount,
        markNotificationRead,
        markAllNotificationsRead,
        // Per #11 (operator-reported 2026-08-20): the
        // `failedEmails` collection listener's state
        // surfaces to the dashboard's
        // `FailedEmailsBanner`. Placed AFTER
        // `markAllNotificationsRead` so the existing
        // `phase-12-notification-center.test.ts`
        // source-text pin (which checks the order of
        // the notification fields) still passes
        // without modification.
        failedEmails,
        failedEmailsLoading,
        testRuns,
        testRunsLoading,
        createTestRun,
        closeTestRun,
        deleteTestRun,
        refreshTestRuns
      }}
    >
      {children}
    </AdminContext.Provider>
  );
}

export function useAdmin() {
  const context = useContext(AdminContext);
  if (context === undefined) {
    throw new Error("useAdmin must be used within an AdminProvider");
  }
  return context;
}
