# Multi-Room Booking Drawer Hierarchy (MRB-16 / Option A)
> App: `admin-app` (`/bookings` Booking Detail Drawer)
> Phase: Phase 12 — Post-Launch (Block `MRB-16`, proposed 2026-12-11)
> Status: Proposed (Spec locked via `/grill-me` — not yet implemented)
> Requires: `CLAUDE.md`, `plan/docs/FRONTEND.md`, `plan/admin-app/CLAUDE.md`, `plan/features/ADMIN-MOBILE.md`, `plan/features/BOOKINGS-MANAGEMENT.md`

---

## Problem Statement

Today's multi-room booking (MRB, `N > 1`) drawer places a room switcher (`Room 101 | Room 102 | ...`) at the very top with the disclaimer *"Actions below apply to this room unless marked."* That establishes a mental model that everything below the switcher belongs to the selected room. In practice, reservation-wide and room-specific data are interleaved right underneath it — often inside the same card or tab:

- **Header double-vision & scope mismatch:** The top reservation strip displays `All N rooms` Total / Paid / Balance, and immediately below it `BookingDrawerWorkspaceHeader` shows the selected room's status, dates, and guest breakdown right next to the exact same reservation-wide Total / Paid / Balance without a group label.
- **Hybrid Folio tab:** Inside `Folio`, reservation-wide totals (`Total / Paid / Balance`, `Charge breakdown`, `Payment history`, `Incidental charges`, `Collect`, `Print receipt PDF`) sit alongside room-specific controls (`View nightly rate details` inside the same Folio summary card, `BookingStoreOrdersCard`, `Discount or voucher`, `Spark Rewards Redemption`, and `Preview receipt page`). Switching rooms while on Folio freezes half the screen while changing the other half.
- **Leaking scopes in other tabs:** `Overview` mixes room-specific early check-in/bed setup with reservation-level preferences and expected arrival time; `History` mixes per-booking audit trails and room store orders with reservation-wide payments and charges; `Actions & Emails` relies on small scope chips (`this room` vs `all N rooms`), and `Cancel Booking` is badged `this room` even though clicking it opens a `This room / All N rooms` scope picker.

The underlying data model is already cleanly separated — **money, payments, and receipts are reservation-level**, while **check-in, room assignment, breakfast, add-ons, and room moves are room-level**. This spec aligns the MRB drawer UI to that hierarchy while leaving single-room (`N = 1`) and legacy (`reservationId == null`) drawers **completely untouched**.

---

## Locked Design Decisions (2026-12-11)

1. **MRB-only scope (`N > 1`).** Single-room (`N = 1`) and legacy (`reservationId == null`) bookings keep the existing flat 7-tab `BookingDrawerWorkspaceHeader` layout byte-equivalent. The 2-level hierarchy activates only when `selectedReservationContext !== null`.
2. **Zero backend, API, or Firestore schema changes.** All reservation-level and room-level data (`reservationsMap`, `reservationPaidAmount`, `selectedReservationContext`, `selectedBookingPayments`, `selectedBookingCharges`, `storeOrders`, `bookings`) is already hydrated in `BookingsPage.tsx` and `AdminContext.tsx`.
3. **History tab placement:** Lives at the **Reservation** level only, with room filter pills (`All rooms | Room 101 | Room 102 | ...`). Avoids duplicating the tab inside every room and keeps the room sub-tab bar to 5 clean tabs.
4. **Smart entry points:**
   - Clicking a **Reservation parent row (`Manage`)** or deep-linking via `?reservationId=` / `?reservationRef=` lands on **Reservation → Folio**.
   - Clicking a **specific child room row** or deep-linking via `?bookingId=` lands on **Room X → Overview** (with one-tap access to Reservation `Folio` or sibling rooms in the top switcher).
   - Switching between sibling rooms (`Room 101` → `Room 102`) preserves the currently active **room sub-tab** (e.g., working through `Check-in` room by room).
5. **Discounts, Gov ID verification & Spark Rewards split:**
   - Money adjustments (`Apply discount / voucher`, `Re-verify rejected ID`, `Spark Rewards Redemption`) live inside **Reservation → Folio → Per-Room Breakdown**, where every room is listed and expandable so every peso reconciles visually with the group total.
   - Senior/PWD ID photo verification stays inside **Room X → Check-in**. When the IDG gate blocks payment verification in Reservation → Folio, the amber IDG alert banner provides a **one-click jump link** directly to the affected room's `Check-in` tab.
6. **Reservation-level Guest Requests & Expected Arrival Time:**
   - When non-empty, a compact read-only summary strip (expected arrival time + preferences/request snippet) renders inside the **persistent Reservation Header** so Front Desk sees it regardless of active tab or room.
   - Each room's `bedSetup` and staff-captured notes (`BookingSpecialRequestsEditor`) stay inside **Room X → Overview**.
7. **Locked cancellation scope per surface:**
   - **Room X → Room Actions** offers `Cancel Room X` (locked to `scope = "room"`).
   - **Reservation → Group Actions** offers `Cancel all N rooms` (locked to `scope = "reservation"`, hidden/disabled if all rooms are already `checked-out` or `cancelled`).
   - Both surfaces render `CancellationPreviewPanel` and require a cancellation reason (per BK-05 / CRL-06).
8. **Cancelled rooms remain inspectable:**
   - Cancelled sibling rooms stay clickable in the top Room pills bar as muted/strikethrough pills with a red status dot so staff can inspect their `CancellationLiabilityPanel` or refund status.
   - In **Reservation → Folio → Per-Room Breakdown**, cancelled rooms render as muted `Cancelled` rows excluded from the active room subtotal.
9. **Mobile navigation (`< 768px`):**
   - One horizontally scrollable top scope strip (`Folio · History · Group | Rm 101 · Rm 102`) with 44px minimum touch targets.
   - When a room is selected, a compact horizontally scrollable Room sub-tab row (`Overview · Check-in · Breakfast · Add-Ons · Actions`) appears directly underneath it with sticky positioning.

---

## Information Architecture & Scope Map

### Top-Level Structure (MRB `N > 1`)

- **Drawer title:** `Reservation {reservationRef}` (replaces `Booking {bookingRef}` for `N > 1`).
- **Persistent Reservation Header:**
  - Reservation ref (copyable), room count badge (`N rooms`), guest name, clickable `mailto:` and `tel:`, booking source.
  - Date range (with `varies by room` badge and per-room tooltip when `actualDateRange.isDivergent === true`, preserving `data-testid="reservation-strip-actual-range"`).
  - Single **`All N rooms` Total / Paid / Balance** strip (preserving `data-testid="reservation-strip-money"` — never duplicated below).
  - Compact read-only **Guest requests / expected arrival time** strip when any reservation-level preference, request, or arrival time is present.
- **Top-Level Scope Switcher (`role="tablist"`):**
  - **Reservation group:** `Folio` (red indicator dot when group balance due or payment proof pending), `History`, `Group Actions`.
  - Visual divider.
  - **Rooms group:** Status-dot room pills (`Room 101`, `Room 102`, ..., preserving `data-testid="mrb-room-pill-{roomNumber}"`). Cancelled rooms appear muted/strikethrough with a red dot.

### Scope Mapping Table

| Feature / Panel | Single-Room (`N = 1`) — Unchanged | MRB (`N > 1`) — Authoritative Home |
|---|---|---|
| Guest identity & contact | `BookingDrawerWorkspaceHeader` | **Persistent Reservation Header** |
| Group Total / Paid / Balance | `BookingDrawerWorkspaceHeader` | **Persistent Reservation Header** (once) |
| Reservation special requests & arrival time | Overview tab | **Persistent Reservation Header** (compact read-only strip) |
| Folio summary, Charge breakdown, Payment proof, Payment history, Refunds, Incidentals, Receipt PDF | Folio tab | **Reservation → Folio** |
| Per-room nightly rate breakdown, Discount/Voucher, Re-verify rejected ID, Spark Rewards | Folio tab | **Reservation → Folio → Per-Room Breakdown** |
| Spark Essentials store orders | Folio tab (single booking) | **Reservation → Folio** (all N rooms' orders, each row badged `Room {num}`) |
| Activity timeline | History tab | **Reservation → History** (all rooms + group payments/charges, with room filter pills) |
| Confirm with balance, Add room, Cancel all N rooms, Group emails | Actions & Emails tab | **Reservation → Group Actions & Emails** |
| Room status, lifecycle stepper, room dates, guest breakdown, **room subtotal**, provenance | `BookingDrawerWorkspaceHeader` | **Room X → Room Sub-Header** |
| Cancellation liability panel (when room cancelled) | Top of drawer | **Room X** (top of Room X workspace when viewing a cancelled room) |
| Early check-in, bed setup, staff special-request notes | Overview tab | **Room X → Overview** |
| Check-in readiness, registration form, Senior/PWD ID photo verification | Check-in tab | **Room X → Check-in** |
| Breakfast meal grid & refund liability | Breakfast tab | **Room X → Breakfast** |
| Other Add-Ons grid | Other Add-Ons tab | **Room X → Other Add-Ons** |
| Move / upgrade room, Extend stay, Cancel this room | Actions & Emails tab | **Room X → Room Actions** |

### Sticky Footer Primary CTA Contract (MRB)

The sticky footer CTA follows the active scope — eliminating the need for `this room` / `all N rooms` disclaimer badges on buttons:

- **When in Reservation scope (`Folio`, `History`, `Group Actions`):**
  - Any room in `payment-uploaded` → `Review proof in Folio` (or `Verify & Record Payment` when already on Folio, gated by IDG).
  - Group `balance > 0` on `Folio` (and at least one active room in `confirmed` / `checked-in` / `checked-out`) → `Collect ₱{balance}`.
  - Otherwise → no misleading room check-in/check-out CTA; secondary `Group Actions` shortcut remains available.
- **When in Room X scope (`Overview`, `Check-in`, `Breakfast`, `Other Add-Ons`, `Room Actions`):**
  - `pending` → `Confirm Room {num}`
  - `payment-uploaded` → `Go to Reservation Folio to verify payment` (one-tap switch to `Reservation → Folio`)
  - `payment-confirmed` → `Confirm Room {num}`
  - `confirmed` → `Check in Room {num}`
  - `checked-in` → `Check out Room {num}`
  - `checked-out` / `cancelled` → no primary lifecycle CTA.

---

## Component & File Plan

### New Components (Extracted Out of `BookingsPage.tsx`)

1. **`admin-app/src/components/MrbDrawerNav.tsx`**
   - Owns the `MrbDrawerScope` discriminated union (`reservation` vs `room`), the Persistent Reservation Header, and the Top-Level Scope Switcher (`role="tablist"`, keyboard arrow-key navigation, 44px touch targets, horizontal mobile scroll).
2. **`admin-app/src/components/MrbRoomSubHeader.tsx`**
   - Compact room-only header (status badge, room # & type, approved early check-in badge, room dates & nights, Adults/Children/Extra breakdown, **this room's subtotal**, provenance line, 4-step lifecycle indicator) + the 5-tab room sub-bar (`Overview`, `Check-in`, `Breakfast`, `Other Add-Ons`, `Room Actions`).
3. **`admin-app/src/components/MrbFolioRoomBreakdown.tsx`**
   - Renders inside **Reservation → Folio**. Lists all rooms in the reservation as expandable rows with per-room subtotal, status pill, discount/voucher chip, and Spark Rewards chip. Expanding a room reveals its `AdminPriceBreakdown`, room-level `Apply discount` / `Re-verify ID`, and `Spark Rewards Redemption` controls. Footer sum reconciles directly against `selectedFolioBaseTotal + selectedFolioOtherAddOnTotal`.

### Existing Files to Extend

1. **`admin-app/src/components/BookingStoreOrdersCard.tsx`**
   - Optional `roomNumberByBookingId?: Record<string, string>` prop for MRB Folio mode: renders a `Room {num}` chip on each store order row and allows creating a new store order for a chosen active room. Single-room callers omit the prop and stay unchanged.
2. **`admin-app/src/components/BookingHistoryTab.tsx`**
   - Optional `rooms?: Booking[]` prop for MRB Reservation History mode: merges milestones, `rescheduleHistory[]`, and store orders across all sibling rooms alongside the already-loaded reservation payments & charges, with client-side room filter pills (`All rooms` / `Room 101` / `Room 102`). Preserves active-only audit listener discipline (never attaches N×2 simultaneous audit listeners on mount).
3. **`admin-app/src/pages/BookingsPage.tsx`**
   - Manages `mrbScope` state (`null` for `N = 1` / legacy bookings), keeps `selectedBooking` synced with the active room (or lead room when in Reservation scope so existing modals work without API changes), branches the `<Drawer>` body cleanly between the untouched `N = 1` layout and the new Option A MRB layout, and routes `renderBookingPrimaryAction()` through the active scope.
   - Replaces the single-room `Preview receipt page` link in MRB Folio so staff only see reservation-accurate receipt actions (`Print receipt PDF`).

---

## Verification & Implementation Checklist

- [ ] Create feature branch `feature/mrb-drawer-hierarchy` off `dev`.
- [ ] Build `MrbDrawerNav.tsx` and `MrbRoomSubHeader.tsx` with 44px touch targets, `aria-selected`, keyboard arrow nav, and mobile horizontal scroll.
- [ ] Build `MrbFolioRoomBreakdown.tsx` (including cancelled-room muted state and subtotal reconciliation) and add optional room badges to `BookingStoreOrdersCard.tsx`.
- [ ] Extend `BookingHistoryTab.tsx` with optional multi-room merge + room filter pills (without multiplying Firestore listeners).
- [ ] Wire Option A MRB branch in `BookingsPage.tsx`, preserving `N = 1` / legacy byte-equivalence, smart entry points, IDG one-click jump to Room Check-in, locked cancel scopes, and scope-aware sticky footer CTA.
- [ ] Add `admin-app/src/__tests__/mrb-drawer-hierarchy.test.tsx` (`react-dom/server` render tests + source-contract guards) and reconcile any affected assertions in `mrb-12-admin-reservation-affordance.test.ts`, `mrb-07-admin-multi-room.test.ts`, `mrb-14-04-per-child-dates-ui.test.ts`, `phase-12-booking-drawer-ux.test.ts`, and `phase-12-booking-drawer-folio-interaction.test.ts`.
- [ ] Verify `npm run build -w admin-app` and `npx vitest run` in `admin-app` pass with zero regressions.
- [ ] Update `plan/features/BOOKINGS-MANAGEMENT.md` and `plan/docs/DECISIONS-FEATURES.md` upon implementation, and run `npm run docs:audit`.
- [ ] Visually verify both `N = 1` (zero regressions) and `N > 1` (desktop + mobile) in the browser before merging to `dev`.
