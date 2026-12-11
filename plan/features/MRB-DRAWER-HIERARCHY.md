# Multi-Room Booking Drawer Hierarchy (MRB-16 / Stacked Layout)
> App: `admin-app` (`/bookings` Booking Detail Drawer)
> Phase: Phase 12 — Post-Launch (Block `MRB-16`, proposed 2026-12-11, refined 2026-12-11)
> Status: Proposed (Spec locked — not yet implemented)
> Requires: `CLAUDE.md`, `plan/docs/FRONTEND.md`, `plan/admin-app/CLAUDE.md`, `plan/features/ADMIN-MOBILE.md`, `plan/features/BOOKINGS-MANAGEMENT.md`

---

## Problem Statement

Today's multi-room booking (MRB, `N > 1`) drawer places a room switcher (`Room 101 | Room 102 | ...`) at the very top with the disclaimer *"Actions below apply to this room unless marked."* That establishes a mental model that everything below the switcher belongs to the selected room. In practice, reservation-wide and room-specific data are interleaved right underneath it — often inside the same card or tab:

- **Header double-vision & scope mismatch:** The top reservation strip displays `All N rooms` Total / Paid / Balance, and immediately below it `BookingDrawerWorkspaceHeader` shows the selected room's status, dates, and guest breakdown right next to the exact same reservation-wide Total / Paid / Balance without a group label.
- **Hybrid Folio tab:** Inside `Folio`, reservation-wide totals (`Total / Paid / Balance`, `Charge breakdown`, `Payment history`, `Incidental charges`, `Collect`, `Print receipt PDF`) sit alongside room-specific controls (`View nightly rate details` inside the same Folio summary card, `BookingStoreOrdersCard`, `Discount or voucher`, `Spark Rewards Redemption`, and `Preview receipt page`). Switching rooms while on Folio freezes half the screen while changing the other half.
- **Leaking scopes in other tabs:** `Overview` mixes room-specific early check-in/bed setup with reservation-level preferences and expected arrival time; `History` mixes per-booking audit trails and room store orders with reservation-wide payments and charges; `Actions & Emails` relies on small scope chips (`this room` vs `all N rooms`), and `Cancel Booking` is badged `this room` even though clicking it opens a `This room / All N rooms` scope picker.

The underlying data model is already cleanly separated — **booker identity, money, payments, and receipts are reservation-level**, while **check-in, room assignment, breakfast, add-ons, and room moves are room-level**. This spec aligns the MRB drawer vertically to that exact hierarchy while leaving single-room (`N = 1`) and legacy (`reservationId == null`) drawers **completely untouched**.

---

## Locked Design Decisions (2026-12-11)

1. **MRB-only scope (`N > 1`).** Single-room (`N = 1`) and legacy (`reservationId == null`) bookings keep the existing flat 7-tab `BookingDrawerWorkspaceHeader` layout byte-equivalent. The stacked hierarchy activates only when `selectedReservationContext !== null`.
2. **Zero backend, API, or Firestore schema changes.** All reservation-level and room-level data (`reservationsMap`, `reservationPaidAmount`, `selectedReservationContext`, `selectedBookingPayments`, `selectedBookingCharges`, `storeOrders`, `bookings`) is already hydrated in `BookingsPage.tsx` and `AdminContext.tsx`.
3. **Stacked top-to-bottom hierarchy (no mixed tab bar):**
   - **Section 1 — Persistent Reservation Header:** Booker name, contact (`mailto:` / `tel:`), copyable reservation ref, booking source, stay date range (`varies by room` if divergent), and compact read-only guest requests / expected arrival time strip when non-empty.
   - **Section 2 — Collapsible Reservation Folio & Group Block:** Sits directly below the header. When collapsed, shows a single scannable summary bar (`All N rooms · Total / Paid / Balance`, payment status/alert pill, and quick `Expand Folio` / `Collect` / `Receipt` actions) so the Rooms section below sits immediately above the fold. When expanded, reveals the reservation-wide `Folio`, `History` (with room filter pills), and `Group Actions & Emails` tabs.
   - **Section 3 — Tabbed Rooms Section:** Sits below the Reservation Folio block inside a clearly framed `Rooms (N)` container. Top bar lists only the physical rooms (`Room 101 | Room 102 | Room 103`), and everything inside the selected room tab is 100% room-scoped (`Room Sub-Header` + `Overview`, `Check-in`, `Breakfast`, `Other Add-Ons`, `Room Actions`).
4. **Smart collapse/expand defaults:**
   - Opening from a **Reservation parent row (`Manage`)**, deep-linking via `?reservationId=` / `?reservationRef=`, or opening a reservation with **pending payment proof (`payment-uploaded`)** starts with the **Reservation Folio block expanded** (on its `Folio` tab).
   - Opening from a **specific child room row** or deep-linking via `?bookingId=` (when no payment proof is pending) starts with the **Reservation Folio block collapsed** and selects that room's tab directly below, so Front Desk can work check-in / breakfast / add-ons without scrolling past 1,000px of Folio.
   - Switching between sibling room tabs (`Room 101` → `Room 102`) preserves the currently active **room sub-tab** (e.g., checking in rooms sequentially).
5. **Discounts, Gov ID verification & Spark Rewards split:**
   - Money adjustments (`Apply discount / voucher`, `Re-verify rejected ID`, `Spark Rewards Redemption`) live inside **Reservation Folio → Per-Room Breakdown**, where every room is listed and expandable so every peso reconciles visually with the group total.
   - Senior/PWD ID photo verification stays inside **Room X → Check-in**. When the IDG gate blocks payment verification in Reservation Folio, the amber IDG alert banner provides a **one-click jump link** that collapses Folio (or scrolls) and switches straight to the affected room's `Check-in` tab.
6. **History tab placement:** Lives inside the **Reservation Folio & Group Block** (`History` tab) with client-side room filter pills (`All rooms | Room 101 | Room 102 | ...`), keeping the room sub-tab bar to 5 clean tabs.
7. **Locked cancellation scope per surface:**
   - **Room X → Room Actions** offers `Cancel Room X` (locked to `scope = "room"`).
   - **Reservation → Group Actions** offers `Cancel all N rooms` (locked to `scope = "reservation"`, hidden/disabled if all rooms are already `checked-out` or `cancelled`).
   - Both surfaces render `CancellationPreviewPanel` and require a cancellation reason (per BK-05 / CRL-06).
8. **Cancelled rooms remain inspectable:**
   - Cancelled sibling rooms stay clickable in the `Rooms (N)` tab bar as muted/strikethrough tabs with a red status dot so staff can inspect their `CancellationLiabilityPanel` or refund status.
   - In **Reservation Folio → Per-Room Breakdown**, cancelled rooms render as muted `Cancelled` rows excluded from the active room subtotal.
9. **Mobile layout (`< 768px`):**
   - The stacked layout naturally fits narrow viewports without cramped 2-in-1 tab bars: compact Reservation Header → 1-row collapsible Folio summary bar → horizontally scrollable `Rooms (N)` tabs → horizontally scrollable Room sub-tabs, all with 44px minimum touch targets.

---

## Information Architecture & Scope Map

### Vertical Layout Order (MRB `N > 1`)

1. **Drawer Title:** `Reservation {reservationRef}` (replaces `Booking {bookingRef}` for `N > 1`).
2. **Section 1 — Persistent Reservation Header:**
   - Booker name, clickable `mailto:` and `tel:`, copyable reservation ref, booking source, room count (`N rooms`).
   - Date range (with `varies by room` badge and per-room tooltip when `actualDateRange.isDivergent === true`, preserving `data-testid="reservation-strip-actual-range"`).
   - Compact read-only **Guest requests / expected arrival time** strip when any reservation-level preference, request, or arrival time is present.
3. **Section 2 — Collapsible Reservation Folio & Group Block:**
   - **Always-visible header bar** (preserving `data-testid="reservation-strip-money"`): `Reservation Folio · All N rooms`, inline `Total / Paid / Balance` pills, red alert dot/badge when proof pending or balance due, plus `Expand / Collapse` toggle.
   - **Expanded panel** with 3 reservation-only tabs (`Folio`, `History`, `Group Actions & Emails`):
     - **Folio:** Group `Total / Paid / Balance`, Charge breakdown, expandable **Per-Room Breakdown** (`Room 101`, `Room 102`, ... with nightly rate details, discount/voucher, Re-verify ID, Spark Rewards), all rooms' Spark Essentials orders (badged `Room {num}`), Incidental charges, Payment proof & verification (with IDG jump link to affected room's `Check-in`), Payment history, Refunds, and `Print receipt PDF`.
     - **History:** Group timeline merging payments, charges, store orders, milestones, and reschedule history across all rooms, with room filter pills (`All rooms | Room 101 | ...`).
     - **Group Actions & Emails:** `Confirm with Balance`, `Add room to this reservation` (preserving `data-testid="add-room-button"`), locked `Cancel all N rooms`, and reservation email resend controls.
4. **Section 3 — Framed `Rooms (N)` Section:**
   - Clean room tab bar (`Room 101 | Room 102 | Room 103`, preserving `data-testid="mrb-room-pill-{roomNumber}"`) with status dots; cancelled rooms rendered muted/strikethrough with a red dot.
   - Active room card (`rounded-card` border + light tint header):
     - **Compact Room Sub-Header:** Room # & type, status badge, approved early check-in badge, room dates & nights, Adults / Children / Extra breakdown, **this room's subtotal only** (`totalPrice + otherAddOnTotal`), provenance line, and 4-step lifecycle stepper.
     - `CancellationLiabilityPanel` when viewing a cancelled room.
     - **5 Room Sub-Tabs:** `Overview` (early check-in, bed setup, staff notes), `Check-in` (readiness, registration form, Senior/PWD ID photo verification), `Breakfast`, `Other Add-Ons`, `Room Actions` (`Move / upgrade room`, `Extend stay`, locked `Cancel Room X`).

### Scope Mapping Table

| Feature / Panel | Single-Room (`N = 1`) — Unchanged | MRB (`N > 1`) — Authoritative Home |
|---|---|---|
| Booker identity, contact, source, dates | `BookingDrawerWorkspaceHeader` | **Section 1: Reservation Header** |
| Reservation special requests & arrival time | Overview tab | **Section 1: Reservation Header** (compact read-only strip) |
| Group Total / Paid / Balance | `BookingDrawerWorkspaceHeader` | **Section 2: Reservation Folio Bar** (once, never duplicated in rooms) |
| Charge breakdown, Payment proof, Payment history, Refunds, Incidentals, Receipt PDF | Folio tab | **Section 2: Reservation Folio** (expanded) |
| Per-room nightly rate breakdown, Discount/Voucher, Re-verify ID, Spark Rewards | Folio tab | **Section 2: Reservation Folio → Per-Room Breakdown** |
| Spark Essentials store orders | Folio tab (single booking) | **Section 2: Reservation Folio** (all N rooms' orders, badged `Room {num}`) |
| Activity timeline | History tab | **Section 2: Reservation → History** (with room filter pills) |
| Confirm with balance, Add room, Cancel all N rooms, Group emails | Actions & Emails tab | **Section 2: Reservation → Group Actions & Emails** |
| Room status, lifecycle, dates, guests, **room subtotal**, provenance | `BookingDrawerWorkspaceHeader` | **Section 3: Room X → Room Sub-Header** |
| Early check-in, bed setup, staff special-request notes | Overview tab | **Section 3: Room X → Overview** |
| Check-in readiness, registration form, Senior/PWD ID photo verification | Check-in tab | **Section 3: Room X → Check-in** |
| Breakfast meal grid & refund liability | Breakfast tab | **Section 3: Room X → Breakfast** |
| Other Add-Ons grid | Other Add-Ons tab | **Section 3: Room X → Other Add-Ons** |
| Move / upgrade room, Extend stay, Cancel this room | Actions & Emails tab | **Section 3: Room X → Room Actions** |

### Sticky Footer Primary CTA Contract (MRB)

- **When Reservation Folio block is expanded** and requires financial action:
  - Any room in `payment-uploaded` → `Verify & Record Payment` (gated by IDG).
  - Group `balance > 0` (at least one active room in `confirmed` / `checked-in` / `checked-out`) → `Collect ₱{balance}`.
- **Otherwise (working in the selected Room X tab):**
  - `pending` → `Confirm Room {num}`
  - `payment-uploaded` → `Expand Folio to verify payment` (expands Section 2 and scrolls to proof)
  - `payment-confirmed` → `Confirm Room {num}`
  - `confirmed` → `Check in Room {num}`
  - `checked-in` → `Check out Room {num}`
  - `checked-out` / `cancelled` → no primary lifecycle CTA.

---

## Component & File Plan

### New Components (Extracted Out of `BookingsPage.tsx`)

1. **`admin-app/src/components/MrbReservationHeader.tsx`**
   - Renders Section 1 (Booker name, `mailto:`/`tel:`, copyable reservation ref, source, room count, stay dates + `varies by room` badge, compact guest requests/arrival strip).
2. **`admin-app/src/components/MrbReservationFolioBlock.tsx`**
   - Renders Section 2: collapsible bar with group `Total / Paid / Balance` (`reservation-strip-money`) + alert indicators, and expanded 3-tab body (`Folio`, `History`, `Group Actions & Emails`).
3. **`admin-app/src/components/MrbFolioRoomBreakdown.tsx`**
   - Renders inside expanded Reservation Folio: expandable per-room rows showing each room's subtotal, status pill (muted for cancelled rooms), nightly `AdminPriceBreakdown`, discount/voucher / Re-verify ID, and Spark Rewards controls — reconciling 100% with the group total.
4. **`admin-app/src/components/MrbRoomsSection.tsx`**
   - Renders Section 3: framed `Rooms (N)` container, horizontally scrollable room tab bar (`mrb-room-pill-{roomNumber}`), compact Room Sub-Header (room-only subtotal, guests, dates, lifecycle, provenance), and the 5-tab room sub-bar (`Overview`, `Check-in`, `Breakfast`, `Other Add-Ons`, `Room Actions`).

### Existing Files to Extend

1. **`admin-app/src/components/BookingStoreOrdersCard.tsx`**
   - Optional `roomNumberByBookingId?: Record<string, string>` prop for MRB Folio mode: renders a `Room {num}` chip on each order row and supports placing a new order for a chosen active room. Single-room callers stay unchanged.
2. **`admin-app/src/components/BookingHistoryTab.tsx`**
   - Optional `rooms?: Booking[]` prop for MRB Reservation History mode: merges milestones, `rescheduleHistory[]`, and store orders across all sibling rooms alongside the already-loaded reservation payments & charges, with client-side room filter pills (`All rooms` / `Room 101` / ...). Keeps active-only audit listener discipline (never mounts N×2 simultaneous audit listeners).
3. **`admin-app/src/pages/BookingsPage.tsx`**
   - Adds `isMrbFolioExpanded`, `mrbReservationTab` (`"folio" | "history" | "actions"`), and `mrbRoomTab` (`"overview" | "check-in" | "breakfast" | "addons" | "actions"`) states when `selectedReservationContext !== null`.
   - Keeps `N = 1` / legacy branch completely untouched.
   - Wires smart expand/collapse defaults on drawer open, IDG jump-to-room-checkin, locked cancel scopes, and scope-aware sticky footer CTA.
   - Omits single-room `Preview receipt page` in MRB Folio so staff only see reservation-accurate `Print receipt PDF`.

---

## Verification & Implementation Checklist

- [ ] Create feature branch `feature/mrb-drawer-hierarchy` off `dev`.
- [ ] Build `MrbReservationHeader.tsx`, `MrbReservationFolioBlock.tsx`, `MrbFolioRoomBreakdown.tsx`, and `MrbRoomsSection.tsx` with 44px touch targets, `aria-expanded` / `aria-selected`, keyboard arrow nav, and mobile horizontal scroll.
- [ ] Add optional room badges to `BookingStoreOrdersCard.tsx` and optional multi-room merge + room filter pills to `BookingHistoryTab.tsx`.
- [ ] Wire the stacked MRB layout in `BookingsPage.tsx`, preserving `N = 1` / legacy byte-equivalence, smart collapse/expand defaults, IDG one-click jump to Room Check-in, locked cancel scopes, and scope-aware sticky footer CTA.
- [ ] Add `admin-app/src/__tests__/mrb-drawer-hierarchy.test.tsx` (`react-dom/server` render tests + source-contract guards) and reconcile any affected assertions in existing MRB/drawer tests.
- [ ] Verify `npm run build -w admin-app` and `npx vitest run` in `admin-app` pass with zero regressions.
- [ ] Update `plan/features/BOOKINGS-MANAGEMENT.md` and `plan/docs/DECISIONS-FEATURES.md` upon implementation, and run `npm run docs:audit`.
- [ ] Visually verify both `N = 1` (zero regressions) and `N > 1` (desktop + mobile, Folio expanded & collapsed) in the browser before merging to `dev`.
