# Email, PDF & Storage
> App: both
> Phase: Phase 6 — Email System
> Requires: CLAUDE.md, docs/BACKEND.md, docs/API-ROUTES.md
> Design ref: N/A — backend + utility logic

## Overview

Covers three related concerns: Resend email flows via Vercel API routes, jsPDF receipt and registration form generation, and Firebase Storage upload patterns. These are shared utilities used across multiple features.

---

## Email Flows (Resend via Vercel API)

All email sent through Vercel API routes via Resend. Outbound `From` defaults to `Spark Inn <noreply@sparkinnbohol.com>` (`RESEND_FROM_EMAIL` / `RESEND_FROM_DISPLAY_NAME`), and `Reply-To` resolves from `settings/hotelConfig.replyToEmail` (falling back to `supportEmail` / `RESEND_REPLY_TO_EMAIL`) so guest replies always reach the hotel's reservations inbox.

**The hotel's CONTACT details have ONE source of truth (HC-01, decision #328).** The footer of every guest email (the address, the front-desk phone, the support email), the receipt-PDF header, the `mailto:` CTA links and the Resend `replyTo` are resolved from **`settings/hotelConfig`** — the document the admin edits in Settings → Hotel Info — with `hotel.config.ts` as the DEPLOY-TIME FALLBACK for a field the runtime document does not carry. The server reads it through `guest-app/server/lib/hotelContact.ts` (`loadHotelContact()`, 60s cache) and every surface resolves it through the shared `resolveHotelContact` (`shared/utils/hotelContact.ts`), which also normalises the address (a one-line string in the runtime document; a `{ street, city, region, postalCode }` object in `hotel.config.ts`) and NEVER reads the legacy `contactEmail` / `contactPhone` fields. The Resend **sender identity** is a separate concern and stays env-driven (`RESEND_FROM_EMAIL` / `RESEND_ADMIN_EMAIL`).

**The hotel's CHECK-IN / CHECK-OUT TIMES are a variable in the House rules (HC-02, decision #329).** The house-rules text (`settings/websiteContent.houseRules`) may contain the tokens `{{checkInTime}}` / `{{checkOutTime}}`. Every surface that renders the rules resolves them against the live `settings/hotelConfig` values first: the guest emails (via `resolveHouseRulesTimes()` in `email.ts`), the staff email preview (the same helper, so the preview can never differ from the live send), and the admin's printed registration PDF (via the shared `interpolateHotelTimes()`). The times render as 12-hour labels ("2:00 PM") using the same formatter as the booking Step 2 arrival-time dropdown. A token whose time is blank is left in place rather than substituted with an empty string. Text with no token is unchanged.

**All links inside emails (CTAs, my-booking magic links, intercom deep links, store-order chat cards, brand assets) are env-aware** (2026-07-24 fix) — they route through `siteUrl()` / `adminUrl()` in `guest-app/server/handlers/email.ts`, which resolve via `getServerBaseUrl()` / `getServerAdminBaseUrl()` in `guest-app/server/lib/siteUrl.ts`. On `VERCEL_ENV=production` → `https://www.${config.domain}`; on `VERCEL_ENV=preview|development` (the Vercel Preview deploy of `dev`) or unset → `https://stg.${config.domain}`. `SITE_URL` / `ADMIN_SITE_URL` env vars override for white-label clients whose staging host doesn't follow the `stg.` convention. See `plan/docs/ENV-SETUP.md` for the env var reference. SEO canonical URLs and OG image URLs stay hardcoded to production — they must always be the real public URL.

| Trigger | API Route | Recipient | When |
|---|---|---|---|
| Booking submitted | `/api/email/booking-submitted` | Guest | Immediately after booking creation |
| Payment confirmed | `/api/email/payment-confirmed` | Guest | When staff confirms payment |
| Payment rejected | *(inline booking trigger)* | Guest | When staff rejects an uploaded payment proof |
| Booking confirmed | `/api/email/booking-confirmed` | Guest | When status set to `confirmed` |
| Booking confirmed with balance *(CWB-02, decision #122)* | *(inline booking trigger)* | Guest | When staff confirms a `payment-uploaded` booking with a positive balance via `POST /api/bookings/confirm-with-balance`; balance + reason included in the body so the guest knows what to settle at check-in. Room type only (never room number — booking is not yet `checked-in`). |
| Booking rescheduled | *(inline booking trigger)* + `POST /api/email/booking-rescheduled` (staff resend) | Guest | When staff changes something the guest can SEE or PAY: the **stay dates**, the **room type**, or the **price** (CNE-01). A move that only changes the **physical room number** is SILENT — the guest email never renders the number anyway, so such a mail was a no-op message with a scary subject line. Room type + dates only — never the room number (the room-number-visibility rule). The response carries `emailQueued: boolean` (RSQ-01) so the desk's move / extend / add-room toast can warn that the guest was not told; the drawer can re-send it via the "Booking Updated" button. |
| Check-in reminder | `/api/email/checkin-reminder` | Guest | 1 day before `checkIn` date |
| Booking cancelled | `/api/email/booking-cancelled` | Guest | When booking cancelled (by guest or staff) |
| New corporate inquiry | `/api/email/corporate-inquiry` | Staff (admin email) | When inquiry form submitted on guest site |
| Corporate inquiry confirmation | *(inline trigger)* | Submitter (guest email) | Sent to submitter immediately after corporate inquiry submission |
| Contact inquiry | *(inline trigger)* | Staff (admin email) | Sent when the public contact form is submitted |
| Contact inquiry confirmation | *(inline trigger)* | Submitter (guest email) | Sent to submitter immediately after contact form submission |
| Discount rejected | `/api/email/discount-rejected` | Guest | When staff rejects Senior/PWD discount ID |
| Early check-in request | `/api/email/early-checkin-request` | Staff (admin email) | When Spark Rewards member requests early check-in for an upcoming booking |
| Early check-in resolution | *(inline trigger)* | Guest | When staff approves or declines an early check-in request |
| Voucher issued *(per `DECISIONS-FEATURES.md #104` — implemented in Phase 11.6 Batch 10)* | `/api/email/voucher-issued` | Guest | When admin creates a voucher with a non-empty `guestEmail` |
| Store order delivered | `/api/email/store-order-delivered` | Guest | When the desk marks the order as delivered. **Fires exactly once per delivery** (CNE-01 — the template + the route existed since W4.4 but no code path ever sent it). |
| Store order cancelled | `/api/email/store-order-cancelled` | Guest | When the order is cancelled (guest or staff) — carries the payment guidance |
| New online booking | `/api/email/staff-new-booking` | Staff (`settings/hotelConfig.staffEmail`) | When a new online booking is created |
| New payment proof | `/api/email/staff-new-payment` | Staff (`settings/hotelConfig.staffEmail`) | When guest uploads GCash/bank payment proof |

### Staff Resend Panel (Booking Drawer)

The admin booking drawer's **"Resend Transactional Email"** panel (`admin-app/src/components/BookingEmailActions.tsx`) re-sends a template to the booking's guest on demand. Each button posts to `/api/email/<action>` with `{ bookingId }`.

| Button | Action | Route |
|---|---|---|
| Booking Submitted | `booking-submitted` | `POST /api/email/booking-submitted` |
| Booking Confirmed | `booking-confirmed` | `POST /api/email/booking-confirmed` |
| **Booking Updated** | `booking-rescheduled` | `POST /api/email/booking-rescheduled` |
| Payment Confirmed | `payment-confirmed` | `POST /api/email/payment-confirmed` |
| Check-in Reminder | `checkin-reminder` | `POST /api/email/checkin-reminder` |
| Booking Cancelled | `booking-cancelled` | `POST /api/email/booking-cancelled` |
| Discount Rejected | `discount-rejected` | `POST /api/email/discount-rejected` |
| *(removed)* Store Order Placed | `store-order-placed` | **REMOVED (CNE-01)** |
| *(removed)* Store Order Confirmed | `store-order-confirmed` | **REMOVED (CNE-01)** |
| *(removed)* Store Order Out for Delivery | `store-order-out-for-delivery` | **REMOVED (CNE-01)** |

- [x] **RSQ-01 (2026-11-19): `booking-rescheduled` is resendable.** The action was previously in NEITHER `publicEmailActions` NOR `staffOnlyEmailActions` in `guest-app/server/apiRouter.ts`, so the route answered **404** and the panel had no button for it — the desk could not re-send a failed "your booking changed" notification. It is now registered **staff-only** (same posture as `booking-confirmed`: no guest code path calls it).
- [x] **The resend renders the reservation-scope view.** The generic resend path hands the trigger a single booking doc, which for an N-room reservation renders only the lead room — while the inline reschedule path sent every room. `buildRescheduledEmailView()` rebuilds the reservation view from the CURRENT state so the re-sent email matches what the guest should have received.
- [x] **A failed reschedule notification is never silent.** `POST /api/bookings/reschedule`, `POST /api/bookings/extend-stay` and `POST /api/bookings/add-room` return `emailQueued: boolean` in their response `data`. `false` means the guest-notification email failed — the desk's move / extend / add-room toast warns ("Email delivery failed") and points at this panel. The durable audit trail is the `failed_emails` collection (the desk banner), written inside `sendEmail` per #11.
- [x] **The room number is never in the email.** Every guest-facing template omits it (the room-number-visibility rule) — a "your room changed" email carries the room TYPE + the new dates, and the guest reads the number from `/my-booking` once the status is `checked-in` / `checked-out`.
- [x] **CNE-01 (2026-11-19): the guest's store-order notifications are cut.** The client asked to remove `store-order-placed` / `store-order-confirmed` / `store-order-out-for-delivery` — the guest placed the order on screen and the Intercom panel shows a LIVE order tracker (placed → confirmed → out for delivery → delivered, with an ETA), so each email duplicated what the guest was already looking at (and the email's own copy said so: *"Watch the Intercom chat for status updates"*). The action names, the templates, the preview cases, the router allowlist entries and the Settings catalog entries are all gone. `store-order-delivered` (fixed — it never fired) and `store-order-cancelled` (money) remain.

### Email Content Checklist

- [x] **Environment banner (ETR-22, 2026-09-19, v0.276.0)** — every server-rendered email prepends one of two stacked callouts at the top of the white content card. **Test-run callout** (🧪 indigo): fires when the source booking has `isTestData: true` AND the booking doc carries `testRunName` + `testRunEnvironment` (stamped onto each child at create time by `handleCreateBooking` + `handleCreateWalkin`). Copy falls back honestly: full descriptor → name-only → env-only → "active test run." **Staging callout** (⚠️ amber): fires on every email when `isStagingProject()` returns true (gated by `FIREBASE_PROJECT_ID` × `STAGING_ALLOWLIST_PROJECT_IDS` — the same allowlist the staging reset uses). Both callouts stack with test-run on top when both apply. Lives in `guest-app/server/handlers/email-banner.ts` so the helpers can be unit-tested without dragging in firebase-admin / resend / jsPDF; `emailLayout` accepts `bannerHtml?: string` and renders it as the first child of the content cell (above the intro paragraph). All 27 email template call sites pass `bannerHtml`. **Preview auto-detect (ETR-22.9)** — `handleEmailPreview` enriches `mockBooking` into `enrichedMockBooking` so the Settings → Email Config tab shows the same banner the guest would see. Two input paths: body opt-in (`{ isTestData, testRunName, testRunEnvironment }`) for one-off overrides, or auto-detect (query `testRuns` for the most recent active run in the current deployment environment). **Subject-line prefix (ETR-22.10)** — mirrors the body banner so the environment + test-run state is visible in inbox list views + push notifications without opening the email. `sendEmail` now prepends `[PROD TEST] ` / `[STG] ` / `[STG TEST] ` (production + no test-run = no prefix). The 6 booking-aware trigger functions pass the booking view's test-run fields through as the new 5th `banner` arg; staging auto-detects inside `sendEmail` so non-booking triggers (store orders, voucher, verification) get the staging prefix on staging for free. Suppressing the email sends entirely for test runs is deferred to a follow-up ticket — the banner is the production-side analog ("you got a real email but it's just a test"). See `plan/features/ENVIRONMENT-TEST-RESET.md §Email environment banner (ETR-22)` for full spec, out-of-scope list, and the test coverage breakdown.
- [x] All emails include: spark inn logo, hotel name, address, contact
- [x] **Bugfix — wrong logo variant on the dark email header** (owner request 2026-07-09): `guest-app/server/handlers/email.ts`'s `brandLogoUrl()` (~line 76-78) returns `config.logos.white` when rendering in a dark sidebar background.
- [x] Booking submitted: acts as an acknowledgment/receipt submission, warning the guest that their booking and payment are under review and a final confirmation email will follow after manual verification; includes booking ref, room, dates, payment instructions, link to `/my-booking`
- [x] Payment confirmed: receipt of payment, full booking summary
- [x] **Payment confirmed: optional House rules card** (ECE-01, 2026-07-24) — when `settings.websiteContent.houseRules` is non-blank, the payment-confirmed email appends a "House rules" card sourced from that setting so the guest arrives already knowing the property's expectations. Loaded non-transactionally by `sendBookingTrigger` (only for this template — other triggers skip the Firestore read); omitted entirely when the setting is blank or whitespace-only; HTML-escaped on render to prevent injection. Preview endpoint accepts `houseRules` in the request body so staff can sanity-check the card before saving the setting.
- [x] **Booking confirmed + check-in reminder: same House rules card** (ECE-02, 2026-07-26, decision #139) — extends ECE-01 so the same `settings.websiteContent.houseRules` card also appends to `booking-confirmed` + `checkin-reminder` (the two "you're arriving soon" touchpoints). The card-build logic is now a shared `houseRulesCard(houseRules)` helper inside `email.ts` so the three templates (`paymentConfirmedEmail` / `bookingConfirmedEmail` / `checkinReminderEmail`) all read from the same single-sourced string. `sendBookingTrigger` loads the setting via a `HOUSE_RULES_ACTIONS` Set (the three actions) so the doc read is still scoped — every other template still skips the Firestore round-trip. Omit-on-blank + HTML-escape contracts are unchanged. Preview endpoint accepts `houseRules` for the two new templates (mirrors the payment-confirmed preview contract). Tests: 19 new tests in `guest-app/tests/api/email-house-rules-ece02.test.ts` (live send + preview for both new templates, omit-when-blank for all three, no-roundtrip for non-arrival triggers, source-text guards on the helper + the gated Set + the preview routing). 1 existing ECE-01 source-text guard updated to pin the new `houseRulesCard(houseRules)` call instead of the prior inlined `houseRulesBlock` pattern.
- [x] **House rules: the check-in / check-out times are tokens, and the STAFF PREVIEW finally sends the rules (HC-02, 2026-11-20, decision #329)** — `{{checkInTime}}` / `{{checkOutTime}}` are resolved against the live `settings/hotelConfig` before the rules render, so the email can never contradict the booking Step 2 dropdown. Resolution lives in one place (`resolveHouseRulesTimes()`) shared by the live send path and the staff preview — the preview previously posted only `{ template }` and so never rendered the House rules card the guest receives; it now posts the SAVED rules. The registration PDF interpolates through the same shared helper. A blank time leaves the token in place; text with no token is unchanged. Tests: `shared/__tests__/hotelTimes.test.ts` (new, 14), `guest-app/tests/api/email-house-rules-times.test.ts` (new, 7), `admin-app/src/__tests__/house-rules-times.test.ts` (new, 7).
- [x] Booking confirmed: final confirmation, check-in time, check-in instructions
- [x] Check-in reminder: room details, check-in time, hotel address, contact
- [x] Booking cancelled: cancellation confirmation, reason (if provided)
- [x] Corporate inquiry: inquiry details (company, contact, dates, requirements), link to admin dashboard
- [x] Corporate inquiry confirmation: warm acknowledgement, echoes back company name, rooms needed, and preferred dates; guest-facing only (no admin links)
- [x] Contact inquiry confirmation: warm acknowledgement, echoes back name, subject, and message; guest-facing only (no admin links)
- [x] Discount rejected: see §Discount Rejected Email below

### Discount Rejected Email

Triggered by `/api/email/discount-rejected` when staff rejects a Senior Citizen or PWD discount ID.

**Subject:** `Your discount request for Booking {bookingRef} could not be verified`

**Email contents:**
- Greeting: "Dear {guestName},"
- Opening: "Thank you for your booking at Spark Inn. We have reviewed your submitted ID for the {Senior Citizen / PWD} discount on Booking {bookingRef}."
- Rejection notice: "Unfortunately, we were unable to verify your {discount type} ID."
- Reason (if provided by staff): "Reason: {discountRejectionReason}" — omit this line if no reason was entered
- Payment notice: "Your booking remains confirmed. The full rate of **₱{restoredTotalPrice}** will be collected upon check-in. Please note that we still welcome you to present a valid {OSCA Card / PWD ID} at check-in for our team's manual review."
- Booking summary: booking ref, room, check-in date, check-out date, updated total
- CTA button: "View My Booking" → `/my-booking`
- Closing: "If you believe this is an error, please contact our support team right away."
- Hotel contact block + footer (address / front-desk phone / support email — resolved from `settings/hotelConfig`, see HC-01 above)

**Checklist:**
- [x] Triggered server-side via `/api/email/discount-rejected` (staff-auth required)
- [x] Restored `totalPrice` fetched from booking document at send time — never computed client-side
- [x] `discountRejectionReason` included in email only if non-empty
- [x] Discount type label: "Senior Citizen" if `discountType == "senior"`, "PWD" if `discountType == "pwd"`
- [x] ID label: "OSCA Card" if senior, "PWD ID" if pwd

---

### Booking Cancelled Email (CRL-02 + CRL-04)

Triggered by `sendBookingTrigger("booking-cancelled", ...)` from `handleCancelBooking` (the 3 PEX-03 in-transaction retirements + the PEX-06 daily cron also use this template).

**Subject:** `[Spark Inn] Booking cancelled: {bookingRef}`

**Email contents:**
- Greeting: "Dear {guestName},"
- **CRL-02**: the intro line uses `cancellationSource` to switch the actor — `"guest"` says "cancelled at your request", `"staff"` says "cancelled by our team", `"system"` says "cancelled because the payment hold expired" (the PEX auto-expiry case).
- Red callout: "Cancellation recorded" with the staff/guest-supplied reason (or "No cancellation reason was provided" if empty).
- **CRL-04**: a warm "What happens next" callout is added below the reason. The text is identical across the three sources because the rule is identical: "Cancellation is permanent and the booking record is kept in our audit log. **No refund is issued automatically** — if any payment was collected, our team will review your booking and reach out to arrange any applicable refund. Processing times vary."
- Card: cancelled reservation summary (booking ref, room, dates, guests, total).
- Closing: "If this cancellation was unexpected, please contact our support team right away."
- CTA: "Contact support" → `mailto:{supportEmail}`

**Checklist:**
- [x] Triggered by the same `sendBookingTrigger("booking-cancelled", ...)` call for the main handler + the 3 PEX-03 retirements + the PEX-06 cron (CRL-02 keeps the template shared; the `cancellationSource` field switches the actor line).
- [x] CRL-04's "no refund is automatic" callout is the parallel source-aware truth-statement. CRL-03's guest-status restriction guarantees that a guest never sees this email for a booking where money was collected, but the copy stays defensive in case the source list expands under CRL-06.
- [x] Never uses the word "refunded" — only "refund" + "issued" + "review" + "reach out". The ledger (CRL-07) is the only place "refunded" can be surfaced, and only after a processed refund entry exists.
- [x] **CRL-08 (2026-08-03, per decision #174):** the templates now read the CRL-07 `liabilityProjection` field and render a shared `liabilityBreakdownCard` (net collected at cancel, policy refund, retained under policy, approved, processed so far, outstanding, current state). The "What happens next" callout tailors itself to the actual numbers when the projection is present (e.g. "₱1,500 of your ₱5,000 paid will be refunded; ₱3,500 is retained per the policy"); the legacy generic copy stays for pre-CRL-07 cancels + the no-refund case. The reservation-scope + per-child paths render the same card so the two templates never drift.

---

### Refund-Processed Email (CRL-08)

Triggered by `sendBookingTrigger("booking-refund-processed", ...)` from `handleAddRefund` when a successful refund commit changes the liability state (the state-change gate lives inside the same `runTransaction` as the refund write — see `fireRefundStateEmailAndNotification` in `guest-app/server/handlers/bookings.ts`).

**Subject:** `[{brandName}] Refund update: {ref}` (reservation ref when the cancel was reservation-scope, booking ref otherwise — never a per-room ref).

**Body:**
- Eyebrow: "Refund update"
- Headline: the state label ("Pending refund" / "Partially refunded" / "Refunded" / "Exception applied · refund in progress" / "Exception applied · fully refunded") — the primary signal the guest reads
- Warm callout: "What this means" — the body tailors itself to the new state. Examples:
  - `processed` → "Your refund is now complete. The total of ₱1,500 has been returned to you. No further action is needed."
  - `partially-processed` → "Your refund is in progress. ₱800 of ₱1,500 has been returned so far. ₱700 is still being processed."
  - `pending-processing` → "Your refund is pending. ₱1,500 is approved for return; our team will process it shortly."
  - `retained` → "An exception was applied — ₱1,500 is approved for refund and ₱500 is being retained beyond the standard policy. ₱500 is still being processed."
- Liability breakdown card (the same `liabilityBreakdownCard` the cancellation email uses — single source of truth across templates)
- "Latest refund" card: amount + method + transaction reference for the just-committed entry
- Policy footer: "The cancellation policy applied to your booking entitled you to a refund of ₱X. Processing times vary by payment method." (only when `policyRefund > 0`)
- CTA: "Contact support" → `mailto:{supportEmail}`

**Checklist:**
- [x] State-change gate (a state change is the trigger; an idempotent replay or a sub-state partial does NOT re-send) — the gate lives in the same `runTransaction` as the refund write.
- [x] The reservation-scope + per-child + legacy paths all route through the same template (the `loadLiabilityProjectionForEmail` helper reads the appropriate subcollection).
- [x] Subject uses the reservation ref (never a per-room ref) when the cancel was reservation-scope.
- [x] Best-effort: a failed email send never fails the refund it describes (the post-commit side effect is wrapped in a try/catch that logs + swallows — same pattern the `writeNotification` helper follows per decision #120).

---

### Staff Refund Review Alert (CRL-04)

Triggered by `sendStaffRefundReviewTrigger(order)` from `handleCancelStoreOrder` when a paid GCash store order is cancelled (the `if` guard is `paymentMethod === "gcash" && paymentProofUrl`).

**Subject:** `[Spark Inn] Refund review: cancelled paid store order {orderRef}`

**Email contents:**
- Eyebrow: "Refund review needed"
- Title: "A guest cancelled a paid store order"
- Intro: "A guest cancelled a paid store order at Spark Inn. The guest was charged via the order's payment method; review the payment proof and record a refund through the order's booking if appropriate."
- Warm callout: "Action required" — "No refund is issued automatically by the cancellation. Open the order's payment screenshot, confirm the amount, and record a refund via the linked booking's Folio → Refund action."
- Card: order ref, room, guest, amount, method, reason, payment-proof link.
- CTA: "Open booking" → `/bookings?ref={bookingId}` (or `/bookings` if no linked booking).

**Checklist:**
- [x] Fires only for `paymentMethod === "gcash" && paymentProofUrl` — COD and Add-to-Bill do not need a refund review (the money has either not been collected yet, or rolls into the booking folio settled at checkout).
- [x] Best-effort: a failure is logged but does not block the cancellation. The order's audit row is the canonical record; the staff alert is a queue item.
- [x] Same shape as the existing `staffNewPaymentEmail` (warm callout + details card + admin URL CTA). Mirrors the `sendStaffNewPaymentTrigger` export surface so a future Notification Center queue item (per CRL-08) can plug in without a refactor.

---

### Email Logic Checklist

- [x] All email routes validate Firebase ID token (staff routes) or accept booking ref + email for guest-triggered resend
- [x] Check-in reminder: implement via Vercel Cron — checks all `confirmed` bookings where `checkIn = tomorrow`
- [x] Resend client initialized once in `api/lib/resend.ts`
- [x] Email templates defined server-side as HTML strings or React Email components
- [x] On Resend API error: log error server-side, return error response — do not silently fail

### Check-In Reminder Scheduling Decision

Use Vercel Cron for check-in reminders. The cron job runs once daily against `/api/email/checkin-reminder`; when the route receives a cron-authenticated request with no booking body, it queries confirmed bookings whose `checkIn` is tomorrow in `config.timezone` and sends one reminder email per matching booking.

`guest-app/vercel.json §crons` entry spec (the repo-root `vercel.json` is read by no Vercel project — see `plan/docs/FILE-STRUCTURE.md §Vercel Project Setup`):
- Path: `/api/email/checkin-reminder`
- Schedule: daily at `0 0 * * *` UTC, which runs at 08:00 in Asia/Manila
- Auth: Vercel sends `Authorization: Bearer {CRON_SECRET}`; `CRON_SECRET` must be configured in Vercel and must not use a `VITE_` prefix
- Method: Vercel invokes cron paths with `GET`; the route also keeps staff-triggered `POST` support for manual resend/testing
- Idempotency: **required** *(Per `DECISIONS-FEATURES.md #83`)*. The cron sender writes `reminderSentAt: Timestamp` to the booking in the same transaction that sends the email, and the cron query filters `where("reminderSentAt", "==", null)`. Retries do not double-send.

---

## PDF Generation (jsPDF)

### Booking Confirmation Receipt

Used in: Bookings Management (print/download), email attachment option.

**Receipt contents:**
- spark inn logo
- Hotel name + address + contact
- Document title: "Booking Confirmation Receipt"
- Booking reference + confirmation date/time
- Guest name, room type *(room number intentionally omitted — see `refactor/room-number-visibility` change; the front desk assigns the physical room at check-in, and any pre-check-in number in the receipt would create a stale expectation if the assignment shifts)*
- Check-in / check-out dates + number of nights
- Number of guests, rate per night, total amount
- **Rate breakdown** — if `Booking.rateBreakdown` exists:
  - Room lines grouped by regular, weekend, seasonal/holiday, corporate, or manual source
  - Breakfast/add-on lines when present
  - Discount, voucher, Spark Rewards member discount, and points redemption deductions when present
  - Final total matching `booking.totalPrice`
- If `Booking.rateBreakdown` is missing — fall back to the legacy summary using locked `ratePerNight`, `numNights`, discounts/vouchers, and `totalPrice`
- Applied discount (type + %)
- Applied voucher code + discount (if any)
- Spark Rewards redemption — if `pointsRedeemed > 0`: "Spark Rewards: {X} pts redeemed = −₱{Y}" line item
- Special requests / notes
- **Payment breakdown** — if `bookings/{bookingId}/payments` subcollection has entries:
  - Section heading: "Payments Collected"
  - One row per payment: method, amount, date recorded
  - Total Collected: ₱{sum}
  - Outstanding Balance: ₱{totalPrice − totalCollected} — shown as ₱0 if fully settled, or outstanding amount in bold if not
- If no payments recorded — show "Payment Method: {paymentMethod}" and "Amount Due: ₱{totalPrice}" as before
- Footer: "This is a booking confirmation only. An official BIR receipt will be issued upon payment at the property."
- **Reservation-aware receipt (MRB-04):** linked bookings produce one reservation receipt. The reservation reference is used in the header, footer, and filename. Child rooms are ordered by reservation position and each prints its stored pricing allocation, add-ons, deductions, room total, and special requests. VAT is aggregated from those stored room allocations. Reservation-wide store and incidental charges retain child-room labels where present; payments and refunds print once; the reservation total and balance are never multiplied by room count. Legacy bookings without a reservation link retain the single-booking layout above.
- **Receipt correctness pass (2026-11-25):** five defects visible on a printed single-room reservation receipt. (1) The Stay card printed the raw `checkIn` / `checkOut` ISO strings while the header and payments table printed `Nov 21, 2026`; all dates now go through one `formatReceiptDate` helper, formatted in **UTC** because they are date-only values — resolving them against the hotel timezone would slide a stay back a day for any deployment west of UTC. (2) A one-room *reservation* took the multi-room shape (`1 room — itemized below`, `Rate: See room allocations`), so the room number and nightly rate appeared nowhere on the page; the Room / Stay / Rate rows now branch on `isMultiRoomReceipt` (`receiptBookings.length > 1`) rather than on `isReservationReceipt`. (3) The configured check-in / check-out times were never printed — a `Check-in / out` row now reads them from the live `settings/hotelConfig` via `resolveHotelTimes()`, the same source the registration form and guest email use. (4) `formatPaymentMethod` title-cased the raw key and printed `Gcash`; it now prefers the hotel's configured label (onsite map first, then the full `paymentMethods` list so a non-tender rail like `pay-at-hotel` resolves), keeping title case only for a key no longer in the config. (5) Rate lines used a letter `x` and the divergent per-room dates line used `→`, which is outside WinAnsi and could never be drawn — both are now `×` and `–`, which are in WinAnsi. See `plan/docs/GOTCHAS.md §jsPDF`.
- **Receipt hierarchy + density pass (2026-11-25):** the top banner is state-aware — a settled booking reads "Fully paid / No balance due" in green instead of a 12.5pt brand-orange `PHP 0`, which made a zero the loudest thing on the page; the sub-line, which repeated the reference and generated timestamp the header and footer already carry, now states what the number means (`Settled in full on <date>` from the latest payment, or `Payable at check-in via <method>`). Settlement dates use `formatReceiptMoment` (hotel timezone — a payment is a moment), distinct from the UTC `formatReceiptDate` used for date-only stay dates; the payments table shares it. A one-room reservation prints no per-room heading and no per-room total (the same figure appeared three times) and drops the heading indent, with the room's `SI-` reference preserved as a `Room ref` row in the Stay card. The reclaimed space carries a **Manage your booking** block: a `/my-booking` QR rasterised through the shared `admin-app/src/utils/renderQrPngDataUrl.tsx` (extracted from `QRManagementPage`), deliberately **reference-only — never `&email=`**, because a printed receipt is a physical object anyone can scan and the email prompt on `/my-booking` is the access check; a failed rasterisation degrades to the text link. A cancellation-policy block shipped with this pass and was **removed the same day** — the receipt is a payment record, and the policy belongs on the booking confirmation email and the site. (`Booking.cancellationPolicySnapshot` stays declared on the admin type: the AdminContext listener has always mapped it.) `drawPdfFooter` gained an `emphasizeNote` flag (default off): the receipt's BIR disclaimer is 8.2pt bold at 70% grey, while the registration PDF's provenance stamp keeps the quiet 7.5pt default.
- **`lookupUrl()` deep-link shape (RFO-01, decision #209, shipped 2026-08-10):** the reservation-scope email templates now emit `?reservationRef=<R>&email=<leadGuestEmail>` in the "View my booking" CTA so the guest can paste the public `R-` identifier from the email subject into `/my-booking` without a magic link. The N=1 + per-child paths stay byte-equivalent on the legacy `?ref=<SI>&token=<token>` shape. The page's auto-lookup `useEffect` reads `?reservationRef=` in priority over `?ref=`, and the form's single ref input accepts both `SI-…` and `R-…` (routed client-side via `RESERVATION_REF_REGEX` from `@spark-inn/shared/utils/references`). A bare R- with no email shows the server's 400 copy inline so the guest sees the next step without a wasted round-trip. The receipt PDF filename mirror (`receipt-<R-…>.pdf` for reservation-scope, `receipt-<SI-…>.pdf` for per-child) is unchanged.
- **Reservation-scope email fan-out (MRB-09, decision #168):** the guest-facing email templates (`booking-submitted`, `payment-confirmed`, `booking-confirmed`, `checkin-reminder`, `booking-confirmed-with-balance`, `booking-rescheduled`, plus the receipt PDF) all render a single block view that lists every room in the reservation. The view is built by `buildReservationEmailView(reservation, children)` (exported from `guest-app/server/handlers/email.ts`) which synthesises a `rooms[]` array of per-stay projections (position + ref + type + occupancy + breakfast + per-stay total) and an aggregate total. Subject lines use the reservation ref (`R-YYYYMMDD-NNNNN`) when the view is reservation-scope; the receipt PDF filename mirrors the subject. The checkin reminder cron groups confirmed bookings by `reservationId` and sends one email per reservation — the pre-MRB-09 cron sent N duplicate reminders for an N-room reservation. The new `booking-cancelled-reservation` action + template fires from MRB-13's reservation-scope cancel path and renders a per-room table with the cancelled room(s) marked and the surviving rooms (if any) marked Confirmed. N=1 is byte-equivalent to the pre-MRB-09 single-room shape; legacy pre-MRB-01 bookings (no `reservationId`) continue through the per-child path.

**PDF checklist:**
- [x] PDF font handling is stable in browsers: use jsPDF built-in fonts unless known-good base64 TTF assets are added and verified. Do not reference missing font files or embed OTF files that jsPDF cannot encode reliably.
- [x] Receipt text is sanitized to WinAnsi before it is drawn (fix 2026-08-22): `generateReceiptPdf()` in `guest-app/server/handlers/email.ts` routes every string through a `pdfSafe()` helper and formats money with `currencyDisplay: "code"` (`PHP 2,000`). Drawing `₱` with a built-in font corrupted the whole line into UTF-16 — see `plan/docs/GOTCHAS.md §jsPDF`. The same pass fixed the receipt's right margin (170mm content column instead of a right edge at the 210mm paper edge), wrapped long values inside the space the label leaves free, and added page breaks so a large multi-room reservation no longer draws off the bottom of page 1.
- [x] The admin's own receipt + registration PDFs are sanitized the same way (fix 2026-11-25): the 2026-08-22 pass only covered the server-side emailed receipt, so the receipt the desk printed from `admin-app` still drew `₱` raw — "Amount to collect ± 0", "± 2 , 3 9 0", and every amount line letter-spaced. `installPdfTextSanitizer()` (`admin-app/src/utils/pdfText.ts`) is now called once from `registerBrandPdfFonts()` and patches `text` / `getTextWidth` / `splitTextToSize` on the document, so both builders and the shared header/footer helpers are covered and a future `pdf.text()` call cannot reintroduce it. Amounts read `PHP 2,390`, matching the emailed receipt. WinAnsi punctuation (em dash, bullet, ellipsis, curly quotes) is deliberately left intact.
- [x] spark inn logo embedded as base64 image
- [x] PDF generated client-side in `admin-app` — no server round-trip needed
- [x] PDF actions open a tab synchronously when previewing generated PDFs and fall back to `jsPDF.save()` if popups are blocked.
- [x] Email receipt: send PDF as attachment via `/api/email/booking-confirmed`

### Guest Registration Form (PDF)

Used at check-in by front desk. Generated from booking data.

**Form contents:**
- Full name, nationality, address, DOB, gender, valid ID type + number
- Number of guests, room number, check-in date/time
- House rules agreement text
- Signature line
- **Guest ID photo** — if `booking.guestIdPhotoUrl` exists, embed as a scaled image below the signature line with label "Government-Issued ID" (RA 11862 compliance); if no photo is on file, render a blank bordered box whose label reflects the desk's ID attestation — "ID sighted - no photo on file" when the physical ID was sighted, otherwise "No ID photo on file" (the photo is optional per decision #338)
- **Breakfast section (shown only if `booking.hasBreakfast: true`):**
  - One row per guest, one column per night of stay
  - Each cell has a blank line or checkbox list of silog options for the guest to fill in
  - Silog options pulled from `settings/breakfastConfig.silogItems` at PDF generation time
  - **Drawer pre-fill (2026-08-09):** if staff pre-selected a silog in the booking drawer, the matching cell renders a **filled brand-color box + white checkmark + bold label** for that guest/day, sourced from `booking.breakfastSelections["${date}-guest-${n}"]`. Other silog options stay as hollow checkboxes so the guest can still change their mind at check-in. Helper line reads "Pre-selected choices are marked; circle or check to change." Pre-fill matches by silog `name` (the drawer's `<select>` stores the item name, not id) — a silog name edit in Settings after capture will silently drop the pre-check for that booking, accepted trade-off.

**Checklist:**
- [x] Wireframe data capture exists in admin booking drawer for guest registry fields, ID photo preview, and breakfast choices
- [x] PDF pre-filled from booking data where available (name, room, dates, guest registration fields)
- [x] Guest ID photo fetched from `booking.guestIdPhotoUrl` and embedded as base64 image in PDF — fetch before PDF generation, convert to base64, detect MIME type, pass to `jsPDF.addImage()`
- [x] If `guestIdPhotoUrl` is null/empty — render the blank placeholder box instead; its label reflects the desk's ID attestation ("ID sighted - no photo on file" / "No ID photo on file") per decision #338
- [x] ID image constrained to max width of half the page, aspect ratio preserved — never overflow page margins
- [x] Breakfast section rendered dynamically based on `hasBreakfast` and number of nights × guests
- [x] Silog items listed as checkboxes or options per cell — guest circles/checks their choice
- [x] Printable — front desk prints and guest fills/signs physical copy
- [x] Same stable jsPDF font fallback requirements as receipt
- [x] Drawer pre-selected silog is pre-filled in the printed form (filled box + check + bold label); other options stay blank (2026-08-09)

---

## Firebase Storage Upload Patterns

Used for: room photos, payment proof screenshots, QR notification sounds, website content photos, store item photos, and guest/staff ID images.

### Checklist

- [x] Always use `uploadBytes(ref, file)` + `getDownloadURL(ref)` pattern
- [x] All image uploads must run through shared client compression before upload: `compressImageFile()` from `shared/utils/images.ts`
- [x] Default compression target: max `1600x1600`, JPEG/WebP quality around `0.82`; feature screens may use smaller dimensions for thumbnails/catalog images
- [x] Storage paths:
  - Room photos: `rooms/{roomId}/{filename}`
  - Payment proof: `bookings/{bookingId}/payment-proof/{filename}`
  - Guest ID photo: `bookings/{bookingId}/guest-id/{filename}` — staff-only read, same rule as payment proof
  - Discount ID photo: `bookings/{bookingId}/discount-id/{filename}` — staff-only read; uploaded by guest at booking Step 3 when Senior/PWD discount is selected
  - Store item photos: `store-items/{itemId}/{filename}`
  - Website photos: `settings/website-content/{section}/{filename}`
  - Notification sound: `settings/notification-sound/{filename}`
  - Logo/brand assets: `assets/branding/{filename}`
- [x] Always store `getDownloadURL` result in Firestore — never reconstruct Storage URLs manually
- [x] File type validation before upload (images: jpg/png/webp; audio: mp3/wav)
- [x] File size limit enforced client-side before compression and upload (source images: 5MB, audio: 2MB)
- [x] Store the compressed `File` in Storage; never upload the original full-size image unless the feature explicitly requires archival quality
- [x] Upload progress indicator for user-facing uploads
- [x] Firebase Storage CORS must be configured — see `plan/docs/GOTCHAS.md`

---

## Manual QA

- [x] Complete a booking — booking submitted email received by guest within 30 seconds
- [x] Confirm payment in admin — payment confirmed email received by guest
- [x] Cancel a booking — cancellation email received
- [x] Check-in reminder arrives 1 day before check-in
- [x] Generate receipt PDF in admin — opens with correct data, correct fonts, logo visible
- [x] Print receipt from browser — print dialog opens with correct layout
- [x] Download receipt PDF — file downloads and opens correctly
- [x] Upload room photo — photo appears on guest rooms page
- [x] Upload payment proof — viewable in booking detail drawer in admin

## References

- API routes: `plan/docs/API-ROUTES.md`
- Booking schema: `plan/docs/BACKEND.md §bookings`
- Storage CORS gotcha: `plan/docs/GOTCHAS.md §Firebase`
- Font embedding gotcha: `plan/docs/GOTCHAS.md §jsPDF`
- Receipt trigger in admin: `plan/features/BOOKINGS-MANAGEMENT.md`
- Payment proof upload in guest flow: `plan/features/BOOKING-FLOW.md §Step 3`

---

## Extra Bed (EXB-08)

Receipts and booking emails render the stored adult/child split when present and retain the legacy total-only fallback. When `extraBedCount > 0`, both show the extra-person quantity and the independently stored add-on amount; no extra-person line appears for zero or absent counts. The receipt line reads "Extra persons: N (N × ₱X / person / night)" (per decision #327); the add-on's stored `rateBreakdown.addOns[].label` is "Extra person add-on" for bookings created after that decision — earlier bookings keep the old stored label (per decision #327 §2). The authoritative add-on entry comes from the server-built `rateBreakdown.addOns[]`; display surfaces do not recompute pricing.

---

## Canonical Copy (MRB-15-05)
> Decision: `plan/docs/DECISIONS-FEATURES.md #181` (MRB-15-05 sub-item, shipped v0.252.0). The audit pins the canonical copy across every email template, PDF receipt, and status badge so a future template addition cannot silently drift from the established contract.

### Canonical copy contract

- **British spelling "Cancelled"** (not American "Canceled"). Every email subject, body, and PDF receipt uses the British spelling. The pre-MRB-15 codebase was already consistent; the audit pins the contract.
- **Title-case StatusBadge labels**: `Pending`, `Confirmed`, `Checked In`, `Checked Out`, `Cancelled`, `No Show`. Status badges do NOT use sentence-case or all-caps.
- **Subject pattern**: `[${brandName}] <verb>: ${ref} (N room[s])`. The `${ref}` is the reservation reference (`R-YYYYMMDD-NNNNN` for new reservations, `B-YYYYMMDD-NNNNN` for legacy). The `N room[s]` uses the singular form when N=1, plural otherwise.
- **Preheader pattern**: every email template's preheader ends with a period (`.`). The period is the visual marker that the preheader is complete; the reader knows the email body starts after.

### Where the contract applies

- **Email templates**: `guest-app/server/handlers/email.ts` (every `*Email` function) — subject + preheader + body.
- **PDF receipts**: `guest-app/server/handlers/receipt.ts` (the receipt PDF builder) — Stay card labels + status line.
- **Status badges**: `admin-app/src/components/StatusBadge.tsx` + the guest `/my-booking` page (the reservation status row).

### Test coverage

`guest-app/tests/api/mrb-15-05-canonical-copy.test.ts` (16 tests) — pins every rule above across the email templates, PDF receipt, and status badges.

---

## Email Trigger Toggles (ETT-01)

> Decision: `plan/docs/DECISIONS-FEATURES.md #349` (owner-approved 2026-12-12).

### What it controls

- **Storage:** `settings/emailTriggers` (`{ triggers: Record<EmailTriggerAction, boolean>, updatedAt, updatedBy }`). Staff-read, admin-write in `firebase/firestore.rules` (inherits the default `settings/{documentId}` staff-read / admin-write rule; not publicly readable).
- **Fail-open semantics:** Missing document, missing key, or a Firestore read error on the server resolves to `true` (send proceeds). Only an explicit `false` suppresses an automatic send.
- **All 25 triggers toggleable + Master Kill-Switch (updated 2026-12-17, `c4e2233` / `c1ed9f4`):** Every automatic email template — including `booking-confirmed` (carries confirmation + receipt PDF per decision #82) and `spark-rewards-email-verification` (required for member sign-up) — can now be toggled individually or paused/re-enabled all at once via the **Disable all automatic emails** master toggle in Settings → Email Config. Required templates retain their `Required` badge and show an amber warning when turned off as a reminder to re-enable after testing.
- **Warning triggers:** `booking-cancelled`, `booking-cancelled-reservation`, and `payment-rejected` also display an inline warning when toggled off reminding staff to notify guests by phone/chat.
- **Promotion breakdown line (`4cc46e7`):** Booking emails render an `"Promotion Applied"` row with savings when `booking.appliedPromotion` is present.
- **Manual staff resend bypass:** When staff click a template button in the booking drawer's Resend Transactional Email panel (`POST /api/email/<action>` with staff auth), the email still sends even if its automatic trigger is switched off. The button surfaces a subtle indicator when automatic sending is off for that template.
- **Catalog parity:** All 25 server email triggers live in a single shared catalog (`shared/utils/emailTriggers.ts`) consumed by Settings → Email, the server trigger gate, and the preview handler (`handleEmailPreview`).
- **Audit trail:** Every toggle flip writes a `settings.update` row to `auditLogs` via `buildAuditEntry`.
- **Deferred (ETT-02):** Per-alert staff recipient lists (choosing who receives each staff alert) are deferred to a follow-up item.
