# Dashboard Overview
> App: admin-app
> Phase: Phase 5 — Admin Bookings Management
> Requires: CLAUDE.md, docs/FRONTEND.md, docs/BACKEND.md, plan/admin-app/CLAUDE.md
> Design ref: spark-inn-design-spec.md §Dashboard Overview

## Overview

The main dashboard at `/` — the first screen staff see after login. Designed for rapid scanning: contextual stats, urgent operational alerts first, compact daily operations, live room status grid with housekeeping toggles, and today's arrivals/departures. No decorative elements — every element is actionable or informational.

---

## UX Checklist
> Apply `plan/docs/FRONTEND.md §UX Philosophy` to every screen in this feature.

- [x] Most common action is reachable in ≤ 2 clicks from the sidebar
- [x] Loading state uses skeleton, not spinner
- [x] Drawers save without full page reload — optimistic update, toast on success
- [x] Every error state has a plain-language message and a next step — no dead ends
- [x] Destructive actions have a single confirmation step — not buried in menus
- [x] Empty states explain why data is missing and what to do

---

## UI Checklist

- [x] Stat summary widget (`at a glance`, `dashboard-kpi-strip`) — unified white 2×2 KPI card in the Right Column right below `desk queue` (above Weekly Occupancy) with subtle internal hairline dividers and a shared `Show/Hide ₱` privacy toggle in its header: Occupancy Rate (today), Bookings (this month), Revenue (this month, masked by default), and Store Sales (delivered store revenue this month + active order count, deep-linking to `/store`); collapses cleanly to a 3-metric grid when Store is disabled with no activity, and lets Today's Shift Ops sit directly at the top of the page. Occupancy, Bookings, and Revenue include info tooltips explaining their calculation.
- [x] `StatsCard.tsx` — supports `default` and `compact` variants, label, value, optional context/trend, optional help tooltip, optional header action, and `data-testid`; hidden revenue displays a masked peso figure rather than the word "Hidden"
- [x] Operational hierarchy (Band 2–5) — Daily ops (Arrivals, Departures, Breakfast Prep) sit in Band 2 right under the slim KPI strip so shift check-ins/outs/breakfast are always visible above the fold; Band 3–4 uses a single continuous 2-column layout (`1.25fr / 0.75fr`) so the right rail has no dead whitespace: Left Column holds Pending Payment Alerts, the unified tabbed **Spark Essentials** card (`dashboard-store-orders-widget`, combining Active Store Orders with one-click quick-advance and COD/online payment confirmation modal alongside Low Stock Store Alerts when alerts exist, auto-defaulting to Orders when active or Low Stock when orders are empty), and the live Room Grid; Right Column holds the unified tabbed **Desk Queue** (`dashboard-desk-queue`) combining Overdue Check-outs (with emphasized red warning badge & pulsing dot even when inactive), Active Guest Chats, Upcoming Add-On Prep, Early Check-in Requests, Pending Refunds (`dashboard-pending-refunds-card`), and New Corporate Inquiries, followed immediately by Weekly Occupancy chart. Recent Activity in Band 5 toggles between Recent Bookings and Recent Store Orders.
- [x] Room status grid — one cell per room (all active rooms), shows room number, type, booking status badge, housekeeping status badge
- [x] Housekeeping status toggle per room — Clean / Dirty / In Progress — tap/click cycles through states, instant Firestore update
- [x] Pending payment alerts section — list of bookings with status `"payment-uploaded"`, guest name, room, date submitted, Confirm Payment CTA; warm attention styling when non-empty
- [x] **Early check-in requests section** (EC-01, 2026-08-21; empty-state update feat/early-checkin-empty-state, 2026-08-22) — list of bookings with `earlyCheckIn.status === "requested"`, guest name, requested time, optional guest notes, room number, **Approve** + **Decline** buttons per row; Decline opens the shared `ConfirmForm` with a required reason; container always renders (mirrors the pending-payments summary tile pattern — neutral gray tone + "No pending requests" copy when empty so staff see the section is empty, not broken); sibling to + styled like the pending-payments card
- [x] New corporate inquiries section — shown only when `corporateInquiries` has `status: "new"` rows; each row shows company, contact, requested room count, opens `/corporate?inquiryId=...`, and includes a tooltip explaining that only fresh/new leads appear here
- [x] Today's check-ins list — bookings with `checkIn = today` and status `"confirmed"`; compact muted row when empty
- [x] **Approved early check-in badge on Today's Check-Ins** (feat/early-checkin-arrivals-badge, 2026-08-21) — bookings whose `earlyCheckIn.status === "approved"` render an inline green pill in the check-ins row showing `early <time>` with a `Check` glyph (lucide); gated on `approved` only — declined + pending requests live in their own widgets. The badge text follows the existing `confirmedTime || requestedTime` precedence (the same rule used in the guest email confirmation + StaysPage + RewardsPage) so when staff override the guest's requested time, the badge reflects the staff override. `data-testid="early-checkin-arrival-badge"` is per-booking for the e2e harness; the `title=` carries the full ISO-style text for hover-tooltip.
- [x] Today's check-outs list — bookings with `checkOut = today` and status `"checked-in"`; compact muted row when empty
- [x] Overdue Check-outs warning section — shown only when at least one booking has status `"checked-in"` and either `checkOut` is before today's Manila date or `checkOut` is today and Manila current time is at/after configured checkout time; each row shows guest name, room number, overdue timing, and opens the booking drawer for checkout action
- [x] Recent bookings table — last 10 bookings regardless of status, clickable rows to booking detail
- [x] Intercom unread indicator — badge on sidebar nav item, count of unread messages across all rooms
- [x] **Today's Breakfast Prep section** — see §Implementation Plan — Today's Breakfast Prep below
- [x] All sections real-time via `onSnapshot`

## Data & Logic Checklist

- [x] Stat cards computed from Firestore queries — occupancy from room statuses; revenue from `payment-confirmed`, `confirmed`, `checked-in`, and `checked-out` bookings checking in this month, matching the Reports revenue basis
- [x] Room grid: `onSnapshot` on `rooms` collection — all rooms always shown regardless of status
- [x] Housekeeping toggle: `updateDoc` on `rooms/{roomId}` — update `housekeepingStatus` field
- [x] **Housekeeping attribution (ATR-03 + ATR-05, 2026-11-20)**: the toggle also stamps `housekeepingUpdatedAt` / `housekeepingUpdatedBy` / `housekeepingUpdatedByName` on the room document, and the grid's housekeeping chip renders "by {name}" underneath the status. Before ATR-03 a room carried no trace of who set the status, so the desk could not tell whether "Clean" meant "cleaned by Juan" or "never touched". The chip shows the name only when the room carries one — a legacy room renders exactly as it did before.
- [x] **Pending early check-ins**: query `bookings` where `earlyCheckIn.status === "requested"` — derived from the existing `bookings` `onSnapshot`, no second listener; sorted oldest-requested first so staff clear the longest-waiting requests first
- [x] **Early check-in Approve / Decline actions** (EC-01): call the existing `AdminContext.resolveEarlyCheckin(bookingId, "approved" | "declined", staffNote?)` which hits the existing `POST /api/bookings/early-checkin-resolve` route — no new API surface, no new Vercel function
- [x] New corporate inquiries: use the existing `AdminContext.corporateInquiries` snapshot and filter `status == "new"` for dashboard action cards
- [x] Today's check-ins: query `bookings` where `checkIn` is today AND `status == "confirmed"`
- [x] Today's check-outs: query `bookings` where `checkOut` is today AND `status == "checked-in"`
- [x] Overdue check-outs: filter bookings where `status == "checked-in"` and (`checkOut < todayKey` OR `checkOut == todayKey` after `settings/hotelConfig.checkOutTime`, falling back to `hotel.config.ts`); `todayKey` and current time come from the shared Manila-date helper
- [x] Recent bookings: query `bookings` ordered by `createdAt desc`, limit 10
- [x] Intercom unread count: aggregate query across all `intercoms/{roomId}/messages` where `isRead: false` AND `sender: "guest"`
- [x] Confirm Payment CTA: updates booking status to `"payment-confirmed"` + triggers email

## Implementation Plan — Today's Breakfast Prep (raised by owner, 2026-07-09 — **shipped**: `DashboardPage.tsx` renders the Today's Breakfast section with per-guest Served toggles persisting to `booking.breakfastServed`, an unserved-count badge, and empty state)

### Goal

Front desk currently has no single, guided place to see "who ordered breakfast today, what did they order, and has it gone out yet." Give them one.

### Current State

`ReportsPage.tsx` already has the core aggregation logic (`dailyKitchenPrep`, lines ~306-331): it walks every breakfast-enabled booking's `breakfastSelections` map (`plan/docs/BACKEND.md §bookings` — keyed `yyyy-mm-dd-guest-n` → selected silog item name) and produces a per-date, per-item count. This is a **report** — it's on the Reports page, not the Dashboard, isn't scoped to "today" by default, and has no notion of "served" at all; it's a static count for kitchen quantity planning, not a checklist staff can work through.

### Target Behavior

- ✅ New Dashboard section — "Today's Breakfast" — showing every guest with a breakfast selection for today (`checkIn ≤ today < checkOut`, `hasBreakfast: true`, per-guest-per-day entries from `breakfastSelections` for today's date key), each row: room number, guest name, selected silog item, and a Served / Not Served toggle.
- ✅ Toggling "Served" persists immediately (optimistic update + Firestore write, matching the rest of the dashboard's real-time pattern) so any staff member on shift sees the same up-to-date checklist — this is the "guided" part the owner asked for: front desk can tell at a glance what's left to go out this morning without cross-referencing the booking drawer per room.
- ✅ Section groups or badges by status — e.g. an unserved count badge ("3 remaining") so it's scannable without reading every row, and a "All served" empty/complete state once everything for today is checked off.
- ✅ Section is hidden (or shows "No breakfast orders today") when no bookings have breakfast selected for today — don't show an empty table.

### Data Model Addition

`breakfastSelections` stays as-is (`Record<string, string>`, key → item name) — do not change its shape, since Reports/exports/registration PDFs already depend on it. Add a **sibling** map on the booking document: `breakfastServed?: Record<string, boolean>`, using the identical `yyyy-mm-dd-guest-n` key format. A key present in `breakfastSelections` but absent (or `false`) in `breakfastServed` means "ordered, not yet served." This keeps the addition non-breaking and lets the Dashboard section and the existing Reports kitchen-prep view share the same keys.

### Implementation Steps

1. ✅ Add `breakfastServed` to the `Booking` type in `shared/types/index.ts` and document it in `plan/docs/TYPES.md` / `plan/docs/BACKEND.md §bookings` alongside `breakfastSelections`.
2. ✅ Build a `useTodayBreakfast()`-style selector (or extend `AdminContext`) that filters currently-active bookings down to today's `breakfastSelections` entries, joined with room number/guest name.
3. ✅ Build the Dashboard section UI — list/table with the Served toggle per row, unserved-count badge, empty state.
4. ✅ Wire the toggle to `updateDoc` on `bookings/{bookingId}`, setting `breakfastServed.{key} = true/false`.
5. ✅ Reuse the same data for the Reports kitchen-prep view where useful, so "today" in both places is always consistent.

## Implementation Plan — Payment Rejection & Reference Verification ✅ *(shipped 2026-07-15 on `feature/dashboard-payment-reject`)*

**Chosen option: A (bounce → `pending`, room stays held).** Full rejection email sent; stale proof kept for audit.

### What was built

| Piece | File(s) | Notes |
|---|---|---|
| **Server handler** | `guest-app/server/handlers/bookings.ts` → `handleRejectPayment` | Validates `payment-uploaded` status, updates to `pending`, stamps `paymentRejectionReason` + `paymentRejectedAt` + `paymentRejectedBy` via `adminDb.runTransaction`. Keeps stale `paymentProofUrl` for audit. Per 2026-07-24 the previous "keeps stale `paymentReferenceNumber`" note is retired; the canonical reference (if any) now lives on the relevant `bookings/{id}/payments/{paymentId}` entry's `transactionReference`. |
| **API route** | `guest-app/server/apiRouter.ts` | `domain === "bookings" && action === "reject-pending"` catches a pre-reject snapshot, dispatches handler, then fires best-effort `payment-rejected` email + `payment` notification. Staff auth + 30 req/min rate limit. |
| **Email template** | `guest-app/server/handlers/email.ts` → `paymentRejectedEmail()` | Displays rejection reason + the **"Reference on file"** callout (sourced from the latest `transactionReference` on `onsitePayments[]`, if any) + CTA to re-upload. Wired as `"payment-rejected"` action in `sendBookingTrigger`. |
| **AdminContext** | `admin-app/src/context/AdminContext.tsx` → `rejectPayment(bookingId, reason)` | Calls `POST /api/bookings/reject-payment`. |
| **Dashboard UI** | `admin-app/src/pages/DashboardPage.tsx` | Pending-payment card shows the **latest `transactionReference` on `onsitePayments[]`** (via `getLatestPaymentReference`) as an amber badge. Proof, Reject, and Confirm use a compact responsive action bar: two secondary actions plus a full-width primary action on mobile, and one horizontal row on tablet/desktop. Reject opens a modal with 3 canned-reason presets + free-text textarea (500 char max, required). |
| **Guest lookup** | `guest-app/src/pages/BookingLookupPage.tsx` | Red banner with `paymentRejectionReason` when field is non-null and booking is `pending`. The previous guest-surfaced "reference number" field was removed 2026-07-24 — guests re-upload with the proof; staff record the ref on the new ledger entry. |
| **Shared types** | `shared/types/index.ts:Booking` | Three new fields: `paymentRejectionReason`, `paymentRejectedAt`, `paymentRejectedBy`. The previous top-level `paymentReferenceNumber` was retired 2026-07-24 — its content now lives on each `OnsitePayment.transactionReference`. |
| **Backend docs** | `plan/docs/BACKEND.md §bookings` | Schema rows for the three new fields. |
| **Roadmap** | `plan/project/ROADMAP.md` | Item marked ✅. |

### Key design decisions

1. **Option A (bounce to `pending`)** — room stays held, guest re-uploads through existing guest lookup UI. No new status enum needed.
2. **Full rejection email** — the server sends a `payment-rejected` email (via the existing `sendBookingTrigger` / Resend pipeline) with the reason + kept reference number + "re-upload your proof" CTA.
3. **Stale proof kept for audit** — `paymentProofUrl` remains on the doc. (Per 2026-07-24: the previous `paymentReferenceNumber` field was retired; any reference on record at rejection time lives on the relevant `bookings/{id}/payments/{paymentId}` entry's `transactionReference`, which is append-only at the rules level.) Guest lookup shows the rejection reason as a callout so they know to re-upload.
4. **Notification** — a `type: "payment"` notification is written so the bell badge on every admin page alerts staff that a rejection happened.
5. **Required reason** — the server rejects a `POST` with an empty reason; the UI enforces it client-side too (`reason` button disabled when textarea is blank).

## Edge Cases & States

- [x] Loading state — skeleton for each section independently (sections load as data arrives)
- [x] No pending payments — show a compact muted row, not an urgent card treatment
- [x] No pending early check-ins — widget container still renders with neutral gray tone + "No pending requests" copy; body row list is hidden so empty state is visible-but-not-noisy (per feat/early-checkin-empty-state, 2026-08-22; reverses the prior "hide entirely" decision so staff can distinguish empty from broken)
- [x] No check-ins/check-outs today — show compact muted rows so empty sections do not compete with urgent work
- [x] No breakfast orders today — show a compact muted row in the daily ops band
- [x] No overdue check-outs — hide the warning section entirely so the dashboard does not show an empty alert
- [x] No new corporate inquiries — hide the dashboard inquiry alert entirely; the full pipeline remains available from the sidebar
- [x] Overdue check-outs — keep the warning section usable on mobile with stacked rows and 44px minimum tap targets
- [x] Stat cards — handle zero values gracefully (0% occupancy, ₱0 revenue)
- [x] Room grid — all rooms always visible even if blocked or inactive
- [x] Feature-toggle visibility gates — when a feature is disabled in Settings (`hotelConfig.otherAddOnsEnabled`, `breakfastConfig.isEnabled`, `hotelConfig.intercomChatEnabled`, `storeConfig.isEnabled`), its dashboard widget(s) hide once no in-flight items remain (upcoming add-on prep items, today's breakfast orders, open guest chat threads, active store orders / monthly store revenue / recent store orders), and Band 1 / Band 2 grids collapse cleanly from 4→3 and 3→2 columns respectively

## Manual QA

- [x] All rooms appear in status grid
- [x] Housekeeping status cycles Clean → Dirty → In Progress → Clean on toggle
- [x] Housekeeping status change reflects immediately in grid
- [x] Pending payment alert appears when a guest uploads a screenshot
- [x] Confirm Payment CTA changes booking status and sends email
- [x] Today's check-ins/check-outs show correct bookings for today's date
- [x] Overdue check-outs appear only for still-checked-in bookings whose checkout date is before today, or whose checkout time has passed today, and each row opens the booking detail drawer
- [x] New corporate inquiries appear only for `status: "new"` and each row opens the corporate inquiry drawer
- [x] Intercom unread badge count matches actual unread messages
- [x] Dashboard loads in under 2s

## References

- Booking status transitions: `plan/docs/BACKEND.md §bookings`
- Status badge colors: `plan/docs/FRONTEND.md §Status Badge Colors`
- Housekeeping status field: `plan/docs/BACKEND.md §rooms`
- Intercom unread: `plan/features/INTERCOM-INBOX.md`
- Payment confirmation email: `plan/features/EMAIL-PDF-STORAGE.md`
