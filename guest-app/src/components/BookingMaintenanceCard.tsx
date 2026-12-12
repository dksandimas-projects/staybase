import { Link } from "react-router-dom";
import { MessageCircle, Phone, CalendarOff, ArrowLeft } from "lucide-react";
import { config } from "../../../hotel.config";
import { resolveOnlineBookingDisabledMessage } from "@spark-inn/shared";

export interface BookingMaintenanceCardProps {
  channel: "public" | "corporate";
  disabledMessage?: string | null;
  messengerUrl?: string | null;
  facebookUrl?: string | null;
  frontDeskPhone?: string | null;
}

/**
 * Per Addendum No. 1 (#13, 2026-12): Maintenance Card rendered on `/book`
 * (when `onlineBookingEnabled === false`) or `/corporate/book` (when
 * `corporateBookingEnabled === false`). Provides Messenger & Phone CTAs
 * and keeps `/my-booking` accessible.
 */
export function BookingMaintenanceCard({
  channel,
  disabledMessage,
  messengerUrl,
  facebookUrl,
  frontDeskPhone
}: BookingMaintenanceCardProps) {
  const message = resolveOnlineBookingDisabledMessage(disabledMessage);
  const resolvedMessenger =
    (messengerUrl || "").trim()
    || (facebookUrl || "").trim()
    || config.facebookUrl
    || "";
  const resolvedPhone = (frontDeskPhone || "").trim() || config.frontDeskPhone || "";
  const telHref = resolvedPhone ? `tel:${resolvedPhone.replace(/[^+\d]/g, "")}` : "";

  const heading =
    channel === "corporate"
      ? "Corporate online booking is temporarily paused"
      : "Online booking is temporarily paused";

  return (
    <section className="mx-auto max-w-2xl px-4 py-12 sm:py-16">
      <div className="rounded-[12px] border border-gray-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <CalendarOff size={24} aria-hidden="true" />
        </div>

        <h1 className="mt-5 text-center font-heading text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">
          {heading}
        </h1>

        <p className="mt-3 text-center text-sm leading-relaxed text-gray-600 sm:text-base">
          {message}
        </p>

        <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center">
          {resolvedMessenger && (
            <a
              href={resolvedMessenger}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[8px] bg-primary px-5 py-2.5 text-sm font-semibold text-white transition hover:opacity-95"
            >
              <MessageCircle size={18} aria-hidden="true" />
              Message us on Messenger
            </a>
          )}

          {telHref && (
            <a
              href={telHref}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[8px] border border-gray-300 bg-white px-5 py-2.5 text-sm font-semibold text-gray-800 transition hover:bg-gray-50"
            >
              <Phone size={18} aria-hidden="true" />
              Call Front Desk ({resolvedPhone})
            </a>
          )}
        </div>

        <div className="mt-8 flex flex-col items-center justify-between gap-3 border-t border-gray-100 pt-5 text-xs text-gray-500 sm:flex-row">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 font-medium text-gray-600 hover:text-gray-900"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Back to {config.brandName}
          </Link>
          <Link
            to="/my-booking"
            className="font-semibold text-primary hover:underline"
          >
            Already have a booking? Manage your reservation →
          </Link>
        </div>
      </div>
    </section>
  );
}
