import { useState } from "react";
import {
  BedDouble,
  CalendarDays,
  Check,
  Clock,
  Copy,
  Mail,
  Phone,
  ScrollText,
  User
} from "lucide-react";
import type { Booking } from "../context/AdminContext";
import type { BookingPreferenceOption, Reservation } from "@spark-inn/shared";
import { cn } from "../utils/cn";
import { formatPhoneDisplay } from "./BookingDrawerWorkspace";

export interface MrbReservationHeaderProps {
  reservationRef: string;
  rooms: Booking[];
  reservationHeader?: Reservation | null;
  bookingPreferencesCatalog?: BookingPreferenceOption[];
  /**
   * When false, room-count/source/copy-ref/test badges are omitted from
   * inside the card because the parent Drawer renders them beside the
   * reservation reference in the top header bar.
   */
  showHeaderBadges?: boolean;
}

function formatShortDate(dateValue: string | Date | undefined | null): string {
  if (!dateValue) return "—";
  if (dateValue instanceof Date) {
    if (Number.isNaN(dateValue.getTime())) return "—";
    return dateValue.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue.trim());
  if (!match) return dateValue;
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(parsed.getTime())) return dateValue;
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function MrbReservationHeader({
  reservationRef,
  rooms,
  reservationHeader,
  bookingPreferencesCatalog = [],
  showHeaderBadges = true
}: MrbReservationHeaderProps) {
  const [copiedRef, setCopiedRef] = useState(false);
  const leadRoom = rooms[0];
  if (!leadRoom) return null;

  const actualRange = reservationHeader?.actualDateRange;
  const isDivergent = Boolean(actualRange?.isDivergent);
  const displayCheckIn = isDivergent
    ? actualRange?.earliestCheckIn
    : reservationHeader?.checkIn || leadRoom.checkIn;
  const displayCheckOut = isDivergent
    ? actualRange?.latestCheckOut
    : reservationHeader?.checkOut || leadRoom.checkOut;

  const isTestData = rooms.some((room) => Boolean((room as any).isTestData));
  const activeCount = rooms.filter((r) => r.status !== "cancelled").length;
  const cancelledCount = rooms.length - activeCount;

  const prefMap = new Map(bookingPreferencesCatalog.map((p) => [p.value, p.label]));
  const additionalPreferences = (reservationHeader?.additionalPreferences ?? [])
    .map((id) => prefMap.get(id) || id)
    .filter((label) => label.trim().length > 0);
  const additionalRequest = (reservationHeader?.additionalRequest ?? "").trim();
  const expectedArrivalTime = reservationHeader?.expectedArrivalTime ?? null;
  const hasGuestRequests = Boolean(
    expectedArrivalTime || additionalPreferences.length > 0 || additionalRequest
  );

  const handleCopyRef = () => {
    const refToCopy = reservationRef || leadRoom.bookingRef;
    if (!refToCopy || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(refToCopy).then(() => {
      setCopiedRef(true);
      window.setTimeout(() => setCopiedRef(false), 1800);
    }).catch(() => undefined);
  };

  return (
    <section
      data-testid="mrb-reservation-header"
      aria-label="Reservation header"
      className="rounded-card border border-gray-200 bg-white p-3.5 shadow-sm"
    >
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1">
          {showHeaderBadges && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-primary-light px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-primary-dark">
                <BedDouble size={11} aria-hidden="true" />
                {rooms.length} rooms
                {cancelledCount > 0 ? ` · ${cancelledCount} cancelled` : ""}
              </span>
              <span className="rounded-full bg-gray-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-gray-600">
                {leadRoom.source}
              </span>
              {(reservationRef || leadRoom.bookingRef) && (
                <button
                  type="button"
                  data-testid="copy-booking-ref-btn"
                  onClick={handleCopyRef}
                  title="Copy reservation reference"
                  className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-gray-200 bg-white px-2.5 py-0.5 text-[10px] font-semibold text-gray-600 transition hover:border-primary hover:text-primary"
                >
                  {copiedRef ? (
                    <Check size={10} className="text-emerald-600" aria-hidden="true" />
                  ) : (
                    <Copy size={10} aria-hidden="true" />
                  )}
                  {copiedRef ? "Copied" : `Copy ${reservationRef || leadRoom.bookingRef}`}
                </button>
              )}
              {isTestData && (
                <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">
                  TEST
                </span>
              )}
            </div>
          )}

          <p className="truncate text-lg font-bold text-gray-950">
            {leadRoom.guestName}
          </p>

          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
            <span className="inline-flex items-center gap-1.5">
              <CalendarDays size={13} className="text-primary" aria-hidden="true" />
              <span>
                {formatShortDate(displayCheckIn)} → {formatShortDate(displayCheckOut)}
              </span>
            </span>
            {!isDivergent && (
              <span>
                {leadRoom.numNights} night{leadRoom.numNights === 1 ? "" : "s"}
              </span>
            )}
          </div>

          {isDivergent && (
            <div
              data-testid="reservation-strip-actual-range"
              className="mt-2 inline-flex flex-wrap items-center gap-1.5 rounded-md bg-amber-50/70 px-2.5 py-1 ring-1 ring-inset ring-amber-200"
              aria-label="Reservation actual range"
              title={
                rooms
                  .map(
                    (sibling) =>
                      `Room ${sibling.roomNumber}: ${formatShortDate(sibling.checkIn)} – ${formatShortDate(sibling.checkOut)}`
                  )
                  .join("\n")
              }
            >
              <span className="text-[9px] font-bold uppercase tracking-wider text-amber-800">
                Actual range
              </span>
              <span className="text-xs font-bold text-gray-900">
                {formatShortDate(actualRange?.earliestCheckIn)} → {formatShortDate(actualRange?.latestCheckOut)}
              </span>
              <span className="inline-flex items-center rounded-full bg-white px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-800 ring-1 ring-inset ring-amber-200">
                varies by room
              </span>
            </div>
          )}
        </div>

        <div className="rounded-lg bg-gray-50 px-3 py-2.5 lg:min-w-[260px]">
          <p className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-wide text-gray-400">
            <User size={13} className="text-primary" aria-hidden="true" />
            Booker contact
          </p>
          <div className="mt-1.5 flex flex-col gap-1 text-xs text-gray-700">
            <a
              href={`mailto:${leadRoom.guestEmail}`}
              className="inline-flex min-w-0 items-center gap-1.5 hover:text-primary hover:underline"
            >
              <Mail size={13} className="shrink-0 text-gray-400" aria-hidden="true" />
              <span className="truncate">{leadRoom.guestEmail}</span>
            </a>
            <a
              href={`tel:${String(leadRoom.guestPhone || "").replace(/[^\d+]/g, "")}`}
              className="inline-flex items-center gap-1.5 hover:text-primary hover:underline"
            >
              <Phone size={13} className="shrink-0 text-gray-400" aria-hidden="true" />
              <span>{formatPhoneDisplay(leadRoom.guestPhone)}</span>
            </a>
          </div>
        </div>
      </div>

      {hasGuestRequests && (
        <div
          data-testid="mrb-reservation-requests-strip"
          className="mt-3 flex flex-wrap items-center gap-2 border-t border-gray-100 pt-2.5 text-xs text-gray-700"
        >
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-gray-500">
            <ScrollText size={12} className="text-primary" aria-hidden="true" />
            Guest requests
          </span>
          {expectedArrivalTime && (
            <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-700">
              <Clock size={11} className="text-gray-500" aria-hidden="true" />
              ETA {expectedArrivalTime}
            </span>
          )}
          {additionalPreferences.map((pref) => (
            <span
              key={pref}
              className="rounded-full bg-primary-light/60 px-2 py-0.5 text-[11px] font-medium text-primary-dark"
            >
              {pref}
            </span>
          ))}
          {additionalRequest && (
            <span
              className={cn(
                "min-w-0 truncate italic text-gray-600",
                "max-w-full sm:max-w-[420px]"
              )}
              title={additionalRequest}
            >
              &ldquo;{additionalRequest}&rdquo;
            </span>
          )}
        </div>
      )}
    </section>
  );
}
