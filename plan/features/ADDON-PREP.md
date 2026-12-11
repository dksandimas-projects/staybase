# Add-On & Special Request Advance Prep + Notifications (AOP)
> App: admin-app (Dashboard homepage + Notification Center + Booking Drawer) + guest-app (Step 2 Add-Ons + `/my-booking/addons`) + guest-app/server (API handlers)
> Phase: Phase 12 — Post-Launch (Block `AOP`, proposed 2026-12-11)
> Status: Proposed (Spec locked — not yet implemented)
> Decision reserved: `#348` (to be written in `plan/docs/DECISIONS-FEATURES.md` on implementation)
> Requires: `CLAUDE.md`, `plan/docs/BACKEND.md`, `plan/docs/TYPES.md`, `plan/docs/API-ROUTES.md`, `plan/docs/FRONTEND.md`, `plan/features/OTHER-ADD-ONS.md`, `plan/features/SPECIAL-REQUESTS.md`, `plan/features/DASHBOARD-OVERVIEW.md`, `plan/features/NOTIFICATION-CENTER.md`, `plan/features/ADMIN-MOBILE.md`

---

## Overview

Non-breakfast add-ons (`addOns/{addOnId}` — e.g., airport transfers, seaport transfers, tours, birthday cakes, room setups, scooter rentals) and guest/staff special requests (`Booking.bedSetup`, `Reservation.additionalPreferences[]`, `Reservation.additionalRequest`, `Booking.specialRequests`) require **advance operational coordination** across shifts, unlike breakfast which is fulfilled on the morning of service.

Today:
- `admin-app/src/pages/DashboardPage.tsx` only reads `booking.otherAddOnTotal` for payment-verification totals — Front Desk and Admin staff have no homepage surface showing upcoming add-ons or special requests to prepare ahead of check-in.
- On the guest booking flow (`/book` Step 2), guests who select an add-on have no visible note box to enter logistics details (like flight number or pickup time) — Step 3's *"Show additional preferences"* accordion is collapsed by default and frequently missed.

This feature adds a **generic, add-on-agnostic** advance prep workflow with three connected pieces:
1. A unified **Upcoming Prep (Add-Ons & Special Requests)** widget on the Admin Dashboard homepage (`/`) with multi-day lookahead, a 3-state prep workflow (`To Prepare` → `Arranged` → `Done`), and a generic staff logistics note.
2. An optional guest **Add-On Notes** box on Booking Step 2 and `/my-booking/addons` (`Booking.otherAddOnNotes`) that appears automatically whenever a guest selects an add-on.
3. Real-time **Notification Center** alerts (`type: "addon-prep"`) when a guest books, edits, or cancels an add-on (including high-priority alerts when an already-arranged add-on is removed or its booking is cancelled).

Because hotels on the white-label platform can define any add-on in Settings, the workflow intentionally avoids hardcoded service-specific fields (such as flight numbers or driver names) and works automatically for every item in `addOns/{addOnId}` with zero extra catalog setup.

---

## Locked Design Decisions (2026-12-11)

1. **Add-on agnostic lookahead window (`Today` + `Next 3 Days`, with `7 Days` toggle).** The homepage widget defaults to **Today + Next 3 Days** (hotel timezone via `getManilaDateInfo` / `config.timezone`), with quick filter pills for **Today**, **Next 3 Days**, and **Next 7 Days**, plus a compact type filter (**All** / **Add-Ons** / **Special Requests**). Rows group by urgency: **Today** (amber/urgent), **Tomorrow** (prep now), and **Upcoming** (heads-up). No extra catalog configuration is required in v1; optional per-add-on `prepLeadDays` is deferred to Phase 2.
2. **Unified prep queue: Add-Ons + Special Requests.**
   - **Add-on rows** (anchored on each selection's service date `yyyy-mm-dd`) also display a compact read-only snippet of any guest `otherAddOnNotes`, `Reservation.additionalRequest`, `Reservation.expectedArrivalTime`, or staff `Booking.specialRequests` right on the card so Front Desk sees flight/timing context without opening the drawer.
   - **Special-request rows** (anchored on `booking.checkIn`) surface upcoming bookings within the lookahead window that carry any non-empty `Booking.bedSetup`, `Reservation.additionalPreferences[]`, `Reservation.additionalRequest`, or staff `Booking.specialRequests` — even when the booking has zero paid add-ons — so housekeeping and Front Desk prepare room setups ahead of arrival.
3. **3-state prep workflow (`pending` → `arranged` → `done`).**
   - `pending` (*To Prepare*) — default state when absent.
   - `arranged` (*Arranged*) — external or internal coordination is booked (e.g., driver confirmed, cake ordered, room setup assigned), preventing duplicate work across shift handovers.
   - `done` (*Done*) — delivered/fulfilled to the guest. Staff may jump directly from `pending` to `done` for simple in-house items, or revert if marked by mistake.
4. **One generic optional staff `prepNote` (max 300 chars).** Staff can attach a short logistics note to any add-on entry or special-request prep entry (e.g., *"Flight PR2773, ETA 2:15 PM, Driver: Ben"* or *"Choco cake, Happy Bday Ana"*). Staff-only: never shown on guest surfaces, never included in guest emails/receipts, and never written to `notifications` titles (PII-safe).
5. **Optional guest `otherAddOnNotes` on Booking Step 2 & `/my-booking/addons` (max 500 chars).** Rendered below the Other Add-Ons grid **only when at least one other add-on has `quantity > 0`** (zero noise for guests who don't select add-ons). Kept cleanly separate from Step 3's `Reservation.additionalRequest` and staff `Booking.specialRequests` — zero mutation of existing SR fields. Read-only in Admin Homepage Prep and Booking Drawer Add-Ons tab; never written to `notifications` titles (PII-safe).
6. **Confirmed & Checked-In bookings only by default.** The homepage prep queue includes only active, non-removed add-on selections (`removedAt == null && quantity > 0`) and special-request items on bookings with status `confirmed` or `checked-in`, so Front Desk does not dispatch vendors for unpaid/abandoned bookings. Cancelled bookings and removed selections drop off automatically.
7. **Bidirectional sync with `otherAddOnServed`.** `otherAddOnPrep` is an additive sibling map on `bookings/{id}` keyed by the exact same composite `selectionKey` (`yyyy-mm-dd-{addOnId}`). Setting `status: "done"` also stamps `otherAddOnServed[key]` (preserving the Booking Drawer's `"Served"` badge, receipt state, and the guest served-lock in `addons-manage-save.ts`); reverting from `done` to `pending` or `arranged` clears `otherAddOnServed[key]`; calling the existing `POST /api/bookings/addons/mark-served` also sets `otherAddOnPrep[key].status = "done"`.
8. **Real-time Notification Center alerts (`type: "addon-prep"`).** Server handlers write best-effort persisted notifications via `writeNotification` (awaited before `res.json`, per NC-01):
   - Guest books a reservation with add-ons (`/api/bookings/create`) or adds/modifies add-ons (`/api/bookings/addons/update`).
   - Guest removes an add-on (`/api/bookings/addons/update`) or cancels a booking (`/api/bookings/cancel`) whose add-on was already marked `arranged` — flagged as an urgent cancellation alert so Front Desk cancels with the vendor/driver.
   - Titles stay PII-safe: add-on name, quantity, service date, room number, and booking ref only (no guest email, phone, `otherAddOnNotes`, or `prepNote`).
9. **Zero new Vercel functions, zero new Firestore listeners, zero new cron jobs in v1.**
   - Homepage widget derives from the existing `AdminContext.bookings` and `AdminContext.reservations` `onSnapshot` listeners.
   - Prep updates go through `POST /api/bookings/addons/prep-update` inside the existing catch-all `guest-app/server/apiRouter.ts`.
   - Bell alerts reuse the existing `notifications` collection and its 30-day retention cron.

---

## Data Model

### Booking Extensions (`bookings/{id}`)

All three fields are additive and optional for backwards compatibility with pre-AOP bookings:

| Field | Type | Notes |
|---|---|---|
| `otherAddOnPrep` | `Record<string, OtherAddOnPrepEntry>` | Keyed by `selectionKey` (`yyyy-mm-dd-{addOnId}`), mirroring `otherAddOnServed`. Absent keys read as `status: "pending"`. |
| `specialRequestPrep` | `OtherAddOnPrepEntry \| null` | Prep status + staff `note` for the booking's arrival special requests (`bedSetup`, `additionalPreferences`, `additionalRequest`, `specialRequests`). Absent reads as `status: "pending"`. |
| `otherAddOnNotes` | `string \| null` | Optional guest-provided logistics note from Step 2 or `/my-booking/addons` (trimmed, max 500 chars; `null` when empty). |

### `OtherAddOnPrepEntry` Shape

| Field | Type | Notes |
|---|---|---|
| `status` | `"pending" \| "arranged" \| "done"` | Current operational prep state |
| `note` | `string \| null` | Optional staff logistics note (trimmed, max 300 chars; `null` when cleared) |
| `updatedAt` | `Timestamp \| string` | Server timestamp of last prep update |
| `updatedBy` | `string` | Staff UID from verified Firebase ID token |
| `updatedByName` | `string` | Denormalized staff display name for inline shift-handover attribution (per `ATR` convention) |

### Union & Audit Extensions (`shared/types/index.ts`)

| Type | Addition | Purpose |
|---|---|---|
| `OtherAddOnPrepStatus` | `"pending" \| "arranged" \| "done"` | Closed prep state union |
| `OtherAddOnPrepEntry` | Interface matching table above | Typed value for `otherAddOnPrep` and `specialRequestPrep` |
| `OtherAddOnAuditEntry.action` | Add `"prep-update"` | Records add-on prep status/note changes in `bookings/{id}/otherAddOnAudit` |
| `NotificationType` | Add `"addon-prep"` | Bell icon, label, and deep-link routing in `NotificationCenter` |

### Admin Snapshot Hydration (GOTCHAS FOL-02)

`admin-app/src/context/AdminContext.tsx` MUST hydrate `otherAddOnPrep`, `specialRequestPrep`, and `otherAddOnNotes` on the `bookings` snapshot mapper (normalizing `updatedAt` safely, defaulting `otherAddOnPrep` to `{}` and the others to `null`) and pin all three in `admin-app/src/__tests__/oct-h4-admin-booking-mapper.test.ts` so a future refactor cannot silently drop them.

---

## Server Contract (Catch-All Dispatcher — Zero New Vercel Functions)

### `POST /api/bookings/addons/prep-update`

- **Auth & gates:** STAFF-Token gated (`front-desk` or `admin`), rate-limited at 60 req/min (`bookings-addons-prep-update:${ip}`), registered in `guest-app/server/apiRouter.ts`.
- **Schema (`OtherAddOnPrepUpdateSchema` in `shared/schemas/`):** `{ bookingId: string, target: "addon" | "special-request", selectionKey?: string, status: "pending" | "arranged" | "done", note?: string | null }` (`selectionKey` required when `target === "addon"`).
- **Transactional behavior (FOL-03 read-before-write):**
  1. Read `bookings/{bookingId}` inside `adminDb.runTransaction`.
  2. Enforce `isOtherAddOnBookingMutable(liveBooking.status)` (rejects `checked-out` / `cancelled` with 400 + `OTHER_ADD_ON_READ_ONLY_ERROR`).
  3. When `target === "addon"`: validate `selectionKey` via `parseOtherAddOnSelectionKey`, confirm the active entry exists in `otherAddOnSelections[date]` (`removedAt == null && quantity > 0`), write `otherAddOnPrep[selectionKey]`, sync `otherAddOnServed` (`done` stamps it preserving existing `servedAt`; non-`done` clears it), and append an `otherAddOnAudit` entry (`action: "prep-update"`).
  4. When `target === "special-request"`: write `specialRequestPrep` with `{ status, note, updatedAt, updatedBy, updatedByName }`.
  5. Append a server `auditLogs` entry (`writeAuditLog`, best-effort) inside the same transaction.

### Existing Handler Updates

- **`POST /api/bookings/addons/mark-served` (`addons-mark-served.ts`):** When stamping `otherAddOnServed[key]`, also set `otherAddOnPrep[key].status = "done"` (preserving any existing `prepNote`) so drawer "Mark Served" and homepage "Done" never disagree.
- **`POST /api/bookings/create` & `POST /api/bookings/walkin` (`bookings.ts`):** Accept optional `otherAddOnNotes` (trimmed, ≤ 500 chars, persisted only when `hasAnyOtherAddOns` or non-empty). On public create when `hasAnyOtherAddOns === true`, `await writeNotification({ type: "addon-prep", ... })` after commit with PII-safe summary (earliest service date, count/name, room #, ref).
- **`POST /api/bookings/addons/update` (`addons-manage-save.ts`):** Accept optional `otherAddOnNotes` (trimmed, ≤ 500 chars) and persist onto `bookings/{id}`. After commit, `await writeNotification({ type: "addon-prep", ... })` for guest add/change/remove ops. If a removed entry had `otherAddOnPrep[key].status === "arranged"`, prefix the title with `"Arranged add-on removed"` so Front Desk cancels with the vendor.
- **`POST /api/bookings/cancel` (`bookings.ts`):** If the cancelled booking had any active add-on with `otherAddOnPrep[key].status === "arranged"`, `await writeNotification({ type: "addon-prep", ... })` noting `"Arranged add-on cancelled"` with room # and ref.

---

## UI & UX Checklist

### Guest App — Booking Step 2 & Manage Add-Ons (`BookingPage.tsx`, `BookingManageAddOnsPage.tsx`)
- [ ] Optional **"Notes for your add-ons (optional)"** textarea (placeholder: *"e.g., flight number, arrival/pickup time, or special instructions"*, 500-char counter, 44px min touch height) renders below the Other Add-Ons grid **only when at least one other add-on has `quantity > 0`**
- [ ] On `/my-booking/addons`, pre-populates existing `otherAddOnNotes` and saves edits alongside add-on selections via `POST /api/bookings/addons/update`

### Admin Dashboard Homepage (`DashboardPage.tsx`)
- [ ] New **Upcoming Prep (Add-Ons & Special Requests)** widget in the daily operations band (sibling to **Today's Breakfast Prep**)
- [ ] Header shows pending-prep count badge (`pending` items in the active window) + window pills (**Today**, **Next 3 Days** default, **Next 7 Days**) + type filter (**All**, **Add-Ons**, **Special Requests**)
- [ ] Rows grouped by urgency bucket: **Today** (amber accent), **Tomorrow**, **Upcoming** — sorted by target date ascending, then room number
- [ ] **Add-on rows** show: service date badge, add-on name + quantity (e.g., `Airport Transfer × 2`), room number, guest name, booking ref (clickable to open booking drawer), read-only snippet of guest `otherAddOnNotes` / special requests / expected arrival time when present, 3-state status control (`To Prepare` / `Arranged` / `Done`), inline staff `prepNote` preview + quick edit, and `by {updatedByName}` attribution
- [ ] **Special-request rows** show: check-in date badge, `Special Request` pill, compact summary of bed setup / preferences / guest `additionalRequest` / staff `specialRequests` / expected arrival time, room number, guest name, booking ref, 3-state status control, inline staff `prepNote`, and `by {updatedByName}` attribution
- [ ] Optimistic update + error toast on failure (no full page reload)
- [ ] Empty state renders a compact muted row (*"Nothing to prepare in the next 3 days"*) matching the dashboard's quiet-empty convention
- [ ] Mobile `< 768px` (`ADMIN-MOBILE.md`): stacked cards, 44px minimum touch targets on status controls and note edit button

### Booking Drawer Add-Ons Tab (`BookingDrawerWorkspace.tsx`)
- [ ] Display guest `otherAddOnNotes` (read-only callout when present) above the add-on selections
- [ ] Display each selection's current `otherAddOnPrep` status badge (`To Prepare` / `Arranged` / `Done`) and staff `prepNote` inline alongside the existing `Served` indicator, editable via the shared `updateOtherAddOnPrep` helper

### Notification Center (`NotificationCenter`)
- [ ] Add icon + label (`Add-On Prep`) for `type: "addon-prep"`
- [ ] Clicking an `"addon-prep"` notification deep-links to `/bookings?bookingId=<id>&tab=addons` and marks read for the current staff UID

---

## Implementation Plan (`AOP-01`..`AOP-07`)

1. **`AOP-01` — Shared types, Zod schemas & pure lookahead helper:** Add `OtherAddOnPrepStatus`, `OtherAddOnPrepEntry`, `Booking.otherAddOnPrep`, `Booking.specialRequestPrep`, `Booking.otherAddOnNotes`, `"prep-update"` audit action, `"addon-prep"` notification type, `OtherAddOnPrepUpdateSchema`, and a pure `selectUpcomingPrepItems(bookings, reservationsById, todayKey, windowDays)` helper in `shared/` (returning unified add-on + special-request prep items).
2. **`AOP-02` — Server prep-update endpoint, `mark-served` sync & `otherAddOnNotes` persistence:** Implement `guest-app/server/handlers/addons-prep-update.ts` (`target: "addon" | "special-request"`), wire `POST /api/bookings/addons/prep-update` in `apiRouter.ts`, sync `otherAddOnPrep` inside `handleMarkServedAddOns`, persist `otherAddOnNotes` in `handleCreateBooking` / `handleCreateWalkin` / `handleUpdateAddOns` (and return it in `handleGetAddOnsManage`), and rebuild `guest-app/api/[...route].js`.
3. **`AOP-03` — Server Notification Center triggers:** Add best-effort awaited `writeNotification({ type: "addon-prep", ... })` calls to `handleCreateBooking`, `handleUpdateAddOns` (`addons-manage-save.ts`, including `"Arranged add-on removed"` escalation), and `handleCancelBooking` (for `"Arranged add-on cancelled"`).
4. **`AOP-04` — Guest Step 2 & Manage Add-Ons note input:** Add conditional optional *"Notes for your add-ons (optional)"* textarea to `BookingPage.tsx` Step 2 (and `WalkinOtherAddOnGrid` for walk-in parity) and `BookingManageAddOnsPage.tsx`.
5. **`AOP-05` — AdminContext hydration, mutation helper & Notification Center icon:** Hydrate `otherAddOnPrep`, `specialRequestPrep`, and `otherAddOnNotes` in `AdminContext.tsx` (pinning all three in `oct-h4-admin-booking-mapper.test.ts` per FOL-02), expose `updatePrepStatus`, and wire `"addon-prep"` icon/label/deep-link in the Notification Center panel.
6. **`AOP-06` — Dashboard Homepage widget & Booking Drawer parity:** Build the **Upcoming Prep (Add-Ons & Special Requests)** widget on `DashboardPage.tsx` (window + type filter pills, urgency buckets, 3-state prep controls, read-only guest notes snippet, inline staff `prepNote`, mobile-responsive) and surface guest `otherAddOnNotes` + prep status/note in `BookingDrawerWorkspace.tsx`'s Add-Ons tab.
7. **`AOP-07` — Tests + MD sync:** Shared helper/schema unit tests, guest-api runtime tests (prep-update transaction for both targets, `otherAddOnServed` sync, `otherAddOnNotes` validation, read-only booking guard, arranged-cancellation alert), admin mapper + UI + guest Step 2 source-text tests; sync `BACKEND.md`, `TYPES.md`, `API-ROUTES.md`, `DASHBOARD-OVERVIEW.md`, `NOTIFICATION-CENTER.md`, `OTHER-ADD-ONS.md`, `SPECIAL-REQUESTS.md`, `BOOKING-FLOW.md`, `DECISIONS-FEATURES.md` `#348`, `ROADMAP.md`.

---

## Rejected Alternatives

- **Hardcoded transfer fields (`flightNumber`, `driverName`, `pickupTime`):** Rejected because the catalog is white-label and open-ended (tours, cakes, setups, rentals). A generic guest `otherAddOnNotes` + staff `prepNote` covers every add-on type without schema bloat.
- **Direct client `updateDoc` on `bookings/{id}.otherAddOnPrep`:** Rejected because prep transitions must stay synchronized with `otherAddOnServed`, enforce `isOtherAddOnBookingMutable`, and write `otherAddOnAudit` + `auditLogs` atomically in a server transaction.
- **Daily morning Vercel Cron digest in v1:** Deferred. The homepage widget already provides live visibility every shift, and real-time bell notifications cover new/changed/cancelled add-ons without adding cron maintenance.
- **Showing unpaid/pending bookings in the actionable prep queue by default:** Rejected to prevent Front Desk from dispatching external vendors for unconfirmed bookings.
