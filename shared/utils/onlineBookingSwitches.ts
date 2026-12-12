// Per Addendum No. 1 (#13, 2026-12): the hotel-wide online booking
// availability switches — separate controls for the PUBLIC booking
// flow (`/book`) and the CORPORATE booking flow (`/corporate/book`),
// plus an optional admin-editable maintenance notice message.
//
// Stored on `settings/hotelConfig`:
//
//   onlineBookingEnabled          → `/book` + public `/api/bookings/create`
//   corporateBookingEnabled       → `/corporate/book` + corporate `/api/bookings/create`
//   onlineBookingDisabledMessage  → custom message shown on the Maintenance Card
//
// Both switches default to ON (fail OPEN — same rule as IFS-01
// `intercomChatEnabled` / `intercomCallsEnabled` and OCT-M1
// `otherAddOnsEnabled`). Only an explicit `false` (or `"false"`) turns
// a booking channel off. `/my-booking` and Admin walk-ins always stay
// enabled regardless of these switches.

export const ONLINE_BOOKING_ENABLED_DEFAULT = true;
export const CORPORATE_BOOKING_ENABLED_DEFAULT = true;

export const DEFAULT_ONLINE_BOOKING_DISABLED_MESSAGE =
  "Our beds are still freshly made and our front desk is wide awake. Message us on Messenger or give us a ring and we'll get your stay sorted in no time.";

export const MAX_ONLINE_BOOKING_DISABLED_MESSAGE_LENGTH = 400;

function normalizeBooleanFlag(raw: unknown, fallback: boolean): boolean {
  if (raw === false) return false;
  if (raw === true) return true;
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "false") return false;
    if (normalized === "true") return true;
  }
  return fallback;
}

/**
 * Is public online booking (`/book`) switched on?
 * `false` only when the settings document explicitly says so.
 */
export function normalizeOnlineBookingEnabled(raw: unknown): boolean {
  return normalizeBooleanFlag(raw, ONLINE_BOOKING_ENABLED_DEFAULT);
}

/**
 * Is corporate online booking (`/corporate/book`) switched on?
 * `false` only when the settings document explicitly says so.
 */
export function normalizeCorporateBookingEnabled(raw: unknown): boolean {
  return normalizeBooleanFlag(raw, CORPORATE_BOOKING_ENABLED_DEFAULT);
}

/**
 * Normalize the optional custom disabled notice message.
 * Returns trimmed string capped at 400 chars, or `""` when blank/absent.
 */
export function normalizeOnlineBookingDisabledMessage(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().slice(0, MAX_ONLINE_BOOKING_DISABLED_MESSAGE_LENGTH);
}

/**
 * Resolve the display message for the Maintenance Card / 503 response,
 * falling back to the default hotel copy when the admin left it blank.
 */
export function resolveOnlineBookingDisabledMessage(raw: unknown): string {
  const custom = normalizeOnlineBookingDisabledMessage(raw);
  return custom || DEFAULT_ONLINE_BOOKING_DISABLED_MESSAGE;
}
