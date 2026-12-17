# Promotional Campaigns (Promotions)
> App: admin-app (management + walk-in) + guest-app (storefront + booking flow)
> Phase: Phase 12 — Post-Launch (Block `PRM`, proposed 2026-12-09)
> Status: ✅ Phase 1 MVP (`PRM-01`..`PRM-08`) + Phase 2 (`PRM-09`..`PRM-12`) implemented & merged to `dev` (2026-12-16)
> Decision reserved: `#347` (to be written in `plan/docs/DECISIONS-FEATURES.md` on implementation)
> Requires: `CLAUDE.md`, `plan/docs/BACKEND.md`, `plan/docs/TYPES.md`, `plan/docs/API-ROUTES.md`, `plan/docs/FRONTEND.md`, `plan/features/RATE-MANAGEMENT.md`, `plan/features/RATE-CALENDAR.md`, `plan/features/BOOKING-FLOW.md`, `plan/features/BREAKFAST.md`, `plan/features/VOUCHERS.md`, `plan/features/HOMEPAGE.md`

---

## Overview

Promotional Campaigns let admins run time-bound hotel promotions with separate **booking windows** and **stay windows**, per-room-type promotional rates (fixed, percentage off, or amount off), complimentary breakfast quotas, and storefront banners — without manually editing base rates, duplicating seasonal overrides, or forcing guests to enter voucher codes.

**Reference campaign (launch driver):** *"Book Now, Stay Until March 2027"*
- Booking window: launch date through **2026-12-31**
- Stay window: launch date through **2027-03-31**
- Per-room-type fixed rates: Standard Twin/Double **₱1,790/night**, Superior Room with Balcony **₱2,290/night**, Deluxe Room with Balcony **₱2,490/night**
- Extra guest fee: **₱600/person/night** (reuses existing room-type `extraBedRate`)
- Complimentary perk: **Breakfast included for 2 persons per room per night** (guests 3–5 pay catalog meal prices)

The feature is designed as a general-purpose promotion engine so future campaigns (flash sales, payday sales, weekday escapes, long-stay deals, Facebook/IG ad-link promos) work through configuration rather than custom code.

---

## Locked Business Rules (Owner Decisions, 2026-12-09)

1. **Discount stacking is blocked by default.** Active promotions set `allowVoucherStacking: false` and `allowMemberDiscountStacking: false` by default (both remain per-promo toggles for future campaigns). When blocked, the guest Step 3 review step disables voucher entry and Spark Rewards member discount with plain-language copy explaining that the promotional rate cannot be combined with other discounts.
2. **Senior Citizen / PWD (20%, RA 9994 / RA 10754) uses "best-of-two".** Philippine law grants eligible guests whichever produces the **lower final price**: the promotional room rate OR the 20% statutory discount applied to the regular/weekend room rate. The two discounts are never double-stacked. The server computes both paths and applies the more favorable one, displaying the comparison transparently in the breakdown.
3. **Promo overrides seasonal overrides by default.** Each promotion carries `beatsSeasonalOverride: boolean` (default `true`). When `true`, an active promotion takes priority over `SeasonalRateOverride` entries on overlapping stay dates. Admins can flip it to `false` on future promos if peak holidays (e.g., Christmas, Holy Week, Sinulog) should remain protected.
4. **Reschedule repricing is a per-promo toggle.** Each promotion carries `repriceOnRescheduleOutsideWindow: boolean` (default `true`).
   - Rescheduling *within* the snapshotted `stayStartDate`–`stayEndDate` window always preserves the locked promo rate, even if the reschedule occurs after `bookingEndDate`.
   - Rescheduling *outside* the stay window reprices out-of-window nights to published standard/weekend/seasonal rates when the toggle is `true`, or preserves the locked promo rate when `false`.
5. **Walk-in & Front Desk eligibility is a per-promo toggle.** Each promotion carries `allowWalkIn: boolean` (default `true`). When `true`, Front Desk and Admin staff can select and apply the active promotion when creating walk-in, phone, or Facebook bookings (`handleCreateWalkin`), using the exact same pricing engine, stacking rules, and complimentary breakfast quota as the public `/book` flow. When `false`, the promotion is **online-only** — hidden from the walk-in selector and rejected server-side by `handleCreateWalkin`.

---

## Pricing Hierarchy

Effective public nightly room rate for a given room type and stay night is resolved in this order by the shared calculator (`shared/utils/seasonalRates.ts` + `shared/utils/pricing.ts`):

1. **Negotiated / Flat Corporate Rate** — `/corporate/book` path only (promotions do not apply to corporate bookings).
2. **Active Promotion** *(when `beatsSeasonalOverride === true`)* — if server "today" in `config.timezone` is within `[bookingStartDate, bookingEndDate]`, the stay night is within `[stayStartDate, stayEndDate]`, the room type is covered, and Phase 2 constraints (`minNights`, `applicableDaysOfWeek`, `blackoutDates`, `usageCap`) pass.
3. **Seasonal / Holiday Override** — active `SeasonalRateOverride` for that date and room type.
4. **Active Promotion** *(when `beatsSeasonalOverride === false`)* — applies on non-seasonal nights only.
5. **Weekend Rate** — Saturday/Sunday nights when configured.
6. **Regular Base Rate** — fallback for normal weekdays.

**Multi-promo tie-breaker:** If two active promotions qualify for the same room type and night, the calculator selects the **lowest effective nightly rate** (tie-broken by `priority` descending, then most recent `updatedAt`).

**Mixed-window stays:** If a guest's stay crosses `stayEndDate` (e.g., March 30 – April 2, 2027), promo-eligible nights use the promo rate (`source: "promo"`) and post-window nights use the regular/weekend/seasonal rate. The Step 1 rate panel and Step 3 breakdown split the lines clearly so the total is always self-explanatory.

---

## Data Model

### Collection: `promotions/{promotionId}`

| Field | Type | Purpose |
|---|---|---|
| `id` | string | Document ID |
| `name` | string | Campaign title (e.g., `"Book Now, Stay Until March 2027"`) |
| `slug` | string | Unique URL-safe slug (e.g., `"stay-until-mar-2027"`) for `?promo=` deep links |
| `tagline` | string | Short subtitle shown on banner/cards |
| `badgeLabel` | string | Compact pill label on room cards (e.g., `"Promo Rate"`) |
| `termsText` | string | Plain-text inclusions & fine print (e.g., `"Breakfast included for 2 persons only."`) |
| `posterImageUrl` | string (optional) | Uploaded poster/banner image at Storage path `promotions/{id}/{filename}` |
| `status` | `"draft" \| "active" \| "paused"` | Lifecycle state; `"scheduled"` and `"ended"` are derived from booking dates |
| `showOnHomepage` | boolean | Renders the campaign in the homepage promo banner section while active |
| `applicationMode` | `"auto" \| "link_only"` | `"auto"` (MVP) applies to all qualifying bookings; `"link_only"` (Phase 2) requires `?promo=<slug>` |
| `bookingStartDate` | string (`YYYY-MM-DD`) | Inclusive first day bookings qualify (hotel timezone) |
| `bookingEndDate` | string (`YYYY-MM-DD`) | Inclusive last day bookings qualify (hotel timezone) |
| `stayStartDate` | string (`YYYY-MM-DD`) | Inclusive first qualifying stay night |
| `stayEndDate` | string (`YYYY-MM-DD`) | Inclusive last qualifying stay night |
| `pricingType` | `"fixed_rate" \| "percent_off" \| "amount_off"` | How the promo rate is computed |
| `rateByRoomType` | `Record<string, number>` | Used when `pricingType === "fixed_rate"`; maps room type `value` to nightly PHP rate (omitted types are excluded) |
| `discountValue` | number (optional) | Used for `percent_off` (1–99) or `amount_off` (PHP ≥ 0) |
| `applicableRoomTypes` | string[] | Room type `value`s for `percent_off` / `amount_off`; empty array = all active types |
| `extraBedRateOverride` | number (optional) | Optional promo override for per-person extra bed rate; omitted = use room type's normal `extraBedRate` |
| `includedBreakfastGuestsPerRoom` | number | Complimentary breakfast guest slots per room per morning (`0` = none; `2` for launch poster) |
| `allowVoucherStacking` | boolean | Default `false` — per-promo toggle |
| `allowMemberDiscountStacking` | boolean | Default `false` — per-promo toggle |
| `allowWalkIn` | boolean | Default `true` — per-promo toggle (`false` = online-only, hidden from walk-in modal and rejected by `handleCreateWalkin`) |
| `beatsSeasonalOverride` | boolean | Default `true` — per-promo toggle |
| `repriceOnRescheduleOutsideWindow` | boolean | Default `true` — per-promo toggle |
| `priority` | number | Tie-breaker when multiple promos overlap (higher wins, default `0`) |
| `minNights` | number (optional, Phase 2) | Minimum stay length required to unlock the promo |
| `applicableDaysOfWeek` | number[] (optional, Phase 2) | Allowed stay night weekdays (`0`–`6`); empty = all days |
| `blackoutDates` | string[] (optional, Phase 2) | Stay dates excluded from the promo |
| `usageCap` / `usageCount` | number (optional, Phase 2) | Optional campaign booking cap + server-transactional counter |
| `createdAt` / `createdBy` / `updatedAt` / `updatedBy` | Timestamp / string | Staff attribution (matches `ATR` convention) |

### Booking Snapshot (`bookings/{id}.appliedPromotion`)

At booking creation (`/api/bookings/create` and `/api/bookings/walkin`), the server validates the promotion using **server time in `config.timezone`** and writes an immutable snapshot onto the booking document:

- `promotionId`, `name`, `slug`, `pricingType`
- `bookingEndDate`, `stayStartDate`, `stayEndDate`
- `includedBreakfastGuestsPerRoom`
- `allowVoucherStacking`, `allowMemberDiscountStacking`
- `repriceOnRescheduleOutsideWindow`
- `regularRoomSubtotal` (the non-promo room subtotal, preserved so receipts/drawer can show savings and Senior/PWD "best-of-two" math is auditable)

Existing bookings are **never** retroactively repriced when a promotion is edited, paused, or ended.

### Rate Breakdown Extension (`BookingRateLine.source`)

Extend `BookingRateLine.source` with `"promo"` (alongside `"regular"`, `"weekend"`, `"seasonal"`, `"corporate"`, `"manual"`). Promo lines carry `label: promotion.name` and the effective promo `nightlyRate`.

---

## Breakfast Integration (v2.0.0 Meal-Based Model)

Per `plan/features/BREAKFAST.md`, breakfast is a per-guest, per-date meal selection with an 8:00 PM hotel-timezone cut-off and printable kitchen prep list. To support *"Breakfast is included for 2 persons only"* without breaking kitchen prep or refund liability:

1. **Guests still select their meals in Step 2 (and `/my-booking/breakfast`).** Every guest slot still picks a meal from `breakfastConfig.meals` so the kitchen receives exact dish counts per morning.
2. **Complimentary slot allocation.** For each room and each breakfast morning, the first `includedBreakfastGuestsPerRoom` selected guest slots (ordered by guest slot index `guest-1`, `guest-2`, …) are priced at **₱0** and tagged `isComplimentary: true` with `originalPrice: meal.price` (server-authoritative — never trusted from the client).
3. **Additional guests pay catalog prices.** In a Superior (up to 4 guests) or Deluxe (up to 5 guests) room with `includedBreakfastGuestsPerRoom: 2`, guest slots 3–5 are billed at normal catalog prices.
4. **Post-booking edits & refunds.** Removing or swapping a complimentary meal before the cut-off keeps its price at ₱0 and creates **no refund liability** (since ₱0 was paid). Removing a paid meal (guest 3+) follows the existing BR-05 refund-liability flow.
5. **Walk-in parity.** The walk-in breakfast grid applies the same complimentary slot allocation when an active promotion is selected.

---

## Security, Public Projection & API Surface

- **Zero new Vercel functions.** Active public promotions are projected inside the existing `GET /api/public/hotel-config` response (`PublicHotelConfig.activePromotions: PublicPromotion[]`) via `guest-app/server/lib/publicHotelConfig.ts`.
- **Public projection allow-list.** Only promotions where `status === "active"` and server today is within `[bookingStartDate, bookingEndDate]` (and `applicationMode === "auto"`, plus an optional `?promo=<slug>` lookup in Phase 2) are projected. Draft, paused, expired, and internal metadata (`createdBy`, `usageCount`) never reach the browser.
- **Firestore rules (`firebase/firestore.rules`).** Add explicit match block for `promotions/{promotionId}`: `allow read: if isStaff(); allow create, update, delete: if isAdmin();`. Anonymous clients never read `promotions` directly.
- **Storage rules.** `promotions/{promoId}/{fileName}`: public read (rendered on homepage/booking), admin-only write, strict raster MIME allowlist (`image/jpeg`, `image/png`, `image/webp` — blocks `image/svg+xml`, hardened in `4cc46e7`) + 5 MB size cap (same upload → repoint → delete order as `breakfast-meals/`).
- **Server-side authority & counter symmetry.** `/api/bookings/create` and `/api/bookings/walkin` independently evaluate active promotions against Firestore `promotions` + server clock in `config.timezone`, ignoring any client-supplied promo rate or complimentary flag. Transactional `usageCount` increments on create/walk-in and decrements on reservation cancel and hold expiry (`readPromotionReleases` / `applyPromotionReleases` in `voucherRelease.ts`, `4cc46e7`).
- **Request fingerprint.** Include `promotionId` and `promoSlug` in `reservationFingerprint` so a retry with a changed promo state conflicts cleanly instead of replaying stale pricing.
- **Audit trail (`ATR`).** Admin CRUD writes `promotions.create` / `promotions.update` / `promotions.delete` entries to `auditLogs` (no PII).

---

## UI Checklists

### Admin App (`/rates?tab=promos` → Promotions & Vouchers Tab)
- [x] Admin-only tab inside `admin-app/src/pages/RatesPage.tsx` (organized under **Promotions & Vouchers**, `db6c8d3`; Front Desk cannot create/edit/delete; Front Desk can view active promos and select them in walk-in creation).
- [x] Promotions list table / mobile cards showing: name, booking window, stay window, pricing summary, perks badge (`Breakfast for 2`), derived status badge (`Draft` / `Scheduled` / `Active` / `Paused` / `Ended`), and quick Pause/Activate toggle.
- [x] Create / Edit drawer with sections:
  - [x] Campaign Details: name, auto-generated editable slug, tagline, badge label, terms text, optional poster image upload (uncropped preview + lightbox, `2c7acd1`), `showOnHomepage` toggle.
  - [x] Date Windows: Booking Start/End dates + Stay Start/End dates (validated with `isValidIsoDate` in `shared/schemas/promotion.ts`, `4cc46e7`).
  - [x] Pricing: mode selector (`Fixed rate per room type` / `Percent off` / `Amount off`); when fixed, dynamically renders one input per active room type from `settings/hotelConfig.roomTypes[]` (never hardcoded); optional extra bed rate override.
  - [x] Perks: `Included breakfast guests per room` stepper (`0`–`10`).
  - [x] Rules & Precedence (all per-promo toggles): `Allow voucher stacking` (default off), `Allow Spark Rewards member discount` (default off), `Available for walk-in / front desk bookings` (default on), `Override seasonal rates` (default on), `Reprice if rescheduled outside stay window` (default on).
- [x] Duplicate action (clones an existing campaign as a new `draft` for fast seasonal reuse).
- [x] Single confirmation step for delete (blocked or soft-archived if referenced by existing bookings; deleting never mutates historical booking snapshots).
- [x] Rate Calendar (`RatesPage.tsx`) indicates active promo-affected cells distinctly from seasonal overrides.
- [x] Walk-in booking modal (`BookingsPage.tsx`) includes an optional "Apply Promotion" selector listing currently active promotions where `allowWalkIn === true`, previewing promo rates + complimentary breakfast slots.
- [x] Booking drawer + receipts/emails display the applied promotion badge and savings summary (`4cc46e7`).

### Guest App (`guest-app/`)
- [x] **Homepage (`HomePage.tsx`):** Promotional banner section (hidden when no active promo has `showOnHomepage: true`) showing uploaded poster image uncropped with full-size lightbox preview (`2c7acd1`), booking deadline pill (*"Book until Dec 31, 2026"*), stay window, room rate highlights, terms note, and single primary CTA (`config.colors.primary`) linking to `/book`.
- [x] **Rooms Page (`RoomsPage.tsx`):** Active auto-applied promos display strikethrough regular rate beside promo rate, promo badge, and *"Breakfast for 2 included"* pill when `includedBreakfastGuestsPerRoom > 0`.
- [x] **Booking Step 1 (`BookingPage.tsx`):** Evaluates guest's selected dates against `activePromotions`; shows strikethrough regular rate + promo rate + promo badge on qualifying room cards; renders mixed-rate breakdown if stay crosses `stayEndDate`.
- [x] **Booking Step 2 (`BookingPage.tsx`):** Marks the first `N` breakfast slots per room per morning as **"Included in Promo (₱0)"** and remaining guest slots at regular meal price.
- [x] **Booking Step 3 (`BookingPage.tsx`):** Shows promo rate lines in breakdown; hides/disables non-stackable voucher input and member discount with plain-language explanation; displays Senior/PWD "best-of-two" comparison when Senior/PWD is selected.
- [x] **Booking Step 4 & `/my-booking`:** Displays applied promotion label from server-persisted breakdown and respects complimentary breakfast slots on `/my-booking/breakfast`.

---

## Rejected Alternatives

- **Reuse `SeasonalRateOverride` only:** Lacks a booking window (admin would have to manually delete rates at midnight on Dec 31), holds only one rate per entry (requiring 3 separate entries for 3 room types), cannot express complimentary breakfast quotas, and has no storefront banner or stacking controls.
- **Reuse `Vouchers` only:** Requires guests to type a promo code at Step 3, cannot show discounted prices on the homepage/rooms/Step 1, cannot set different fixed nightly prices per room type in one campaign, and has no stay-window filter.
- **Add a new Vercel serverless function `/api/promotions`:** Violates the single catch-all pattern (`plan/docs/VERCEL-FUNCTION-LIMIT.md`); projecting active promos in `GET /api/public/hotel-config` keeps function count unchanged and avoids an extra round-trip on page load.

---

## Phased Rollout

- **Phase 1 (MVP — `PRM-01`..`PRM-08`):** Launches the *"Book Now, Stay Until March 2027"* poster end-to-end — schema, rules, shared pricing engine, breakfast complimentary quota, server booking/walk-in/reschedule enforcement, admin `/rates` Promotions tab, and guest homepage/rooms/booking UI.
- **Phase 2 (Future Flexibility — `PRM-09`..`PRM-12`):** `minNights` (Stay 3 Pay 2), `applicableDaysOfWeek` (weekday escapes), `blackoutDates`, `link_only` `?promo=<slug>` campaigns for social ads, `usageCap` transactional counters, and promo revenue attribution in `/reports`.

---

## References

- Rate management & room-type matrix: `plan/features/RATE-MANAGEMENT.md`
- Rate calendar hierarchy: `plan/features/RATE-CALENDAR.md`
- Breakfast meal model & cut-off: `plan/features/BREAKFAST.md`
- Discount chain & scope: `shared/utils/bookingDiscounts.ts`
- Public hotel config allow-list: `shared/types/publicHotelConfig.ts`
- Roadmap tickets: `plan/project/ROADMAP.md §PRM`
