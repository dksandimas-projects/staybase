# Implementation Plan — December 2026 Paid Feature Updates (Addendum No. 1)

> **Requires:** `CLAUDE.md`, `plan/docs/GOTCHAS.md`, `plan/features/PROMOTIONS.md`, `plan/features/BREAKFAST.md`, `plan/features/MRB-DRAWER-HIERARCHY.md`, `plan/features/ADDON-PREP.md`
> **Scope:** Section 1.3 (6 Paid Features) + optional Section 1.4 (Promotions Manager Phase 2) of Addendum No. 1.
> **Status:** Plan locked & grilled (2026-12-11; synced post-Dec 11 UX/Store/MRB-16/AOP updates) — awaiting client approval before implementation.
> **Constraint:** Zero new Vercel serverless functions (all server endpoints live inside `guest-app/server/apiRouter.ts` → rebuilt `guest-app/api/[...route].js`).

---

## Milestone Sequence

1. **Milestone A (`feat/occupancy-cap-and-booking-toggle`):** `#2` Per-Room Max Total Occupancy Cap + `#13` Separate Public & Corporate Online Booking Toggles.
2. **Milestone B (`feat/night-based-cancellation-policy`):** `#4` Configurable Night-Based Cancellation Policy.
3. **Milestone C (`feat/complimentary-breakfast-quota` → `feat/promotions-manager`):** `#6` Configurable Complimentary Breakfast Quota + `#1` Promotions Manager (Phase 1 MVP, plus optional Phase 2 if client selects Section 1.4).
4. **Milestone D (`feat/booking-edit-approval`):** `#11` Booking Edit, Rate Override & Payment Correction with Admin Approval.

---

## Locked Product Decisions (2026-12-11 — Post `/grill-me`)

1. **#2 Room Max Total Occupancy Cap (Deluxe = 5 total):**
   - Keep existing extra-bed overflow math (`maxCapacity = 2` base adults, `maxChildren = 2` free children, `maxExtraBeds = 3` extra persons — e.g. a 3rd child overflows into an extra-person fee) **and** enforce hard total cap `adults + children <= maxTotalGuests` (`5` for Deluxe).
2. **#4 Night-Based Cancellation Policy:**
   - 1-night late cancellation charge uses the **first night's room rate** (capped at booking subtotal for 1-night stays).
   - **Applies retroactively to existing un-cancelled bookings** (respecting any `corporate-override` snapshot), and on multi-room cancellations charges **1 night per cancelled room**.
   - **Partial deposit rule:** Retain up to what the guest actually paid (`retainedAmount = min(netCollected, penalty)`, `policyRefund = max(0, netCollected - penalty)`) — no extra invoice if their deposit was less than 1 night.
   - **Guest Self-Cancellation Toggle (`guestCancellationEnabled`):** Instant-persisting toggle in Settings (default `true`). When toggled OFF, `/my-booking` hides the self-cancel button and shows a contact notice (Messenger + Phone), and `handleCancelBooking` rejects non-staff cancel requests (`403 GUEST_CANCELLATION_DISABLED`) while Staff/Admin cancellation remains active.
   - **Staff Cancellation Alerts:** Every guest self-cancellation (paid or unpaid) creates an in-app Admin Bell notification (clearly noting refund amount or ₱0) **and** sends a staff email alert to `RESEND_ADMIN_EMAIL`.
3. **#6 Complimentary Breakfast Quota & #1 Promotions Manager:**
   - Free quota (default `2` per room per morning) applies to **any meal in the breakfast catalog**.
   - Allocated to the **first `N` ordered meals per room per morning** regardless of which guest slots ordered (so if Guest 2 skips breakfast, Guests 1 & 3 receive the 2 free meals; extra ordered meals beyond `N` pay catalog price).
   - **Promo precedence:** An active promotion's `includedBreakfastGuestsPerRoom` overrides the hotel/room default when explicitly set (including `0` for a "Room-Only Flash Sale"), and inherits the hotel/room default if left blank/null.
   - **Homepage banner tie-breaker:** When multiple active promotions have `showOnHomepage: true`, render only the **single highest-priority** active promo (tie-broken by most recently updated).
4. **#13 Disable Online Booking Toggles:**
   - **Two separate instant-persisting toggles** in Settings (write immediately on click per `GOTCHAS.md` IFS-01, default `true`): **Public Online Booking (`/book`)** (`onlineBookingEnabled`) and **Corporate Online Booking (`/corporate/book`)** (`corporateBookingEnabled`).
   - When disabled, show the **Maintenance Card on `/book` (or `/corporate/book`) only** (with Messenger + Phone CTAs) — **no extra banner on the Homepage**. `/my-booking` and Admin walk-ins always stay enabled.
5. **#11 Booking Edit, Rate Override & Payment Correction with Admin Approval:**
   - Editable on all **active bookings up through `checked-in`** (`pending`, `payment-uploaded`, `payment-confirmed`, `confirmed`, `checked-in`); blocked on `checked-out` and `cancelled`.
   - **One pending edit request per booking at a time:** Front Desk can withdraw/cancel their pending request to submit a new one, or Admin approves/rejects it first.
   - **Room-scoped (booking details) / Reservation-scoped (payment corrections):** Booking field edits apply to that single room/booking only, automatically updating the parent reservation's total when part of a multi-room booking. Recorded payment corrections (amount, payment method, transaction reference) target the specific payment entry in the folio ledger.
   - **Audit-safe payment correction (Void & Replace — never hard-deleted):** When a payment correction is approved (or applied directly by Admin), the server marks the original payment entry `voided: true` (with `voidedAt`, `voidedBy`, `voidReason`, `replacedByPaymentId`) and appends the corrected replacement entry in the same transaction. Folio totals, receipts, Daily Close, and Reports exclude voided entries so miskeyed payments do **not** inflate Refunds, while the Folio payment history and History tab keep the struck-through voided record + reason for full auditability.
   - If an approved price reduction makes `totalPaid > newTotalPrice`, surface the negative balance using the existing **"Overpaid ₱X"** display in the Booking Drawer Folio header so staff can record a manual refund via the existing Refund flow.
   - Admin approval / direct-edit modal includes an optional **"Notify guest by email"** checkbox (default unchecked for typo/internal fixes; checkable for date/room/price changes).

---

## Feature Designs & Target Files

### Milestone A — `#2` Max Total Occupancy Cap & `#13` Disable Online Booking Toggles

#### `#2` Per-Room Maximum Total Occupancy Cap
- **Shared:** Add optional `maxTotalGuests?: number | null` to `RoomTypeEntry` in `shared/types/publicHotelConfig.ts` and `shared/utils/roomTypes.ts` (`normalizeRoomTypeEntry`, `deriveRoomTypeCapacity`).
- **Admin:** Preserve `maxTotalGuests` in `admin-app/src/context/AdminContext.tsx` (MRB-15-10) and expose numeric **"Max Total Guests (hard cap)"** in `admin-app/src/pages/RatesPage.tsx` / `SettingsPage.tsx`.
- **Guest & Server:** Clamp steppers in `guest-app/src/pages/BookingPage.tsx` and Admin walk-in modal (`BookingsPage.tsx`) once `adults + children === maxTotalGuests`; enforce server-side in `handleCreateBooking` and `handleCreateWalkin` (`guest-app/server/handlers/bookings.ts`).

#### `#13` Separate Public & Corporate Online Booking Toggles
- **Projection:** Project `onlineBookingEnabled`, `corporateBookingEnabled` (both default `true`), and `onlineBookingDisabledMessage` in `shared/types/publicHotelConfig.ts` and `guest-app/server/lib/publicHotelConfig.ts`.
- **Admin:** Add two instant-persisting switches + editable notice message in `admin-app/src/pages/SettingsPage.tsx`.
- **Guest & Server:** Render Maintenance Card with Messenger (reusing already-shipped `messengerUrl` in `PublicHotelConfig`) & Phone (`frontDeskPhone`) CTAs on `BookingPage.tsx` (when `!onlineBookingEnabled`) and `CorporateBookingPage.tsx` (when `!corporateBookingEnabled`); enforce server-side (`503 ONLINE_BOOKING_DISABLED`) in `handleCreateBooking`.

---

### Milestone B — `#4` Configurable Night-Based Cancellation Policy
- **Shared (`shared/utils/cancellation.ts`):**
  - Extend `CancellationPolicySnapshot` with `penaltyMode?: "percentage" | "nights"` (default `"percentage"`) and `penaltyNightsAfter?: number` (default `1`).
  - Extend `CancelPreviewChild` with `ratePerNight`, `firstNightRate`, and `numNights`.
  - In `evaluateCancelPreview`, when `penaltyMode === "nights"` and `!isBeforeCutoff`, compute `penaltyAmount = Math.min(subtotal, firstNightRate * penaltyNightsAfter)`, `retainedAmount = Math.min(netCollected, penaltyAmount)`, and `policyRefund = Math.max(0, netCollected - retainedAmount)`.
- **Server (`guest-app/server/handlers/bookings.ts`):**
  - In `handleCancelPreview` and `handleCancelBooking`, resolve active live Settings policy retroactively for un-cancelled bookings (unless the booking carries a `corporate-override` snapshot), charging 1 night per cancelled room on multi-room cancellations.
  - On guest self-cancellation, emit the unconditional staff Bell notification + `RESEND_ADMIN_EMAIL` email alert (reusing `noreply@sparkinnbohol.com` + `replyToEmail`). Coordinate with `plan/features/ADDON-PREP.md` (`AOP-03`) when the cancelled booking also has an `arranged` add-on so both alerts (or an escalated alert) fire cleanly without colliding.
- **Admin (`admin-app/src/pages/SettingsPage.tsx`) & Guest (`BookingLookupPage.tsx`):**
  - Add mode selector (`Percentage Refund` vs `N-Night Charge`), cutoff days input (default `3` days = `72` hours), penalty nights input (default `1`), live policy text preview, and an instant-persisting **Allow Guest Self-Cancellation** toggle (`guestCancellationEnabled`, projected via `PublicHotelConfig`).
  - When `guestCancellationEnabled === false`, `/my-booking` replaces the Cancel button with a Messenger/Phone contact notice and `handleCancelBooking` refuses non-staff cancel requests (`403 GUEST_CANCELLATION_DISABLED`).

---

### Milestone C — `#6` Configurable Complimentary Breakfast Quota + `#1` Promotions Manager
- **#6 Shared Complimentary Breakfast Slot Engine (`shared/utils/breakfastConfig.ts`, `shared/utils/bookingAddOns.ts`, `shared/utils/roomTypes.ts`):**
  - Add `defaultIncludedBreakfastGuestsPerRoom` (default `0`, settable to `2`) on `settings/breakfastConfig` (Settings → Dining) and optional per-room-type override `includedBreakfastGuestsPerRoom?: number | null` on `RoomTypeEntry` (Rates page).
  - Allocate complimentary slots (`isComplimentary: true`, price `₱0`, `originalPrice: meal.price`) to the first `N` ordered meals per room per morning; extra ordered meals pay catalog price; removing a complimentary meal creates `₱0` refund liability.
  - Wire UI badges in `BookingPage.tsx`, `/my-booking/breakfast`, and Admin walk-in grid, with server enforcement in `bookings.ts` and `breakfast-manage.ts`.
- **#1 Promotions Manager (Phase 1 MVP — `PRM-01..08` per `plan/features/PROMOTIONS.md`):**
  - `promotions/{promotionId}` collection + Firestore/Storage rules (`isStaff()` read, `isAdmin()` write).
  - Public projection inside `GET /api/public/hotel-config` (`activePromotions`).
  - Shared pricing hierarchy (`seasonalRates.ts`, `pricing.ts`, `bookingDiscounts.ts`) including mixed-window split nights, stacking toggles, Senior/PWD best-of-two, and reschedule repricing toggle.
  - Admin `/rates` → Promotions tab + Rate Calendar indicators + Walk-in selector; Guest Homepage single highest-priority promo banner + Rooms + Booking Step 1–4 (targeting the shipped stacked landscape room-type card layout on Step 1) + `/my-booking`.
- **Optional Phase 2 (`PRM-09..12`, if Client selects Section 1.4):**
  - `minNights`, `applicableDaysOfWeek`, `blackoutDates`, `link_only` (`?promo=<slug>`), transactional `usageCap`/`usageCount`, and Promo Revenue Attribution in `admin-app/src/pages/ReportsPage.tsx`.

---

### Milestone D — `#11` Booking Edit, Rate Override & Payment Correction with Admin Approval
- **Collection & Rules:** `bookingEditRequests/{requestId}` (`allow read: if isStaff(); allow write: if false;` — server Admin SDK only). Supports both booking field edits (`kind: "booking-edit"`) and recorded payment corrections (`kind: "payment-correction"`).
- **API Actions (`guest-app/server/handlers/booking-edits.ts` registered in `apiRouter.ts`):**
  - `POST /api/bookings/edit-request` (`isStaff()` — enforces one pending request per booking; supports `applyImmediately: true` when caller is `isAdmin()`).
  - `POST /api/bookings/edit-request/withdraw` (`isStaff()` — lets requester cancel their pending request).
  - `POST /api/bookings/edit-request/approve` (`isAdmin()` — transactional apply obeying FOL-03: for booking edits, re-verifies room availability if dates/room changed and updates room booking + parent reservation total; for payment corrections, marks original payment doc `voided: true` with audit metadata and appends the corrected replacement entry + refreshes denormalized `onsitePayments[]` and balance; writes `bookings.edit-approved` or `bookings.payment-corrected` audit row; optionally sends guest email if checked).
  - `POST /api/bookings/edit-request/reject` (`isAdmin()` — marks rejected with reason + audit row).
- **Editable Fields:**
  - **Booking details:** Guest name/email/phone, stay dates, room type/number, adults/children/extra beds (prefilled from the hydrated `numAdults` / `numChildren` / `extraBedCount` fields in `AdminContext`), manual rate/total override (with required reason; must preserve `"add-to-bill"` Spark Essentials store order charges). Date-changing edits must enforce the same stay-window guard as reschedule for any `breakfastSelections` or `otherAddOnSelections` / `otherAddOnPrep` entries falling outside the new stay range.
  - **Recorded payments:** Amount, payment method, and transaction reference on any non-voided positive **booking folio `payments` subcollection** entry (with required reason; executed as void-and-replace so the ledger remains append-only and never inflates Refunds). Explicitly scoped to folio room/booking payments — `storeOrders` counter payments are out of scope.
  - Allowed on `pending`, `payment-uploaded`, `payment-confirmed`, `confirmed`, `checked-in`; blocked on `checked-out` and `cancelled`.
- **Ledger, History & Reports Readers (`shared/utils/bookingPaidAmount.ts`, `shared/utils/bookingFolio.ts`, `shared/utils/bookingHistory.ts`, `admin-app/src/utils/bookingPaymentEntries.ts`, `admin-app/src/components/BookingHistoryTab.tsx`, `ReportsPage.tsx`):**
  - Filter out `voided === true` entries from `totalPaid`, balance, Daily Close, and Reports totals while displaying struck-through voided entries with reason in the Folio payment history.
  - Update `onsitePaymentEvent()` in `shared/utils/bookingHistory.ts` and `BookingHistoryTab.tsx` so `voided === true` payment entries render distinctly as `"Voided payment"` (struck-through with `voidReason` + `voidedBy`) instead of duplicate active `"Recorded payment"` rows, and add `"booking-edited"` / `"payment-corrected"` timeline event kinds.
- **Admin UI (`AdminContext.tsx`, `BookingsPage.tsx`, plus `MRB-16` components if shipped prior to Milestone D):**
  - Live `bookingEditRequests` listener (staff UID dep per RPT-01), **"Edit Booking / Override Rate"** modal, **"Request Correction" / "Correct Payment"** action on each Folio payment row, Admin side-by-side **Pending Edit Approval** card (before → after diff, price/balance delta, optional "Notify guest by email" checkbox using `noreply@sparkinnbohol.com` + `replyToEmail`), and Pending Edits filter badge.
  - **MRB Booking List (`9ba77f4`):** Surface the Pending Edits badge on the collapsible **MRB Reservation parent row** whenever any child room edit or reservation payment correction is pending (not only on collapsed child rows).
  - **MRB Drawer Placement (`plan/features/MRB-DRAWER-HIERARCHY.md`):** On single-room (`N = 1`) drawers, keep actions in the flat 7-tab layout. On `N > 1` stacked MRB drawers, place **Payment Correction** + reservation-scoped Pending Approval cards in **Section 2 (Reservation Folio)**, and **Edit Booking / Rate Override** + room-scoped Pending Approval cards (badged `Room {num}`) in **Section 3 (Room X → Room Actions)** / **Section 2 (Per-Room Breakdown)**.

---

## Verification & Rollout Checklist

- [ ] Rebuild API bundle (`npm run build:api -w guest-app`) after every milestone touching `guest-app/server/` or `shared/`.
- [ ] Run unit/API suites (`shared/`, `guest-app/tests/api/`, `admin-app/src/__tests__/`) + `tsc --noEmit` on both apps.
- [ ] Add Playwright E2E specs per milestone (`occupancy-cap-and-booking-toggle.spec.ts`, `night-based-cancellation.spec.ts`, `promotions-and-complimentary-breakfast.spec.ts`, `booking-edit-approval.spec.ts`).
- [ ] Deploy Firestore & Storage rules alongside Milestone C/D builds.
- [ ] Update affected feature MDs, `plan/project/ROADMAP.md`, and `plan/docs/DECISIONS-FEATURES.md`, then run `npm run docs:audit`.
