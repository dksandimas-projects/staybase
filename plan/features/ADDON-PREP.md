# Add-On Advance Prep & Notifications (AOP)
> App: admin-app (Dashboard homepage + Notification Center + Booking Drawer) + guest-app/server (API handlers)
> Phase: Phase 12 — Post-Launch (Block `AOP`, proposed 2026-12-11)
> Status: ✅ Implemented & merged to `dev` (2026-12-16, `feature/addon-prep`, `AOP-01`..`AOP-06`)
> Decision reserved: `#348` (to be written in `plan/docs/DECISIONS-FEATURES.md` on implementation)
> Requires: `CLAUDE.md`, `plan/docs/BACKEND.md`, `plan/docs/TYPES.md`, `plan/docs/API-ROUTES.md`, `plan/docs/FRONTEND.md`, `plan/features/OTHER-ADD-ONS.md`, `plan/features/DASHBOARD-OVERVIEW.md`, `plan/features/NOTIFICATION-CENTER.md`, `plan/features/ADMIN-MOBILE.md`

---

## Overview

Non-breakfast add-ons (`addOns/{addOnId}` — e.g., airport transfers, seaport transfers, tours, birthday cakes, room setups, scooter rentals) require **advance operational coordination** across shifts, unlike breakfast which is fulfilled on the morning of service.

Today, `admin-app/src/pages/DashboardPage.tsx` only reads `booking.otherAddOnTotal` for payment-verification totals — Front Desk and Admin staff have no homepage surface showing which add-ons are coming up, whether the previous shift already arranged them, or when a guest adds/cancels an add-on at short notice.

This feature adds a **generic, add-on-agnostic** advance prep workflow:
1. An **Upcoming Add-Ons to Prepare** queue inside the Admin Dashboard Right Column's tabbed **Desk Queue** (`/`) with multi-day lookahead, a 3-state prep workflow (`To Prepare` → `Arranged` → `Done`), and a generic staff logistics note (hidden when `settings/hotelConfig.otherAddOnsEnabled === false`).
2. Real-time **Notification Center** alerts (`type: "addon-prep"`) when a guest books, edits, or cancels an add-on (including high-priority alerts when an already-arranged add-on is removed or its booking is cancelled).

Because hotels on the white-label platform can define any add-on in Settings, the workflow intentionally avoids hardcoded service-specific fields (such as flight numbers or driver names) and works automatically for every item in `addOns/{addOnId}` with zero extra catalog setup.

---

## Locked Design Decisions (2026-12-11)

1. **Add-on agnostic lookahead window (`Today` + `Next 3 Days`, with `7 Days` toggle).** The homepage widget defaults to **Today + Next 3 Days** (hotel timezone via `getManilaDateInfo` / `config.timezone`), with quick filter pills for **Today**, **Next 3 Days**, and **Next 7 Days**. Rows group by urgency: **Today** (amber/urgent), **Tomorrow** (prep now), and **Upcoming** (heads-up). No extra catalog configuration is required in v1; optional per-add-on `prepLeadDays` is deferred to Phase 2.
2. **3-state prep workflow (`pending` → `arranged` → `done`).**
   - `pending` (*To Prepare*) — default state when absent from `otherAddOnPrep`.
   - `arranged` (*Arranged*) — external or internal coordination is booked (e.g., driver confirmed, cake ordered), preventing duplicate work across shift handovers.
   - `done` (*Done*) — delivered/fulfilled to the guest. Staff may jump directly from `pending` to `done` for simple in-house items, or revert if marked by mistake.
3. **One generic optional staff `prepNote` (max 300 chars).** Staff can attach a short logistics note to any add-on entry (e.g., *"Flight PR2773, ETA 2:15 PM, Driver: Ben"* or *"Choco cake, Happy Bday Ana"*). Staff-only: never shown on guest surfaces, never included in guest emails/receipts, and never written to `notifications` titles (PII-safe).
4. **Confirmed & Checked-In bookings only by default.** The homepage prep queue includes only active, non-removed selections (`removedAt == null && quantity > 0`) on bookings with status `confirmed` or `checked-in`, so Front Desk does not dispatch vendors for unpaid/abandoned bookings. Cancelled bookings and removed selections drop off automatically.
5. **Bidirectional sync with `otherAddOnServed`.** `otherAddOnPrep` is an additive sibling map on `bookings/{id}` keyed by the exact same composite `selectionKey` (`yyyy-mm-dd-{addOnId}`). Setting `status: "done"` also stamps `otherAddOnServed[key]` (preserving the Booking Drawer's `"Served"` badge, receipt state, and the guest served-lock in `addons-manage-save.ts`); reverting from `done` to `pending` or `arranged` clears `otherAddOnServed[key]`; calling the existing `POST /api/bookings/addons/mark-served` also sets `otherAddOnPrep[key].status = "done"`.
6. **Real-time Notification Center alerts (`type: "addon-prep"`).** Server handlers write best-effort persisted notifications via `writeNotification` (awaited before `res.json`, per NC-01):
   - Guest books a reservation with add-ons (`/api/bookings/create`) or adds/modifies add-ons (`/api/bookings/addons/update`).
   - Guest removes an add-on (`/api/bookings/addons/update`) or cancels a booking (`/api/bookings/cancel`) whose add-on was already marked `arranged` — flagged as an urgent cancellation alert so Front Desk cancels with the vendor/driver.
   - Titles stay PII-safe: add-on name, quantity, service date, room number, and booking ref only (no guest email, phone, or `prepNote`).
7. **Zero new Vercel functions, zero new Firestore listeners, zero new cron jobs in v1.**
   - Homepage widget derives from the existing `AdminContext.bookings` `onSnapshot` (`hasAnyOtherAddOns === true`).
   - Prep updates go through `POST /api/bookings/addons/prep-update` inside the existing catch-all `guest-app/server/apiRouter.ts`.
   - Bell alerts reuse the existing `notifications` collection and its 30-day retention cron.

---

## Data Model

### Booking Extension: `bookings/{id}.otherAddOnPrep`

Additive sibling map keyed by `selectionKey` (`yyyy-mm-dd-{addOnId}`), mirroring `otherAddOnServed`. Pre-AOP bookings omit this field; absent entries read as `status: "pending"`.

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
| `OtherAddOnPrepEntry` | Interface matching table above | Typed value for `Booking.otherAddOnPrep` |
| `OtherAddOnAuditEntry.action` | Add `"prep-update"` | Records prep status/note changes in `bookings/{id}/otherAddOnAudit` |
| `NotificationType` | Add `"addon-prep"` | Bell icon, label, and deep-link routing in `NotificationCenter` |

### Admin Snapshot Hydration (GOTCHAS FOL-02)

`admin-app/src/context/AdminContext.tsx` MUST hydrate `otherAddOnPrep` on the `bookings` snapshot mapper (normalizing `updatedAt` to ISO string / Date safely, defaulting to `{}` when absent) and pin the field in `admin-app/src/__tests__/oct-h4-admin-booking-mapper.test.ts` so a future refactor cannot silently drop it.

---

## Server Contract (Catch-All Dispatcher — Zero New Vercel Functions)

### `POST /api/bookings/addons/prep-update`

- **Auth & gates:** STAFF-Token gated (`front-desk` or `admin`), rate-limited at 60 req/min (`bookings-addons-prep-update:${ip}`), registered in `guest-app/server/apiRouter.ts`.
- **Schema (`OtherAddOnPrepUpdateSchema` in `shared/schemas/`):** `{ bookingId: string, selectionKey: string, status: "pending" | "arranged" | "done", note?: string | null }`.
- **Transactional behavior (FOL-03 read-before-write):**
  1. Read `bookings/{bookingId}` inside `adminDb.runTransaction`.
  2. Enforce `isOtherAddOnBookingMutable(liveBooking.status)` (rejects `checked-out` / `cancelled` with 400 + `OTHER_ADD_ON_READ_ONLY_ERROR`).
  3. Validate `selectionKey` via `parseOtherAddOnSelectionKey` and confirm the matching active entry exists in `otherAddOnSelections[date]` with `removedAt == null && quantity > 0`.
  4. Write `otherAddOnPrep[selectionKey]` with `{ status, note, updatedAt, updatedBy, updatedByName }`.
  5. Sync `otherAddOnServed`: if `status === "done"`, stamp `otherAddOnServed[selectionKey] = { servedAt, servedBy }` (preserving original `servedAt` if already stamped); if `status !== "done"`, remove `otherAddOnServed[selectionKey]`.
  6. Append an `otherAddOnAudit` entry (`action: "prep-update"`) and a server `auditLogs` entry (`writeAuditLog`, best-effort) inside the same transaction.

### Existing Handler Updates

- **`POST /api/bookings/addons/mark-served` (`addons-mark-served.ts`):** When stamping `otherAddOnServed[key]`, also set `otherAddOnPrep[key].status = "done"` (preserving any existing `prepNote`) so drawer "Mark Served" and homepage "Done" never disagree.
- **`POST /api/bookings/create` (`bookings.ts`):** When `hasAnyOtherAddOns === true`, `await writeNotification({ type: "addon-prep", ... })` after commit with PII-safe summary (earliest service date, count/name, room #, ref).
- **`POST /api/bookings/addons/update` (`addons-manage-save.ts`):** After commit, `await writeNotification({ type: "addon-prep", ... })` for guest add/change/remove ops. If a removed entry had `otherAddOnPrep[key].status === "arranged"`, prefix the title with `"Arranged add-on removed"` so Front Desk cancels with the vendor.
- **`POST /api/bookings/cancel` (`bookings.ts`):** If the cancelled booking had any active add-on with `otherAddOnPrep[key].status === "arranged"`, `await writeNotification({ type: "addon-prep", ... })` noting `"Arranged add-on cancelled"` with room # and ref.

---

## UI & UX Checklist

### Admin Dashboard Homepage (`DashboardPage.tsx`)
- [x] **Upcoming Add-Ons to Prepare** tab inside the Right Column's unified tabbed **Desk Queue** (`dashboard-desk-queue`, consolidated 2026-12-17 in `bd17d3c`/`66b2746`; tab hidden when `settings/hotelConfig.otherAddOnsEnabled === false` per `2333947`)
- [x] Header shows pending-prep count badge (count of `pending` items in the active window) + filter pills: **Today**, **Next 3 Days** (default), **Next 7 Days**
- [x] Rows grouped by urgency bucket: **Today** (amber accent), **Tomorrow**, **Upcoming** — sorted by service date ascending, then room number
- [x] Each row shows: service date badge, add-on name + quantity (e.g., `Airport Transfer × 2`), room number, guest name, booking ref (clickable to open booking drawer), status selector/cycle (`To Prepare` / `Arranged` / `Done`), inline `prepNote` preview + quick edit popover/inline input, and `by {updatedByName}` attribution when touched
- [x] Optimistic update + error toast on failure (no full page reload)
- [x] Empty state renders a compact muted row (*"No add-ons to prepare in the next 3 days"*) matching the dashboard's quiet-empty convention
- [x] Mobile `< 768px` (`ADMIN-MOBILE.md`): stacked cards, 44px minimum touch targets on status controls and note edit button

### Booking Drawer Add-Ons Tab (`BookingDrawerWorkspace.tsx`)
- [x] Display each selection's current `otherAddOnPrep` status badge (`To Prepare` / `Arranged` / `Done`) and `prepNote` inline alongside the existing `Served` indicator
- [x] Allow staff to update prep status and `prepNote` directly from the drawer using the same `updateOtherAddOnPrep` helper in `AdminContext`

### Notification Center (`NotificationCenter`)
- [x] Add icon + label (`Add-On Prep`) for `type: "addon-prep"`
- [x] Clicking an `"addon-prep"` notification deep-links to `/bookings?bookingId=<id>&tab=addons` (or dashboard focus) and marks read for the current staff UID

---

## Implementation Plan (`AOP-01`..`AOP-06`)

1. **`AOP-01` — Shared types, Zod schema & pure lookahead helper:** Add `OtherAddOnPrepStatus`, `OtherAddOnPrepEntry`, `Booking.otherAddOnPrep`, `"prep-update"` audit action, `"addon-prep"` notification type, `OtherAddOnPrepUpdateSchema`, and a pure `selectUpcomingAddOnPrepItems(bookings, todayKey, windowDays)` helper in `shared/`.
2. **`AOP-02` — Server prep-update endpoint & `mark-served` sync:** Implement `guest-app/server/handlers/addons-prep-update.ts`, wire `POST /api/bookings/addons/prep-update` in `apiRouter.ts`, sync `otherAddOnPrep` inside `handleMarkServedAddOns`, and rebuild `guest-app/api/[...route].js`.
3. **`AOP-03` — Server Notification Center triggers:** Add best-effort awaited `writeNotification({ type: "addon-prep", ... })` calls to `handleCreateBooking`, `handleUpdateAddOns` (`addons-manage-save.ts`, including `"Arranged add-on removed"` escalation), and `handleCancelBooking` (for `"Arranged add-on cancelled"`).
4. **`AOP-04` — AdminContext hydration & mutation helper:** Hydrate `otherAddOnPrep` in `AdminContext.tsx`, expose `updateOtherAddOnPrep(bookingId, selectionKey, status, note)`, and wire `"addon-prep"` icon/label/deep-link in the Notification Center panel.
5. **`AOP-05` — Dashboard Homepage widget & Booking Drawer parity:** Build the **Upcoming Add-Ons to Prepare** widget on `DashboardPage.tsx` (time-bucketed, filter pills, 3-state prep controls, inline `prepNote`, mobile-responsive) and surface the same prep status + note in `BookingDrawerWorkspace.tsx`'s Add-Ons tab.
6. **`AOP-06` — Tests + MD sync:** Shared helper/schema unit tests, guest-api runtime tests (prep-update transaction, `otherAddOnServed` sync, read-only booking guard, arranged-cancellation notification), admin source-text + mapper tests (`oct-h4-admin-booking-mapper.test.ts`), and sync `BACKEND.md`, `TYPES.md`, `API-ROUTES.md`, `DASHBOARD-OVERVIEW.md`, `NOTIFICATION-CENTER.md`, `OTHER-ADD-ONS.md`, `DECISIONS-FEATURES.md` `#348`, `ROADMAP.md`.

---

## Rejected Alternatives

- **Hardcoded transfer fields (`flightNumber`, `driverName`, `pickupTime`):** Rejected because the catalog is white-label and open-ended (tours, cakes, setups, rentals). A single generic `prepNote` covers every add-on type without schema bloat.
- **Direct client `updateDoc` on `bookings/{id}.otherAddOnPrep`:** Rejected because prep transitions must stay synchronized with `otherAddOnServed`, enforce `isOtherAddOnBookingMutable`, and write `otherAddOnAudit` + `auditLogs` atomically in a server transaction.
- **Daily morning Vercel Cron digest in v1:** Deferred. The homepage widget already provides live visibility every shift, and real-time bell notifications cover new/changed/cancelled add-ons without adding cron maintenance.
- **Showing unpaid/pending bookings in the actionable prep queue by default:** Rejected to prevent Front Desk from dispatching external vendors for unconfirmed bookings.
