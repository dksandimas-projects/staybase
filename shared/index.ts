export * from "./VERSION";
export * from "./animations";
export * from "./constants";
export * from "./schemas/booking";
export * from "./schemas/bookingEdit";
export * from "./schemas/promotion";
export * from "./schemas/paymentMethod";
export * from "./schemas/room";
export * from "./schemas/websiteContent";
export * from "./schemas/seo";
// Per ATR-01 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the
// Staff Audit Trail contract — the closed action vocabulary, the PII
// redaction list, the row schema, and the `buildAuditEntry` helper.
// ONE source of truth for both writers (the server's Admin-SDK writer
// and the admin app's client writer), so a field can never be
// redacted in one path and copied in full in the other.
export * from "./schemas/audit";
export * from "./types";
export * from "./utils/bookingDates";
export * from "./utils/stayRange";
export * from "./utils/bookingFolio";
export * from "./utils/bookingAddOns";
export * from "./utils/bookingDiscounts";
export * from "./utils/bookingOccupancy";
export * from "./utils/bookingInFlowHold";
export * from "./utils/extraBedInventory";
export * from "./utils/bookingVat";
export * from "./utils/cache";
export * from "./utils/calendar";
export * from "./utils/checkin";
export * from "./utils/dates";
export * from "./utils/images";
export * from "./utils/points";
export * from "./utils/kitchenGuestNames";
export * from "./utils/kitchenPrep";
export * from "./utils/paymentMethodLabel";
// Per 2026-11-19 (off-roadmap bug fix, decision #318): the ONE rule
// for "does the guest owe money now?" — the method keys that settle
// AT THE PROPERTY vs every other (admin-configured) method, which is
// paid online with proof. Lives in the shared package so the guest
// booking flow, the guest confirmation page and the server cannot
// drift onto different answers again.
export * from "./utils/paymentMethodSemantics";
// Per decision #320 (2026-11-19): the payment-method QR DOWNLOAD
// contract — the same-origin route, the method-key shape, the download
// URL and the saved file name. Shared so the server (which sets
// `Content-Disposition`) and the guest app (which names the file) can
// never drift.
export * from "./utils/paymentQr";
export * from "./utils/paymentReference";
export * from "./utils/paymentVerification";
export * from "./utils/pricing";
export * from "./utils/promotions";
export * from "./utils/publicSiteCache";
// Per HC-01 (decision #328, 2026-11-20): the hotel's CONTACT
// details (address / front-desk phone / support email / DPO email)
// have ONE source of truth — `settings/hotelConfig` (the document
// the admin edits), with `hotel.config.ts` as the deploy-time
// fallback. The resolver is shared so the guest site, the guest
// EMAILS, the receipt PDF and the admin app all derive the same
// values from the same function.
export * from "./utils/hotelContact";
// Per HC-02 (decision #329, 2026-11-20): the hotel's CHECK-IN /
// CHECK-OUT TIMES have ONE source of truth — `settings/hotelConfig`,
// the same document the contact details live on. The house-rules
// prose can carry `{{checkInTime}}` / `{{checkOutTime}}` tokens, and
// every surface that renders the rules resolves them against the live
// values, so the email and the printed registration form can never
// disagree with the booking flow.
export * from "./utils/hotelTimes";
export * from "./utils/references";
export * from "./utils/reservationFingerprint";
export * from "./utils/roomTypes";
// Per ATR-05 (2026-11-20, `plan/features/AUDIT-TRAIL.md`, finding 9):
// the ONE staff-UID → display-name resolver. Three surfaces used to
// print a raw 28-character UID (which tells a front-desk user
// nothing) while a fourth already resolved names. The resolver moved
// into the shared package so every surface — old and new — uses the
// same function; a second resolver is how they drifted in the first
// place.
export * from "./utils/staffNames";
// Per ATR-08 follow-up (2026-11-21): the booking drawer's HISTORY tab
// — the per-booking timeline of who changed what, and when. The
// normalization lives in the shared package because it merges FOUR
// differently-shaped sources (the breakfast trail, the other-add-on
// trail, the incidental-charge ledger, and the booking's own milestone
// stamps) and because the admin app has no component-test harness — a
// pure module is the only place these rules can be unit-tested for
// real.
export * from "./utils/bookingHistory";
export * from "./utils/seasonalRates";
export * from "./utils/storageJanitor";
export * from "./utils/storePaymentMethods";
export * from "./utils/storeOrderPayment";
export * from "./utils/vouchers";
// Per VPM-01 (decision #322): the shared money-verdict resolver
// for the admin verify flow. Exported from the package root so
// both admin surfaces import the SAME function (the two used to
// disagree on the denominator — see the module header).
export * from "./utils/verifyPaymentOutcome";
export * from "./utils/corporate-codes";
export * from "./utils/failureBackoff";
export * from "./utils/financeInvariants";
export * from "./utils/cancellation";
export * from "./utils/bookingClosure";
export * from "./utils/uploads";
// Per SR-01..05 (2026-10-12): the booking-flow
// preference helpers (`buildArrivalTimeOptions` for
// the public Step 2 arrival-time dropdown +
// server-side validation).
export * from "./utils/bookingPreferences";

// Per BR-01 (Phase 13 — Breakfast Redesign, decision
// #231, 2026-10-12): the breakfast cut-off state
// helper (`computeBreakfastCutoffState`) + the
// breakfast-total recompute helper
// (`recomputeBreakfastTotal`). Both are used by the
// guest app's Manage Booking page, the admin app's
// booking drawer, and the server's write-side gate.
export * from "./utils/breakfastCutoff";
export * from "./utils/breakfastTotal";

// Per BR-01 (Phase 13 — Breakfast Redesign, decision
// #231, 2026-10-12): the CANONICAL breakfast slot-key
// contract (`${serviceDate}-guest-${guestIndex}`, 0-based)
// + the normaliser that folds the legacy bare
// (`<date>-N`) and legacy 1-based (`<date>-guest-N`)
// forms into it. The guest app, the admin app, and the
// server all resolve slots through it so the two apps
// cannot drift onto different index bases again.
export * from "./utils/breakfastSlotKey";

// Per OCT-H8 (2026-10-20, decision #288): the pure re-dating /
// auto-cancel logic for a booking whose stay window moved (or was
// cancelled). The reschedule + cancel handlers use it to drop the
// add-on selections that fell outside the stay and to open the
// refund liabilities the spec requires.
export * from "./utils/bookingAddOnReschedule";

// Per PAY-01 (P1 MONEY, 2026-10-22): the booking-scoped
// `paidAmount` arithmetic. The two production payment-record
// paths (`handleAddPayment` + `handleVerifyAndRecordPayment`)
// use it to maintain the booking's `paidAmount` — the money
// collected against it — which the refund-liability gate
// (`redateBreakfastSelections`) reads to decide whether a removed
// meal was paid for.
export * from "./utils/bookingPaidAmount";

// Per OCT-H5 (2026-10-20, decision #283): the deep strip of
// `undefined`-valued keys applied to every admin settings write.
// The Firestore SDK rejects `undefined` outright
// (`Unsupported field value: undefined`) and the admin app does not
// set `ignoreUndefinedProperties`, so one stray undefined-valued key
// inside a settings payload made every save of that section fail.
export * from "./utils/firestorePayload";

// Per BR-03 (Phase 13 — Breakfast Redesign, decision
// #232, 2026-10-12): the public breakfast-config
// normalizer (`normalizeBreakfastConfig`) used by
// `GET /api/bookings/breakfast/config` to strip
// admin-only fields before serving the config to the
// guest app's Step 2 UI.
export * from "./utils/breakfastConfig";

// Per BR-12 (Phase 14 — Other Add-Ons, decision #245
// reserved, 2026-10-14): the per-add-on cut-off helper
// (`computeOtherAddOnCutoffState`) + the total
// recompute + breakdown helpers (`recomputeOtherAddOnTotal`,
// `otherAddOnBreakdownByDate`, `hasAnyOtherAddOns`,
// `buildOtherAddOnSelectionKey`, `parseOtherAddOnSelectionKey`)
// + the catalog normalizer + enabler filter
// (`normalizeAddOn`, `getEnabledAddOnsByHotel`,
// `sortAddOnsByDisplayOrder`, `AIRPORT_TRANSFER_PRESEED`).
// Mirrors the BR-01 + BR-03 export pattern; both the
// guest-app Step 2 + Manage Other Add-Ons page AND the
// admin-app booking drawer + Settings tab consume from
// here.
export * from "./utils/otherAddOnCutoff";
export * from "./utils/otherAddOnTotal";
export * from "./utils/otherAddOnPrep";
export * from "./utils/otherAddOnDrafts";
export * from "./utils/addOns";

// Per QA-2026-10-23 §3.2 (2026-10-25): the hotel-wide
// bot-protection mode normalizer. Shared so the admin Settings
// toggle and the guest-app server gate can never disagree about
// what "off" means. FAIL CLOSED — only the exact string
// "disabled" opens the gate.
export * from "./utils/botProtection";

// Per IFS-01 (2026-11-20, decision #318): the hotel-wide in-room
// feature switches — the intercom CHAT and the intercom VOICE CALL.
// Shared so the server gate, the guest panel and the admin Settings
// toggles can never disagree about what "off" means. FAIL OPEN —
// only an explicit `false` disables a feature.
export * from "./utils/intercomFeatures";

// Per Addendum No. 1 (#13, 2026-12): separate public & corporate online
// booking availability switches + custom disabled notice normalizer.
// FAIL OPEN — only an explicit `false` disables a booking channel.
export * from "./utils/onlineBookingSwitches";

// Per ETT-01 (decision #349, 2026-12-12): transactional email trigger
// catalog, locked/warning metadata, and fail-open enabled/disabled helpers.
export * from "./utils/emailTriggers";

// Per OCT-L3 (2026-10-20, decision #299): the single shared
// money-rounding rule (`roundToTwoDecimals`). Lives in its own module
// so the other-add-on path, the refund liability and the breakfast
// path can never drift onto different rounding rules again.
export * from "./utils/money";

// Per Phase 2 of the Spark Rewards tier system (2026-10-12,
// decision pending): Zod schema + inferred types for the
// `settings/rewardsConfig` document + `LevelDef` row. Used by
// the Settings save route to validate admin edits before
// writing to Firestore.
export * from "./schemas/rewardsConfig";

