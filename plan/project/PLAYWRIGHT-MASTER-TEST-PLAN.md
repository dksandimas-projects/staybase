# Playwright Master E2E Test Plan
> Audience: Engineering & QA automation (Playwright suite in `e2e/`)
> Status: Active master plan (updated 2026-12-28)
> Requires: `CLAUDE.md`, `plan/features/BOOKING-FLOW.md`, `plan/features/BOOKINGS-MANAGEMENT.md`, `plan/features/MRB-DRAWER-HIERARCHY.md`, `plan/features/PROMOTIONS.md`, `plan/features/STORE-GUEST.md`, `plan/features/STORE-MANAGEMENT.md`, `plan/features/BREAKFAST.md`, `plan/features/OTHER-ADD-ONS.md`, `plan/features/INTERCOM-GUEST.md`, `plan/features/INTERCOM-INBOX.md`, `plan/features/INTERCOM-AUDIO-ROUTING.md`, `plan/features/ROOM-MANAGEMENT.md`, `plan/features/RATE-CALENDAR.md`, `plan/features/SETTINGS.md`, `plan/features/NOTIFICATION-CENTER.md`, `plan/features/ADDON-PREP.md`, `plan/features/CORPORATE-INQUIRIES.md`, `plan/features/SPECIAL-REQUESTS.md`, `plan/features/SPARK-REWARDS.md`, `plan/features/ENVIRONMENT-TEST-RESET.md`, `plan/project/QA-SCENARIOS.md`

---

## 1. Purpose & Execution Guardrails

This document is the single master plan for end-to-end Playwright coverage across `guest-app` and `admin-app`. It consolidates existing specs in `e2e/tests/` with the new coverage required for **Guest Bookings**, **Promotions (`PRM`)**, **Multi-Room Bookings (`MRB`)**, **Overridden Pricing (`manual`)**, **Check-Out & Folio Settlement (`CLS-01` / `UCO`)**, **Spark Essentials Store Orders (`STORE`)**, **Operations, Timezone, Rooms & Settings (`OPS`)**, and **Intercom, Early Check-In, Notifications & Pipelines (`COM`)**.

### Harness Rules (from `e2e/playwright.config.ts`)
- **Projects:** Run every browser scenario on both `desktop` (`1440×900`) and `mobile` (`Pixel 5`) unless explicitly marked desktop-only.
- **Serial execution (`workers: 1`, `retries: 0`):** Public booking endpoints are rate-limited to `5 req/min/IP` and write to Firestore. Never parallelize write specs, and never mask flakiness with retries.
- **Data hygiene (`TEST DATA`):** Every created booking, promotion, or store order must be tagged with a QA test-run identity via `e2e/support/qa.ts` and cleaned up (or run against a resettable staging project). Never use real guest PII or real payments.
- **Turnstile posture:** Staff-authenticated endpoints bypass Turnstile by design (decision `#205`). For public guest-write specs, use Cloudflare's Always-Pass test keys or `settings/hotelConfig.botProtectionMode: "disabled"` on staging; keep `"turnstile"` ON in production (`requireBotGateOff()` skips gated guest-write specs cleanly).
- **Resend email credit conservation:**
  - **Guest emails (works everywhere, zero code change):** Use `@example.invalid` or `@invalid` QA guest addresses (e.g., `qa.playwright+<suite>@example.invalid`). `sendEmail()` in `guest-app/server/handlers/email.ts` already short-circuits those domains before calling Resend and writes zero `failed_emails` DLQ noise.
  - **Staff/admin emails (Settings toggle):** Flip **Settings → Environment Testing → Outbound emails (Resend)** OFF (`settings/hotelConfig.outboundEmailsEnabled: false`) during QA runs (or set `DISABLE_OUTBOUND_EMAILS=true` on staging). Both short-circuit `sendEmail()` cleanly with zero Resend calls and zero `failed_emails` DLQ noise — never unset `RESEND_API_KEY`.
- **API-setup / UI-assertion split:** Seed complex preconditions (active promos, checked-in bookings, low-stock store items) through authenticated staff API routes or Playwright `request` fixtures, and reserve full browser clicks for user-visible journeys and state transitions.
- **Lifecycle audit boundaries (from `CLAUDE.md`):** Every write-path suite must assert counter symmetry (increment on create, decrement on cancel/expiry), per-room vs. group math (`N > 1` never N×-inflates `/reports`), non-destructive defaults, and zero PII leakage.

### Coverage Legend
- **Covered:** Automated in an existing spec under `e2e/tests/`
- **Partial:** Basic smoke/UI check exists; core business rules or edge cases missing
- **Gap:** Not yet automated in Playwright

---

## 2. Target Spec Architecture

| Spec File | Primary Focus | Current State |
|---|---|---|
| `e2e/tests/booking-flow.spec.ts` & `guest-write.spec.ts` | Single-room public booking, lookup, breakfast, add-ons, vouchers, member rate | Existing (expand gaps) |
| `e2e/tests/booking-edits-and-payments.spec.ts` & `ui-booking-edit-and-intercom.spec.ts` | Booking Edit & Payment Correction API + live `BookingEditModal` UI (`BE-01..04`, `UI-BE-01`) and dual-context real-time Guest ↔ Admin Intercom round-trip (`UI-IC-01`) | **Covered (P0)** |
| `e2e/tests/reports-reconciliation.spec.ts` | Browser-driven `/reports` reconciliation (`RPT-E2E-01`: 2-room MRB non-inflation, cancelled-booking revenue exclusion, `AdminContext` `onSnapshot` hydration) | **Covered (P0)** |
| `e2e/tests/promotions.spec.ts` & `promotions-matrix.spec.ts` | Full `PRM` campaign engine (storefront, `link_only`, mixed-window, RBAC + real Firestore `usageCap` symmetry, Senior/PWD best-of-two, out-of-window reschedule) | **Covered (P0)** |
| `e2e/tests/senior-and-corporate.spec.ts` | Senior/PWD discount apply & reject restoration (`PW-BK-07`), Corporate rates & SEC-4 convert-inquiry RBAC (`PW-BK-08` / `PW-COM-07`) | **Covered (P0)** |
| `e2e/tests/mrb-lifecycle.spec.ts` | Full `MRB` lifecycle (`MRB-07`/`08`/`12`/`14`/`16`), stacked drawer, divergent dates, locked cancel scopes | **Covered (P0)** |
| `e2e/tests/price-override.spec.ts` | Walk-in/OTA `totalPriceOverride`, discount chain, `getLockedManualNightlyRate` on extend/reschedule/add-room | **Covered (P0)** |
| `e2e/tests/checkout-folio.spec.ts` | Unified `CLS-01` check-out modal, `UCO` unpaid threshold (Front Desk vs. Admin), folio roll-up, points & reports | **Covered (P0)** |
| `e2e/tests/store-orders.spec.ts` & `store-folio-lifecycle.spec.ts` | Spark Essentials QR routing, `WALK-IN` guardrails, stock decrement on confirm, idempotent cancel restore, `add-to-bill` folio delivery | **Covered (P0)** |
| `e2e/tests/ops-calendar-settings.spec.ts` | Bulk room blocks (`PW-OPS-04` + atomic conflict rollback), Settings Environment Testing switches, Rooms/Calendar/Rate Calendar, `/audio` fallback | **Covered / Partial (P0/P1)** |
| `e2e/tests/intercom-pipelines.spec.ts` | Add-On Prep API auth/validation (`PW-COM-06`), Admin hubs (Intercom, Corporate Inquiries, Kitchen, Members), Notification Center, legal pages | **Partial (P1)** |
| `e2e/tests/mobile-ux-audit.spec.ts` | `Pixel 5` zero-overflow audit, ≥44px touch targets, interactive `/book` Step 1 → Step 2 mobile touch journey (`@mobile @readonly`) | **Covered (P1)** |
| `e2e/tests/admin.spec.ts` & `staff-writes.spec.ts` & `tier3-writes.spec.ts` | Admin list/filters, RBAC, refund chain, kitchen list, rewards signup/redemption | Existing (retain) |

---

## 3. Domain A — Guest Booking Flow (`PW-BK`)

Spec references: `plan/features/BOOKING-FLOW.md`, `plan/features/BOOKING-MOBILE-UX.md`, `plan/features/AVAILABILITY-LOCKING.md`, `plan/features/CORPORATE-BOOKING.md`, `plan/features/BREAKFAST.md`, `plan/features/VOUCHERS.md`, `plan/features/SPARK-REWARDS.md`

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-BK-01** | P0 | Partial | Single-room public booking (Pay at Hotel + weekend rate split) | Step 1 splits regular vs. weekend lines; Step 2 blocks Next until privacy/terms consent is checked; Step 4 ref, `/my-booking` lookup, and admin drawer totals all match |
| **PW-BK-02** | P0 | Covered | Single-room public booking (GCash / online proof upload) | Confirm stays disabled until proof uploaded; lands as `payment-uploaded`; proof visible in admin drawer and **never** exposed in `guest-app` |
| **PW-BK-03** | P0 | Partial | Occupancy fit rules & extra beds (adults + children + extra bed steppers) | Room types that cannot fit party are blocked; extra bed fee (`extraBedRate`) matches server math; overflow beyond `maxExtraBeds` rejected server-side |
| **PW-BK-04** | P0 | Partial | Breakfast meal grid (Step 2) + post-booking `/my-booking/breakfast` edit before vs. after 8:00 PM cut-off | Per-date × per-guest pricing matches catalog; post-cut-off edits locked; removing a paid meal before cut-off creates refund liability in admin; kitchen list reflects exact dish counts |
| **PW-BK-05** | P1 | Covered | Other Add-Ons selection, removal, and staff drawer parity | Adding/removing add-ons updates Step 3/4 totals; appears in admin Add-Ons tab with served-stamp capability |
| **PW-BK-06** | P0 | Partial | Vouchers (percent, flat, wrong room type, expired, usage cap) + counter symmetry | Valid voucher discounts correctly; invalid/expired/capped refused server-side; `vouchers.usageCount` increments on create and decrements on guest/staff cancel and hold expiry |
| **PW-BK-07** | P0 | Gap | Senior Citizen / PWD (20%) online booking with ID upload + staff verification & rejection | Confirm gated on ID photo upload; lands with pending ID badge in admin; staff approve/reject updates folio and shows rejecting staff's name on re-verify |
| **PW-BK-08** | P0 | Gap | Corporate booking (`/corporate/book`) with valid vs. invalid access code | Flat corporate rate applied (promotions excluded); invalid code refused cleanly; `corporateCodes.usageCount` increments on create and decrements on cancel |
| **PW-BK-09** | P1 | Partial | Signed-in Spark Rewards member booking & points redemption | Member rate applied automatically; redemption gated by minimum points; booking lands under member's My Stays only |
| **PW-BK-10** | P0 | Gap | Double-booking concurrency race (two browser contexts racing for last available room) | Context A succeeds; Context B receives clean unavailability conflict and returns to Step 1; only 1 booking exists in Firestore |
| **PW-BK-11** | P0 | Partial | Abandoned flow recovery + double-submit idempotency | Reload restores URL state; rapid retry / uncertain-response replay hits `reservationFingerprint` idempotency instead of creating duplicate bookings |
| **PW-BK-12** | P0 | Partial | Walk-in booking (Bookings modal & Calendar modal) + 15-min staff hold (`CAL-01`) | Requires real email & phone; stamps `createdBy` / `createdByName` as staff; unexpired hold blocks public availability; cancelling modal releases hold immediately |
| **PW-BK-13** | P1 | Partial | Mobile 5-step booking UX (`Pixel 5`) | ≥44px touch targets, zero horizontal overflow, room photo carousel loading indicator, sticky CTA never overlaps form fields |

---

## 4. Domain B — Promotional Campaigns (`PW-PRM`)

Spec reference: `plan/features/PROMOTIONS.md`

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-PRM-01** | P0 | Partial | Storefront visibility & lifecycle states (`active` vs. `draft` / `paused` / `ended`) | Only active in-window `auto` promos with `showOnHomepage: true` render on Homepage; `/rooms` and `/book` show strikethrough regular rate + promo badge; `GET /api/public/hotel-config` never leaks draft/paused promos or internal fields (`createdBy`, `usageCount`) |
| **PW-PRM-02** | P0 | Gap | `applicationMode: "link_only"` (`?promo=<slug>`) vs. `"auto"` | `link_only` promo stays hidden on normal `/book` visit and applies only when `?promo=<slug>` is present |
| **PW-PRM-03** | P0 | Gap | Pricing modes (`fixed_rate` per room type, `percent_off`, `amount_off`) + multi-promo tie-breaker | Omitted room types in `fixed_rate` remain at regular rate; when two active promos overlap, lowest effective nightly rate wins (tie-broken by `priority` desc, then `updatedAt`) |
| **PW-PRM-04** | P0 | Gap | Mixed-window stay crossing `stayEndDate` | Nights inside `[stayStartDate, stayEndDate]` render `source: "promo"` lines; nights after `stayEndDate` render regular/weekend/seasonal lines; Step 1, Step 3, Step 4, and admin drawer totals reconcile |
| **PW-PRM-05** | P0 | Gap | Promo vs. Seasonal Override (`beatsSeasonalOverride: true` vs. `false`) | When `true`, promo rate overrides seasonal override; when `false`, protected holiday/seasonal rate wins on overlapping nights while promo applies on non-seasonal nights |
| **PW-PRM-06** | P0 | Gap | Discount stacking blocked vs. allowed (`allowVoucherStacking`, `allowMemberDiscountStacking`) | When `false` (default), Step 3 disables voucher input and member discount with plain-language copy and server rejects forced payloads; when `true`, stacking succeeds per discount chain |
| **PW-PRM-07** | P0 | Gap | Senior Citizen / PWD (20%) **"best-of-two"** evaluation | Test both cases: (a) promo rate < 20%-off regular → promo wins; (b) 20%-off regular < promo rate → Senior/PWD on regular wins. Never double-stacks; breakdown shows comparison transparently |
| **PW-PRM-08** | P0 | Gap | Complimentary breakfast quota (`includedBreakfastGuestsPerRoom: 2` in 4-guest room) | Guest slots 1–2 per room/morning priced at `₱0` (`isComplimentary: true`), slots 3–4 at catalog price; removing a complimentary meal before cut-off creates **₱0 refund liability**; removing a paid meal (slot 3+) creates normal refund liability |
| **PW-PRM-09** | P0 | Gap | Walk-in eligibility (`allowWalkIn: true` vs. `false`) | `allowWalkIn: true` appears in walk-in modal with promo rates + complimentary breakfast parity; `allowWalkIn: false` is hidden from walk-in selector and rejected server-side by `handleCreateWalkin` |
| **PW-PRM-10** | P0 | Gap | Reschedule repricing (`repriceOnRescheduleOutsideWindow: true` vs. `false`) + immutable snapshot | Reschedule **within** snapshotted stay window preserves locked promo rate even after `bookingEndDate`; reschedule **outside** stay window reprices out-of-window nights when `true` and preserves promo rate when `false`; editing/pausing the campaign never mutates existing bookings |
| **PW-PRM-11** | P1 | Gap | Phase 2 constraints (`minNights`, `applicableDaysOfWeek`, `blackoutDates`, `usageCap`) & counter symmetry | Booking failing any constraint falls back to regular rate; hitting `usageCap` stops applying promo; cancelling a promo booking decrements `usageCount` symmetrically |
| **PW-PRM-12** | P1 | Partial | Admin Promotions Manager CRUD, Duplicate, Delete guard & RBAC | Admin can create/edit/pause/duplicate; slug preserves hyphens; deleting a referenced promo is blocked/soft-archived without breaking historical bookings; Front Desk cannot create/edit/delete |

---

## 5. Domain C — Multi-Room Bookings (`PW-MRB`)

Spec references: `plan/features/MRB-DRAWER-HIERARCHY.md`, `plan/features/BOOKINGS-MANAGEMENT.md` (`MRB-07`, `MRB-08`, `MRB-12`, `MRB-14`, `MRB-16`, `EXT-01`)

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-MRB-01** | P0 | Gap | Public `/book` MRB creation (2–3 rooms, mixed types, promo or voucher) | Single reservation ref; child docs store per-room totals (never reservation-wide total); `usageCount` increments by **N rooms**; promo breakfast quota applies per room per morning |
| **PW-MRB-02** | P0 | Gap | Walk-in MRB creation (`MRB-07`) & room-picker safety | Room selected in Stay 1 is filtered out of Stay 2; submit disabled until all stays valid; after submit, modal resets to 1 empty stay |
| **PW-MRB-03** | P0 | Gap | List row header-truth under active filters (`MRB-12`) + atomic pagination | Filtering a mixed 3-room MRB by room type (`brt=`) or status (`bs=`) keeps **group Total, Balance, and aggregate Status** sourced from the `Reservation` header (never partial child-sum); parent + expanded children never split across pagination pages; quick views (`Arrivals today`, `In house`, etc.) render flat room rows |
| **PW-MRB-04** | P0 | Partial | Stacked 2-level drawer (`MRB-16`) smart expand/collapse & `N = 1` non-regression | Opening via parent `Manage`, `?reservationRef=`, or when any room is `payment-uploaded` opens **Section 2 (Folio) expanded**; opening via child room row (no pending proof) or `?bookingId=` opens **Section 2 collapsed** with that room selected in Section 3. Single-room (`N = 1`) and legacy bookings keep flat 7-tab layout unchanged |
| **PW-MRB-05** | P0 | Gap | Scope separation, sibling room switching & scope-aware sticky footer CTA | Group Total/Paid/Balance appears only in Section 2 (`reservation-strip-money`); Room Sub-Header shows room-only subtotal; switching `mrb-room-pill-*` preserves active room sub-tab (e.g. `Check-in`); sticky footer CTA switches accurately between Folio actions (`Verify & Record Payment` / `Collect ₱X`) and Room actions (`Check in Room X` / `Check out Room X` / `Expand Folio to verify payment`) |
| **PW-MRB-06** | P0 | Gap | IDG gate one-click jump + per-room discount scope (`This room` vs. `All N rooms`) | Unverified Senior/PWD ID on Room 2 blocks payment verification in Section 2 Folio and jump link switches straight to Room 2 → Check-in; discount modal applies to single room or all N rooms per toggle and resets scope on close |
| **PW-MRB-07** | P0 | Gap | Group History room filter pills & multi-room store orders card | Section 2 `History` merges all rooms' milestones, reschedules, charges, payments & store orders and filters cleanly via `All rooms \| Room 101 \| Room 102`; `BookingStoreOrdersCard` shows all rooms' orders badged `Room {num}` |
| **PW-MRB-08** | P0 | Gap | Add room to existing pre-arrival reservation (`MRB-14`) | `Group Actions → add-room-button` collects room/occupancy only (no date fields — inherits header dates); `roomCount`, `activeRoomCount`, `totalPrice`, and `aggregateRevenueAllocation` update atomically; `actualDateRange.isDivergent` stays `false`; button hidden once in-stay or on legacy bookings |
| **PW-MRB-09** | P0 | Gap | Extend/reschedule 1 room (`EXT-01` + `MRB-14`) → divergent dates UI | Extending Room 1 by `+2 nights` leaves header `checkIn`/`checkOut` immutable and Room 2 untouched; `reservation-dates-divergent` (`varies by room`) appears in table and `reservation-strip-actual-range` appears in Section 1 Header with per-room tooltip |
| **PW-MRB-10** | P0 | Gap | Locked cancellation scopes (`Cancel Room X` vs. `Cancel all N rooms`) + counter symmetry | `Room X → Room Actions` cancels only that room (`scope = "room"`), keeps Room X clickable as muted/strikethrough tab with red dot + `CancellationLiabilityPanel`, excludes it from active subtotal, adds `1 cancelled` chip on parent row, and decrements counters by 1; `Group Actions → Cancel all N rooms` cancels all active rooms and decrements counters by remaining active count |
| **PW-MRB-11** | P0 | Gap | Partial & full check-out + single Receipt PDF + `/reports` non-inflation | Checking out Room 1 keeps Reservation status `In-house` until final active room checks out (`Completed`); single reservation-referenced Receipt PDF lists per-room allocations and divergent dates; `/reports` never N×-inflates MRB revenue |
| **PW-MRB-12** | P1 | Gap | Mobile MRB stacked drawer (`Pixel 5`) | 44px touch targets, horizontally scrollable `Rooms (N)` and room sub-tab bars, background scroll locked |

---

## 6. Domain D — Overridden Pricing (`PW-OVR`)

Spec references: `plan/features/BOOKINGS-MANAGEMENT.md`, `shared/utils/pricing.ts` (`getLockedManualNightlyRate`), `guest-app/server/handlers/bookings.ts`

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-OVR-01** | P0 | Gap | Single-room walk-in / OTA booking with `totalPriceOverride` (lower & higher than catalog) | Modal footer live-updates to override; saved booking writes `rateBreakdown` with `source: "manual"`; drawer, email, and Receipt PDF all show overridden total (never catalog rate) |
| **PW-OVR-02** | P1 | Gap | Clear / revert override + `₱0` comp stay + invalid inputs | Clearing `priceOverride` reverts cleanly to computed catalog rate; `0` creates zero-balance comp stay; negative/non-numeric values blocked client + server |
| **PW-OVR-03** | P0 | Gap | Override combined with Breakfast & Extra Beds | Override collapses room + breakfast + extra-bed into a single `pricingSubtotal` (breakfast and extra-bed are **not** double-counted on top of the override) |
| **PW-OVR-04** | P0 | Gap | Override combined with Senior/PWD (20%) & Voucher | `calculateDiscountChain` computes Senior/PWD and voucher deductions against the **overridden base**, not the ignored catalog rate |
| **PW-OVR-05** | P0 | Gap | Override combined with an active Promotion | Manual override supersedes the promo's computed room subtotal without double-discounting or reverting to promo rate |
| **PW-OVR-06** | P0 | Gap | MRB (`N > 1`) with `totalPriceOverride` | Child rooms store per-room allocated amounts summing to the exact reservation override total; Section 2 Folio reconciles 100%; `/reports` never N×-inflates |
| **PW-OVR-07** | P0 | Gap | Extend stay (`EXT-01`) & Reschedule / Move on a manual-override booking | Server preserves `getLockedManualNightlyRate(booking.rateBreakdown)` (`pricingBasis: "manual"`), prices additional nights at `Math.round(manualNightlyRate * numNights)`, does **not** reprice to published/weekend/seasonal rates, and keeps `breakfastTotal = 0` / `extraBedTotal = 0` |
| **PW-OVR-08** | P0 | Gap | Add Room (`MRB-14`) to a manual-rate reservation | `POST /api/bookings/add-room` applies `getLockedManualNightlyRate` to the new child room and updates reservation totals atomically |
| **PW-OVR-09** | P1 | Gap | Post-create incidentals, Other Add-Ons & billed store orders on a manual-override booking | New charges add cleanly onto folio balance without mutating or unlocking the room's `source: "manual"` rate line |
| **PW-OVR-10** | P0 | Gap | Check-out (`CLS-01` / `UCO`), `/reports` accuracy & public API tamper resistance | Unpaid checkout threshold (`₱5,000`) and `/reports` revenue use overridden amounts; public `POST /api/bookings/create` ignores any injected `totalPriceOverride` or `totalPrice` |

---

## 7. Domain E — Check-Out & Folio Settlement (`PW-CHK`)

Spec references: `plan/features/BOOKINGS-MANAGEMENT.md` (`CLS-01`, `UCO`, `ATR`), `plan/features/BREAKFAST.md`, `plan/features/SPARK-REWARDS.md`

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-CHK-01** | P0 | Gap | Zero-balance check-out via unified `ConfirmStatusModal` (`CLS-01`) | Clicking `Review folio & check out` opens modal with green **"Folio fully paid"** callout, no reason form, primary CTA **"Complete check-out"**; status becomes `checked-out`, room flips to dirty/housekeeping, `checkedOutByName` stamped in header provenance & History tab |
| **PW-CHK-02** | P0 | Gap | Unpaid check-out (`UCO`) below threshold (`0 < balance ≤ ₱5,000`) as Front Desk | Modal shows amber balance callout + required reason form (shortcut chips + ≤500-char textarea) + warning CTA **"Check out with ₱X due"**; reason stamped immutably on departure |
| **PW-CHK-03** | P0 | Gap | Unpaid check-out (`UCO`) above threshold (`balance > ₱5,000`) — Front Desk blocked vs. Admin allowed | Front Desk sees red blocked callout (Close button only) and server refuses direct API call; Admin succeeds with reason and stamps audit/provenance |
| **PW-CHK-04** | P0 | Gap | Full folio roll-up accuracy before check-out | Room rate + breakfast + Other Add-Ons + incidental charges + **billed `add-to-bill` store orders** − onsite payments − voided charges all reconcile identically between header summary, Folio ledger, Receipt PDF, and Check-Out modal |
| **PW-CHK-05** | P0 | Gap | Unbilled `add-to-bill` store order warning & quick-bill before check-out | Unbilled Room Bill badge surfaces in Folio; staff clicks quick **Bill to Folio**, group/room balance updates immediately, and check-out reflects the updated balance |
| **PW-CHK-06** | P1 | Covered | Refund chain & over-refund refusal + breakfast refund liability | Verify → refund → mark paid succeeds; over-refund refused server-side; dashboard Pending Refunds card routes to Liability tab |
| **PW-CHK-07** | P1 | Gap | Post-checkout Spark Rewards points award & Reports reconciliation | Member stay awards points once (idempotent); `/reports` revenue and receivables include final settled/unpaid amounts accurately |

---

## 8. Domain F — Spark Essentials Store Orders (`PW-STR`)

Spec references: `plan/features/STORE-GUEST.md`, `plan/features/STORE-MANAGEMENT.md`, `plan/features/QR-MANAGEMENT.md`

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-STR-01** | P0 | Partial | QR entry & tab deep-link routing (`/intercom/{roomId}?tab=shop`) | Opens on Shop tab when `?tab=shop` is set OR when in-room chat is OFF and store is ON; falls back to Chat and strips `?tab=shop` when store is OFF; Shop tab has **no** phone link; `/api/intercom/room-status` leaks zero PII |
| **PW-STR-02** | P1 | Gap | Catalog discovery (`GSD-01`) & full-size photo lightbox | Case/whitespace-insensitive search + category chips + "In stock only" + sort compose with AND semantics; tapping item photo opens full-size Modal (`Esc`/backdrop closes) without clearing cart or filters; photo-less item placeholder is not a button; no-match shows **Clear filters** distinct from empty store |
| **PW-STR-03** | P0 | Gap | Guest order placement — **Cash on Delivery (CoD)** & **Add to Bill** | Cart quantity & running total accurate; `pay-at-hotel` and `showInStore: false` methods excluded; order appears immediately in admin `/store` Orders tab and posts styled badge message in intercom chat thread; `Add to Bill` links to active `checked-in` booking (or `bookingId: null` if room has no active booking) |
| **PW-STR-04** | P0 | Gap | Guest order placement — **GCash / online payment method** | Shows configured QR/account info + required screenshot upload; missing/failed upload blocks Place Order; uploaded proof viewable in admin order detail drawer |
| **PW-STR-05** | P0 | Partial | Order status lifecycle (`placed → confirmed → out-for-delivery → delivered`) & stock symmetry | Stock is **not** decremented on `placed` — decrements atomically on **Confirm**; guest can cancel only while `placed` (cancel button disappears after `confirmed`); cancelling `placed` does not double-restore; cancelling `confirmed` restores stock **once** (`stockRestoredAt`); marking COD/online `delivered` writes one idempotent direct-paid tender entry |
| **PW-STR-06** | P0 | Covered | Stock-zero race condition between page load and submit | Item zeroed after entering guest cart is refused cleanly server-side on order submission; out-of-stock (`stock: 0`) and inactive items are unorderable; unlimited (`stock: null`) shows "Available" |
| **PW-STR-07** | P0 | Gap | **Add to Booking Bill** folio integration & paid GCash cancel refund alert | Delivered `add-to-bill` order marked `isBilled: true` rolls into booking's Checkout Folio without mutating booking doc; cancelling a **paid GCash order** (with proof URL) fires staff refund-review alert (`sendStaffRefundReviewTrigger`) and **never** touches `cancellationLiability` |
| **PW-STR-08** | P0 | Gap | Staff-created store orders (`CreateStoreOrderModal`) — Room Stay vs. Walk-In Counter | From `/store` tab: room mode restricted to `checked-in` stays; `WALK-IN` counter mode sets `roomNumber: "WALK-IN"`, `bookingId: null`, disallows `add-to-bill`, skips online proof upload, and stamps `handledBy`. From Booking Drawer Folio card: `New Order` works for any non-cancelled booking |
| **PW-STR-09** | P1 | Partial | Inventory CRUD, soft-delete snapshot preservation & Store Reports | Soft-deleting an item referenced by past orders preserves snapshotted item name in order history; Store Reports exclude cancelled orders from revenue, flag low-stock items (`≤ threshold`), and export formula-safe CSV |

---

## 9. Domain G — Operations, Timezone, Rooms, Rates & Settings (`PW-OPS`)

Spec references: `plan/features/ROOM-MANAGEMENT.md`, `plan/features/RATE-CALENDAR.md`, `plan/features/SETTINGS.md`, `plan/features/BOOKINGS-MANAGEMENT.md` (`CAL-01`, `EXT-02`, `EXT-03`)

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-OPS-01** | P0 | Gap | Hotel timezone boundaries (`Asia/Manila` UTC+8) under foreign browser timezone (`America/New_York` / `UTC`) | Promotion `bookingEndDate`/`stayEndDate`, 8:00 PM breakfast cut-off, same-day check-in rules, and Rate Calendar dates always evaluate in `config.timezone` (never browser local time) |
| **PW-OPS-02** | P0 | Gap | Guest self-service Extend Stay (`EXT-02`) when current room is free | On `/my-booking`, Turnstile-gated **Extend stay** extends the current room only (no room picker), updates total & folio balance, and appends `kind: "extend"` in `rescheduleHistory[]` |
| **PW-OPS-03** | P0 | Gap | Guest self-service Extend Stay unavailable-room handoff (`EXT-03`) | When current room is booked for the requested extra nights, `/my-booking` displays the Call / Chat / Email staff handoff bundle (hiding Chat if `intercomGuestAppId` is empty) instead of a room picker |
| **PW-OPS-04** | P0 | Gap | Calendar bulk **Block Dates** (`CAL-01` `roomBlocks`) & conflict rollback | Selecting contiguous dates across 2+ rooms and blocking creates `roomBlocks` with shared `batchId` and hides rooms from public `/book`; if any room conflicts with an existing booking or staff hold, the entire batch aborts atomically; unblocking restores availability |
| **PW-OPS-05** | P1 | Gap | Room housekeeping & status transitions (`available` / `dirty` / `maintenance`) | Toggling room housekeeping/maintenance status reflects immediately in Dashboard room grid and walk-in/public room availability |
| **PW-OPS-06** | P0 | Gap | Settings live propagation (Payment Methods & Store toggle) | Disabling a payment method or flipping `showInStore: false` in Settings → Payment Methods immediately removes it from `/book` Step 3 or `/intercom/{roomId}` checkout; flipping `storeConfig.isEnabled: false` hides Shop tab and redirects `?tab=shop` to Chat |
| **PW-OPS-07** | P1 | Gap | Rate Calendar & Seasonal Overrides live propagation | Creating/editing a seasonal override in Rate Calendar updates `/book` Step 1 nightly rates immediately; Rate Calendar renders active promo-affected cells distinctly from seasonal override cells |

---

## 10. Domain H — Intercom, Early Check-In, Notifications & Pipelines (`PW-COM`)

Spec references: `plan/features/INTERCOM-GUEST.md`, `plan/features/INTERCOM-INBOX.md`, `plan/features/QR-MANAGEMENT.md`, `plan/features/NOTIFICATION-CENTER.md`, `plan/features/ADDON-PREP.md`, `plan/features/CORPORATE-INQUIRIES.md`, `plan/features/SPECIAL-REQUESTS.md`, `plan/features/SPARK-REWARDS.md`

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-COM-01** | P1 | Gap | Guest Intercom chat & Quick Requests real-time round-trip | Guest sends message + Quick Request from `/intercom/{roomId}` → appears in Admin Intercom Inbox in real time with badge; staff reply appears in guest thread without page reload |
| **PW-COM-02** | P2 | Gap | Room QR regeneration (`QR-MANAGEMENT`) | Regenerating a room's QR in Admin updates the active QR link/token cleanly without breaking valid room access |
| **PW-COM-03** | P1 | Gap | Early Check-In — Spark Rewards member request (approve / override time / decline) | Approved request shows emerald `CalendarClock` icon **only** on arrival-day cell in Calendar + drawer header badge (preferring staff override time over requested time); pending and declined requests never render the green icon |
| **PW-COM-04** | P1 | Gap | Admin-granted Early Check-In (`source: staff-granted`) & RBAC | Admin grants early check-in on `payment-confirmed`/`confirmed` booking; exact retry is idempotent (no duplicate email); Front Desk can view details but only Admin can edit time or remove grant |
| **PW-COM-05** | P1 | Gap | Notification Center bell, unread count & deep-link navigation | Key triggers (new booking, payment proof uploaded, store order placed, paid GCash store order cancelled, early check-in request) increment unread badge, support mark-read, and deep-link directly to the target booking or order drawer |
| **PW-COM-06** | P1 | Gap | Add-On Advance Prep (`AOP`) homepage widget & 3-state workflow | Upcoming booking with Other Add-Ons surfaces in Dashboard Add-On Prep widget; staff advances through `pending → prepped → served` and saves logistics notes with real-time persistence |
| **PW-COM-07** | P1 | Gap | Corporate Inquiry → Access Code → Corporate Booking closed loop | Guest submits inquiry → Admin logs note & generates corporate access code in `/corporate-inquiries` → guest completes `/corporate/book` using that generated code |
| **PW-COM-08** | P1 | Gap | Special Requests & Bed Setup closed loop (`SPECIAL-REQUESTS`) | Guest selects preference chips/bed setup at booking; staff adds/edits Special Request in Drawer Overview (≤1000 chars) → amber `calendar-special-request-icon` appears on Calendar cell + amber banner appears in Intercom Inbox + staff attribution logged in History |

---

## 11. Domain I — Holds, Self-Service Add-Ons, Members, Kitchen & Resilience (`PW-RES`)

Spec references: `plan/features/AVAILABILITY-LOCKING.md`, `plan/features/OTHER-ADD-ONS.md`, `plan/features/SPARK-REWARDS.md`, `plan/features/BREAKFAST.md`, `plan/features/INTERCOM-AUDIO-ROUTING.md`, `plan/features/EMAIL-PDF-STORAGE.md`, `plan/features/ENVIRONMENT-TEST-RESET.md`

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-RES-01** | P0 | Gap | In-flow booking hold (`in-flow-hold`) & pending hold expiry (`hold-expiry`) | Entering Steps 2–3 reserves room(s) via in-flow hold; abandoning or letting a `pending` booking's `holdExpiresAt` expire releases room availability and decrements `vouchers.usageCount`, `promotions.usageCount`, and `corporateCodes.usageCount` symmetrically |
| **PW-RES-02** | P0 | Gap | Guest self-service Other Add-Ons (`/my-booking/addons`) + paid refund & served flow | Guest adds/removes Other Add-Ons post-booking on `/my-booking/addons`; removing an already-paid add-on creates refund liability (`addons-refund-paid`); staff marks add-on served (`addons-mark-served`) and drawer reflects served stamp |
| **PW-RES-03** | P1 | Partial | Spark Rewards member auth lifecycle & Admin `/members` management | Full auth flow (`SignUp → VerifyEmail → SignIn` + wrong-password error → `Profile` edit → `My Stays`); Admin `/members` search, points balance display, and manual points adjustment persist accurately |
| **PW-RES-04** | P1 | Partial | Kitchen List (`/kitchen`) aggregation, promo breakfast parity & served toggle | `/kitchen` aggregates both paid and complimentary promo breakfasts per date accurately; marking a meal served (`breakfast-mark-served`) syncs immediately to the booking drawer's Breakfast tab; print layout renders cleanly |
| **PW-RES-05** | P2 | Gap | Admin Audio Routing (`/audio`) & Test-Run Data Hygiene (`test-runs`) | `/audio` persists call/ringtone output device preference on `guests/{uid}.audioRouting` and degrades gracefully when headless browsers expose no audio devices; `TEST DATA` tagged runs remain isolated and cleanly removable without polluting `/reports` |
| **PW-RES-06** | P1 | Partial | Transactional email resend, legal consent links & API failure recovery | Staff **Resend Email** in `Actions & Emails` logs to email history and enforces rate limits; Step 2 `/privacy` and `/terms` links open cleanly without losing form state; simulated API/catalog read failures render plain-language retry banners (never blank screens or stuck spinners) |

---

## 12. Cross-Cutting Security, RBAC & Operational Checks (`PW-SEC`)

| ID | Priority | Status | Scenario | Key Assertions |
|---|---|---|---|---|
| **PW-SEC-01** | P0 | Partial | Role-based access (`Front Desk` vs. `Admin`) | Front Desk can manage bookings, check-in, `allowWalkIn` promos, `/store` Orders & Inventory; Front Desk is blocked (UI + API) from Settings, Vouchers CRUD, Promotions CRUD, `/audit`, admin-granted early check-in edits, and unpaid checkouts `> ₱5,000` |
| **PW-SEC-02** | P0 | Covered | Bot gate & Turnstile posture + CSP headers | Anonymous public writes without Turnstile token refused; authenticated staff writes succeed without Turnstile; CSP permits Google Auth |
| **PW-SEC-03** | P0 | Covered | Guest lookup & PII isolation | Wrong email on `/my-booking` returns 404 without revealing booking existence; zero PII logged in console; payment proof URLs never rendered in `guest-app` |
| **PW-SEC-04** | P1 | Gap | Audit trail & staff display names (`ATR`) | Booking History tab and drawer provenance resolve all staff UIDs to display names (never raw UIDs) and show `"Guest"` for guest-initiated changes |

---

## 13. Consolidated Execution Blueprint (87 Scenarios → ~26 Executable Tests)

Because `e2e/playwright.config.ts` enforces `workers: 1`, `retries: 0`, and a `5 req/min/IP` public booking rate limit, running 87 isolated browser tests would be slow and trigger rate limits. Instead, implement all 87 `PW-*` IDs as named `test.step()` blocks inside **6 browser journeys**, **2 fast API matrices**, and **~12–14 isolated guardrail tests**.

### Fusion Rules
- **Fuse (`test.step()` journeys):** Sequential lifecycle stages on the same booking/order, read-only assertions on the same screen, and combinatorial pricing math (via fast API `request` fixtures).
- **Never fuse (keep isolated):** Security/RBAC/tamper checks, global `settings/*` or room-block mutations (each needs its own `try/finally` restore), concurrency/race conditions, and foreign-timezone contexts.
- **Mobile (`Pixel 5`) scope:** Run only the touch-critical UI flows (Guest Booking, Store/Intercom, MRB Drawer, Check-Out Modal) on `mobile`; keep API matrices and heavy admin CRUD desktop-only.

### Target Test Groups

| Group | Type | Fused Scenario IDs | Purpose |
|---|---|---|---|
| **J1 — Single-Room Guest Lifecycle** | Browser Journey | `PW-BK-01/03/04/05/11`, `PW-RES-02/04/06`, `PW-COM-06/08`, `PW-CHK-01/04` | Book + breakfast + add-on → `/my-booking` self-service edits → Kitchen List & Add-On Prep → Special Request → zero-balance check-out → Receipt & History |
| **J2 — Promotions Lifecycle** | Browser Journey | `PW-PRM-01/03/04/06/08/10/12` | Admin creates promo → storefront/mixed-window booking (4 guests: 2 free + 2 paid meals) → free-meal removal (₱0 liability) → reschedule in/out of window → snapshot & counter symmetry |
| **J3 — MRB Full Lifecycle** | Browser Journey | `PW-MRB-01..05`, `07..11`, `PW-CHK-04/05` | 2-room mixed MRB → `MRB-12` list/filter/pagination → `MRB-16` stacked drawer → `MRB-14` add room → `EXT-01` extend Room 1 (`varies by room`) → cancel Room 3 → partial & final check-out → Receipt & Reports |
| **J4 — Overridden Pricing Lifecycle** | Browser Journey | `PW-OVR-01/03/07/09/10` | Walk-in with `totalPriceOverride` + breakfast/extra bed → `EXT-01` extend (`getLockedManualNightlyRate` lock) → post-create charges → check-out & `/reports` reconciliation |
| **J5 — Spark Essentials + Intercom** | Browser Journey | `PW-STR-01..05/07/08/09`, `PW-COM-01/05` | QR `?tab=shop` → `GSD-01` discovery/lightbox → chat + Quick Request → `add-to-bill` & GCash orders → Notification Center → confirm (stock decrement) → deliver & bill → paid GCash cancel refund alert → `WALK-IN` order → Store Reports |
| **J6 — Corporate, Rewards & Early Check-In** | Browser Journey | `PW-COM-03/04/07`, `PW-BK-08/09`, `PW-RES-03`, `PW-CHK-07` | Corporate inquiry → generated code → `/corporate/book`; Member auth → booking → early check-in approval (Calendar emerald icon) → check-out points award |
| **A1 — Promo Pricing API Matrix** | API (`request`) | `PW-PRM-02/05/07/09/11` | `link_only`, `beatsSeasonalOverride`, Senior/PWD best-of-two (both directions), `allowWalkIn: false`, Phase 2 caps & blackouts |
| **A2 — Override Pricing & Security API Matrix** | API (`request`) | `PW-OVR-02/04/05/06/08`, `PW-OVR-10` (tamper) | `₱0` comp, override + Senior/PWD + voucher chain, override + promo, MRB override allocation, `MRB-14` add-room manual lock, public `totalPriceOverride` rejection |
| **G1..G12 — Isolated Guardrails** | Isolated Tests | `PW-CHK-02/03`, `PW-SEC-01..04`, `PW-BK-07/10`, `PW-MRB-04/06`, `PW-STR-06`, `PW-OPS-01..07`, `PW-RES-01/05` | `UCO` unpaid checkout RBAC, 2-browser last-room race, stock-zero race, hold expiry, guest extend free vs. unavailable (`EXT-02`/`03`), bulk room block rollback, Settings/Rate Calendar propagation, foreign TZ (`America/New_York`), IDG jump link, `N=1` drawer non-regression, `/audio` fallback |

---

## 14. Recommended Implementation Sequence

1. **Wave 1 (Highest Revenue & Pricing Risk):** `promotions.spec.ts` (`PW-PRM-01..10`) + `price-override.spec.ts` (`PW-OVR-01..10`)
2. **Wave 2 (Multi-Room & Settlement Integrity):** `mrb-lifecycle.spec.ts` (`PW-MRB-01..11`) + `checkout-folio.spec.ts` (`PW-CHK-01..07`)
3. **Wave 3 (In-Room Commerce & Concurrency):** `store-orders.spec.ts` (`PW-STR-01..09`) + concurrency/corporate/Senior-PWD/hold-expiry additions (`PW-BK-07`, `PW-BK-08`, `PW-BK-10`, `PW-RES-01`)
4. **Wave 4 (Ops, Timezone, Intercom & Self-Service):** `ops-calendar-settings.spec.ts` (`PW-OPS-01..07`) + `intercom-pipelines.spec.ts` (`PW-COM-01..08`) + `holds-members-resilience.spec.ts` (`PW-RES-02..06`)
5. **Wave 5 (Mobile & Polish):** Run all new P0/P1 specs against the `mobile` (`Pixel 5`) project and verify zero horizontal overflow, 44px targets, and drawer scroll lock.
