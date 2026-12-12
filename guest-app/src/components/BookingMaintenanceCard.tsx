import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import {
  BedDouble,
  CalendarClock,
  CalendarOff,
  ChevronRight,
  Mail,
  MessageCircle,
  Phone
} from "lucide-react";
import config from "@config";
import { resolveOnlineBookingDisabledMessage, scaleIn } from "@spark-inn/shared";
import { Navbar } from "./Navbar";
import { Footer } from "./Footer";

export interface BookingMaintenanceCardProps {
  channel: "public" | "corporate";
  disabledMessage?: string | null;
  messengerUrl?: string | null;
  facebookUrl?: string | null;
  frontDeskPhone?: string | null;
  supportEmail?: string | null;
}

/**
 * Per Addendum No. 1 (#13, 2026-12): Maintenance view rendered on `/book`
 * (when `onlineBookingEnabled === false`) or `/corporate/book` (when
 * `corporateBookingEnabled === false`). Retains the full site Navbar &
 * Footer, provides Messenger & Phone CTAs, and keeps `/rooms` and
 * `/my-booking` easily reachable.
 */
export function BookingMaintenanceCard({
  channel,
  disabledMessage,
  messengerUrl,
  facebookUrl,
  frontDeskPhone,
  supportEmail
}: BookingMaintenanceCardProps) {
  const shouldReduceMotion = useReducedMotion();
  const message = resolveOnlineBookingDisabledMessage(disabledMessage);
  const resolvedMessenger =
    (messengerUrl || "").trim()
    || (facebookUrl || "").trim()
    || config.facebookUrl
    || "";
  const resolvedPhone = (frontDeskPhone || "").trim() || config.frontDeskPhone || "";
  const resolvedEmail = (supportEmail || "").trim() || config.supportEmail || "";
  const telHref = resolvedPhone ? `tel:${resolvedPhone.replace(/[^+\d]/g, "")}` : "";

  const eyebrow =
    channel === "corporate"
      ? "Corporate Stays · Temporarily Paused"
      : "Direct Booking · Temporarily Paused";

  const heading =
    channel === "corporate"
      ? "corporate booking is temporarily paused"
      : "online booking is temporarily paused";

  return (
    <div className="flex min-h-screen flex-col bg-section-bg font-body text-gray-900">
      <Navbar />

      <main className="flex flex-1 items-center justify-center px-4 pb-16 pt-28 sm:px-6 sm:pb-24 sm:pt-32">
        <motion.section
          className="w-full max-w-2xl overflow-hidden rounded-card-lg border border-gray-200/90 bg-white shadow-sm"
          initial={shouldReduceMotion ? false : "hidden"}
          animate="visible"
          variants={scaleIn}
        >
          {/* Subtle brand accent strip */}
          <div className="h-1.5 w-full bg-primary" />

          <div className="p-6 sm:p-10">
            {/* Eyebrow + icon */}
            <div className="flex flex-col items-center text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-card bg-primary-light text-primary shadow-sm">
                <CalendarOff size={26} aria-hidden="true" />
              </div>

              <span className="mt-5 inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/5 px-3.5 py-1 text-[11px] font-bold uppercase tracking-wider text-primary">
                <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                {eyebrow}
              </span>

              <h1 className="mt-4 font-heading text-3xl lowercase leading-tight text-gray-950 sm:text-4xl">
                {heading}
              </h1>

              <p className="mt-3 max-w-lg text-sm leading-relaxed text-gray-600 sm:text-base">
                {message}
              </p>
            </div>

            {/* Primary contact CTAs */}
            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
              {resolvedMessenger && (
                <a
                  href={resolvedMessenger}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2.5 rounded-[8px] bg-primary px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:opacity-95 sm:flex-initial"
                >
                  <MessageCircle size={18} aria-hidden="true" />
                  Message us on Messenger
                </a>
              )}

              {telHref && (
                <a
                  href={telHref}
                  className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2.5 rounded-[8px] border border-gray-300 bg-white px-6 py-3 text-sm font-semibold text-gray-800 transition hover:border-primary/40 hover:bg-section-bg sm:flex-initial"
                >
                  <Phone size={18} className="text-primary" aria-hidden="true" />
                  Call Front Desk · {resolvedPhone}
                </a>
              )}
            </div>

            {resolvedEmail && (
              <p className="mt-4 text-center text-xs text-gray-500">
                Prefer email? Write to us at{" "}
                <a
                  href={`mailto:${resolvedEmail}`}
                  className="inline-flex items-center gap-1 font-semibold text-gray-700 underline decoration-gray-300 underline-offset-2 hover:text-primary"
                >
                  <Mail size={12} aria-hidden="true" />
                  {resolvedEmail}
                </a>
              </p>
            )}

            {/* Helpful quick-links strip */}
            <div className="mt-8 grid gap-3 border-t border-gray-100 pt-6 sm:grid-cols-2">
              <Link
                to="/rooms"
                className="group flex items-center justify-between gap-3 rounded-[10px] border border-gray-200/80 bg-section-bg/60 p-4 transition hover:border-primary/40 hover:bg-white"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-white text-primary shadow-xs border border-gray-100">
                    <BedDouble size={18} aria-hidden="true" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-gray-900 group-hover:text-primary">
                      Browse our rooms
                    </p>
                    <p className="mt-0.5 text-xs text-gray-500">
                      View photos, amenities &amp; rates
                    </p>
                  </div>
                </div>
                <ChevronRight
                  size={16}
                  className="shrink-0 text-gray-400 transition group-hover:translate-x-0.5 group-hover:text-primary"
                  aria-hidden="true"
                />
              </Link>

              <Link
                to="/my-booking"
                className="group flex items-center justify-between gap-3 rounded-[10px] border border-gray-200/80 bg-section-bg/60 p-4 transition hover:border-primary/40 hover:bg-white"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-white text-primary shadow-xs border border-gray-100">
                    <CalendarClock size={18} aria-hidden="true" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-gray-900 group-hover:text-primary">
                      Manage your booking
                    </p>
                    <p className="mt-0.5 text-xs text-gray-500">
                      Check status, breakfast &amp; receipt
                    </p>
                  </div>
                </div>
                <ChevronRight
                  size={16}
                  className="shrink-0 text-gray-400 transition group-hover:translate-x-0.5 group-hover:text-primary"
                  aria-hidden="true"
                />
              </Link>
            </div>
          </div>
        </motion.section>
      </main>

      <Footer />
    </div>
  );
}
