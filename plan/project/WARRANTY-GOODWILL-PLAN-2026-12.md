# Implementation Plan — December 2026 Warranty Bug Fixes & Complimentary Updates

> **Requires:** `CLAUDE.md`, `plan/docs/GOTCHAS.md`
> **Scope:** Sections 1.1 & 1.2 of Addendum No. 1 (3 Warranty Bug Fixes + 6 Complimentary Enhancements & Marketing Bonuses).
> **Status:** ✅ Completed & merged to `dev` (2026-12-11) — Batch 1 (`fix/warranty-bugs-dec-2026`) + Batch 2 (`feat/goodwill-enhancements-dec-2026`) both verified with unit tests, Playwright E2E specs, and clean TypeScript builds.
> **Branches:**
> 1. `fix/warranty-bugs-dec-2026` off `dev` (Priority Batch 1: Items `#3`, `#5`, `#10`)
> 2. `feat/goodwill-enhancements-dec-2026` off `dev` (Batch 2: Items `#7`, `#8`, `#9`, `#12`, Social Share Readiness, `/llms.txt`)

---

## Locked Decisions (2026-12-11 — Post `/grill-me`)

- **Bug #3 (Carousel):** Per-photo loading spinner + shimmer overlay (no flash on cached images), error fallback, adjacent slide preloading, 44px Prev/Next targets.
- **Bug #5 (Intercom):** Audit & harden all checked-in paths end-to-end; **auto-reopen** the room's Intercom thread on check-in AND always display every room with an active `checked-in` booking in the Active Inbox (even if `rooms.status` drifted).
- **Bug #10 (Room Unblock):** One-click **"Unblock Room"** clears the room-level block (`status: "available"`, `blockedFrom: null`, `blockedTo: null`, `blockReason: ""`) **AND** cancels any active/overlapping `roomBlocks` for that room (with a confirmation note showing how many blocks will be cleared).
- **Item #7 (Booking Drawer Guest Breakdown):** Hydrate `numAdults`, `numChildren`, `extraBedCount` in `AdminContext`; show compact breakdown in the drawer header (omitting zeros) **AND** a full 3-column breakdown card (Adults / Children / Extra Person) in the Overview tab.
- **Item #8 (Booking Page Photo Layout):** Switch `/book` Step 1 room-type cards to a **stacked landscape layout** on both desktop & mobile (wide `16:9` / `16:10` photo banner on top, room details & rate below).
- **Item #9 (Messenger Link):** Show a Messenger icon beside the Facebook icon in **both the Footer and Contact Us page**, backed by a configurable `messengerUrl` in Admin Settings (hidden automatically when blank).
- **Item #12 (Email Sender & Reply-To):** Outbound `from` set to `noreply@sparkinnbohol.com` (all lowercase via `RESEND_FROM_EMAIL`), plus a **dedicated optional "Email Reply-To" field** in Settings (defaulting to `sparkinn.reservations@gmail.com`, falling back to Hotel Support Email if blank).

---

## Batch 1 — Warranty Bug Fixes (Priority Deploy)

### 1. Bug #3 — Photo Carousel Slow-Load Fix + Loading Indicator
- **Observed Problem:** When room photos load slowly from Firebase Storage, clicking Next/Previous in the room photo carousel appears stuck/unresponsive on the previous image with no loading feedback.
- **Target Files:**
  - `guest-app/src/pages/RoomsPage.tsx` (lines 150–190)
  - Audit sibling room-photo galleries (`guest-app/src/pages/BookingPage.tsx`, `guest-app/src/pages/HomePage.tsx`) for consistent loading UX.
- **Root Cause:** `RoomsPage.tsx` renders the active room photo inside the detail modal with no loading state, no error fallback, and no adjacent-image preloading. While the browser fetches the next URL, the previous image remains painted and arrow clicks appear broken.
- **Planned Fix:**
  1. Track per-photo load state (`loading` / `loaded` / `error`) keyed by active photo URL, checking `complete` on cached images so cached slides never flash a spinner.
  2. Display a centered loading spinner and subtle shimmer overlay while loading, plus a clean fallback/retry state on load error.
  3. Preload adjacent slides (`index - 1` and `index + 1`) when the modal opens or changes slides.
  4. Ensure Prev/Next buttons meet the 44px minimum touch target and stay responsive while images are in flight.
- **Tests:** Component test verifying loading overlay appears on slide change, clears on load, handles error state, and supports rapid Next/Prev navigation.

---

### 2. Bug #5 — Intercom: Intermittent Checked-In Guest Missing / "Unavailable or Invalid"
- **Observed Problem:** Intermittently, checked-in guests either do not appear in the Intercom inbox, or when opening the room Intercom QR they see an "unavailable" or "invalid" error.
- **Target Files:**
  - `guest-app/src/pages/IntercomPage.tsx` (lines 546–687)
  - `guest-app/server/handlers/intercom.ts`
  - `admin-app/src/pages/IntercomInboxPage.tsx` (lines 200–320)
  - `guest-app/server/handlers/bookings.ts` (check-in and room-reassignment room-status sync)
- **Root Causes Identified (full-path audit):**
  1. **Strict `rooms.status === "occupied"` gate on guest load (`IntercomPage.tsx`):** If a booking is `checked-in` while `rooms/{id}.status` drifted (e.g., after a room move/override), the guest is blocked with a vacant/unavailable state without checking for an active checked-in booking.
  2. **Over-broad outer `catch` block (`IntercomPage.tsx`):** If `fetchPublicHotelConfig()` throws or times out after the room is resolved, the outer catch sets `roomAccessError("invalid")`, falsely telling a checked-in guest their room QR is invalid.
  3. **Admin Inbox visibility (`IntercomInboxPage.tsx`):** Ensure all rooms with an active `checked-in` booking always appear in the inbox thread list (prioritized at top), even before any message is sent or if `rooms/{id}.status` drifted.
  4. **Verification normalization (`intercom.ts`):** Audit `roomNumber` / `roomId` / `qrToken` matching and whitespace/type normalization across guest verification and message send paths.
- **Planned Fix:**
  1. Isolate `fetchPublicHotelConfig()` in its own `try/catch` with safe fallback defaults so transient config errors never trigger an `"invalid"` room screen.
  2. Add server-backed checked-in verification fallback and ensure room check-in / room-assignment paths keep `rooms/{id}.status` in sync with active checked-in bookings.
  3. Surface all rooms with active `checked-in` bookings in `IntercomInboxPage.tsx` immediately upon check-in.
- **Tests:** Guest API runtime tests for checked-in verification, room reassignment, and transient config failure; admin inbox tests for checked-in room visibility.

---

### 3. Bug #10 — Can't Unblock a Room
- **Observed Problem:** Staff cannot reliably unblock a blocked room in Room Management.
- **Target Files:**
  - `admin-app/src/pages/RoomsPage.tsx` (lines 88–130)
  - `admin-app/src/context/AdminContext.tsx` (lines 1895–2055)
  - `guest-app/server/handlers/room-blocks.ts` (lines 248–266)
- **Root Causes Identified:**
  1. **Unawaited write + stale block dates (`RoomsPage.tsx`):** `handleConfigSubmit` calls `updateRoomConfig` fire-and-forget and shows a success toast even if the Firestore write fails. Transitioning `status` away from `"blocked"` does not clear `blockedFrom` / `blockedTo` on `rooms/{id}`.
  2. **No dedicated "Unblock Room" action in `RoomsPage.tsx`:** Staff must edit the room and manually change the status dropdown, and calendar-created blocks (`roomBlocks/{id}`) are decoupled from `rooms/{id}.status`.
  3. Verify `roomAttributionOwnedByCaller()` in `firebase/firestore.rules` permits both Admin and Front Desk to unblock rooms cleanly.
- **Planned Fix:**
  1. Make `updateRoomConfig` return a structured success/error result, `await` it in `RoomsPage.tsx`, and show real error toasts on failure.
  2. When changing `status` away from `"blocked"`, clear `blockedFrom: null`, `blockedTo: null` on `rooms/{id}` and `blockReason: ""` on `roomPrivate/{id}`, and record the `rooms.status-change` audit row.
  3. Add a one-click **"Unblock Room"** button (44px touch target, with confirmation) on blocked rooms in `RoomsPage.tsx` (list/card and edit drawer) and reconcile with active `roomBlocks` where applicable.
- **Tests:** Admin unit and source-text guards verifying unblock awaits the write, clears `blockedFrom`/`blockedTo`/`blockReason`, sets `status: "available"`, and logs the audit row.

---

## Batch 2 — Complimentary Enhancements & Marketing Bonuses

### 4. Item #7 — Booking Drawer Guest Breakdown (Adults, Children, Extra Persons)
- **Target Files:**
  - `admin-app/src/context/AdminContext.tsx` (bookings snapshot mapper)
  - `admin-app/src/components/BookingDrawerWorkspace.tsx` (lines 300–355)
  - `admin-app/src/pages/BookingsPage.tsx` (Overview tab guest summary)
- **Root Cause Found:** `BookingDrawerWorkspace.tsx` already attempts to render `numAdults`, `numChildren`, and `extraBedCount`, but `AdminContext.tsx`'s `bookings` snapshot mapper never hydrated those three fields (FOL-02 gap), so they were always `undefined` and fell back to total guests only.
- **Planned Fix:**
  1. Hydrate `numAdults`, `numChildren`, and `extraBedCount` in `AdminContext.tsx`'s `bookings` snapshot mapper (preserving legacy fallback for bookings that only store `numGuests`).
  2. Display a clear guest breakdown in both the Booking Drawer header and Overview tab (Adults, Children, Extra Persons, and total).
- **Tests:** FOL-02 style mapper hydration test pinning `numAdults` / `numChildren` / `extraBedCount`, plus drawer rendering test.

---

### 5. Item #8 — Booking Page Room Photo Layout (Portrait → Landscape)
- **Target File:**
  - `guest-app/src/pages/BookingPage.tsx` (lines 4885–4920)
- **Root Cause Found:** On desktop (`md:grid-cols-[280px_1fr]`), the 280px-wide image column stretches vertically to match the ~400px-tall details column, producing a portrait crop on landscape hotel photos.
- **Planned Fix:**
  1. Update the Step 1 room-type card photo container to a landscape aspect ratio (`aspect-[16/9]` or `aspect-[16/10]` full-width top banner on mobile and desktop, matching `RoomTypeCard.tsx`).
  2. Keep the `Recommended` and availability badges legible and well-positioned across breakpoints.
- **Tests:** Verify existing booking mobile/desktop UX tests (`MBUX`) stay green plus visual check.

---

### 6. Item #9 — Messenger Link (Footer Icon Beside Facebook)
- **Target Files:**
  - `hotel.config.ts`
  - `shared/types/publicHotelConfig.ts` and `guest-app/server/lib/publicHotelConfig.ts`
  - `guest-app/src/hooks/usePublicSiteContent.ts`
  - `guest-app/src/components/Footer.tsx` (and `guest-app/src/pages/ContactPage.tsx` for consistency)
  - `admin-app/src/pages/SettingsPage.tsx` (Hotel Contact settings)
- **Planned Fix:**
  1. Add an optional configurable `messengerUrl` field in `settings/hotelConfig` and `PublicHotelConfig` (also reusable for Paid Item `#13` Disable Online Booking).
  2. Render a Messenger icon link right beside the Facebook icon in `Footer.tsx` (`aria-label`, `target="_blank" rel="noopener noreferrer"`, matching icon sizing and 44px touch target).
  3. Expose `Messenger URL` in Admin Settings → Hotel Info.
- **Tests:** Public config projection test + Footer render test when `messengerUrl` is configured vs. empty.

---

### 7. Item #12 — Change Email Sender to `noreply@sparkinnbohol.com` (Configurable `Reply-To`)
- **Target Files:**
  - `guest-app/server/handlers/email.ts` (line 112)
  - `guest-app/server/apiRouter.ts` (line 1971)
  - `admin-app/src/pages/SettingsPage.tsx` (configurable reply-to / contact email)
  - `plan/docs/ENV-SETUP.md`
- **Planned Fix:**
  1. Keep `process.env.RESEND_FROM_EMAIL` as the primary configurable sender and configure `RESEND_FROM_EMAIL=noreply@sparkinnbohol.com` in Vercel Production & Staging once `sparkinnbohol.com` is verified in Resend.
  2. Resolve `reply_to` dynamically from configurable hotel settings / env (`settings/hotelConfig.replyToEmail` or contact email, falling back to `RESEND_REPLY_TO_EMAIL` / `sparkinn.reservations@gmail.com`) so guest replies always reach the hotel's real reservations inbox.
- **Tests:** Unit test confirming `from` uses `RESEND_FROM_EMAIL` and `reply_to` resolves dynamically with fallback to `sparkinn.reservations@gmail.com`.

---

### 8. Bonus A — Social Share Readiness (Facebook & Messenger Link Previews)
- **Target Files:**
  - `guest-app/index.html`, `guest-app/public/og-image.png`, and per-route SEO meta utilities (`plan/features/SEO-OPENGRAPH.md`).
- **Planned Fix:**
  1. Audit `og:title`, `og:description`, `og:image`, `og:url`, and `twitter:card` across `/`, `/rooms`, and `/book` to verify absolute `https://www.sparkinnbohol.com/og-image.png` URLs, `1200×630` image dimensions, and crisp promotional copy.

---

### 9. Bonus B — AI Search Readiness (`/llms.txt`)
- **Target Files:**
  - `guest-app/public/llms.txt` (new static file)
  - `guest-app/public/robots.txt` (verify allowed)
- **Planned Fix:**
  1. Create a structured Markdown `/llms.txt` containing Spark Inn Bohol's overview, Bohol location, room types and capacities, amenities, corporate stays, check-in/out policies, contact channels, and direct booking URLs (`/rooms`, `/book`, `/corporate`, `/contact`), avoiding volatile promo rates.
  2. Verify `robots.txt` permits indexing of `/llms.txt`.

---

## Verification & Rollout Checklist

- [x] Rebuild API bundle (`npm run build:api -w guest-app`) after any `guest-app/server/` or `shared/` changes.
- [x] Run `shared`, `guest-app`, and `admin-app` test suites + TypeScript typecheck on both apps.
- [x] Add Playwright E2E specs (`e2e/tests/warranty-bugs-dec-2026.spec.ts` and `e2e/tests/goodwill-enhancements-dec-2026.spec.ts`).
- [ ] Deploy `dev` → staging/production (and verify `RESEND_FROM_EMAIL=noreply@sparkinnbohol.com` in Vercel env).
