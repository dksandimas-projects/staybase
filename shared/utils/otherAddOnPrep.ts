// Per AOP (Add-On Advance Prep, decision #348): pure lookahead selector,
// normalization helpers, and labels for the 3-state operational prep workflow
// (`pending` -> `arranged` -> `done`) on non-breakfast add-ons.

import type {
  OtherAddOnPrepEntry,
  OtherAddOnPrepStatus,
  OtherAddOnSelectionEntry
} from "../types";
import { buildOtherAddOnSelectionKey } from "./otherAddOnTotal";

export type UpcomingAddOnPrepBucket = "today" | "tomorrow" | "upcoming";

export const OTHER_ADD_ON_PREP_STATUS_LABELS: Record<OtherAddOnPrepStatus, string> = {
  pending: "To Prepare",
  arranged: "Arranged",
  done: "Done"
};

export const MAX_OTHER_ADD_ON_PREP_NOTE_LENGTH = 300;

export function normalizeOtherAddOnPrepStatus(value: unknown): OtherAddOnPrepStatus {
  if (value === "arranged" || value === "done" || value === "pending") {
    return value;
  }
  return "pending";
}

function toIsoTimestampSafe(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  }
  if (typeof (value as { toDate?: () => Date }).toDate === "function") {
    const d = (value as { toDate: () => Date }).toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : "";
  }
  if (typeof (value as { seconds?: number }).seconds === "number") {
    const d = new Date((value as { seconds: number }).seconds * 1000);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  return "";
}

/**
 * Safely normalize a Firestore `otherAddOnPrep` map (defensive against
 * missing/malformed entries and Firestore Timestamp objects).
 */
export function normalizeOtherAddOnPrepMap(
  raw: unknown
): Record<string, OtherAddOnPrepEntry> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, OtherAddOnPrepEntry> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    const trimmedNote =
      typeof entry.note === "string"
        ? entry.note.trim().slice(0, MAX_OTHER_ADD_ON_PREP_NOTE_LENGTH)
        : "";
    result[key] = {
      status: normalizeOtherAddOnPrepStatus(entry.status),
      note: trimmedNote.length > 0 ? trimmedNote : null,
      updatedAt: toIsoTimestampSafe(entry.updatedAt),
      updatedBy: typeof entry.updatedBy === "string" ? entry.updatedBy : "",
      updatedByName: typeof entry.updatedByName === "string" ? entry.updatedByName : ""
    };
  }
  return result;
}

/** Add `days` calendar days to a `YYYY-MM-DD` ISO date string. */
function addDaysIso(dateKey: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || "").trim());
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month, day + days));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface AddOnPrepBookingLike {
  id: string;
  bookingRef?: string;
  guestName?: string;
  roomNumber?: string;
  status?: string;
  hasAnyOtherAddOns?: boolean;
  otherAddOnSelections?: Record<string, OtherAddOnSelectionEntry[]> | null;
  otherAddOnServed?: Record<string, { servedAt?: unknown; servedBy?: string }> | null;
  otherAddOnPrep?: Record<string, OtherAddOnPrepEntry> | null;
}

export interface UpcomingAddOnPrepItem {
  bookingId: string;
  bookingRef: string;
  guestName: string;
  roomNumber: string;
  bookingStatus: string;
  selectionKey: string;
  serviceDate: string;
  bucket: UpcomingAddOnPrepBucket;
  addOnId: string;
  addOnName: string;
  quantity: number;
  unitPrice: number;
  status: OtherAddOnPrepStatus;
  note: string | null;
  updatedAt: string;
  updatedBy: string;
  updatedByName: string;
}

const ACTIONABLE_BOOKING_STATUSES = new Set(["confirmed", "checked-in"]);

/**
 * Pure lookahead selector for the Admin Dashboard "Upcoming Add-Ons to Prepare"
 * widget.
 *
 * - Includes only bookings with status `"confirmed"` or `"checked-in"`.
 * - Includes only active selections (`removedAt == null && quantity > 0`).
 * - Window is `[todayKey, todayKey + windowDays]` inclusive (`windowDays = 0`
 *   for Today only, `3` for Next 3 Days, `7` for Next 7 Days).
 * - Resolves effective prep status from `otherAddOnPrep[key]`, falling back to
 *   `"done"` if `otherAddOnServed[key]` is already stamped, otherwise `"pending"`.
 * - Sorted by `serviceDate` ascending, then `roomNumber` ascending (numeric),
 *   then `addOnName` ascending.
 */
export function selectUpcomingAddOnPrepItems(
  bookings: readonly AddOnPrepBookingLike[] | null | undefined,
  todayKey: string,
  windowDays = 3
): UpcomingAddOnPrepItem[] {
  if (!Array.isArray(bookings) || bookings.length === 0) return [];
  const normalizedToday = String(todayKey || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedToday)) return [];

  const clampedWindow = Math.max(0, Math.floor(Number(windowDays) || 0));
  const tomorrowKey = addDaysIso(normalizedToday, 1);
  const endDateKey = addDaysIso(normalizedToday, clampedWindow);

  const items: UpcomingAddOnPrepItem[] = [];

  for (const booking of bookings) {
    if (!booking || !ACTIONABLE_BOOKING_STATUSES.has(String(booking.status || ""))) {
      continue;
    }
    const selections = booking.otherAddOnSelections;
    if (!selections || typeof selections !== "object") continue;

    const prepMap = booking.otherAddOnPrep || {};
    const servedMap = booking.otherAddOnServed || {};

    for (const [serviceDate, entries] of Object.entries(selections)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) continue;
      if (serviceDate < normalizedToday || serviceDate > endDateKey) continue;
      if (!Array.isArray(entries)) continue;

      const bucket: UpcomingAddOnPrepBucket =
        serviceDate === normalizedToday
          ? "today"
          : serviceDate === tomorrowKey
            ? "tomorrow"
            : "upcoming";

      for (const entry of entries) {
        if (!entry) continue;
        if (entry.removedAt !== null && entry.removedAt !== undefined) continue;
        const quantity = Math.max(0, Math.floor(Number(entry.quantity) || 0));
        if (quantity <= 0) continue;

        const selectionKey = buildOtherAddOnSelectionKey(serviceDate, entry.addOnId);
        const prepEntry = prepMap[selectionKey];
        const servedEntry = servedMap[selectionKey];

        const status: OtherAddOnPrepStatus = prepEntry
          ? normalizeOtherAddOnPrepStatus(prepEntry.status)
          : servedEntry
            ? "done"
            : "pending";

        items.push({
          bookingId: booking.id,
          bookingRef: String(booking.bookingRef || ""),
          guestName: String(booking.guestName || ""),
          roomNumber: String(booking.roomNumber || ""),
          bookingStatus: String(booking.status || ""),
          selectionKey,
          serviceDate,
          bucket,
          addOnId: entry.addOnId,
          addOnName: String(entry.nameSnapshot || entry.addOnId),
          quantity,
          unitPrice: Math.max(0, Number(entry.priceSnapshot) || 0),
          status,
          note: prepEntry?.note ?? null,
          updatedAt: prepEntry ? toIsoTimestampSafe(prepEntry.updatedAt) : "",
          updatedBy: prepEntry?.updatedBy || "",
          updatedByName: prepEntry?.updatedByName || ""
        });
      }
    }
  }

  items.sort((a, b) => {
    if (a.serviceDate !== b.serviceDate) {
      return a.serviceDate.localeCompare(b.serviceDate);
    }
    const roomCmp = a.roomNumber.localeCompare(b.roomNumber, undefined, {
      numeric: true,
      sensitivity: "base"
    });
    if (roomCmp !== 0) return roomCmp;
    return a.addOnName.localeCompare(b.addOnName);
  });

  return items;
}
