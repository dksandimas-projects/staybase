# Spark Essentials — Guest Store
> App: guest-app
> Phase: Phase 8 — Intercom (Spark Essentials)
> Requires: CLAUDE.md, docs/FRONTEND.md, docs/BACKEND.md, docs/API-ROUTES.md, features/INTERCOM-GUEST.md
> Design ref: spark-inn-design-spec.md §Spark Essentials

## Overview

"Spark Essentials" is the Spark Inn deployment name for the in-room shop feature. The display name shown to guests in the UI is always `config.storeName` — never hardcoded. For Spark Inn: "Spark Essentials". For other hotel deployments: whatever is set in their `hotel.config.ts`.

The store is accessible from the guest intercom page via QR scan. Guests browse available items and place orders for delivery to their room. Only accessible via QR — not from the public website directly. Orders are linked to the guest's room and active booking.

---

## UX Checklist
> Apply `plan/docs/FRONTEND.md §UX Philosophy` to every screen in this feature.

- [x] Single primary action is obvious — user knows what to do next without reading
- [x] Loading state uses skeleton, not spinner
- [x] Validation is inline (on blur), not on submit
- [x] Every error state has a plain-language message and a next step — no dead ends
- [x] Back navigation never loses user input
- [x] Confirmation/success state feels celebratory, not just "OK"

---

## UI Checklist

- [x] "Shop" tab or panel within the intercom page — alongside the chat interface
- [x] The panel LANDS on the Shop tab when the hotel switched the in-room chat off but left the store on (decision #336) — the chat QR must not open on the "chat is unavailable" card. The landing is one-shot and never overrides a tab the guest tapped by hand. See `plan/features/INTERCOM-GUEST.md §Where the panel lands`.
- [x] The shop tab carries **NO phone link** (decision #337) — the front-desk phone lives in ONE place, the chat card. A phone number in the middle of a catalogue is noise, not a next step, and the Chat tab is one tap away.
- [x] Item grid — name, photo (optional), short description, price, stock badge (Available / Out of Stock)
- [x] **The item photo opens FULL SIZE on tap** (decision #342, 2026-11-23) — the grid crop is the *thumbnail* only; tapping the photo opens the full-resolution image in the guest app's `Modal`. The guest keeps their place: the basket, the filters and the tab are untouched behind the lightbox, so looking closer never costs them their order. The photo is a real `<button>` with an accessible name, the expand chip is **always visible** (the in-room panel is a phone — a hover-only affordance is invisible on touch), and the stock badge floats OVER the photo without swallowing the tap
- [x] Items with `stock: null` (unlimited) show no stock count — just "Available"
- [x] Items with `stock: 0` show "Out of Stock" and are not orderable
- [x] Cart — add/remove items, quantity selector per item, running total
- [x] Checkout panel:
  - [x] Order summary (items, quantities, total)
  - [x] Payment method selector — options sourced from `getEffectiveStorePaymentMethods(hotelConfig.paymentMethods)` in `shared/utils/storePaymentMethods.ts`. Settings → Payment Methods is the single edit surface; methods appear in the in-room store when `showInStore !== false`, except `pay-at-hotel` which is always excluded because `add-to-bill` is the store folio option.
  - [x] CoD: no extra input needed
  - [x] Add to Bill: note "This will be added to your room bill — payment collected at checkout"
  - [x] Any non-`cod`/non-`add-to-bill` method: show the configured QR + account name + account number + screenshot upload field. The same generic UI renders for every "online" method.
- [x] Place Order button (primary color)
- [x] Order confirmation — order reference number, estimated delivery note, "Track your order" link
- [x] Order status tracker — shows current status of most recent order (Placed → Confirmed → Out for Delivery → Delivered)
- [x] Cancel order button — shown only when status is `"placed"`
- [x] Order sends a styled badge message in the intercom chat thread (visually distinct — like quick requests)

### Catalog Discovery *(GSD-01 — shipped 2026-07-25, decision #138)*

- [x] Search field below the store introduction filters active items by name and description; matching is trimmed and case-insensitive
- [x] Category chips start with **All** and then show represented categories using the existing labels: Drinks, Snacks, Toiletries, Rentals, and Other
- [x] Search and category filters compose with AND semantics; show the filtered result count and a one-action clear/reset control
- [x] Category chips scroll horizontally on narrow screens, retain a minimum 44px touch target, and expose selected state accessibly
- [x] Filtering never changes or clears cart contents; filter state remains stable while the mounted intercom page switches between Shop, Chat, cart, and checkout views
- [x] Available matches sort alphabetically before out-of-stock matches by default (**Featured**), with an optional **In stock only** filter toggle and sort selector (**Featured**, **Price: Low to High**, **Price: High to Low**, **Name A–Z**, **Name Z–A**)
- [x] No-match state says that no items match the current filters and offers **Clear filters**; it is distinct from the unavailable/empty-store state

## Data & Logic Checklist

- [x] Room ID from URL param `:roomId` — same as intercom
- [x] **Tab deep link** — the Spark Essentials QR encodes `/intercom/{roomId}?tab=shop`; the panel opens on the **Store** tab for that scan (the plain chat QR opens on Chat). The tab is read once on load and the URL stays in sync when the guest switches tabs (2026-11-21 — see `plan/features/QR-MANAGEMENT.md §QR tab deep link`)
- [x] Active booking lookup: query `bookings` where `roomNumber` matches room and `status` is in `["confirmed", "checked-in"]` — link order to this booking if found
- [x] Fetch `storeItems` where `isActive: true` — real-time via `onSnapshot`
- [x] Cart state managed in React state (not persisted — clears on page refresh)
- [x] Order creation: API route writes to `storeOrders` — includes `roomId`, `roomNumber`, `bookingId` (if found), `items[]`, `totalAmount`, `paymentMethod`, `status: "placed"`
- [x] **Payment proof screenshot** (required for any non-`cod`/non-`add-to-bill` method, not just GCash — see §Store Payment Methods): upload to Firebase Storage under `store-orders/{roomId}/payment-proof/`, store URL in order document
- [x] Order confirmation message: `addDoc` to `intercoms/{roomId}/messages` with `isStoreOrder: true`, styled summary of items ordered
- [x] Cancel order: API route sets status to `"cancelled"` — only allowed when `status === "placed"` and room/order ref match
- [x] Order status refresh: API route returns guest-safe `status` only when room/order ref match; intercom tracker polls while order is active
- [x] Payment methods for store fetched from `getEffectiveStorePaymentMethods(hotelConfig.paymentMethods)` — see `shared/utils/storePaymentMethods.ts` and `plan/features/SETTINGS.md §11 Store → §Store Payment Methods`. The helper filters by the per-method `showInStore` flag (per #111) — methods where the admin has explicitly set `showInStore: false` are excluded from the store checkout. Pre-#111 methods are treated as `showInStore: true` (permissive read), and `pay-at-hotel` is excluded.
- [x] GSD-01 guest item mapping retains `category`; legacy/missing values fall back to `other`
- [x] GSD-01 filtering is client-side and memoized over the existing real-time item snapshot; typing and category changes issue no additional Firestore reads
- [x] GSD-01 focused tests cover name/description search, case and whitespace normalization, category selection, combined filters, sorting, reset, no-match state, cart preservation, and mobile overflow

## Edge Cases & States

- [x] No active booking found for room — allow order but `bookingId` is null; front desk handles manually
- [x] Item goes out of stock between page load and order submission — server-side stock check at order creation; return stock error
- [x] All store items inactive/out of stock — show "The shop is currently unavailable" empty state
- [x] Store disabled entirely (`settings/storeConfig.isEnabled: false`) — hide Shop tab, show "Coming soon" or nothing
- [x] `?tab=shop` scan at a hotel with the store switched OFF — the panel falls back to Chat and drops the param from the URL, so the guest is never left on an empty store panel (2026-11-21)
- [x] GCash screenshot upload fails — show error, do not submit order without it if GCash selected
- [x] Item has **no** photo — the placeholder tile is NOT a button; there is no dead affordance on a photo-less item (decision #342)
- [x] The guest opens the full photo and then closes it — the basket, the search text, the category chip and the active tab are all exactly as they were
- [x] Cart empty on checkout attempt — disable Place Order button
- [x] Order already cancelled — hide cancel button, show cancelled badge

## Manual QA

- [x] Shop tab visible on intercom page after QR scan
- [x] Items load correctly with prices and stock status
- [x] Out of stock items cannot be added to cart
- [x] Full checkout flow: add items → select payment → place order
- [x] Order appears in admin Store Management immediately
- [x] Order confirmation badge appears in intercom chat thread
- [x] GCash flow: screenshot upload required, viewable in admin
- [x] Add to Bill flow: order linked to correct booking in admin
- [x] Cancel order works when status is "placed"
- [x] Cancel button hidden after order is confirmed
- [x] Tapping an item photo opens the full photo; Escape or a backdrop tap closes it and the basket survives (decision #342)

## References

- Admin order management: `plan/features/STORE-MANAGEMENT.md`
- Intercom chat integration: `plan/features/INTERCOM-GUEST.md`
- Store schema: `plan/docs/BACKEND.md §storeItems`, `plan/docs/BACKEND.md §storeOrders`
- Store settings: `plan/features/SETTINGS.md §Store`
- Storage upload: `plan/features/EMAIL-PDF-STORAGE.md`
