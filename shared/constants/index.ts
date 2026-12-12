export const BOOKING_STATUSES = [
  "pending",
  "payment-uploaded",
  "payment-confirmed",
  "confirmed",
  "checked-in",
  "checked-out",
  "cancelled"
] as const;

// Per NBS (2026-07-31): the booking source list is admin-editable in
// Settings. `BOOKING_SOURCES` is the historical union used as a Zod
// `z.enum(...)` source — kept for the type alias `BookingSource`
// (which is now widened to `string` per NBS-03) and for the seed
// defaults in `DEFAULT_BOOKING_SOURCES`. New code that needs a
// configured list should read `settings/hotelConfig.bookingSources[]`
// via the `bookingSources` slice of `AdminContext`.
// `selectableAtFrontDesk: false` on a source means the system assigns
// it (server-derived from the booking path) and the New Booking modal
// must never offer it — choosing "Online" for a walk-in would corrupt
// acquisition reporting (per NBS-06).
export const BOOKING_SOURCES = ["online", "walk-in", "phone", "facebook", "corporate"] as const;

// Per CVQ-08 (2026-07-31): the hotel is planning for Agoda. The seed
// list adds Agoda as the OTA entry alongside the existing five.
// `online` / `walk-in` / `corporate` are system-assigned and must
// never appear in the New Booking modal's source selector.
export type BookingSourceConfig = {
  source: string;
  label: string;
  isEnabled: boolean;
  selectableAtFrontDesk: boolean;
};

export const DEFAULT_BOOKING_SOURCES: BookingSourceConfig[] = [
  { source: "online", label: "Online Booking", isEnabled: true, selectableAtFrontDesk: false },
  { source: "walk-in", label: "Walk-in Desk", isEnabled: true, selectableAtFrontDesk: false },
  { source: "corporate", label: "Corporate Codes", isEnabled: true, selectableAtFrontDesk: false },
  { source: "phone", label: "Phone Call", isEnabled: true, selectableAtFrontDesk: true },
  { source: "facebook", label: "Facebook / Messenger", isEnabled: true, selectableAtFrontDesk: true },
  { source: "agoda", label: "Agoda (OTA)", isEnabled: true, selectableAtFrontDesk: true }
];

// Per NBS-05 (2026-07-31): bookings store the source *key*, so deleting
// a source orphans every historical booking that used it. Worse,
// `online` / `walk-in` / `corporate` are written by server code paths
// (public booking create, corporate conversion, walk-in create) —
// deleting any of them breaks booking creation outright. Mirror
// `PROTECTED_PAYMENT_METHODS`: no delete button, a "Required" pill,
// and a second-line-of-defense block in the context's delete function.
export const PROTECTED_BOOKING_SOURCES = ["online", "walk-in", "corporate"] as const;
export type ProtectedBookingSource = (typeof PROTECTED_BOOKING_SOURCES)[number];

export const ROOM_STATUSES = ["available", "occupied", "blocked"] as const;

export const HOUSEKEEPING_STATUSES = ["clean", "dirty", "in-progress"] as const;

export const DEFAULT_ROOM_TYPES: readonly RoomTypeEntry[] = [
  // Per F09 / SEC-5 / SEC-6 (2026-10-22, P2 revenue leak): the seed
  // `corporateRate` is 0 for every type and MUST stay 0. This module
  // is imported by the guest app (through the `@spark-inn/shared`
  // barrel), so a non-zero literal here is compiled into the
  // JavaScript every guest downloads — the hotel's NEGOTIATED
  // corporate ladder must never ship in a browser bundle.
  //
  // The corporate rate ladder now lives in the server-only module
  // `guest-app/server/lib/corporateRates.ts` (staff + server). The
  // staff admin app does not need it: the corporate rate calendar
  // reads the LIVE `settings/hotelConfig.roomTypes[]` through the
  // staff-only Firestore rules, which is the authoritative source.
  // A `corporateRate` of 0 means "no corporate rate configured" and
  // the booking server falls back to the standard rate (never ₱0).
  //
  // Per SR-01..05 (2026-10-12): `bedSetupValues` is the per-type
  // subset of `HotelConfig.bedSetups[].value` offered to the guest on
  // the booking Step 2. The seed below mirrors the original
  // booking-flow design ("T1 for Twin types, both set-ups for the
  // Double", and "no set-up selection" for types where it doesn't
  // apply — Single is a solo product, Family has fixed
  // 2-double configuration). Admins edit the subset via the Room
  // Types editor → Bed Set-ups picker.
  { value: "single",          label: "Single",          shortLabel: "Single",      imageUrls: [], bedDefinition: "1 single bed",         description: "A compact private room for solo guests, short work stays, and travelers who value quiet consistency.", amenities: ["WiFi", "AC", "Work Desk", "Private Bath"], maxCapacity: 1, maxChildren: 0, pricePerNight: 1800, weekendRate: 2100, corporateRate: 0, bedSetupValues: [] },
  { value: "standard-double", label: "Standard Double", shortLabel: "Std Double",  imageUrls: [], bedDefinition: "1 double bed",          description: "Simple comfort for couples or business travelers who want an easy, consistent stay near the city center.", amenities: ["WiFi", "AC", "Work Desk", "Private Bath"], maxCapacity: 2, maxChildren: 1, pricePerNight: 2400, weekendRate: 2700, corporateRate: 0, bedSetupValues: ["large-bed", "twin-beds"] },
  { value: "standard-twin",   label: "Standard Twin",   shortLabel: "Std Twin",    imageUrls: [], bedDefinition: "2 single beds",         description: "Twin-bed comfort for colleagues or friends who want a simple, tidy stay with all essentials close by.",     amenities: ["WiFi", "AC", "Hot Shower", "Cable TV"], maxCapacity: 2, maxChildren: 1, pricePerNight: 2600, weekendRate: 2900, corporateRate: 0, bedSetupValues: ["twin-beds", "large-bed"] },
  { value: "executive",       label: "Executive",       shortLabel: "Executive",   imageUrls: [], bedDefinition: "1 queen size bed",      description: "A warm, spacious retreat with premium bedding, soft lighting, and room to settle in after a day in Bohol.",     amenities: ["WiFi", "AC", "Hot Shower", "Cable TV"], maxCapacity: 2, maxChildren: 1, pricePerNight: 3200, weekendRate: 3600, corporateRate: 0, bedSetupValues: ["large-bed", "twin-beds"] },
  { value: "family",          label: "Family",          shortLabel: "Family",      imageUrls: [], bedDefinition: "2 double beds",         description: "Extra space for small families, with thoughtful essentials and a calm base for Bohol plans.",                   amenities: ["WiFi", "AC", "Mini Fridge", "Cable TV"], maxCapacity: 4, maxChildren: 2, pricePerNight: 4200, weekendRate: 4600, corporateRate: 0, bedSetupValues: [] }
];

export type RoomTypeEntry = {
  value: string;
  label: string;
  shortLabel: string;
  imageUrls: string[];
  // Per W3.6 + W3.7 — the room type owns the full room-level model
  // except for identity / operational fields. All rooms of a type
  // share the same:
  //   - bedDefinition: "1 queen + 1 single", "2 single beds", etc.
  //   - description: short marketing copy shown on the public rooms page
  //   - amenities: array of amenity labels
  //   - maxCapacity: max occupancy (canonical, used for guest filter)
  //   - pricePerNight / weekendRate / corporateRate: rate matrix
  //     edited in the Rates tab.
  // See `plan/features/SETTINGS.md §Room Types` for the full list of
  // editable fields and `plan/features/ROOM-MANAGEMENT.md` for the
  // per-room fields that remain.
  bedDefinition: string;
  description: string;
  amenities: string[];
  // Per CHD-02 (2026-08-01, per decision #144 + owner
  // decision 2026-07-31 #2): `maxCapacity` is now the
  // **ADULT** cap. The semantic shift is safe precisely
  // because every existing booking has `numChildren = 0`
  // (CHD-10 is the only place children exist in the
  // system, and it's the breakfast toggle, not the
  // occupancy split — that lands with CHD-01). A Single
  // realistically allows 0 children (a "Single" is a
  // solo-stay product), while a Family allows more. The
  // default seeds below already encode the per-type
  // reality; admins can tune via the Room Types editor
  // (CHD-03). Absent `maxChildren` on a legacy settings
  // doc reads as the seed value via the normalize-on-read
  // helper in `shared/utils/roomTypes.ts` — same
  // permissive pattern used for the #111 surface flags.
  maxCapacity: number;
  maxChildren?: number;
  /**
   * Per Addendum No. 1 (#2, 2026-12): optional hard cap on total guests
   * (`adults + children <= maxTotalGuests`) per room, enforced alongside
   * the existing `maxCapacity` / `maxChildren` / `maxExtraBeds` overflow
   * math. `null` or `undefined` means no additional hard total cap.
   */
  maxTotalGuests?: number | null;
  /**
   * Per Addendum No. 1 (#6, 2026-12): optional per-room-type override for
   * complimentary breakfast guests per room per morning. `null`/absent inherits
   * `settings/breakfastConfig.defaultIncludedBreakfastGuestsPerRoom`; `0` explicitly
   * disables free breakfast for this room type.
   */
  includedBreakfastGuestsPerRoom?: number | null;
  pricePerNight: number;
  weekendRate: number;
  corporateRate: number;
  // Per EXB-01 (2026-07-31): extra-bed allowance + rate. `maxExtraBeds`
  // is 0 when the type does not allow extra beds (the safe default
  // — no separate `allowsExtraBed` boolean per the spec). `extraBedRate`
  // is the per-bed-per-night rate. The booking snapshots `extraBedRate`
  // so a later rate change never rewrites an existing bill. Absent
  // fields normalize to 0 on read, the same permissive pattern used
  // for the #111 surface flags and CHD.
  maxExtraBeds?: number;
  extraBedRate?: number;
  // Per SR-01..05 (2026-10-12): the per-type subset of
  // `HotelConfig.bedSetups[].value` offered to the guest on the
  // booking Step 2 bed-set-up selector. An empty array means
  // "this type does not offer a set-up choice" (the Step 2
  // selector is hidden entirely for the type). Absent fields
  // normalize to `[]` on read — same permissive pattern used
  // for the EXB-01 + CHD-02 surface flags.
  bedSetupValues?: string[];
};

// Per SR-01..05 (2026-10-12): the admin-configurable catalog of
// bed set-up options offered to guests on the booking Step 2.
// Each option is a globally-defined choice; room types carry a
// `bedSetupValues: string[]` subset that decides whether the
// selector renders for the picked room type. Single source of
// truth shared between the admin app's Booking Preferences tab
// (CRUD) and the guest app's Step 2 bed-set-up radio group.
// `icon` is optional — admin may attach a lucide icon name from
// `KNOWN_CONTENT_ICONS` for the admin preview; the guest app
// renders plain labels either way.
export interface BedSetupOption {
  value: string;
  label: string;
  icon?: string;
}

// Per SR-01..05 (2026-10-12): the admin-configurable catalog of
// additional preferences shown as checkboxes in the guest
// booking Step 2 "Show additional preferences" accordion.
// `surchargeNote` is the small "(additional charges may apply)"
// caveat rendered next to the label — informational only (no
// pricing/side wiring; the gap is defined per feature/SPECIAL-
// REQUESTS.md).
export interface BookingPreferenceOption {
  value: string;
  label: string;
  icon?: string;
  surchargeNote?: string;
}

// Default seed for `HotelConfig.bedSetups`. Same shape as the
// per-row admin-setups table. The defaults mirror the booking-
// flow screenshot — one "I'd like a large bed" + one "I'd like
// twin beds" option. Single source of truth shared between the
// guest-app Step 2 radio group and the admin-app Booking
// Preferences tab preview.
export const DEFAULT_BED_SETUPS: readonly BedSetupOption[] = [
  { value: "large-bed", label: "I'd like a large bed", icon: "bed" },
  { value: "twin-beds", label: "I'd like twin beds", icon: "bed" }
];

// Default seed for `HotelConfig.bookingPreferences`. Mirrors the
// "Show additional preferences" screenshot — 9 admin-editable
// checkbox options + the optional surcharge note on the baby
// cot line. Single source of truth shared between the guest-app
// Step 2 checkbox grid and the admin-app Booking Preferences
// tab preview. Edit from Settings → Booking Preferences.
export const DEFAULT_BOOKING_PREFERENCES: readonly BookingPreferenceOption[] = [
  { value: "high-floor",          label: "I'd like a room on a high floor" },
  { value: "luggage-storage",     label: "I'd like luggage storage" },
  { value: "near-elevator",       label: "I'd like to be near the elevator" },
  { value: "honeymoon",           label: "I'd like honeymoon arrangements" },
  { value: "airport-transfer",    label: "I'd like an airport transfer" },
  { value: "quiet-room",          label: "I'd like a quiet room" },
  { value: "away-from-elevator",  label: "I'd like to be away from the elevator" },
  { value: "car-parking",         label: "I'd like car parking" },
  { value: "baby-cot",            label: "I'd like to have a baby cot", surchargeNote: "(additional charges may apply)" }
];

// Per SR-01..05 (2026-10-12): the maximum free-text length the
// guest may submit in the "Any additional requests?" textarea on
// Step 2. Enforced both client- and server-side (the Zod
// `createBookingSchema.additionalRequest` schema enforces the
// same bound). The 500-char cap is generous enough for any
// reasonable special-request paragraph while preventing the
// "I pasted my whole itinerary" abuse case.
export const ADDITIONAL_REQUEST_MAX_LENGTH = 500;

// Per SR-01..05 (2026-10-12): the size of the guest's
// "Expected arrival time" dropdown window (24 hours starting
// at the hotel's `checkInTime`). Hardcoded per the design
// decision (decision #<next>, see `plan/features/SPECIAL-
// REQUESTS.md`). Not admin-configurable per the user's call
// on 2026-10-12 ("keep it fixed").
export const ARRIVAL_WINDOW_HOURS = 24;

export const MAX_ROOM_TYPE_PHOTOS = 10;

// Per BR-01 (Phase 13 — Breakfast Redesign, decision #231,
// 2026-10-12): the daily breakfast-order cutoff. The
// `cutoffForDate(serviceDate)` rule is `(serviceDate − 1
// calendar day) at DEFAULT_BREAKFAST_CUTOFF_TIME` in
// DEFAULT_BREAKFAST_CUTOFF_TIMEZONE. The default 8:00 PM
// was confirmed with the client during the 2026-10-12
// design call. Live values come from
// `settings/breakfastConfig.cutoffTime` +
// `settings/breakfastConfig.cutoffTimezone` (added in BR-02
// to the Settings UI); this constant is the seed for new
// configs and the fallback when the settings doc is missing.
export const DEFAULT_BREAKFAST_CUTOFF_TIME = "20:00";

// Per BR-01: the property timezone defaults to
// `Asia/Manila` for Bohol. The live value comes from
// `hotel.config.ts` (already wired as the source of truth
// for every existing hotel-scoped helper). This constant
// is the fallback when the config is missing.
export const DEFAULT_BREAKFAST_CUTOFF_TIMEZONE = "Asia/Manila";

// Per BR-01 + Open Item #5 (decision #231): how long after
// a meal is marked served can staff un-mark it without an
// override reason. The recommended 15-minute default is
// long enough to correct a mistake, short enough to keep
// the audit trail meaningful. Configurable on
// `BreakfastConfig.servedGraceMinutes` in BR-02.
export const DEFAULT_BREAKFAST_SERVED_GRACE_MINUTES = 15;

// Per BR-01 + decision #231: the minimum character length
// for a staff override reason. Five is the floor — anything
// shorter is a "ok" / "fine" tap, not a real reason. The
// Zod `BreakfastMealSchema.overrideReason` validator
// (added in BR-02) and the staff-update route enforce this.
export const MIN_BREAKFAST_OVERRIDE_REASON_LENGTH = 5;

// Default perks shown on the public /corporate page (under the hero).
// Shared between the guest app (Firestore override → this fallback)
// and the admin app (seeded into `mergeWebsiteContent` when the
// settings doc has no `corporate.perks[]`). Each entry is editable
// from Settings → Website Content → Corporate page → Perks; the
// admin's editor preserves this shape (title, description, icon,
// isEnabled) via the shared `ListEditor` component.
export const DEFAULT_CORPORATE_PERKS: readonly ContentItem[] = [
  {
    title: "Negotiated Rates",
    description:
      "Unlock exclusive fixed-rate packages tailored to your company's annual travel volume. Control and predict your hospitality budget with ease.",
    icon: "coins",
    isEnabled: true
  },
  {
    title: "Group Bookings",
    description:
      "Coordinated logistics for team building retreats, board meetings, and product launches. Keep your organization unified and fully refreshed.",
    icon: "users",
    isEnabled: true
  },
  {
    title: "Dedicated Support",
    description:
      "A personal account manager handles reservations, customized invoices, and check-in assistance, giving your team peace of mind.",
    icon: "briefcase",
    isEnabled: true
  },
  {
    title: "High-Speed Wi-Fi",
    description:
      "Dedicated high-bandwidth networks are active throughout our property. Perform remote work, host video calls, and stay in touch without delays.",
    icon: "wifi",
    isEnabled: true
  },
  {
    title: "Premium Security",
    description:
      "Enjoy a peaceful, secure stay with 24/7 staff, encrypted access locks, and strict privacy protocols for high-profile business visitors.",
    icon: "shield",
    isEnabled: true
  },
  {
    title: "Flexible Bookings",
    description:
      "Business plans change. Corporate agreements enjoy reduced cancellation fees, priority rescheduling, and same-day room re-allocations.",
    icon: "calendar",
    isEnabled: true
  }
];

// Icon names usable on the public site's amenities / services /
// perks / corporate-perks cards. The string key is what gets stored
// in Firestore; the admin app renders a dropdown picker, the guest
// app maps each name to a `lucide-react` component via the per-page
// `resolveIcon` helper. Names are kebab-case strings so they survive
// JSON round-trips and are easy to type in tests.
export const KNOWN_CONTENT_ICONS = [
  "bed",
  "map",
  "pin",
  "users",
  "people",
  "sparkles",
  "star",
  "wifi",
  "coffee",
  "car",
  "palmtree",
  "gift",
  "tag",
  "clock",
  "shield",
  "briefcase",
  "coins",
  "percent",
  "calendar",
  "help",
  "network",
  "money",
  "support",
  "group",
  "date",
  "flexible",
  "security"
] as const;

export type ContentIconName = (typeof KNOWN_CONTENT_ICONS)[number];

// Single source of truth for the list-shaped content item used on
// the public site (homepage amenities / services, Spark Rewards
// perks, corporate perks). Shared between the admin app's
// `ListEditor` and the guest app's per-page renderers. `icon` and
// `isEnabled` are optional on the data side because legacy Firestore
// docs may not have written them.
export interface ContentItem {
  title: string;
  description: string;
  icon?: string;
  isEnabled?: boolean;
}

// Default copy for the entire /corporate page. Single source of
// truth shared by:
//   - the guest app: used as the fallback chain in
//     `usePublicSiteContent.buildFallback` (Firestore override → this
//     constant → hardcoded UI string) and as the `|| "..."` fallback
//     inside `CorporateStaysPage` for any field the admin hasn't
//     overridden yet.
//   - the admin app: Settings → Branding (hero block) and Settings →
//     Website Content → Corporate page (rooms overview + retreat CTA)
//     hydrate the editor state from this constant when the Firestore
//     value is empty, so the admin sees the current text in the
//     inputs instead of blank fields.
//   - the one-time Firestore backfill in `AdminContext`: writes these
//     values to any empty `corporate.*` TEXT field the first time an
//     admin loads the app, so the guest app's empty-string fallback
//     never trips for a property that has had an admin open the
//     dashboard.
//
// Mirror values: these strings must stay byte-identical with the
// hardcoded copy previously inlined in `CorporateStaysPage.tsx` and
// the `FALLBACK_CORPORATE_HERO_*` constants in
// `usePublicSiteContent.ts`.
//
// `hero.photoUrl` is preserved here as a reference value (it matches
// the `corporateHeroImage` static fallback in
// `guest-app/src/data/homepage.ts`) but is NOT written to Firestore
// by the one-time backfill. Persisting it would pin the page to that
// URL and undo the admin's Reset action on the next dashboard load;
// the guest app's `pickString` already provides the static fallback
// when `corporate.heroPhotoUrl` is empty.
export const DEFAULT_CORPORATE_PAGE_CONTENT = {
  hero: {
    eyebrow: "Curated hospitality for executive comfort",
    heading: "Elevated Stays for Modern Business",
    subtext:
      "Redefining business travel through quiet efficiency, ergonomic spaces, and the warm hospitality of Bohol.",
    photoUrl:
      "https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=1600&q=80"
  },
  roomsOverview: {
    eyebrow: "Accommodation Types",
    heading: "Rooms Built for Productivity & Rest",
    description:
      "Explore our range of boutique rooms. All rooms feature workspaces, high-speed Wi-Fi, air conditioning, and premium linens. No prices are shown below; corporate rates are negotiated based on contract terms."
  },
  retreat: {
    heading: "Partner with us for your next team retreat.",
    description:
      "Experience the perfect blend of Bohol's natural charm and the high-efficiency environment your business demands. Fully catered planning options are available.",
    ctaLabel: "Get in Touch"
  }
} as const;

// Number of featured types displayed on the homepage. The guest
// app resolves each type to its first active room and renders one
// card per type. When the list is empty, the guest app falls back
// to the first MAX_FEATURED_TYPES distinct types that have at
// least one active room (not raw room IDs — see the homepage
// spec for why the type-driven model is correct).
//
// Migration: this constant used to be called `MAX_FEATURED_ROOMS`
// and the homepage used `featuredRoomIds: string[]` (a list of
// physical room doc IDs). That model was wrong because every
// rendered card field (image, price, bed, description, amenities)
// comes from the room TYPE, not the individual room — picking
// "Room 201" vs "Room 202" (both `executive`) rendered
// identically. The old constant is kept as a deprecated alias
// for the one-time migration in `AdminContext.mergeWebsiteContent`.
export const MAX_FEATURED_TYPES = 3;
export const MAX_FEATURED_ROOMS = MAX_FEATURED_TYPES;

// Per `plan/features/SETTINGS.md §Payment Methods`: the canonical
// list of booking payment method keys the platform supports out
// of the box. Single source of truth shared between the admin
// UI's persistent Pesonet callout, the add/edit modal's inline
// warning, and (optionally) guest-side helpers. The schema itself
// stays open (`method: string`) so the admin can add custom
// methods — this list is policy, not enforcement.
export const SUPPORTED_PAYMENT_METHODS = [
  "gcash",
  "maya",
  "bank",
  "paypal",
  "pay-at-hotel"
] as const;

export type SupportedPaymentMethod = (typeof SUPPORTED_PAYMENT_METHODS)[number];

// Methods the admin UI must surface a warning for. Pesonet is a
// batch-based bank transfer system with cut-off windows and T+1
// settlement — incompatible with our instant-reservation
// confirmation flow. The schema is not hard-blocked so future
// business changes don't require a code deploy; the friction is
// a two-step confirm, not a server-side rejection.
export const UNSUPPORTED_PAYMENT_METHODS = ["pesonet"] as const;

export type UnsupportedPaymentMethod = (typeof UNSUPPORTED_PAYMENT_METHODS)[number];

// Methods the admin cannot delete from the Payment Methods tab.
// Only the per-row `isEnabled` toggle is exposed. "Pay at Hotel"
// is protected because the walk-in flow, corporate inquiry
// conversion, and the booking step-3 fallback all default to it
// — removing the entry would orphan new bookings and require
// re-adding it manually. Reorder + edit + QR upload still work
// for protected methods; only delete is blocked. Defense in
// depth: the UI hides the Delete button (SettingsPage.tsx), and
// `AdminContext.deletePaymentMethod` blocks deletion as a second
// line of defense in case a future code path calls the function
// directly. To remove the protection, edit this list AND update
// `plan/features/SETTINGS.md §Payment Methods → Delete`.
export const PROTECTED_PAYMENT_METHODS = ["pay-at-hotel", "add-to-bill"] as const;

export type ProtectedPaymentMethod = (typeof PROTECTED_PAYMENT_METHODS)[number];

// Maximum accepted QR image size in bytes (2 MB pre-compression).
// QR PNGs are usually < 100 KB; this cap catches the "I uploaded
// my entire photo roll" case before we burn Storage bandwidth.
// Enforced in the admin Payment Methods tab's file input.
export const MAX_PAYMENT_METHOD_QR_BYTES = 2 * 1024 * 1024;

/**
 * Per MBUX-04 (decision #256, 2026-10-15): the pre-compression size
 * ceiling for a breakfast meal thumbnail uploaded from
 * Settings -> Dining. Checked BEFORE compression, so a user on a slow
 * connection gets an immediate "too large" instead of waiting on a
 * canvas resize that will not help anyway.
 *
 * 8 MB rather than the QR cap's 2 MB: a meal photo is a real
 * photograph, while a QR is deliberately monochrome. It is still an
 * input ceiling, not a target — `compressImageFile` re-encodes to
 * JPEG at 1200x1200 / quality 0.82, which lands well under it.
 */
export const MAX_BREAKFAST_MEAL_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * Per MBUX-04: accepted meal-thumbnail input formats. Mirrors the
 * spec's JPEG / PNG / WebP list. The re-encode target is always JPEG
 * (photos, not logos), so PNG alpha and WebP source compression are
 * flattened on upload.
 */
export const BREAKFAST_MEAL_IMAGE_ACCEPTED_TYPES: ReadonlyArray<string> = [
  "image/jpeg",
  "image/png",
  "image/webp"
];

// Maximum advance-booking window in days for public online bookings.
// Enforced server-side before Firestore work. Walk-ins are exempt
// from the advance window (staff may backfill past stays).
// Still a hardcoded constant — there is no admin setting for it.
//
// MSL-01 (2026-10-15): MAX_STAY_NIGHTS IS NO LONGER THE POLICY. The
// stay-length cap moved to `settings/hotelConfig.maxStayNights` and is
// read through `resolveMaxStayNights` (`shared/utils/stayRange.ts`).
// The value below survives only as the legacy fallback for a doc that
// has no field, so an un-migrated hotel behaves exactly as it did
// before. Prefer `DEFAULT_MAX_STAY_NIGHTS` (same value, lives beside
// the resolver) or `resolveMaxStayNights(...)` in new code — never
// this constant, which no longer describes what the system enforces.
export const MAX_STAY_NIGHTS = 30;
export const MAX_ADVANCE_DAYS = 365;

// localStorage cache key + TTL for the public site content
// (`usePublicSiteContent`). Returning visitors get an instant
// render from the cache while Firestore validates in the
// background — no "fallback-image flash" while waiting for the
// custom upload to load. Bump the `:vN` suffix if the cached
// shape ever changes — a v1 cache will fail type-shape
// validation against the v2 schema and be ignored.
//
// v2 — `homepage.featuredRoomIds` renamed to
// `homepage.featuredTypeValues`. Old cached entries are now
// shape-incompatible and fall through to the empty state.
// v3 — added the `contact` section (Phase 11.8 PR 3). v2 entries
// have no `contact` key at all, which crashed Footer/ContactPage/
// PrivacyPage on `contact.address` for returning visitors with a
// pre-existing cache.
export const PUBLIC_SITE_CONTENT_CACHE_KEY = "publicSiteContent:v3";
export const PUBLIC_SITE_CONTENT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// Cross-tab cache-invalidation signal for the public site content
// hook. The admin app writes the current timestamp to this key on
// every successful `settings/websiteContent` / `settings/hotelConfig`
// save; the guest hook subscribes to the `storage` event for this
// key and refetches + drops its in-memory + localStorage cache when
// the timestamp advances. Keeps the 5-minute TTL for returning
// visitors but makes admin edits reflect on a parallel guest tab
// in real time.
export const PUBLIC_SITE_CONTENT_CACHE_BUST_KEY = "publicSiteContent:bust";

// Per LCE-01 (decision #137, 2026-07-25): the Terms of Service
// body is admin-editable from Settings → Legal Content and the
// version is stamped on every booking's `consentVersion` field
// for the audit trail. The initial version is `1.0.0` — the
// server auto-bumps the patch level on each save (e.g. 1.0.0
// → 1.0.1). The `v1.0.0` value is also the safe fallback when
// `settings/websiteContent.termsVersion` is missing (e.g. a
// legacy booking created before LCE-01 shipped). Bookings
// created before LCE-01 don't carry a `consentVersion` field
// at all — the per-booking copy on `/my-booking` renders the
// fallback gracefully (no upgrade migration required).
export const DEFAULT_TERMS_VERSION = "1.0.0";

// Maximum allowed body length for admin-editable terms. A
// terms document at the size of the current hardcoded 11-
// section fallback is ~3.5 KB; we set the cap at 50 KB so the
// admin has room for a much longer policy (e.g. multi-page
// legalese) without a server round-trip per character. The
// server validates the cap and rejects larger payloads with
// 400; the admin editor's textarea also enforces it client-
// side so the user sees a clear "exceeds the 50 KB limit"
// before submission.
export const TERMS_BODY_MAX_LENGTH = 50_000;

// Per ETR-23 (2026-11-19): the sentinel a staff member can send in
// the walk-in `testRunId` field to say "this booking is LIVE, do not
// auto-tag it" even though a test run is active.
//
// The auto-tag rule is "while a test run is active, every new
// booking is test data" — which is right for a QA pass but wrong for
// a genuine walk-in guest who arrives during that window. The desk
// needs one deliberate escape hatch, and it must be EXPLICIT: the
// walk-in dropdown offers "Live data (not a test)" and sends this
// value. Anything else (empty, null, absent) means "auto — tag me
// with the active run".
//
// A test-run id is 32 hex characters from a CSPRNG, so this string
// can never collide with a real run id.
export const TEST_RUN_LIVE_OPT_OUT = "live";
