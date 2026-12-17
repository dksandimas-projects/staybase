import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { jsPDF } from "jspdf";
import config from "../../../hotel.config";
import { adminDb } from "../lib/firebase-admin";
import { resend } from "../lib/resend";
import { getServerBaseUrl, getServerAdminBaseUrl } from "../lib/siteUrl";
import { toDateOrNull, getManilaDateInfo, generateLookupToken, RESERVATION_REF_REGEX } from "@spark-inn/shared";
// Per HC-01 (decision #328, 2026-11-20): the hotel's CONTACT details
// have ONE source of truth — `settings/hotelConfig` (admin-editable),
// with `hotel.config.ts` as the deploy-time fallback. `loadHotelContact`
// reads the runtime document; `resolveHotelContact` is the shared pure
// resolver that normalises it (including the two `address` shapes).
import { resolveHotelContact, interpolateHotelTimes, type HotelContact, type EmailTriggerAction } from "@spark-inn/shared";
import { loadHotelContact, loadHotelTimes, loadEmailReplyTo } from "../lib/hotelContact";
import { isEmailTriggerEnabledServer, type EmailTriggerGateOptions } from "../lib/emailTriggers";
import { loadOutboundEmailsEnabled } from "../lib/outboundEmail-settings";
import { resolveStaffDisplayName } from "../lib/staffNames";
// Per BF-42 (booking-flow audit 2026-06-26): the
// `getManilaDateInfo()` helper was duplicated in 5 server-side
// files. The shared implementation lives in
// `shared/utils/bookingDates.ts`. The cron handler in
// `getTomorrowConfirmedBookings` (below) uses the shared
// helper to anchor "today" in the property's timezone, then
// adds 1 day for the "tomorrow at 00:00 local" range.
import { writeNotification } from "../lib/notifications";
// ETR-22: environment-aware banner helpers. Lives in a
// standalone module so tests can import the helpers without
// dragging in firebase-admin / resend / jsPDF. The function
// names are unchanged from the original inline implementation
// (`environmentBanner`, `environmentBannerFromBooking`) so the
// per-template wiring in this file is a one-line replacement.
import { environmentBanner, environmentBannerFromBooking, subjectPrefix, subjectPrefixFromBooking } from "./email-banner";
// ETR-22.b: the email preview handler auto-detects the most
// recent active test run in the current deployment environment
// so the preview renders the same banner the guest would
// actually see. `isStagingProject()` is the same allowlist the
// staging reset + the staging banner use — never trust the
// request hostname or a client-supplied env string.
import { isStagingProject } from "./test-runs";

// Per ETT-01 (decision #349, 2026-12-12): kept in sync with
// `EmailTriggerAction` from `@spark-inn/shared` (verified at compile time).
type EmailAction =
  | "booking-submitted"
  | "payment-confirmed"
  | "booking-confirmed"
  | "booking-confirmed-with-balance"
  | "checkin-reminder"
  | "booking-cancelled"
  | "booking-cancelled-reservation"
  | "booking-refund-processed"
  | "corporate-inquiry"
  | "corporate-inquiry-confirmation"
  | "contact-inquiry"
  | "contact-confirmation"
  | "discount-rejected"
  | "early-checkin-request"
  | "early-checkin-resolve"
  | "booking-rescheduled"
  | "payment-rejected"
  | "voucher-issued"
  | "store-order-delivered"
  | "store-order-cancelled"
  | "staff-new-booking"
  | "staff-new-payment"
  | "staff-guest-cancellation"
  | "staff-refund-review"
  | "spark-rewards-email-verification";

const _emailActionParity: EmailAction extends EmailTriggerAction
  ? (EmailTriggerAction extends EmailAction ? true : never)
  : never = true;
void _emailActionParity;

// Resolve the underlying address (the part inside < >). We layer a
// human-readable display name on top so Gmail's "From" line shows
// "Spark Inn <address>" instead of falling back to the underlying
// Gmail account's profile display name (which on
// `sparkinn.dev@gmail.com` reads "bookings" — operator-reported in
// 2026-08-20). The inbox-list sender column still keys off the
// Gmail account's profile name on gmail.com addresses; the display
// name here is what lands in the email-detail "From" line + every
// non-Gmail client (Outlook, Apple Mail, the Resend activity log).
const FROM_ADDRESS = process.env.RESEND_FROM_EMAIL || "noreply@sparkinnbohol.com";
const FROM_DISPLAY_NAME = process.env.RESEND_FROM_DISPLAY_NAME || "Spark Inn";
const FROM_EMAIL = FROM_ADDRESS.includes("<")
  ? FROM_ADDRESS
  : `${FROM_DISPLAY_NAME} <${FROM_ADDRESS}>`;
const ADMIN_EMAIL = process.env.RESEND_ADMIN_EMAIL || config.supportEmail;

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// G-03 (E2E audit 2026-07-17): server-side receipt PDF generator
// for the booking-confirmed email attachment. Uses jsPDF with
// built-in fonts. Does NOT expose private payment-proof or ID URLs.
// Reuses the same formatting and pricing semantics as the admin's
// printBookingReceiptPDF but is server-side authoritative from
// persisted booking data.
function generateReceiptPdf(booking: any): Buffer {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const left = 20;
  // A4 is 210mm wide. The content column is 170mm so the 20mm gutter is
  // symmetric — the previous 190mm width right-aligned every value at
  // x=210, i.e. the physical paper edge, which clipped the longest values
  // (booking refs, money) off the printable area.
  const pageWidth = 170;
  const right = left + pageWidth;
  const pageBottom = 280;
  const lineHeight = 4.5;
  let top = 20;

  // jsPDF's built-in Helvetica is a WinAnsi-encoded standard font: a single
  // character above U+00FF makes jsPDF emit the whole string as UTF-16,
  // which the font has no CMap for. That is what turned "₱2,000" into
  // "± 2 , 0 0 0" and letter-spaced every line containing a peso sign or an
  // em dash. Every string drawn on this receipt goes through here first.
  function pdfSafe(value: unknown) {
    return String(value ?? "")
      .replace(/₱/g, "PHP ")
      .replace(/[‐-―]/g, "-")
      .replace(/[‘’‛]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[•‣⁃]/g, "-")
      .replace(/…/g, "...")
      .replace(/[   ]/g, " ")
      // Latin-1 characters (é, ñ, ·, ×) have real glyphs and are kept as
      // they are; anything else is decomposed to its closest Latin-1 form
      // (and dropped only if it has none) so one stray character can no
      // longer corrupt the whole line.
      .replace(/[^\x00-\xFF]/g, (character) => character.normalize("NFKD").replace(/[^\x00-\xFF]/g, ""))
      .trim();
  }

  function line(y: number) {
    doc.setDrawColor(200);
    doc.line(left, y, right, y);
  }

  // Multi-room reservations and long rate breakdowns can run past the
  // bottom of the page — without this the extra rows were drawn into the
  // margin and lost.
  function ensureSpace(needed = 10) {
    if (top + needed <= pageBottom) return;
    doc.addPage();
    top = 20;
  }

  // Label on the left, value right-aligned against the content edge. The
  // value is wrapped inside the space the label leaves free (and only
  // there) so a long value can never collide with its own label or spill
  // off the page.
  function text(label: string, value: string, options: { gap?: number; bold?: boolean } = {}) {
    const gap = options.gap ?? 6;
    const safeLabel = pdfSafe(label);
    const safeValue = pdfSafe(value);
    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    const labelWidth = doc.getTextWidth(safeLabel);
    doc.setFont("helvetica", options.bold ? "bold" : "normal");
    const valueLines: string[] = safeValue
      ? doc.splitTextToSize(safeValue, Math.max(20, pageWidth - labelWidth - 4))
      : [];
    ensureSpace(Math.max(gap, valueLines.length * lineHeight));
    doc.setFont("helvetica", "bold");
    doc.text(safeLabel, left, top);
    doc.setFont("helvetica", options.bold ? "bold" : "normal");
    valueLines.forEach((valueLine, index) => {
      doc.text(valueLine, right, top + index * lineHeight, { align: "right" });
    });
    top += Math.max(gap, (valueLines.length - 1) * lineHeight + gap);
  }

  function plain(value: string, gap: number) {
    ensureSpace(gap);
    doc.text(pdfSafe(value), left, top);
    top += gap;
  }

  // Header
  // Per HC-01 (decision #328): the address / phone / email come from
  // the resolved contact, so the receipt PDF shows the same values the
  // guest site and the email footer show.
  const contact = contactForRender();
  doc.setFontSize(16);
  doc.setFont("helvetica", "bold");
  doc.text(pdfSafe(config.legalName || config.brandName), left, top);
  top += 7;
  doc.setFontSize(9);
  doc.setFont("helvetica", "normal");
  plain(contact.address, 5);
  plain(`Tel: ${contact.frontDeskPhone} | Email: ${contact.supportEmail}`, 8);
  line(top);
  top += 6;

  // Title
  doc.setFontSize(14);
  doc.setFont("helvetica", "bold");
  doc.text("Booking Receipt", left, top);
  top += 8;

  // Booking details
  const fmtDate = (v: any) => {
    if (!v) return "-";
    const d = toDate(v);
    return d ? new Intl.DateTimeFormat(config.locale, { month: "short", day: "numeric", year: "numeric", timeZone: config.timezone }).format(d) : "-";
  };
  // `currencyDisplay: "code"` renders "PHP 2,000" instead of "₱2,000":
  // the peso sign has no glyph in the PDF's standard font (see pdfSafe).
  const fmtMoney = (v: unknown) => {
    const amt = Number(v || 0);
    return new Intl.NumberFormat(config.locale, { style: "currency", currency: config.currency, currencyDisplay: "code", maximumFractionDigits: 0 }).format(amt);
  };

  text("Booking Ref:", String(booking.bookingRef || "-"));
  text("Guest:", String(booking.guestName || "-"));
  // Per MRB-09 (2026-08-02, per decision #168): the
  // multi-room receipt. The PDF lists every room in
  // the reservation with its own ref + type +
  // per-stay total. N=1 falls through to the legacy
  // single-room shape (byte-equivalent to pre-MRB-09).
  const rooms = Array.isArray(booking.rooms) ? booking.rooms : null;
  if (rooms && rooms.length > 0) {
    if (booking.reservationRef) {
      text("Reservation Ref:", String(booking.reservationRef));
    }
    text("Rooms:", `${rooms.length} room${rooms.length === 1 ? "" : "s"}`);
    for (const room of rooms) {
      const label = `Room ${room.position || 1} (${String(room.roomType || "Room")})`;
      const value = `${String(room.bookingRef || "-")} · ${String(room.numAdults || 0)} adult${Number(room.numAdults) === 1 ? "" : "s"}, ${String(room.numChildren || 0)} child${Number(room.numChildren) === 1 ? "" : "ren"}${Number(room.extraBedCount) > 0 ? `, ${String(room.extraBedCount)} extra person${Number(room.extraBedCount) === 1 ? "" : "s"}` : ""}${room.hasAnyBreakfast ? " · breakfast" : ""} · ${fmtMoney(Number(room.totalPrice || 0))}`;
      text(label, value, { gap: 5 });
    }
  } else {
    // Per the refactor/room-number-visibility change: only the
    // room type is rendered on the PDF receipt. The room number
    // is intentionally omitted so the document doesn't create a
    // stale expectation if the room is reassigned before check-in.
    text("Room Type:", String(booking.roomName || booking.roomType || "-"));
  }
  text("Check-in:", fmtDate(booking.checkIn));
  text("Check-out:", fmtDate(booking.checkOut));
  text("Nights:", String(booking.numNights || 0));
  // Per EXB-08 (2026-08-01, per decision #156): the
  // email's occupancy line now shows the adult/child
  // split when both fields are present, with the extra
  // bed count appended when the booking has any. Legacy
  // pre-CHD bookings without the split read as a single
  // `numGuests` total (the historical "all guests are
  // adults" shape, byte-equivalent to pre-EXB-08). The
  // split is staff-visible on the receipt PDF too (per
  // the receipt helper), so the email + receipt stay
  // in lockstep.
  {
    const numAdults = Number((booking as any).numAdults);
    const numChildren = Number((booking as any).numChildren);
    const extraBedCount = Number((booking as any).extraBedCount);
    if (Number.isFinite(numAdults) && Number.isFinite(numChildren) && (numAdults > 0 || numChildren > 0)) {
      const guestLine = `Guests: ${numAdults} adult${numAdults === 1 ? "" : "s"} + ${numChildren} child${numChildren === 1 ? "" : "ren"} (${booking.numGuests || 1} total)`;
      text(guestLine, "");
      if (Number.isFinite(extraBedCount) && extraBedCount > 0) {
        text(`Extra persons: ${extraBedCount} (${extraBedCount} × ${fmtMoney((booking as any).extraBedRate)} / person / night)`, "");
      }
    } else {
      text("Guests:", String(booking.numGuests || 1));
    }
  }
  if (booking.source) { text("Source:", String(booking.source)); }

  top += 2;
  ensureSpace(12);
  line(top);
  top += 6;

  // Rate breakdown
  if (booking.rateBreakdown) {
    const bd = booking.rateBreakdown;
    if (Array.isArray(bd.roomLines)) {
      bd.roomLines.forEach((entry: any) => {
        text(entry.label || "Room rate", `${entry.nights || 0} night(s) x ${fmtMoney(entry.nightlyRate)} = ${fmtMoney(entry.subtotal)}`, { gap: 5 });
      });
    }
    if (Array.isArray(bd.addOns)) {
      bd.addOns.forEach((entry: any) => {
        text(entry.label || "Add-on", fmtMoney(entry.amount), { gap: 5 });
      });
    }
    if (Array.isArray(bd.deductions)) {
      bd.deductions.forEach((entry: any) => {
        text(entry.label || "Discount", `-${fmtMoney(entry.amount)}`, { gap: 5 });
      });
    }
  }
  if (booking.appliedPromotion && typeof booking.appliedPromotion === "object") {
    const promo = booking.appliedPromotion;
    const regularSub = Number(promo.regularRoomSubtotal || 0);
    const promoSub = Number(promo.promoRoomSubtotal ?? promo.regularRoomSubtotal ?? 0);
    const promoSavings = Math.max(0, Math.round((regularSub - promoSub) * 100) / 100);
    text("Promotion Applied", String(promo.name || "Promotional Rate"), { gap: 5 });
    if (promoSavings > 0) {
      text("Promo Savings", `Save ${fmtMoney(promoSavings)}`, { gap: 5 });
    }
  }

  top += 2;
  ensureSpace(12);
  line(top);
  top += 6;

  // Total
  text("Total Amount Due:", fmtMoney(booking.totalPrice), { gap: 8, bold: true });

  // Payment info
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  plain(`Payment Method: ${booking.paymentMethod || "-"}`, 5);
  plain(`Status: ${booking.status || "-"}`, 8);

  // Footer
  ensureSpace(12);
  line(top);
  top += 5;
  doc.setFontSize(8);
  doc.setTextColor(128);
  plain(`Generated on ${new Date().toLocaleString(config.locale, { timeZone: config.timezone })}`, 4);
  plain(`Thank you for choosing ${config.brandName}.`, 4);

  return Buffer.from(doc.output("arraybuffer"));
}

// Per `plan/docs/ENV-SETUP.md` and the env-aware URL fix (2026-07-24):
// these resolve to the right environment's apex host so test emails
// sent from the staging deployment link to staging, and emails from
// production link to production. See `lib/siteUrl.ts` for the
// resolution order (SITE_URL override → VERCEL_ENV → `stg.` default).
function siteUrl(path = "") {
  return `${getServerBaseUrl()}${path}`;
}

function adminUrl(path = "") {
  return `${getServerAdminBaseUrl()}${path}`;
}

// Per MRB-09 (2026-08-02, per decision #168): the
// reservation email view. Every guest-facing booking
// email (booking-submitted / payment-confirmed /
// booking-confirmed / checkin-reminder /
// booking-confirmed-with-balance / booking-rescheduled
// / booking-cancelled / receipt PDF) renders a single
// "block" view that lists every room in the reservation
// instead of one room at a time. The view is a synthetic
// object shaped to look like the legacy single-room
// booking (so the existing templates keep working with
// a minimal `bookingRows` tweak) plus a `rooms[]` array
// of per-stay projections that the new code path
// prefers when present.
//
// Build this once per email — pass the reservation
// header + the N child booking docs to
// `buildReservationEmailView` and hand the result to
// `sendBookingTrigger` (or the receipt PDF generator)
// instead of the per-first-child `computedData` shape
// the pre-MRB-09 code paths used. The pre-MRB-09 path
// is preserved: when `reservation` is `null` (a legacy
// single-room booking without a `reservationId`), the
// helper returns `null` and the caller falls through to
// the legacy `bookingRows` rendering.
//
// Per CRL-08 (2026-08-03, per decision #174): when
// the reservation or first child carries a
// `cancellationLiability` snapshot, the email view
// also carries the `liabilityProjection` field —
// the live state + breakdown the cancellation +
// refund-processed templates render. The view
// builder itself stays pure (the heavy I/O +
// state-helper call live in
// `loadReservationEmailViewWithLiability`); the
// projection is passed in by the caller when
// available.

// Per CRL-08 (2026-08-03, per decision #174): the
// liability projection for an email view. Reads
// the stored `cancellationLiability` from the
// cancelled entity (reservation header for
// reservation-scope cancels + new-path N=1,
// booking doc for per-child + legacy null-
// `reservationId` cancels) and the cumulative
// `processedAmount` from the refunds subcollection,
// then runs `computeCancellationLiabilityState` to
// project the live state. The returned object is
// the breakdown the cancellation + refund-processed
// email templates consume.
//
// The helper is `null` when no `cancellationLiability`
// exists (a pre-CRL-07 cancel, or a no-refund cancel
// that omitted the field) OR when the refunds
// subcollection read failed (the caller should treat
// the absence as `processedAmount = 0` — the helper
// `computeCancellationLiabilityState` defaults to a
// safe value when `processedAmount` is missing).
//
// The dual-source read is the same shape the
// `handleAddRefund` + `handleGetCancellationLiability`
// (CRL-07) use. The cumulative is the absolute sum
// of the refund entries (refunds are stored as
// negative amounts on either subcollection per
// CRL-01; the `|abs()|` makes the projection
// consistent with the helper's sign convention).
export async function loadLiabilityProjectionForEmail(params: {
  reservationId?: string | null;
  bookingId: string;
}): Promise<any | null> {
  const reservationId = String(params.reservationId || "").trim();
  const bookingId = String(params.bookingId || "").trim();
  if (!bookingId) return null;
  // The new path: read the reservation header's
  // `cancellationLiability` (the source of truth
  // for reservation-scope cancels + N=1 cancels)
  // and the refunds subcollection. When the
  // reservation has no liability, fall through to
  // the per-booking read (covers per-child cancels
  // inside a multi-room reservation + legacy null-
  // `reservationId` bookings).
  let liability: any = null;
  let refundsRef: FirebaseFirestore.CollectionReference | null = null;
  if (reservationId) {
    const reservationDoc = await adminDb.collection("reservations").doc(reservationId).get();
    if (reservationDoc.exists) {
      liability = (reservationDoc.data() as any)?.cancellationLiability || null;
      if (liability) {
        refundsRef = adminDb.collection("reservations").doc(reservationId).collection("refunds");
      }
    }
  }
  // The per-booking path: legacy null-`reservationId`
  // bookings OR a per-child cancel inside a
  // multi-room reservation (the cancelled child
  // carries the snapshot; the reservation header
  // does not).
  if (!liability) {
    const bookingDoc = await adminDb.collection("bookings").doc(bookingId).get();
    if (bookingDoc.exists) {
      liability = (bookingDoc.data() as any)?.cancellationLiability || null;
    }
    refundsRef = adminDb.collection("bookings").doc(bookingId).collection("payments");
  }
  if (!liability) return null;
  // Read the refunds subcollection. For new
  // reservations the canonical source is
  // `reservations/{id}/refunds/` (the CRL-01
  // dual-write path MRB-04 Phase 2.x shipped). For
  // legacy bookings the refund entries are
  // negative-amount entries on
  // `bookings/{id}/payments/` (the historical
  // CRL-01 convention). The cumulative is the
  // absolute sum so the helper's sign convention
  // matches (refunds are positive numbers in the
  // state machine's `processedAmount`).
  let processedAmount = 0;
  if (refundsRef) {
    try {
      const snap = await refundsRef.get();
      processedAmount = snap.docs.reduce((sum, d) => {
        const amount = Number(d.data()?.amount || 0);
        return sum + Math.abs(amount);
      }, 0);
    } catch (err) {
      // Per CRL-08: the projection is best-effort.
      // A failed refunds read defaults to 0 — the
      // template renders the pending state so the
      // guest still sees an accurate "we owe you"
      // story.
      console.warn("[email] Failed to read refunds subcollection for liability projection:", err);
    }
  }
  // Defer the import to avoid a circular
  // dependency at module load time. The
  // `computeCancellationLiabilityState` helper is
  // a pure function in the shared package.
  const { computeCancellationLiabilityState } = await import("@spark-inn/shared");
  return computeCancellationLiabilityState({ liability, processedAmount });
}

export function buildReservationEmailView(reservation: any, children: any[]): any | null {
  if (!reservation || !Array.isArray(children) || children.length === 0) return null;
  const first = children[0] || {};
  const roomTypeLabels: string[] = children.map((c: any) => String(c.roomName || c.roomType || "Room"));
  // Per MRB-09: aggregate the rate breakdown. The
  // per-stay lines come from each child doc's
  // `rateBreakdown` (per MRB-04, the snapshot is
  // snapshotted at create time per child). The
  // single-room legacy case (N=1) carries the same
  // room lines + addOns + deductions the single-room
  // email used to render.
  const aggregateRoomLines: any[] = [];
  let aggregateAddOns: any[] = [];
  let aggregateDeductions: any[] = [];
  let aggregateSubtotal = 0;
  let aggregateTotal = 0;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    const bd = child.rateBreakdown;
    if (bd && Array.isArray(bd.roomLines)) {
      for (const line of bd.roomLines) {
        aggregateRoomLines.push({
          ...line,
          // Per MRB-09 (decision #168): each room
          // line is prefixed with the room's
          // 1-indexed position so the email
          // reader can match the line to the
          // rooms list above. N=1 stays as
          // "Room 1 — Room rate" (the prefix
          // is always present).
          label: children.length > 1
            ? `Room ${index + 1} — ${line.label || "Room rate"}`
            : (line.label || "Room rate")
        });
      }
    }
    if (bd && Array.isArray(bd.addOns)) {
      // Per BR-03 (2026-10-12, decision #232): the
      // per-date breakfast lines are stored as
      // `BookingRateAdjustmentLine` entries in the
      // child doc's `rateBreakdown.addOns[]`. The
      // reservation-level breakdown writes the
      // per-date lines to the FIRST child (only) so
      // the email view's `addOns.concat(...)` loop
      // below doesn't duplicate them N times for
      // an N-room booking. Legacy per-stay "Breakfast
      // add-on" lines are still concatenated (one
      // per room) for the walk-in modal + older
      // bookings.
      aggregateAddOns = aggregateAddOns.concat(bd.addOns);
    }
    if (bd && Array.isArray(bd.deductions)) {
      aggregateDeductions = aggregateDeductions.concat(bd.deductions);
    }
    aggregateSubtotal += Number(child.totalPrice || 0);
  }
  // The reservation header is the source of truth
  // for the aggregate total (per MRB-04 — the
  // reservation total = the sum of the per-stay
  // allocations). Falls back to the per-children
  // sum for the legacy case where the reservation
  // header is missing.
  aggregateTotal = Number(reservation.totalPrice ?? aggregateSubtotal) || aggregateSubtotal;
  const aggregateRateBreakdown = {
    roomSubtotal: aggregateRoomLines.reduce((sum, line) => sum + Number(line.subtotal || 0), 0),
    addOns: aggregateAddOns,
    deductions: aggregateDeductions,
    roomLines: aggregateRoomLines,
    total: aggregateTotal
  };
  // Per MRB-09: the per-room projections for the
  // email body. Each entry carries the child
  // booking's room + occupancy + pricing. The
  // `reservationPosition` is the 1-indexed position
  // in the reservation (1..N). `lookupToken` is
  // each child's individual token (the per-room
  // lookup URL is still per-child until MRB-10
  // ships the reservation-scope lookup).
  const roomProjections = children.map((child: any, index: number) => ({
    position: index + 1,
    bookingId: String(child.id || child.bookingId || ""),
    bookingRef: String(child.bookingRef || ""),
    lookupToken: String(child.lookupToken || ""),
    roomId: String(child.roomId || ""),
    roomNumber: String(child.roomNumber || ""),
    roomType: String(child.roomType || ""),
    roomName: child.roomName || child.roomType || "",
    // Per MRB-14 (2026-08-03, per decision #180): per-child
    // dates on the room projection. The header's
    // `checkIn` / `checkOut` is the original create-time
    // shared range and may differ from the actual range
    // once a room has been rescheduled; the email's
    // reservation branch reads `actualDateRange` and the
    // per-room `checkIn` / `checkOut` below when the
    // children have diverged.
    checkIn: child.checkIn,
    checkOut: child.checkOut,
    numNights: Number(child.numNights || 0),
    numGuests: Number(child.numGuests || 0),
    numAdults: Number(child.numAdults || 0),
    numChildren: Number(child.numChildren || 0),
    extraBedCount: Number(child.extraBedCount || 0),
    // Per BR-08 (Phase 13 — Breakfast Redesign, decision
    // #238, 2026-10-14): the per-room `breakfastSelections`
    // rich shape + `breakfastTotal` + `hasAnyBreakfast`
    // flag replace the legacy flat-rate `hasBreakfast`
    // boolean. The email reader reads the per-date
    // breakdown from `rateBreakdown.addOns[]` (already
    // populated by BR-03's `buildRateBreakdown`); the
    // `hasAnyBreakfast` flag below drives the per-room
    // "breakfast" pill on the rooms table.
    breakfastSelections: child.breakfastSelections && typeof child.breakfastSelections === "object"
      ? child.breakfastSelections
      : {},
    breakfastTotal: Number(child.breakfastTotal || 0),
    hasAnyBreakfast: child.hasAnyBreakfast === true
      || (child.breakfastSelections && typeof child.breakfastSelections === "object"
        && Object.keys(child.breakfastSelections).length > 0),
    ratePerNight: Number(child.ratePerNight || 0),
    totalPrice: Number(child.totalPrice || 0)
  }));
  return {
    // The legacy single-room shape — kept so the
    // existing templates' top-level fields render
    // the same way they did pre-MRB-09. The legacy
    // `bookingRef` is the first room's ref (so
    // single-room emails stay byte-equivalent);
    // the reservation ref is the new top-level
    // `reservationRef` field.
    bookingRef: first.bookingRef || "",
    guestName: String(reservation.leadGuestName || first.guestName || ""),
    guestEmail: String(reservation.leadGuestEmail || first.guestEmail || ""),
    guestPhone: String(reservation.leadGuestPhone || first.guestPhone || ""),
    roomName: first.roomName || first.roomType || "",
    roomType: first.roomType || "",
    roomNumber: first.roomNumber || "",
    checkIn: reservation.checkIn ?? first.checkIn,
    checkOut: reservation.checkOut ?? first.checkOut,
    numNights: Number(reservation.numNights ?? first.numNights ?? 0),
    totalPrice: aggregateTotal,
    rateBreakdown: aggregateRateBreakdown,
    ...(() => {
      const promoChildren = children.filter(
        (c: any) => c && c.status !== "cancelled" && c.appliedPromotion && typeof c.appliedPromotion === "object"
      );
      if (promoChildren.length === 0) return {};
      const leadPromo = promoChildren[0].appliedPromotion;
      const regularSum = promoChildren.reduce(
        (sum: number, c: any) => sum + Math.max(0, Number(c.appliedPromotion?.regularRoomSubtotal) || 0),
        0
      );
      const promoSum = promoChildren.reduce(
        (sum: number, c: any) =>
          sum + Math.max(0, Number(c.appliedPromotion?.promoRoomSubtotal ?? c.appliedPromotion?.regularRoomSubtotal) || 0),
        0
      );
      return {
        appliedPromotion: {
          ...leadPromo,
          regularRoomSubtotal: Math.round(regularSum * 100) / 100,
          promoRoomSubtotal: Math.round(promoSum * 100) / 100
        }
      };
    })(),
    // Per MRB-09: the new top-level reservation
    // fields. Templates + subject-line pickers
    // check `isReservation || rooms.length > 1`
    // to switch into the multi-room shape.
    reservationRef: String(reservation.reservationRef || ""),
    reservationId: String(reservation.id || ""),
    isReservation: true,
    // Per BAR-02 (2026-08-08, per decision #203): the
    // `activeRoomCount` is no longer read from the
    // reservation header — it is always derived from
    // the children. Pre-BAR-02 the header mirror was
    // maintained transactionally; BAR-02 makes the
    // derivation the canonical answer. `roomCount` was
    // already a derivation over `children.length`.
    roomCount: children.length,
    activeRoomCount: Math.max(
      children.length - children.filter((c) => c.status === "cancelled").length,
      0
    ),
    rooms: roomProjections,
    roomTypeLabels,
    // Per MRB-14 (2026-08-03, per decision #180): the
    // denormalised actual range (MIN of children.checkIn
    // / MAX of children.checkOut) plus the divergent
    // flag. Pre-MRB-14 reservations carry no field
    // (`undefined` here); the email template falls
    // through to the legacy shared-range render
    // (byte-equivalent to pre-MRB-14). The `earliestCheckIn`
    // / `latestCheckOut` are emitted as the original
    // Firestore values (Date | Timestamp | ISO string —
    // whatever the shared `computeReservationActualDateRange`
    // produced) so the template can format them via the
    // existing `formatDate` / `toDate` helpers.
    actualDateRange: reservation.actualDateRange
      ? {
          earliestCheckIn: reservation.actualDateRange.earliestCheckIn,
          latestCheckOut: reservation.actualDateRange.latestCheckOut,
          isDivergent: Boolean(reservation.actualDateRange.isDivergent)
        }
      : null,
    // Per MRB-09: source / corporate context.
    source: reservation.source || first.source || "online",
    isCorporate: reservation.isCorporate === true,
    corporateCode: reservation.corporateCode || first.corporateCode || "",
    companyName: reservation.companyName || first.companyName || "",
    // Status passthrough so the templates can
    // render the same "Payment recorded" / "See
    // you soon" copy as the single-room path.
    status: reservation.paymentStatus || first.status || "pending",
    paymentMethod: reservation.paymentMethod || first.paymentMethod || "",
    // Cancellation metadata (used by the
    // reservation-scope cancel template that
    // MRB-13 will call).
    cancellationReason: first.cancellationReason || "",
    cancellationSource: first.cancellationSource || "",
    // ETR-22: test-run banner metadata. `environmentBanner`
    // reads these to render the test-run callout. Surfaced
    // from the first child (the create transaction stamps
    // them onto each child doc) — reservation-scope views
    // follow the same convention as the legacy single-room
    // shape, so a single template read handles both. Missing
    // on legacy bookings (banner stays off).
    isTestData: first.isTestData === true || reservation.isTestData === true,
    testRunId: String(first.testRunId || reservation.testRunId || ""),
    testRunName: String(first.testRunName || reservation.testRunName || ""),
    testRunEnvironment:
      first.testRunEnvironment === "staging" || first.testRunEnvironment === "production"
        ? first.testRunEnvironment
        : (reservation.testRunEnvironment === "staging" || reservation.testRunEnvironment === "production"
          ? reservation.testRunEnvironment
          : undefined)
  };
}

// Per H2 (hardening batch 2026-06-26): the public
// lookup deep-link carries the per-booking `lookupToken`
// instead of the raw `guestEmail`. The token is random,
// unguessable, and unique per booking so the email
// magic link can authenticate the recipient without
// leaking PII into URLs / browser history / Vercel
// access logs.
//
// Per #209 (RFO-01 reservation-lookup surface, 2026-08-10):
// when the email is reservation-scope (N>1 rooms, the
// view carries `reservationRef` + `guestEmail` from the
// reservation header), the deep link uses the R- ref +
// the lead guest email so the guest can paste the public
// identifier from the email subject into /my-booking
// without the magic link. The N=1 path keeps the
// `?ref=<SI>&token=<token>` shape byte-equivalent (the
// existing magic link still works for single rooms).
// The server's `handleLookupBooking` accepts both shapes
// — the email-second-factor gate is the same (the lead
// guest's email for reservations, the booking's email
// for single rooms).
function lookupUrl(booking: any) {
  const reservationRef = String(booking.reservationRef || "").trim();
  const leadGuestEmail = String(booking.guestEmail || "").trim();
  if (reservationRef && leadGuestEmail) {
    return siteUrl(
      `/my-booking?reservationRef=${encodeURIComponent(reservationRef)}&email=${encodeURIComponent(leadGuestEmail.toLowerCase())}`
    );
  }
  const ref = encodeURIComponent(booking.bookingRef || "");
  const token = encodeURIComponent(booking.lookupToken || "");
  if (!ref || !token) return siteUrl("/my-booking");
  return siteUrl(`/my-booking?ref=${ref}&token=${token}`);
}

function addressLine() {
  return contactForRender().address;
}

// ─── HC-01 (decision #328): the hotel's CONTACT details ─────────────
//
// ONE source of truth: `settings/hotelConfig` — the document the
// admin edits in Settings → Hotel Info. `hotel.config.ts` is the
// DEPLOY-TIME FALLBACK, used only for a field the runtime document
// does not carry. Before this change the emails read `hotel.config.ts`
// directly, so a hotel that corrected its phone number in the admin
// app still emailed guests the OLD number while the website showed the
// new one.
//
// THE RENDER CONTEXT
// ------------------
// The email templates are SYNCHRONOUS, so the resolved contact cannot
// be awaited inside them. It is carried in a module-scoped context
// that `renderWithContact` sets and clears inside ONE synchronous
// block. Because that block contains no `await`, two email triggers
// running concurrently (the resend path fans out with `Promise.all`)
// can never observe each other's contact.
let renderContact: HotelContact | null = null;

/** The deploy-time fallback — used when no contact has been resolved yet. */
const DEPLOY_TIME_CONTACT = resolveHotelContact(null, config);

/** The contact the current render should use. */
function contactForRender(): HotelContact {
  return renderContact ?? DEPLOY_TIME_CONTACT;
}

/**
 * Sets the contact render context and returns a function that
 * restores the previous one. Used where the render is not a single
 * expression — the preview handler's switch can `return` from inside
 * the render, so it needs the `try / finally` shape rather than a
 * callback.
 */
function beginContactRender(contact: HotelContact): () => void {
  const previous = renderContact;
  renderContact = contact;
  return () => {
    renderContact = previous;
  };
}

/**
 * Builds `build()` with `contact` as the render context. The context
 * is restored afterwards, so a nested / concurrent render is safe.
 */
function renderWithContact<T>(contact: HotelContact, build: () => T): T {
  const restore = beginContactRender(contact);
  try {
    return build();
  } finally {
    restore();
  }
}

function brandLogoUrl() {
  return siteUrl(`/brand/${encodeURIComponent(config.logos.white)}`);
}

function toDate(value: any): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value.toDate === "function") return value.toDate();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDate(value: any) {
  const date = toDate(value);
  if (!date) return "Not set";
  return new Intl.DateTimeFormat(config.locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: config.timezone
  }).format(date);
}

function formatMoney(value: unknown) {
  const amount = Number(value || 0);
  return new Intl.NumberFormat(config.locale, {
    style: "currency",
    currency: config.currency,
    maximumFractionDigits: 0
  }).format(amount);
}

function row(label: string, value: unknown) {
  return `
    <tr>
      <td class="row-label" style="padding: 10px 0; color: #6b7280; font-size: 14px;">${escapeHtml(label)}</td>
      <td class="row-value" style="padding: 10px 0; color: #111827; font-size: 14px; font-weight: 700; text-align: right;">${escapeHtml(value)}</td>
    </tr>
  `;
}

function rowHtml(label: string, rawHtmlValue: string) {
  return `
    <tr>
      <td class="row-label" style="padding: 10px 0; color: #6b7280; font-size: 14px;">${escapeHtml(label)}</td>
      <td class="row-value" style="padding: 10px 0; color: #111827; font-size: 14px; font-weight: 700; text-align: right;">${rawHtmlValue}</td>
    </tr>
  `;
}

function rateBreakdownRows(booking: any) {
  const breakdown = booking.rateBreakdown;
  if (!breakdown || !Array.isArray(breakdown.roomLines) || breakdown.roomLines.length === 0) return "";
  const roomRows = breakdown.roomLines.map((line: any) =>
    row(
      line.label || "Room rate",
      `${Number(line.nights || 0)} night(s) x ${formatMoney(line.nightlyRate)} = ${formatMoney(line.subtotal)}`
    )
  ).join("");
  const addOnRows = Array.isArray(breakdown.addOns)
    ? breakdown.addOns.map((line: any) => row(line.label || "Add-on", formatMoney(line.amount))).join("")
    : "";
  const deductionRows = Array.isArray(breakdown.deductions)
    ? breakdown.deductions.map((line: any) => row(line.label || "Discount", `-${formatMoney(line.amount)}`)).join("")
    : "";
  const promoObj = booking.appliedPromotion && typeof booking.appliedPromotion === "object" ? booking.appliedPromotion : null;
  const promoSavings = promoObj
    ? Math.max(
        0,
        Math.round(
          (Number(promoObj.regularRoomSubtotal || 0) -
            Number(promoObj.promoRoomSubtotal ?? promoObj.regularRoomSubtotal ?? 0)) *
            100
        ) / 100
      )
    : 0;
  const promoRow = promoObj
    ? row(
        "Promotion Applied",
        promoSavings > 0
          ? `${String(promoObj.name || "Promotional Rate")} (Save ${formatMoney(promoSavings)})`
          : String(promoObj.name || "Promotional Rate")
      )
    : "";
  return `
    ${promoRow}
    ${roomRows}
    ${addOnRows}
    ${deductionRows}
  `;
}

function bookingRows(booking: any) {
  // Per the refactor/room-number-visibility change: room
  // number is intentionally omitted from guest emails so
  // the assignment shown at booking time doesn't create a
  // stale expectation if the front desk reshuffles rooms
  // before check-in. The friendly room name (or type code
  // as a fallback) is still surfaced so the email reads
  // "Room: Deluxe Sea View" rather than "Room: —".
  //
  // Per MRB-09 (2026-08-02, per decision #168): the
  // multi-room path. When the booking view is a
  // reservation (the `rooms[]` array is present and
  // has more than one entry), the table lists every
  // room with its own ref + type + per-stay total.
  // N=1 falls through to the legacy single-room
  // shape (byte-equivalent to pre-MRB-09).
  const rooms = Array.isArray(booking.rooms) ? booking.rooms : null;
  const isReservation = rooms && rooms.length > 0;
  if (isReservation) {
    // The reservation header is the source of truth
    // for the lead guest + dates + nights. The
    // per-room list reads the rooms[] array.
    //
    // Per MRB-14 (2026-08-03, per decision #180):
    // when the children's per-child dates have
    // diverged from the header's original shared
    // range (`actualDateRange.isDivergent === true`),
    // the email surfaces the actual range +
    // "(varies by room)" and renders per-room dates
    // in the rooms table. Pre-MRB-14 reservations
    // carry no `actualDateRange` and fall through
    // to the legacy shared-range render — the
    // guest sees the original create-time range
    // just as before.
    const actualRange = booking.actualDateRange;
    const isDivergent = Boolean(actualRange && actualRange.isDivergent);
    const roomsTable = `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${rooms.map((room: any) => {
          // Per-room dates: when divergent, show the
          // child's own checkIn / checkOut; otherwise
          // the room line stays compact (header
          // dates apply to all rooms).
          const roomDatesSuffix = isDivergent && room.checkIn && room.checkOut
            ? ` · ${formatDate(room.checkIn)} → ${formatDate(room.checkOut)}`
            : "";
          return row(`Room ${room.position || 1} (${escapeHtml(String(room.roomType || "Room"))})`,
            room.bookingRef
              ? `${escapeHtml(String(room.bookingRef))} · ${escapeHtml(String(room.numAdults || 0))} adult${Number(room.numAdults) === 1 ? "" : "s"}${Number(room.numChildren) > 0 ? `, ${Number(room.numChildren)} child${Number(room.numChildren) === 1 ? "" : "ren"}` : ""}${Number(room.extraBedCount) > 0 ? `, ${Number(room.extraBedCount)} extra person${Number(room.extraBedCount) === 1 ? "" : "s"}` : ""}${room.hasAnyBreakfast ? " · breakfast" : ""} · ${formatMoney(Number(room.totalPrice || 0))}${roomDatesSuffix}`
              : `${escapeHtml(String(room.numAdults || 0))} adult${Number(room.numAdults) === 1 ? "" : "s"}${Number(room.numChildren) > 0 ? `, ${Number(room.numChildren)} child${Number(room.numChildren) === 1 ? "" : "ren"}` : ""}${Number(room.extraBedCount) > 0 ? `, ${Number(room.extraBedCount)} extra person${Number(room.extraBedCount) === 1 ? "" : "s"}` : ""}${room.hasAnyBreakfast ? " · breakfast" : ""} · ${formatMoney(Number(room.totalPrice || 0))}${roomDatesSuffix}`
          );
        }).join("")}
      </table>
    `;
    const checkInValue = isDivergent && actualRange.earliestCheckIn
      ? `${formatDate(actualRange.earliestCheckIn)} from ${config.checkInTime || "14:00"} (varies by room)`
      : `${formatDate(booking.checkIn)} from ${config.checkInTime || "14:00"}`;
    const checkOutValue = isDivergent && actualRange.latestCheckOut
      ? `${formatDate(actualRange.latestCheckOut)} by ${config.checkOutTime || "12:00"} (varies by room)`
      : `${formatDate(booking.checkOut)} by ${config.checkOutTime || "12:00"}`;
    return `
      ${booking.reservationRef ? row("Reservation reference", booking.reservationRef) : ""}
      ${row("Guest", booking.guestName)}
      ${row("Rooms", `${rooms.length} room${rooms.length === 1 ? "" : "s"}`)}
      ${roomsTable}
      ${row("Check-in", checkInValue)}
      ${row("Check-out", checkOutValue)}
      ${row("Nights", `${booking.numNights || 0} night(s)`)}
      ${row("Total", formatMoney(booking.totalPrice))}
    `;
  }
  const roomLabel = booking.roomName || booking.roomType || "Not set";
  return `
    ${row("Booking reference", booking.bookingRef)}
    ${row("Guest", booking.guestName)}
    ${row("Room type", roomLabel)}
    ${row("Check-in", `${formatDate(booking.checkIn)} from ${config.checkInTime || "14:00"}`)}
    ${row("Check-out", `${formatDate(booking.checkOut)} by ${config.checkOutTime || "12:00"}`)}
    ${row("Nights", `${booking.numNights || 0} night(s)`)}
    ${rateBreakdownRows(booking)}
    ${row("Total", formatMoney(booking.totalPrice))}
  `;
}

function card(title: string, body: string) {
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse; margin: 22px 0; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 14px;">
      <tr>
        <td style="padding: 18px 18px 6px;">
          <h3 style="margin: 0; color: #111827; font-size: 16px; line-height: 1.3;">${escapeHtml(title)}</h3>
        </td>
      </tr>
      <tr>
        <td style="padding: 4px 18px 18px;">
          ${body}
        </td>
      </tr>
    </table>
  `;
}

function callout(tone: "warm" | "green" | "red", title: string, body: string) {
  const tones = {
    warm: { bg: config.colors.primaryLight, border: config.colors.primary, title: config.colors.primaryDark },
    green: { bg: "#ecfdf5", border: "#16a34a", title: "#166534" },
    red: { bg: "#fef2f2", border: "#dc2626", title: "#991b1b" }
  };
  const toneValues = tones[tone];
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse; margin: 22px 0; background: ${toneValues.bg}; border-left: 4px solid ${toneValues.border}; border-radius: 12px;">
      <tr>
        <td style="padding: 16px 18px;">
          <p style="margin: 0 0 6px; color: ${toneValues.title}; font-weight: 800; font-size: 14px;">${escapeHtml(title)}</p>
          <p style="margin: 0; color: #374151; font-size: 14px; line-height: 1.6;">${body}</p>
        </td>
      </tr>
    </table>
  `;
}

// ETR-22: the `environmentBanner` + `environmentBannerFromBooking`
// helpers live in `./email-banner` (imported at the top of this
// file). They were extracted so tests can import them without
// pulling in firebase-admin / resend / jsPDF. The per-template
// `bannerHtml: environmentBannerFromBooking(booking)` lines
// below are the only consumer side.

function emailLayout(options: {
  preheader: string;
  eyebrow: string;
  title: string;
  intro: string;
  body: string;
  ctaLabel?: string;
  ctaUrl?: string;
  // ETR-22: optional banner block rendered at the top of the
  // white content card, just below the dark hero header.
  // Templates pass `environmentBanner({...})`; passing `""`
  // (or omitting the option) renders no banner.
  bannerHtml?: string;
}) {
  const primary = config.colors.primary;
  const sidebar = config.colors.sidebar;
  // Per HC-01 (decision #328): the footer contact block comes from the
  // resolved contact (runtime `settings/hotelConfig` first, deploy-time
  // fallback second) — never from `hotel.config.ts` directly.
  const contact = contactForRender();
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(options.title)}</title>
    <style>
      @media only screen and (max-width: 640px) {
        .outer { padding: 16px 10px !important; }
        .container { width: 100% !important; border-radius: 18px !important; }
        .hero { padding: 24px 18px !important; }
        .content { padding: 24px 18px !important; }
        .title { font-size: 26px !important; }
        .row-label, .row-value { display: block !important; width: 100% !important; text-align: left !important; }
        .row-value { padding-top: 0 !important; }
        .button { display: block !important; text-align: center !important; }
      }
    </style>
  </head>
  <body style="margin: 0; padding: 0; background: #f6f2ec; font-family: Inter, Arial, sans-serif; color: #111827;">
    <div style="display: none; max-height: 0; overflow: hidden; opacity: 0;">${escapeHtml(options.preheader)}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" class="outer" style="border-collapse: collapse; background: #f6f2ec; padding: 28px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="640" cellspacing="0" cellpadding="0" class="container" style="border-collapse: collapse; width: 640px; max-width: 640px; background: #ffffff; border-radius: 24px; overflow: hidden; box-shadow: 0 18px 50px rgba(17, 24, 39, 0.10);">
            <tr>
              <td class="hero" style="background: ${sidebar}; padding: 30px 34px;">
                <img src="${brandLogoUrl()}" width="168" alt="${escapeHtml(config.brandName)}" style="display: block; max-width: 168px; height: auto; margin: 0 0 28px;">
                <p style="margin: 0 0 10px; color: ${primary}; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 800;">${escapeHtml(options.eyebrow)}</p>
                <h1 class="title" style="margin: 0; color: #ffffff; font-size: 34px; line-height: 1.12; letter-spacing: 0; font-weight: 800;">${escapeHtml(options.title)}</h1>
              </td>
            </tr>
            <tr>
              <td class="content" style="padding: 32px 34px 28px;">
                ${options.bannerHtml || ""}
                <p style="margin: 0 0 18px; color: #374151; font-size: 16px; line-height: 1.7;">${options.intro}</p>
                ${options.body}
                ${
                  options.ctaLabel && options.ctaUrl
                    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin: 28px 0 10px;">
                        <tr>
                          <td>
                            <a class="button" href="${escapeHtml(options.ctaUrl)}" style="background: ${primary}; color: #ffffff; text-decoration: none; font-size: 15px; line-height: 1; font-weight: 800; padding: 15px 20px; border-radius: 8px; display: inline-block;">${escapeHtml(options.ctaLabel)}</a>
                          </td>
                        </tr>
                      </table>`
                    : ""
                }
                <p style="margin: 28px 0 0; color: #6b7280; font-size: 13px; line-height: 1.6;">
                  ${escapeHtml(contact.address)}<br>
                  Front desk: <a href="tel:${escapeHtml(contact.frontDeskPhone)}" style="color: ${primary}; text-decoration: none;">${escapeHtml(contact.frontDeskPhone)}</a><br>
                  Support: <a href="mailto:${escapeHtml(contact.supportEmail)}" style="color: ${primary}; text-decoration: none;">${escapeHtml(contact.supportEmail)}</a>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function sendEmail(
  to: string,
  subject: string,
  html: string,
  attachments?: Array<{ filename: string; content: Buffer }>,
  // ETR-22.10: subject-line prefix state. Mirrors the
  // booking view's test-run fields; staging is auto-detected
  // inside `subjectPrefix` via `isStagingProject()`. When
  // omitted (the default), no prefix is added — callers that
  // don't carry a booking view (voucher / verification /
  // store-order templates) just get the staging prefix when
  // the deployment is staging.
  banner?: { isTestData?: boolean; testRunName?: string; testRunEnvironment?: string }
) {
  // Per Spark Rewards audit 2026-07-18 LOW-7: the send-skip guard
  // covers BOTH the @example.invalid placeholder (used by the
  // early "unverified email" test path) and the @invalid
  // placeholder (used by the RA 10173 erasure path — anonymized
  // bookings get `guestEmail: "erased@invalid"` from
  // `handleEraseMemberAccount` in members.ts). Without this
  // match, a stray email trigger against an erased booking would
  // attempt delivery to `erased@invalid` and bounce at Resend
  // instead of being cleanly skipped. The `@example.invalid`
  // match is preserved for backward compat with any test fixtures
  // that pre-date the audit.
  // QA / staging credit-saving switch: honours both Settings → Environment Testing
  // (`settings/hotelConfig.outboundEmailsEnabled === false`) and the
  // `DISABLE_OUTBOUND_EMAILS=true` env override. Skips Resend cleanly without
  // writing to `failed_emails` DLQ and never logs recipient PII.
  if (!(await loadOutboundEmailsEnabled())) {
    console.log("Skipping outbound email send (outbound emails disabled).");
    return;
  }

  const trimmed = typeof to === "string" ? to.trim().toLowerCase() : "";
  if (trimmed.endsWith("@example.invalid") || trimmed.endsWith("@invalid")) {
    console.log("Skipping email send to placeholder address.");
    return;
  }
  // ETR-22.10: prepend the environment subject prefix when
  // the deployment is staging OR when the booking view marks
  // a test-run. Subject + DLQ entry both carry the prefixed
  // string so the failed-emails row stays consistent with
  // what the recipient would have seen if delivery had
  // succeeded.
  const prefix = subjectPrefix({
    isTestData: banner?.isTestData === true
  });
  const finalSubject = prefix + subject;
  // Per #11 (operator-reported 2026-08-20, tracked in
  // `plan/project/ROADMAP.md §Open Operator-Reported Bugs → #11`):
  // the pre-#11 `resend.emails.send` call was unguarded — any
  // Resend API error (timeout, 5xx, network reset) threw
  // uncaught, the outer try/catch at every trigger site just
  // `console.error`'d + continued, and the desk had no way
  // to know the email failed. #11 wraps the call in a
  // try/catch that writes to a new `failed_emails` Firestore
  // collection so the staff dashboard can surface a banner
  // + the operator can audit + retry. The `bookingId` +
  // `action` come from the caller-side `sendBookingTrigger`
  // (which writes the canonical DLQ entry below); this
  // `sendEmail`-level write captures the recipient + subject
  // + raw error for any future caller that doesn't go
  // through the trigger orchestrator.
  try {
    // Per HC-01 (decision #328): the reply-to address is the hotel's
    // runtime SUPPORT email (`settings/hotelConfig.supportEmail`), not
    // the deploy-time placeholder. The Resend SENDER identity stays
    // env-driven (`RESEND_FROM_EMAIL`) — that is a different concern
    // from the contact details the guest sees.
    const replyToAddress = await loadEmailReplyTo();
    await resend.emails.send({
      from: FROM_EMAIL,
      to,
      subject: finalSubject,
      html,
      replyTo: replyToAddress,
      attachments
    });
  } catch (error: any) {
    // Best-effort DLQ write — the failure is the
    // thing we want to surface, so we don't want
    // the DLQ write itself to crash the request.
    try {
      await adminDb.collection("failed_emails").add({
        recipient: to,
        subject: finalSubject,
        error: typeof error?.message === "string" ? error.message : String(error),
        lastAttemptAt: new Date(),
        retryCount: 0
      });
    } catch (dlqErr) {
      console.error("[#11] failed to write failed_emails DLQ row:", dlqErr);
    }
    // Re-throw so the caller can surface the
    // failure in its own response shape (the
    // post-#11 `{ emailQueued: false }` banner).
    throw error;
  }
}

async function findBooking(req: VercelRequest, options: { requireGuestMatch: boolean }) {
  const { bookingId, bookingRef, guestEmail } = req.body || {};
  let snapshot: any = null;
  const user = (req as any).user || {};

  if (bookingId) {
    const doc = await adminDb.collection("bookings").doc(String(bookingId)).get();
    if (!doc.exists) return null;
    snapshot = doc;
  } else if (bookingRef) {
    const trimmed = String(bookingRef).trim();
    let query: any;
    // Per RPT-16 (P1 security fix, 2026-10-22): the
    // reservation-ref branch below must enforce the SAME guest
    // credential as the `SI-…` branch further down.
    //
    // THE DEFECT (pre-fix): the `RESERVATION_REF_REGEX` branch
    // queried the `reservations` collection by `reservationRef`
    // with NO guest-email filter at all, and the post-resolution
    // guard only ran the guest-email check for `bookingId`
    // payloads. So an UNAUTHENTICATED caller holding an
    // enumerable `R-YYYYMMDD-NNNNN` ref could (a) resolve the
    // booking, (b) fire the guest-facing `booking-submitted` /
    // `booking-cancelled` emails, and (c) use the 400-vs-404
    // response difference as an enumeration oracle (the `SI-…`
    // branch answered 400 "Booking reference and guest email
    // are required." when the email was missing).
    //
    // THE FIX: hoist the credential gate so it covers BOTH ref
    // shapes, using the byte-identical error string the `SI-…`
    // branch uses so the two branches stay indistinguishable to
    // the caller (same status code, same message). The email
    // comparison is case-insensitive + trimmed, matching the
    // existing convention in the post-resolution guard at the
    // bottom of this function.
    const isReservationRef = RESERVATION_REF_REGEX.test(trimmed);
    const requiresGuestEmail = options.requireGuestMatch && !user.uid;
    if (requiresGuestEmail && !guestEmail) {
      throw new Error("Booking reference and guest email are required.");
    }
    // Per EC-02b (operator-reported 2026-08-21): post-MRB-01
    // bookings (decision #159) carry a `reservationRef`
    // (`R-YYYYMMDD-NNNNN`) rather than a per-child
    // `bookingRef`. The booking-create response on the
    // success URL carries `result.data.reservationRef ||
    // result.data.bookingRef` (see `BookingPage.tsx:1587`)
    // and the BookingConfirmPage POSTs that string to
    // /api/email. Without the reservationRef branch below
    // the lookup returns 0 rows → 404 "Booking not found."
    // for every post-MRB-01 booking. The fix: detect the
    // `R-…` shape via RESERVATION_REF_REGEX, query the
    // `reservations` collection, pick the LEAD child
    // (reservationPosition === 1) — the canonical anchor
    // for the rest of the system (per the per-reservation
    // "anchor" pattern at email.ts:2200+ for the
    // checkin-reminder cron, and the
    // `resolveBookingForLink` helper at members.ts:816
    // that the MED-3 G1 fix added for the same wire shape).
    if (isReservationRef) {
      const reservationSnap = await adminDb
        .collection("reservations")
        .where("reservationRef", "==", trimmed)
        .limit(1)
        .get();
      if (reservationSnap.empty) return null;
      const reservationDoc = reservationSnap.docs[0];
      // Lead booking = first child by `reservationPosition`
      // ascending. Some legacy reservations might be missing
      // `reservationPosition`; `orderBy` is robust to missing
      // fields (Firestore puts them last by default) but we
      // also filter to position === 1 so a mid-position child
      // can never be the anchor. Falls back to the first child
      // by `createdAt` if no child has position === 1 (a
      // defensive shape for any post-MRB-01 reservation that
      // somehow shipped without the position field).
      const childrenSnap = await adminDb
        .collection("bookings")
        .where("reservationId", "==", reservationDoc.id)
        .orderBy("reservationPosition", "asc")
        .limit(1)
        .get();
      if (childrenSnap.empty) {
        // No reservationPosition — fall back to createdAt
        // ascending (oldest = lead by convention).
        const fallbackSnap = await adminDb
          .collection("bookings")
          .where("reservationId", "==", reservationDoc.id)
          .orderBy("createdAt", "asc")
          .limit(1)
          .get();
        if (fallbackSnap.empty) return null;
        snapshot = fallbackSnap.docs[0];
      } else {
        snapshot = childrenSnap.docs[0];
      }
      // Per RPT-16 (2026-10-22): the reservation-ref branch's
      // credential check — the equivalent of the `SI-…` branch's
      // `where("guestEmail", "==", …)` filter. Firestore has no
      // case-insensitive equality query, so the comparison runs
      // after the lead child is resolved (the lead child always
      // carries the booking's `guestEmail`, lowercased + trimmed
      // on write per SEV-1 #4). A mismatch returns `null` — the
      // same 404 "Booking not found." the `SI-…` branch returns
      // for a wrong email, so the two branches are
      // indistinguishable to the caller.
      if (requiresGuestEmail) {
        const bookingEmail = String((snapshot.data() as any)?.guestEmail || "")
          .trim()
          .toLowerCase();
        const providedEmail = String(guestEmail).trim().toLowerCase();
        if (bookingEmail !== providedEmail) return null;
      }
    } else {
      // Per RPT-16 follow-on (2026-10-22): the `SI-…` branch now
      // compares the guest email the SAME WAY the `R-…` branch does —
      // case-insensitively and trimmed.
      //
      // The two branches were asymmetric. Firestore has no
      // case-insensitive equality query, so the `SI-…` branch pushed
      // the email into the query as
      // `where("guestEmail", "==", guestEmail)` — CASE-SENSITIVE —
      // while the stored `guestEmail` is lowercased + trimmed on write
      // (SEV-1 #4). A guest who typed `Maria@Example.com` therefore
      // got a 404 on an `SI-…` ref but a 200 on an `R-…` ref.
      //
      // The fix resolves the booking by its (unique) reference and
      // compares the email in memory, exactly like the `R-…` branch.
      // A mismatch still returns `null` — the same 404 "Booking not
      // found." — so nothing is disclosed and there is no enumeration
      // oracle either way.
      const needsEmail = Boolean(options.requireGuestMatch && !user.uid);
      if (needsEmail && !guestEmail) {
        throw new Error("Booking reference and guest email are required.");
      }
      query = adminDb.collection("bookings").where("bookingRef", "==", trimmed).limit(1);
      const results = await query.get();
      if (results.empty) return null;
      snapshot = results.docs[0];
      if (needsEmail) {
        const bookingEmail = String((snapshot.data() as any)?.guestEmail || "")
          .trim()
          .toLowerCase();
        const providedEmail = String(guestEmail).trim().toLowerCase();
        if (bookingEmail !== providedEmail) return null;
      }
    }
  } else {
    throw new Error("Booking ID or booking reference is required.");
  }

  const booking = { id: snapshot.id, ...snapshot.data() };
  if (options.requireGuestMatch && user.uid) {
    // Per Spark Rewards audit 2026-07-18 HIGH-1: the email-claim
    // match in findBooking must require `email_verified === true`.
    // The `memberId` match below is always safe (the attacker
    // would need their own uid, which they already have). This is
    // a defensive second line — the router-level gate in
    // `apiRouter.ts` already rejects unverified users for the
    // early-checkin-request path, but pinning the gate at the call
    // site defends against any future caller that bypasses the
    // router-level check.
    const emailMatches =
      user.email_verified === true &&
      user.email &&
      String((booking as any).guestEmail || "").trim().toLowerCase() === String(user.email).trim().toLowerCase();
    const memberMatches = String((booking as any).memberId || "") === String(user.uid);
    if (!emailMatches && !memberMatches) {
      return null;
    }
  } else if (options.requireGuestMatch && bookingId) {
    if (!guestEmail) {
      throw new Error("Guest email is required.");
    }
    if (String((booking as any).guestEmail || "").toLowerCase() !== String(guestEmail).trim().toLowerCase()) {
      return null;
    }
  }

  return booking;
}

function bookingSubmittedEmail(booking: any) {
  const paymentNote =
    booking.paymentMethod === "pay-at-hotel"
      ? "Your stay request is queued for review. Payment is due upon arrival once your booking is accepted."
      : "Your uploaded payment proof is queued for manual verification. We will send a final confirmation after review.";

  return emailLayout({
    preheader: `We received booking request ${booking.bookingRef}.`,
    eyebrow: "Booking received",
    title: "Your stay request is under review",
    intro: `Dear ${escapeHtml(booking.guestName)}, thank you for choosing <strong>${escapeHtml(config.brandName)}</strong>. We received your booking request and our front desk team is reviewing the details.`,
    body: `
      ${callout("warm", "Manual review in progress", escapeHtml(paymentNote))}
      ${card("Reservation details", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}</table>`)}
      <p style="margin: 0; color: #4b5563; font-size: 14px; line-height: 1.7;">You can check the latest status any time using your booking reference and email address.</p>
    `,
    ctaLabel: "Check booking status",
    ctaUrl: lookupUrl(booking),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

// Per ECE-01 (2026-07-24, plan/project/ROADMAP.md §ECE-01): the
// payment-confirmed email may include a "House rules" card sourced
// from `settings.websiteContent.houseRules` so the guest arrives
// knowing the property's expectations. Omitted entirely when the
// setting is blank — no empty card, no fallback copy. Loaded by
// `sendBookingTrigger` from Firestore; the preview handler accepts
// it from the request body so staff can sanity-check the email.
//
// Per ECE-02 (2026-07-26, decision #139): the same card now also
// appends to `booking-confirmed` + `checkin-reminder` so the
// guest sees the rules at every "you're arriving soon" touchpoint
// (payment → confirmed → day-before reminder), not just at
// payment. The card block + render is identical across all three
// templates so the staff-owned copy is single-sourced from
// `settings.websiteContent.houseRules`.
function houseRulesCard(houseRules?: string | null): string {
  const trimmedRules = typeof houseRules === "string" ? houseRules.trim() : "";
  if (!trimmedRules) return "";
  return card(
    "House rules",
    `<p style="margin: 0; color: #374151; font-size: 14px; line-height: 1.7; white-space: pre-wrap;">${escapeHtml(trimmedRules)}</p>`
  );
}

// Per HC-02 (decision #329, 2026-11-20): the house rules may quote the
// hotel's check-in / check-out times by TOKEN (`{{checkInTime}}` /
// `{{checkOutTime}}`). The times live on `settings/hotelConfig` — the
// same document the booking Step 2 arrival-time dropdown reads — so
// the rules are resolved against the LIVE values before they render.
//
// Without this, the house-rules prose carried its own hand-typed times
// and could contradict the booking flow (it already did: the email
// said check-out 12:00 PM while `hotelConfig.checkOutTime` said 11:00).
//
// THIS HELPER IS THE SINGLE RESOLUTION POINT for the email layer: the
// live send path and the staff preview both call it, so the preview
// can never show a different house-rules block than the guest gets.
async function resolveHouseRulesTimes(houseRules: string | null): Promise<string | null> {
  if (!houseRules) return houseRules;
  return interpolateHotelTimes(houseRules, await loadHotelTimes());
}

function paymentConfirmedEmail(booking: any, houseRules?: string | null) {
  return emailLayout({
    preheader: `Payment received for booking ${booking.bookingRef}.`,
    eyebrow: "Payment verified",
    title: "Your payment has been confirmed",
    intro: `Dear ${escapeHtml(booking.guestName)}, we have verified the payment for your stay at <strong>${escapeHtml(config.brandName)}</strong>.`,
    body: `
      ${callout("green", "Payment recorded", "Your reservation is one step closer to final confirmation. We will send a separate booking confirmation once the front desk completes the final review.")}
      ${card("Payment and stay summary", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}${row("Payment method", booking.paymentMethod)}</table>`)}
      ${houseRulesCard(houseRules)}
    `,
    ctaLabel: "View booking",
    ctaUrl: lookupUrl(booking),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

function bookingConfirmedEmail(booking: any, houseRules?: string | null) {
  return emailLayout({
    preheader: `Booking ${booking.bookingRef} is confirmed.`,
    eyebrow: "Booking confirmed",
    title: "Your room is ready on our calendar",
    intro: `Dear ${escapeHtml(booking.guestName)}, your reservation at <strong>${escapeHtml(config.brandName)}</strong> is now confirmed. We are looking forward to welcoming you.`,
    body: `
      ${callout("green", "See you soon", `Check-in starts at ${escapeHtml(config.checkInTime || "14:00")}. Please bring a valid government ID and your booking reference.`)}
      ${card("Confirmed stay", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}</table>`)}
      ${houseRulesCard(houseRules)}
    `,
    ctaLabel: "Review booking details",
    ctaUrl: lookupUrl(booking),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

// Per CWB-02 / decision #122 (2026-07-23): confirmation email
// variant sent when staff confirm a `payment-uploaded` booking
// with a positive balance. Includes the original balance + the
// staff reason so the guest arrives knowing what to settle at
// check-in. Room number is intentionally omitted (booking is
// not yet `checked-in` per the room-number-visibility rule).
function bookingConfirmedWithBalanceEmail(booking: any, balance: number, reason: string) {
  const safeBalance = Number.isFinite(balance) ? Math.max(Number(balance), 0) : 0;
  const safeReason = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
  const reasonBlock = safeReason
    ? `<p style="margin: 12px 0 0; color: #4b5563; font-size: 14px; line-height: 1.7;"><strong>Reason from our team:</strong> ${escapeHtml(safeReason)}</p>`
    : "";
  return emailLayout({
    preheader: `Booking ${booking.bookingRef} is confirmed. ₱${safeBalance.toLocaleString("en-PH")} to settle at check-in.`,
    eyebrow: "Booking confirmed — balance due",
    title: "Your room is ready on our calendar",
    intro: `Dear ${escapeHtml(booking.guestName)}, your reservation at <strong>${escapeHtml(config.brandName)}</strong> is now confirmed. We are looking forward to welcoming you.`,
    body: `
      ${callout("warm", "Balance to settle at check-in", `A balance of <strong>${escapeHtml(formatMoney(safeBalance))}</strong> remains and will be collected when you arrive.${reasonBlock}`)}
      ${callout("green", "See you soon", `Check-in starts at ${escapeHtml(config.checkInTime || "14:00")}. Please bring a valid government ID and your booking reference.`)}
      ${card("Confirmed stay", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}</table>`)}
    `,
    ctaLabel: "Review booking details",
    ctaUrl: lookupUrl(booking),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

function bookingRescheduledEmail(booking: any) {
  return emailLayout({
    preheader: `Your reservation ${booking.bookingRef} has been updated.`,
    eyebrow: "Reservation updated",
    title: "Your booking dates or room have changed",
    intro: `Dear ${escapeHtml(booking.guestName)}, your reservation at <strong>${escapeHtml(config.brandName)}</strong> has been updated by the front desk.`,
    body: `
      ${callout("green", "Rescheduled details", `Your dates or room have been updated. The details below reflect your active booking.`)}
      ${card("Updated reservation", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}</table>`)}
    `,
    ctaLabel: "Review booking details",
    ctaUrl: lookupUrl(booking),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

function checkinReminderEmail(booking: any, houseRules?: string | null) {
  return emailLayout({
    preheader: `Your ${config.brandName} check-in is coming up.`,
    eyebrow: "Check-in reminder",
    title: "Your stay begins tomorrow",
    intro: `Dear ${escapeHtml(booking.guestName)}, this is a warm reminder that your check-in at <strong>${escapeHtml(config.brandName)}</strong> is coming up.`,
    body: `
      ${callout("warm", "Before you arrive", `Check-in starts at ${escapeHtml(config.checkInTime || "14:00")}. If your arrival time changes, please contact the front desk so we can assist you smoothly.`)}
      ${card("Arrival details", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}${row("Hotel address", addressLine())}</table>`)}
      ${houseRulesCard(houseRules)}
    `,
    ctaLabel: "Open booking lookup",
    ctaUrl: lookupUrl(booking),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

// Per CRL-08 (2026-08-03, per decision #174): the
// liability breakdown card. Renders the policy
// refund, retained amount, current processed
// total, outstanding amount, and the state badge
// from the CRL-07 `liabilityProjection` field.
// Hidden when the projection is absent (a
// pre-CRL-07 cancel, a no-refund cancel that
// omitted the field) — the surrounding "no refund
// is issued automatically" callout then serves the
// guest. The retained-amount row is hidden when
// `retentionAmount === 0` (no exception was
// applied) so the layout stays clean for the
// default path.
function liabilityBreakdownCard(projection: any) {
  if (!projection || !projection.liability) return "";
  const policyResult = projection.liability.policyResult || {};
  const refundPct = Number(policyResult.refundPct || 0);
  const policyRefund = Number(policyResult.policyRefund || 0);
  const netCollected = Number(policyResult.netCollected || 0);
  const retainedAtCancel = Number(policyResult.retainedAmount || 0);
  const approved = Number(projection.liability.approvedAmount || 0);
  const processed = Number(projection.processedAmount || 0);
  const outstanding = Number(projection.outstandingAmount || 0);
  const retention = Number(projection.retentionAmount || 0);
  const stateLabel = String(projection.stateLabel || "Pending refund");
  const policyText = String(policyResult.policyText || "Standard cancellation policy applies.");
  // The "extra we kept beyond the policy" row is
  // only shown when an exception was applied
  // (retention > 0). Same for the state badge —
  // always present, but the wording reflects the
  // current lifecycle position.
  const exceptionRow = retention > 0
    ? row("Extra retained (exception)", formatMoney(retention))
    : "";
  const retainedAtCancelRow = retainedAtCancel > 0 && retention === 0
    ? row("Retained under policy", formatMoney(retainedAtCancel))
    : "";
  return `
    ${card("Refund summary", `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Net collected at cancel", formatMoney(netCollected))}
        ${row(`Policy refund (${refundPct}%)`, formatMoney(policyRefund))}
        ${retainedAtCancelRow}
        ${row("Approved refund", formatMoney(approved))}
        ${row("Processed so far", formatMoney(processed))}
        ${row("Outstanding", formatMoney(outstanding))}
        ${exceptionRow}
        ${row("Current state", escapeHtml(stateLabel))}
      </table>
      <p style="margin: 12px 0 0; color: #6b7280; font-size: 12px; line-height: 1.6;">${escapeHtml(policyText)}</p>
    `)}
  `;
}

function bookingCancelledEmail(booking: any) {
  // Per CRL-04 (2026-08-02): truthful communications. The previous
  // copy said "If this cancellation was unexpected, please contact
  // our support team right away" — which strongly implied the
  // cancellation itself resolved any money question. It did not.
  // The new copy distinguishes "cancellation is permanent" from
  // "money was returned", and makes explicit that no refund is
  // issued automatically. The wording is the same across the
  // three `cancellationSource` values (guest / staff / system)
  // because the underlying fact — no refund is automatic — is
  // true in all three cases:
  //
  //   guest  — CRL-06 permits paid pre-arrival cancellation
  //            after the financial preview; any applicable
  //            refund still requires staff processing
  //   staff  — money may or may not have been collected; the
  //            front desk assesses refund eligibility out of band
  //   system — PEX auto-expiry of an unpaid `pending` hold, so
  //            no money was collected
  //
  // The intro line uses the source to switch the actor ("you"
  // vs "our team" vs "the system") so the email reads naturally
  // regardless of who initiated the cancellation. The refund
  // sentence is identical because the rule is identical.
  //
  // Per CRL-08 (2026-08-03, per decision #174): when the
  // `liabilityProjection` field is present, the email
  // renders the financial breakdown card (policy
  // refund, retained, processed, outstanding, state
  // badge) AND tailors the "what happens next"
  // callout to the actual numbers. The legacy
  // "no refund is issued automatically" copy stays
  // as a fallback for pre-CRL-07 cancels + the
  // no-refund case.
  const source = String(booking.cancellationSource || "staff");
  const intro = source === "guest"
    ? `Dear ${escapeHtml(booking.guestName)}, this confirms that your reservation at <strong>${escapeHtml(config.brandName)}</strong> has been cancelled at your request.`
    : source === "system"
      ? `Dear ${escapeHtml(booking.guestName)}, this confirms that your reservation at <strong>${escapeHtml(config.brandName)}</strong> has been cancelled because the payment hold expired.`
      : `Dear ${escapeHtml(booking.guestName)}, this confirms that your reservation at <strong>${escapeHtml(config.brandName)}</strong> has been cancelled by our team.`;
  // The breakdown-aware callout. When the
  // projection is present, the callout references
  // the actual policy refund + outstanding so the
  // guest knows the precise money story. When
  // absent, the legacy generic copy stays (a
  // pre-CRL-07 cancel or a no-refund cancel).
  const projection = booking.liabilityProjection;
  const policyRefund = Number(projection?.liability?.policyResult?.policyRefund || 0);
  const outstanding = Number(projection?.outstandingAmount || 0);
  const hasMoneyStory = projection && policyRefund > 0;
  const whatHappensNext = hasMoneyStory
    ? `Cancellation is permanent. <strong>${formatMoney(policyRefund)}</strong> of your payment is approved for refund and <strong>${formatMoney(outstanding)}</strong> is still being processed — our team will reach out to arrange the refund. Processing times vary.`
    : `Cancellation is permanent and the booking record is kept in our audit log. <strong>No refund is issued automatically</strong> — if any payment was collected, our team will review your booking and reach out to arrange any applicable refund. Processing times vary.`;
  return emailLayout({
    preheader: `Booking ${booking.bookingRef} has been cancelled.`,
    eyebrow: "Booking cancelled",
    title: "Your reservation has been cancelled",
    intro,
    body: `
      ${callout("red", "Cancellation recorded", booking.cancellationReason ? `Reason: ${escapeHtml(booking.cancellationReason)}` : "No cancellation reason was provided.")}
      ${callout("warm", "What happens next", whatHappensNext)}
      ${liabilityBreakdownCard(projection)}
      ${card("Cancelled reservation", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}</table>`)}
      <p style="margin: 0; color: #4b5563; font-size: 14px; line-height: 1.7;">If this cancellation was unexpected, please contact our support team right away.</p>
    `,
    ctaLabel: "Contact support",
    ctaUrl: `mailto:${contactForRender().supportEmail}`,
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

// Per MRB-09 (2026-08-02, per decision #168): the
// reservation-scope cancel template. Used by
// MRB-13's `scope: "reservation"` cancel path
// (one transaction cancels every child, fires
// one email) AND by a future partial-action
// cancel (one room cancelled out of N — the
// surviving rooms render in the "still confirmed"
// list). The body is shaped so a partial cancel
// reads naturally: "Room 2 was cancelled at your
// request. Rooms 1 and 3 remain on our calendar."
//
// Falls back to the legacy single-room
// `bookingCancelledEmail` rendering when the
// reservation view is missing the `rooms[]` array
// (a defensive guard — a code path that passes
// only `booking.bookingRef` + `booking.guestName`
// should still produce a sensible email). The
// `bookingRows` helper handles the multi-room
// rendering when the array is present.
function bookingCancelledReservationEmail(booking: any) {
  const rooms = Array.isArray(booking.rooms) ? booking.rooms : [];
  const source = String(booking.cancellationSource || "staff");
  const intro = source === "guest"
    ? `Dear ${escapeHtml(booking.guestName)}, this confirms the change to your reservation at <strong>${escapeHtml(config.brandName)}</strong> at your request.`
    : source === "system"
      ? `Dear ${escapeHtml(booking.guestName)}, this confirms the change to your reservation at <strong>${escapeHtml(config.brandName)}</strong> because the payment hold expired.`
      : `Dear ${escapeHtml(booking.guestName)}, this confirms the change to your reservation at <strong>${escapeHtml(config.brandName)}</strong> by our team.`;
  // Split the rooms into "cancelled" and "still
  // active" so a partial cancel reads naturally.
  // A child's `cancelledAt` is set when the cancel
  // transaction fires (per CRL-02 audit stamps).
  // `null` → still confirmed.
  const cancelledRooms = rooms.filter((room: any) => room.cancelledAt);
  const survivingRooms = rooms.filter((room: any) => !room.cancelledAt);
  const isFullCancel = survivingRooms.length === 0;
  const title = isFullCancel
    ? "Your reservation has been cancelled"
    : `Part of your reservation was cancelled (${cancelledRooms.length} of ${rooms.length} room${rooms.length === 1 ? "" : "s"})`;
  const eyebrow = isFullCancel ? "Reservation cancelled" : "Reservation updated";
  // Build the per-room table. The `Cancelled at`
  // column shows the audit timestamp for cancelled
  // rooms; the `Status` column shows "Confirmed"
  // for surviving rooms.
  const roomsTable = rooms.length > 0
    ? `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${rooms.map((room: any) => {
          const isCancelled = Boolean(room.cancelledAt);
          const roomLabel = `Room ${room.position || 1} (${escapeHtml(String(room.roomType || "Room"))})`;
          const ref = escapeHtml(String(room.bookingRef || "—"));
          const status = isCancelled
            ? `<span style="color: #b91c1c; font-weight: 600;">Cancelled</span>${room.cancellationReason ? ` · ${escapeHtml(String(room.cancellationReason))}` : ""}`
            : `<span style="color: #166534; font-weight: 600;">Confirmed</span>`;
          return `<tr>
            <td style="padding: 8px 0; color: #374151; font-size: 14px; line-height: 1.5; vertical-align: top; width: 50%;">${roomLabel}<br/><span style="color: #6b7280; font-size: 12px;">${ref}</span></td>
            <td style="padding: 8px 0; color: #374151; font-size: 14px; line-height: 1.5; text-align: right; vertical-align: top;">${status}</td>
          </tr>`;
        }).join("")}
      </table>
    `
    : "";
  // Per CRL-08 (2026-08-03, per decision #174):
  // the reservation-scope path also renders the
  // financial breakdown. Same projection shape
  // the per-child template uses — the helper is
  // shared. The "what happens next" callout
  // references the actual numbers when the
  // projection is present (a paid cancel that
  // owes a refund); the legacy generic copy
  // stays for the no-money case.
  const projection = booking.liabilityProjection;
  const policyRefund = Number(projection?.liability?.policyResult?.policyRefund || 0);
  const outstanding = Number(projection?.outstandingAmount || 0);
  const hasMoneyStory = projection && policyRefund > 0;
  const whatHappensNext = hasMoneyStory
    ? `Cancellation is permanent. <strong>${formatMoney(policyRefund)}</strong> of your payment is approved for refund and <strong>${formatMoney(outstanding)}</strong> is still being processed — our team will reach out to arrange the refund. Processing times vary.`
    : `Cancellation is permanent and the booking record is kept in our audit log. <strong>No refund is issued automatically</strong> — if any payment was collected, our team will review your reservation and reach out to arrange any applicable refund. Processing times vary.`;
  return emailLayout({
    preheader: booking.reservationRef
      ? `Reservation ${booking.reservationRef} was updated.`
      : `Booking ${booking.bookingRef} has been cancelled.`,
    eyebrow,
    title,
    intro,
    body: `
      ${callout("red", "Cancellation recorded", booking.cancellationReason ? `Reason: ${escapeHtml(booking.cancellationReason)}` : "No cancellation reason was provided.")}
      ${callout("warm", "What happens next", whatHappensNext)}
      ${liabilityBreakdownCard(projection)}
      ${roomsTable ? card("Rooms", roomsTable) : card("Cancelled reservation", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}</table>`)}
      <p style="margin: 0; color: #4b5563; font-size: 14px; line-height: 1.7;">If this change was unexpected, please contact our support team right away.</p>
    `,
    ctaLabel: "Contact support",
    ctaUrl: `mailto:${contactForRender().supportEmail}`,
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

// Per CRL-08 (2026-08-03, per decision #174): the
// refund-state email. Sent when a successful
// `handleAddRefund` commit changes the liability
// state (e.g. "pending-processing" →
// "partially-processed" or "partially-processed" →
// "processed"). The state-change gate lives in the
// handler — this template just renders the new
// state + the new processed / outstanding numbers
// + the latest refund entry (method + reference).
// Falls through to a "your refund is being
// processed" callout when the projection is absent
// (a defensive guard — the state-change gate
// already ensures a liability exists, but a
// mid-flight read failure should not blank the
// email).
function bookingRefundProcessedEmail(booking: any) {
  const projection = booking.liabilityProjection;
  const latestRefund = booking.latestRefund || null;
  const stateLabel = String(projection?.stateLabel || "Refund update");
  const processed = Number(projection?.processedAmount || 0);
  const outstanding = Number(projection?.outstandingAmount || 0);
  const approved = Number(projection?.liability?.approvedAmount || 0);
  const policyRefund = Number(projection?.liability?.policyResult?.policyRefund || 0);
  const retention = Number(projection?.retentionAmount || 0);
  // The headline is the state itself — "Your
  // refund is being processed", "Your refund has
  // been completed", etc. The state badge is the
  // primary signal the guest reads.
  const subject = booking.reservationRef
    ? `[${config.brandName}] Refund update: ${booking.reservationRef}`
    : `[${config.brandName}] Refund update: ${booking.bookingRef}`;
  const intro = `Dear ${escapeHtml(booking.guestName)}, here's a quick update on the refund for your ${booking.reservationRef ? "reservation" : "booking"} <strong>${escapeHtml(booking.reservationRef || booking.bookingRef)}</strong>.`;
  // The "what this means" callout uses the state
  // to switch the actor — the guest knows what
  // happens next without reading the table.
  const whatHappensNext = projection?.state === "processed"
    ? `Your refund is now complete. The total of <strong>${formatMoney(approved)}</strong> has been returned to you. No further action is needed.`
    : projection?.state === "retained"
      ? `An exception was applied — <strong>${formatMoney(approved)}</strong> is approved for refund and <strong>${formatMoney(retention)}</strong> is being retained beyond the standard policy. <strong>${formatMoney(outstanding)}</strong> is still being processed.`
      : projection?.state === "partially-processed"
        ? `Your refund is in progress. <strong>${formatMoney(processed)}</strong> of <strong>${formatMoney(approved)}</strong> has been returned so far. <strong>${formatMoney(outstanding)}</strong> is still being processed.`
        : `Your refund is pending. <strong>${formatMoney(approved)}</strong> is approved for return; our team will process it shortly.`;
  // The latest-refund row surfaces the per-entry
  // detail (method + reference). Hidden when the
  // caller didn't pass it (the state-change handler
  // always passes it, but the defensive guard
  // keeps the template useful for any future
  // re-send path).
  const latestRefundRow = latestRefund
    ? row("Latest refund", `${formatMoney(Math.abs(Number(latestRefund.amount || 0)))} via ${escapeHtml(String(latestRefund.method || "—"))}${latestRefund.transactionReference ? ` · Ref ${escapeHtml(String(latestRefund.transactionReference))}` : ""}`)
    : "";
  return {
    subject,
    html: emailLayout({
      preheader: `Refund update for ${booking.reservationRef || booking.bookingRef}: ${stateLabel}.`,
      eyebrow: "Refund update",
      title: stateLabel,
      intro,
      body: `
        ${callout("warm", "What this means", whatHappensNext)}
        ${liabilityBreakdownCard(projection)}
        ${latestRefund ? card("Latest refund", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${latestRefundRow}</table>`) : ""}
        ${policyRefund > 0 ? `<p style="margin: 12px 0 0; color: #6b7280; font-size: 12px; line-height: 1.6;">The cancellation policy applied to your booking entitled you to a refund of <strong>${formatMoney(policyRefund)}</strong>. Processing times vary by payment method.</p>` : ""}
        <p style="margin: 12px 0 0; color: #4b5563; font-size: 14px; line-height: 1.7;">If you have any questions, please contact our support team.</p>
      `,
      ctaLabel: "Contact support",
      ctaUrl: `mailto:${contactForRender().supportEmail}`,
      bannerHtml: environmentBannerFromBooking(booking)
    })
  };
}

function discountRejectedEmail(booking: any) {
  const discountTypeLabel = booking.discountType === "senior" ? "Senior Citizen" : "PWD";
  const idLabel = booking.discountType === "senior" ? "OSCA Card" : "PWD ID";
  return emailLayout({
    preheader: `Discount verification update for booking ${booking.bookingRef}.`,
    eyebrow: "Discount update",
    title: "We could not verify your discount ID",
    intro: `Dear ${escapeHtml(booking.guestName)}, we reviewed the submitted ID for the ${escapeHtml(discountTypeLabel)} discount on booking <strong>${escapeHtml(booking.bookingRef)}</strong>.`,
    body: `
      ${callout("red", "Discount not verified", booking.discountRejectionReason ? `Reason: ${escapeHtml(booking.discountRejectionReason)}` : `We were unable to verify the submitted ${escapeHtml(idLabel)}.`)}
      <p style="margin: 0 0 18px; color: #4b5563; font-size: 14px; line-height: 1.7;">Your booking remains active. The full rate of <strong>${escapeHtml(formatMoney(booking.totalPrice))}</strong> will be collected upon check-in. You may still present a valid ${escapeHtml(idLabel)} at check-in for manual review.</p>
      ${card("Updated booking summary", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}</table>`)}
    `,
    ctaLabel: "View my booking",
    ctaUrl: lookupUrl(booking),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

// Per Phase 12 — Dashboard Payment Rejection & Reference
// Verification (2026-07-15): when staff reject a pending
// payment proof from the dashboard, the booking is
// bounced back to `pending` (room stays held) and the
// guest is emailed with the rejection reason so they
// can re-upload a corrected proof. Stale `paymentProofUrl`
// is kept for audit; the re-upload is guest-driven via
// the existing pending UI. Per 2026-07-24
// (refactor/unify-payment-reference-fields): the previous
// top-level `paymentReferenceNumber` was retired; any
// reference on file now lives on the most recent entry in
// the booking's onsitePayments[] ledger. We surface that
// here as "Reference on file" so the guest can re-upload
// with the matching ref if needed.
function paymentRejectedEmail(booking: any) {
  const reason = booking.paymentRejectionReason
    ? `Reason: ${escapeHtml(booking.paymentRejectionReason)}`
    : "We could not verify the uploaded payment proof against our records.";
  const payments = Array.isArray(booking?.onsitePayments) ? booking.onsitePayments : [];
  let refOnFile: string | null = null;
  for (let i = payments.length - 1; i >= 0; i -= 1) {
    const ref = payments[i]?.transactionReference;
    if (ref && String(ref).trim().length > 0) {
      refOnFile = String(ref);
      break;
    }
  }
  return emailLayout({
    preheader: `Action needed: your payment proof for booking ${booking.bookingRef} was rejected.`,
    eyebrow: "Payment needs your attention",
    title: "We couldn't verify your payment proof",
    intro: `Dear ${escapeHtml(booking.guestName)}, we reviewed the payment proof you uploaded for booking <strong>${escapeHtml(booking.bookingRef)}</strong> but couldn't match it to the booking.`,
    body: `
      ${callout("red", "Payment not verified", reason)}
      ${refOnFile ? callout("warm", "Reference on file", `The reference on record is <strong>${escapeHtml(refOnFile)}</strong>. Please double-check this against your bank/GCash record and re-upload a corrected proof if needed.`) : ""}
      <p style="margin: 0 0 18px; color: #4b5563; font-size: 14px; line-height: 1.7;">Your room is still held for you. To confirm your stay, please upload a corrected payment proof from the booking lookup page using the link below — your booking ref <strong>${escapeHtml(booking.bookingRef)}</strong> and email are all you need.</p>
      ${card("Booking summary", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">${bookingRows(booking)}</table>`)}
    `,
    ctaLabel: "Re-upload payment proof",
    ctaUrl: lookupUrl(booking),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

function corporateInquiryEmail(inquiry: any) {
  const safeInquiry = {
    companyName: inquiry.companyName || "Not provided",
    contactPerson: inquiry.contactPerson || "Not provided",
    email: inquiry.email || "Not provided",
    phone: inquiry.phone || "Not provided",
    numRooms: inquiry.numRooms || "Not provided",
    preferredDates: inquiry.preferredDates || "Not provided",
    specialRequirements: inquiry.specialRequirements || inquiry.requirements || "None provided"
  };

  return emailLayout({
    preheader: `New corporate inquiry from ${safeInquiry.companyName}.`,
    eyebrow: "Corporate inquiry",
    title: "A new corporate stay inquiry arrived",
    intro: `A company submitted a corporate booking inquiry through the ${escapeHtml(config.brandName)} website. Review it in the admin dashboard and follow up within the service window.`,
    body: `
      ${card("Inquiry details", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Company", safeInquiry.companyName)}
        ${row("Contact person", safeInquiry.contactPerson)}
        ${row("Email", safeInquiry.email)}
        ${row("Phone", safeInquiry.phone)}
        ${row("Rooms needed", safeInquiry.numRooms)}
        ${row("Preferred dates", typeof safeInquiry.preferredDates === "string" ? safeInquiry.preferredDates : JSON.stringify(safeInquiry.preferredDates))}
      </table>`)}
      ${callout("warm", "Special requirements", escapeHtml(safeInquiry.specialRequirements))}
    `,
    ctaLabel: "Open corporate inbox",
    ctaUrl: adminUrl("/corporate"),
    bannerHtml: environmentBanner({})
  });
}

export async function sendCorporateInquiryTrigger(inquiry: any) {
  if (!(await isEmailTriggerEnabledServer("corporate-inquiry"))) {
    console.log("[email-triggers] Skipping disabled trigger: corporate-inquiry");
    return;
  }
  const contact = await loadHotelContact();
  await sendEmail(
    ADMIN_EMAIL,
    `[${config.brandName}] New corporate inquiry: ${inquiry.companyName || "Website inquiry"}`,
    renderWithContact(contact, () => corporateInquiryEmail(inquiry))
  );
}

function corporateInquiryConfirmationEmail(inquiry: any) {
  const safeInquiry = {
    companyName: inquiry.companyName || "Not provided",
    contactPerson: inquiry.contactPerson || "Not provided",
    numRooms: inquiry.numRooms || "Not provided",
    preferredDates: inquiry.preferredDates || "Not provided"
  };

  return emailLayout({
    preheader: `We received your corporate inquiry for ${safeInquiry.companyName}.`,
    eyebrow: "Inquiry received",
    title: "We received your corporate inquiry",
    intro: `Dear ${escapeHtml(safeInquiry.contactPerson)}, thank you for your interest in <strong>${escapeHtml(config.brandName)}</strong>. We have received your corporate booking inquiry and our team will get back to you soon.`,
    body: `
      ${card("Inquiry summary", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Company", safeInquiry.companyName)}
        ${row("Rooms needed", safeInquiry.numRooms)}
        ${row("Preferred dates", typeof safeInquiry.preferredDates === "string" ? safeInquiry.preferredDates : JSON.stringify(safeInquiry.preferredDates))}
      </table>`)}
    `,
    bannerHtml: environmentBanner({})
  });
}

export async function sendCorporateInquiryConfirmationTrigger(inquiry: any) {
  if (!inquiry.email) return;
  if (!(await isEmailTriggerEnabledServer("corporate-inquiry-confirmation"))) {
    console.log("[email-triggers] Skipping disabled trigger: corporate-inquiry-confirmation");
    return;
  }
  const contact = await loadHotelContact();
  await sendEmail(
    inquiry.email,
    `[${config.brandName}] We received your corporate inquiry`,
    renderWithContact(contact, () => corporateInquiryConfirmationEmail(inquiry))
  );
}

function contactInquiryEmail(inquiry: any) {
  return emailLayout({
    preheader: `Website contact from ${inquiry.name} — ${inquiry.subject}`,
    eyebrow: "Website contact",
    title: "A guest reached out via the contact page",
    intro: `${escapeHtml(inquiry.name)} (${escapeHtml(inquiry.email)}) used the public /contact form. Reply directly to their email to follow up.`,
    body: `
      ${card("Inquiry", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Name", inquiry.name)}
        ${row("Email", inquiry.email)}
        ${row("Subject", inquiry.subject)}
        ${row("Source", inquiry.source || "contact-page")}
      </table>`)}
      ${callout("warm", "Message", escapeHtml(inquiry.message))}
    `,
    ctaLabel: "Open admin dashboard",
    ctaUrl: adminUrl("/"),
    bannerHtml: environmentBanner({})
  });
}

export async function sendContactInquiryTrigger(inquiry: any) {
  if (!(await isEmailTriggerEnabledServer("contact-inquiry"))) {
    console.log("[email-triggers] Skipping disabled trigger: contact-inquiry");
    return;
  }
  const contact = await loadHotelContact();
  await sendEmail(
    ADMIN_EMAIL,
    `[${config.brandName}] New contact: ${inquiry.subject || "Website message"}`,
    renderWithContact(contact, () => contactInquiryEmail(inquiry))
  );
}

function contactConfirmationEmail(inquiry: any) {
  return emailLayout({
    preheader: `We received your message regarding: ${inquiry.subject || "your contact inquiry"}.`,
    eyebrow: "Message received",
    title: "We received your message",
    intro: `Dear ${escapeHtml(inquiry.name)}, thank you for reaching out to <strong>${escapeHtml(config.brandName)}</strong>. We have received your message and our team will get back to you soon.`,
    body: `
      ${card("Message details", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Name", inquiry.name)}
        ${row("Subject", inquiry.subject)}
      </table>`)}
      ${callout("warm", "Your message", escapeHtml(inquiry.message))}
    `,
    bannerHtml: environmentBanner({})
  });
}

export async function sendContactConfirmationTrigger(inquiry: any) {
  if (!inquiry.email) return;
  if (!(await isEmailTriggerEnabledServer("contact-confirmation"))) {
    console.log("[email-triggers] Skipping disabled trigger: contact-confirmation");
    return;
  }
  const contact = await loadHotelContact();
  await sendEmail(
    inquiry.email,
    `[${config.brandName}] We received your message`,
    renderWithContact(contact, () => contactConfirmationEmail(inquiry))
  );
}

function earlyCheckinRequestEmail(booking: any, request: any) {
  const requestedTime = request.requestedCheckInTime || "Not specified";
  const notes = request.notes || "No additional notes";
  return emailLayout({
    preheader: `Early check-in request for ${booking.bookingRef} from ${booking.guestName}.`,
    eyebrow: "Early check-in request",
    title: "A member has requested early check-in",
    // Per EC-02 (2026-08-21): the intro now names the
    // approval loop explicitly so the receiving operator knows
    // they need to either approve or decline from the booking
    // drawer / dashboard widget — and that the guest will
    // receive a confirmation email regardless of the outcome.
    // The strong disclaimer copy is the same wording used on
    // the guest-facing button on Step 4 of the booking flow.
    intro: `${escapeHtml(booking.guestName)} (${escapeHtml(booking.guestEmail)}) has submitted an early check-in request for their upcoming stay. This is a Spark Rewards perk — subject to availability, not guaranteed, and requires your approval. The guest will receive an email once you approve or decline.`,
    body: `
      ${card("Booking", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Booking ref", booking.bookingRef)}
        ${row("Guest", booking.guestName)}
        ${row("Email", booking.guestEmail)}
        ${row("Phone", booking.guestPhone || "—")}
        ${row("Room", booking.roomNumber || "—")}
        ${row("Scheduled check-in", `${formatDate(booking.checkIn)} from ${config.checkInTime || "14:00"}`)}
        ${row("Requested check-in time", requestedTime)}
      </table>`)}
      ${callout("warm", "Notes from guest", escapeHtml(notes))}
    `,
    ctaLabel: "Review booking",
    ctaUrl: adminUrl(`/bookings?ref=${booking.bookingRef}`),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

export async function sendEarlyCheckinRequestTrigger(booking: any, request: any) {
  if (!(await isEmailTriggerEnabledServer("early-checkin-request"))) {
    console.log("[email-triggers] Skipping disabled trigger: early-checkin-request");
    return;
  }
  const contact = await loadHotelContact();
  // ETR-22.10: subject prefix from the booking's test-run
  // banner state. Staging auto-detects inside `sendEmail`.
  const banner = {
    isTestData: booking?.isTestData === true,
    testRunName: typeof booking?.testRunName === "string" ? booking.testRunName : undefined,
    testRunEnvironment: booking?.testRunEnvironment === "staging" || booking?.testRunEnvironment === "production"
      ? booking.testRunEnvironment
      : undefined
  };
  await sendEmail(
    ADMIN_EMAIL,
    `[${config.brandName}] Early check-in request: ${booking.bookingRef}`,
    renderWithContact(contact, () => earlyCheckinRequestEmail(booking, request)),
    undefined,
    banner
  );
}

function earlyCheckinResolveEmail(booking: any, status: "approved" | "declined", staffNote?: string) {
  const isApproved = status === "approved";
  const isStaffGranted = booking.earlyCheckIn?.source === "staff-granted";
  const eyebrow = isStaffGranted
    ? (isApproved ? "Early check-in granted" : "Early check-in updated")
    : (isApproved ? "Early check-in approved" : "Early check-in unavailable");
  const title = isStaffGranted
    ? (isApproved ? "Early check-in added to your stay" : "Your early check-in time has changed")
    : (isApproved ? "Your early check-in request is approved" : "Early check-in request status");
  const intro = isStaffGranted
    ? (isApproved
      ? `Our team has added early check-in to booking ${booking.bookingRef}. Your room will be ready for your early arrival.`
      : `We need to update the early check-in arrangement for booking ${booking.bookingRef}. Please arrive from the standard check-in time.`)
    : (isApproved
      ? `Great news! We have approved your early check-in request for booking ${booking.bookingRef}. Your room will be ready for your early arrival.`
      : `We received your early check-in request for booking ${booking.bookingRef}. Unfortunately, we cannot accommodate an early check-in at this time due to room availability.`);

  const timeVal = booking.earlyCheckIn?.confirmedTime || booking.earlyCheckIn?.requestedTime || "Requested time";

  return emailLayout({
    preheader: isStaffGranted
      ? (isApproved ? `Early check-in has been added to booking ${booking.bookingRef}.` : `Early check-in update for booking ${booking.bookingRef}.`)
      : (isApproved
        ? `Your early check-in request for booking ${booking.bookingRef} is approved.`
        : `Status update regarding your early check-in request for booking ${booking.bookingRef}.`),
    eyebrow,
    title,
    intro,
    body: `
      ${card(isStaffGranted ? "Early Check-In Details" : "Request Details", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Booking ref", booking.bookingRef)}
        ${row("Guest name", booking.guestName)}
        ${row("Check-in date", formatDate(booking.checkIn))}
        ${row("Early check-in time", isApproved ? timeVal : "Standard time (14:00)")}
        ${row("Status", isApproved ? (isStaffGranted ? "Granted" : "Approved") : "Unavailable")}
      </table>`)}
      ${staffNote ? callout("warm", "Message from front desk", escapeHtml(staffNote)) : ""}
    `,
    ctaLabel: "View your stays",
    ctaUrl: siteUrl("/account/stays"),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

export async function sendEarlyCheckinResolveTrigger(booking: any, status: "approved" | "declined", staffNote?: string) {
  if (!(await isEmailTriggerEnabledServer("early-checkin-resolve"))) {
    console.log("[email-triggers] Skipping disabled trigger: early-checkin-resolve");
    return;
  }
  const contact = await loadHotelContact();
  const isStaffGranted = booking.earlyCheckIn?.source === "staff-granted";
  const subject = isStaffGranted
    ? `[${config.brandName}] Early check-in ${status === "approved" ? "added" : "updated"}: ${booking.bookingRef}`
    : `[${config.brandName}] Early check-in status: ${booking.bookingRef}`;
  // ETR-22.10: subject prefix from the booking's test-run
  // banner state. Staging auto-detects inside `sendEmail`.
  const banner = {
    isTestData: booking?.isTestData === true,
    testRunName: typeof booking?.testRunName === "string" ? booking.testRunName : undefined,
    testRunEnvironment: booking?.testRunEnvironment === "staging" || booking?.testRunEnvironment === "production"
      ? booking.testRunEnvironment
      : undefined
  };
  await sendEmail(
    booking.guestEmail,
    subject,
    renderWithContact(contact, () => earlyCheckinResolveEmail(booking, status, staffNote)),
    undefined,
    banner
  );
}

// ─── W4.4 / decision #104 email extensions ──────────────────────────
// All 8 templates below are server-triggered (no public form posts
// to these endpoints). The recipients are looked up server-side
// from the booking (guest emails) or from
// settings/hotelConfig.staffEmail (staff emails) — clients cannot
// override them. Per the spec, the corresponding booking / store
// records carry `emailNotificationsSent` timestamps for idempotency.

function voucherCodeBlock(code: string) {
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse; margin: 22px 0;">
      <tr>
        <td align="center" style="background: ${config.colors.primaryLight}; border: 2px dashed ${config.colors.primary}; border-radius: 12px; padding: 22px 14px;">
          <p style="margin: 0 0 8px; color: ${config.colors.primaryDark}; font-size: 11px; letter-spacing: 0.18em; text-transform: uppercase; font-weight: 800;">Your promo code</p>
          <p style="margin: 0; color: #111827; font-size: 30px; letter-spacing: 0.18em; font-weight: 800; font-family: 'JetBrains Mono', 'Courier New', monospace;">${escapeHtml(code)}</p>
        </td>
      </tr>
    </table>
  `;
}

function voucherIssuedEmail(voucher: any) {
  const valueLabel = voucher.discountType === "percent"
    ? `${voucher.discountValue}% off`
    : `${formatMoney(voucher.discountValue)} off`;
  const roomTypeLabel = Array.isArray(voucher.applicableRoomTypes) && voucher.applicableRoomTypes.length > 0
    ? voucher.applicableRoomTypes.join(", ")
    : "any room";
  return emailLayout({
    preheader: `Your ${config.brandName} voucher ${voucher.code} is ready.`,
    eyebrow: "Voucher issued",
    title: "A voucher has been added to your account",
    intro: `Dear guest, ${escapeHtml(config.brandName)} has issued a promo voucher for your next stay. Enter the code at checkout to redeem.`,
    body: `
      ${callout("warm", `${valueLabel} on ${escapeHtml(roomTypeLabel)}`, `Use this code when you start a new booking — it will be applied automatically on the review step.`)}
      ${voucherCodeBlock(voucher.code)}
      ${card("Voucher details", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Discount", valueLabel)}
        ${row("Expires", voucher.expiresAt ? formatDate(voucher.expiresAt) : "No expiry")}
        ${row("Room types", escapeHtml(roomTypeLabel))}
        ${voucher.usageCap ? row("Usage cap", `${voucher.usageCap} total use${voucher.usageCap === 1 ? "" : "s"}`) : ""}
      </table>`)}
    `,
    ctaLabel: "Start a booking",
    ctaUrl: siteUrl("/rooms"),
    bannerHtml: environmentBanner({})
  });
}

export async function sendVoucherIssuedTrigger(voucher: any) {
  if (!voucher?.guestEmail) return;
  if (!(await isEmailTriggerEnabledServer("voucher-issued"))) {
    console.log("[email-triggers] Skipping disabled trigger: voucher-issued");
    return;
  }
  const contact = await loadHotelContact();
  await sendEmail(
    voucher.guestEmail,
    `[${config.brandName}] Your voucher: ${voucher.code}`,
    renderWithContact(contact, () => voucherIssuedEmail(voucher))
  );
}

function sparkRewardsEmailVerificationEmail(data: { guestName?: string; email: string; verificationLink: string }) {
  const name = (data.guestName || "").trim();
  const greetingName = name ? escapeHtml(name) : "Valued Member";
  return emailLayout({
    preheader: `Verify your email address for ${config.rewardsName}.`,
    eyebrow: `${config.rewardsName} Account Verification`,
    title: "Verify your email address",
    intro: `Dear ${greetingName}, thank you for joining ${escapeHtml(config.rewardsName)}! Please verify your email address to complete your account registration.`,
    body: `
      ${callout("warm", "Unlock Member Privileges", "Verifying your email address links your past bookings to your account, enables early check-in requests (subject to availability), and activates member rates on future stays.")}
      ${card("Verification link", `
        <p style="margin: 0 0 16px; color: #374151; font-size: 14px; line-height: 1.6;">
          Click the button below to verify your email address (<strong>${escapeHtml(data.email)}</strong>). If you didn't create an account with ${escapeHtml(config.brandName)}, you can safely ignore this message.
        </p>
        <p style="margin: 0; color: #6b7280; font-size: 12px; line-height: 1.5;">
          If the button below doesn't work, copy and paste this link into your browser:<br>
          <a href="${escapeHtml(data.verificationLink)}" style="color: ${config.colors.primary}; word-break: break-all;">${escapeHtml(data.verificationLink)}</a>
        </p>
      `)}
    `,
    ctaLabel: "Verify Email Address",
    ctaUrl: data.verificationLink,
    bannerHtml: environmentBanner({})
  });
}

export async function sendVerificationEmailTrigger(data: { guestName?: string; email: string; verificationLink: string }) {
  if (!data.email) return;
  if (!(await isEmailTriggerEnabledServer("spark-rewards-email-verification"))) {
    console.log("[email-triggers] Skipping disabled trigger: spark-rewards-email-verification");
    return;
  }
  const contact = await loadHotelContact();
  await sendEmail(
    data.email,
    `[${config.brandName}] Verify your email address for ${config.rewardsName}`,
    renderWithContact(contact, () => sparkRewardsEmailVerificationEmail(data))
  );
}

// ─── Store order lifecycle emails ──────────────────────────────────

function storeOrderItemsTable(items: any[] = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return "<p style='margin: 0; color: #6b7280; font-size: 14px;'>No items.</p>";
  }
  const rows = items.map((item) => `
    <tr>
      <td style="padding: 8px 0; color: #111827; font-size: 14px;">${escapeHtml(item.name || "Item")}</td>
      <td style="padding: 8px 0; color: #111827; font-size: 14px; text-align: center;">${Number(item.quantity || 0)}</td>
      <td style="padding: 8px 0; color: #111827; font-size: 14px; text-align: right;">${formatMoney(item.price || 0)}</td>
      <td style="padding: 8px 0; color: #111827; font-size: 14px; font-weight: 700; text-align: right;">${formatMoney(Number(item.price || 0) * Number(item.quantity || 0))}</td>
    </tr>
  `).join("");
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
      <thead>
        <tr style="border-bottom: 1px solid #e5e7eb;">
          <th align="left" style="padding: 8px 0; color: #6b7280; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 800;">Item</th>
          <th align="center" style="padding: 8px 0; color: #6b7280; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 800;">Qty</th>
          <th align="right" style="padding: 8px 0; color: #6b7280; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 800;">Unit</th>
          <th align="right" style="padding: 8px 0; color: #6b7280; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 800;">Line</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function storeOrderTotalsRow(total: number, paymentMethod: string) {
  return row("Payment method", paymentMethod) + row("Total", formatMoney(total));
}

function storeOrderBaseLayout(action: EmailAction, order: any) {
  const paymentLabel = order.paymentMethod === "cod" ? "Cash on delivery"
    : order.paymentMethod === "add-to-bill" ? "Add to room bill"
    : order.paymentMethod === "gcash" ? "GCash"
    : "—";
  return {
    order,
    paymentLabel,
    itemsTable: storeOrderItemsTable(order.items),
    totalRow: storeOrderTotalsRow(order.totalAmount || 0, paymentLabel),
    deepLink: `${siteUrl("/intercom")}?room=${encodeURIComponent(order.roomNumber || "")}&order=${encodeURIComponent(order.orderRef || "")}`
  };
}

function storeOrderDeliveredEmail(order: any) {
  const { itemsTable, totalRow, deepLink } = storeOrderBaseLayout("store-order-delivered", order);
  return emailLayout({
    preheader: `Order ${order.orderRef} delivered.`,
    eyebrow: "Order delivered",
    title: "Your order has arrived — enjoy!",
    intro: `Your order from the ${escapeHtml(config.brandName)} in-room store has been delivered. We hope you enjoy it.`,
    body: `
      ${callout("green", "Delivered", "Your items are in your room. We would love to hear how it went — please share feedback with the front desk.")}
      ${card("Order summary", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Order ref", order.orderRef || "—")}
        ${itemsTable}
        <tr><td colspan="4" style="padding-top: 12px; border-top: 1px solid #e5e7eb;"></td></tr>
        ${totalRow}
      </table>`)}
    `,
    ctaLabel: "Send feedback",
    ctaUrl: siteUrl("/contact"),
    bannerHtml: environmentBanner({})
  });
}

function storeOrderCancelledEmail(order: any) {
  const alreadyBilled = order.status === "delivered" && order.paymentMethod === "add-to-bill";
  const refundNote = alreadyBilled
    ? "This order was already added to your room bill — no refund is needed."
    : order.paymentMethod === "gcash"
      ? "If you paid via GCash, the front desk will reach out within 24 hours to coordinate a refund."
      : "No payment was captured for this order.";
  const { itemsTable, totalRow } = storeOrderBaseLayout("store-order-cancelled", order);
  return emailLayout({
    preheader: `Order ${order.orderRef} cancelled.`,
    eyebrow: "Order cancelled",
    title: "Your order has been cancelled",
    intro: `Your order from the ${escapeHtml(config.brandName)} in-room store has been cancelled. ${escapeHtml(refundNote)}`,
    body: `
      ${callout("red", "Cancellation recorded", order.cancellationReason ? `Reason: ${escapeHtml(order.cancellationReason)}` : "No reason was provided.")}
      ${card("Order summary", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Order ref", order.orderRef || "—")}
        ${itemsTable}
        <tr><td colspan="4" style="padding-top: 12px; border-top: 1px solid #e5e7eb;"></td></tr>
        ${totalRow}
      </table>`)}
    `,
    ctaLabel: "Contact support",
    ctaUrl: `mailto:${contactForRender().supportEmail}`,
    bannerHtml: environmentBanner({})
  });
}

export async function sendStoreOrderTrigger(action: EmailAction, order: any) {
  if (!order?.guestEmail) return;
  if (!(await isEmailTriggerEnabledServer(action))) {
    console.log(`[email-triggers] Skipping disabled trigger: ${action}`);
    return;
  }
  const contact = await loadHotelContact();
  const map: Partial<Record<EmailAction, { subject: string; html: string }>> = renderWithContact(contact, () => ({
    "store-order-delivered": {
      subject: `[${config.brandName}] Order delivered: ${order.orderRef || "in-room"}`,
      html: storeOrderDeliveredEmail(order)
    },
    "store-order-cancelled": {
      subject: `[${config.brandName}] Order cancelled: ${order.orderRef || "in-room"}`,
      html: storeOrderCancelledEmail(order)
    }
  }));
  const template = map[action];
  if (!template) {
    throw new Error("Unsupported store order email trigger.");
  }
  await sendEmail(order.guestEmail, template.subject, template.html);
}

// ─── Staff notifications ──────────────────────────────────────────

function staffNewBookingEmail(booking: any) {
  return emailLayout({
    preheader: `New online booking ${booking.bookingRef}.`,
    eyebrow: "New online booking",
    title: "A new online booking just came in",
    intro: `A new online booking was created. Review the details and follow up with the guest as needed.`,
    body: `
      ${callout("warm", "Action needed", "Verify the payment method and any discount / corporate code with the guest. Confirm the booking once verified.")}
      ${card("Booking details", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Booking ref", booking.bookingRef)}
        ${row("Guest", booking.guestName)}
        ${row("Email", booking.guestEmail)}
        ${row("Phone", booking.guestPhone || "—")}
        ${row("Room", booking.roomNumber ? `Room ${booking.roomNumber} (${booking.roomType || ""})` : "—")}
        ${row("Check-in", `${formatDate(booking.checkIn)} from ${config.checkInTime || "14:00"}`)}
        ${row("Check-out", `${formatDate(booking.checkOut)} by ${config.checkOutTime || "12:00"}`)}
        ${row("Nights", `${booking.numNights || 0} night(s)`)}
        ${row("Payment method", booking.paymentMethod || "—")}
        ${row("Total", formatMoney(booking.totalPrice))}
        ${row("Source", booking.source || "online")}
        ${booking.specialRequests ? row("Special requests (staff-captured)", escapeHtml(booking.specialRequests)) : ""}
        ${typeof booking.bedSetup === "string" && booking.bedSetup.trim() ? row("Bed set-up", escapeHtml(booking.bedSetup)) : ""}
      </table>`)}
    `,
    ctaLabel: "Review booking",
    ctaUrl: adminUrl(`/bookings?ref=${encodeURIComponent(booking.bookingRef || "")}`),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

function staffNewPaymentEmail(booking: any, payment: any) {
  const proofUrl = payment?.paymentProofUrl || booking.paymentProofUrl || "";
  return emailLayout({
    preheader: `New payment proof for ${booking.bookingRef}.`,
    eyebrow: "New payment proof",
    title: "A guest uploaded a payment proof",
    intro: `A guest uploaded a payment proof for an existing booking. Review the screenshot and verify the payment.`,
    body: `
      ${callout("warm", "Verify payment", "Open the payment screenshot, confirm the amount matches the booking total, and update the booking to payment-confirmed once verified.")}
      ${card("Payment and booking", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Booking ref", booking.bookingRef)}
        ${row("Guest", booking.guestName)}
        ${row("Amount", formatMoney(payment?.amount || booking.totalPrice))}
        ${row("Method", payment?.method || booking.paymentMethod || "—")}
        ${row("Note", payment?.note ? escapeHtml(payment.note) : "—")}
        ${row("Total due", formatMoney(booking.totalPrice))}
        ${proofUrl ? rowHtml("Screenshot", `<a href="${escapeHtml(proofUrl)}" style="color: ${config.colors.primary}; text-decoration: none;">View screenshot</a>`) : ""}
      </table>`)}
    `,
    ctaLabel: "Review payment",
    ctaUrl: adminUrl(`/bookings?ref=${encodeURIComponent(booking.bookingRef || "")}`),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

export async function sendStaffNewBookingTrigger(booking: any) {
  if (!(await isEmailTriggerEnabledServer("staff-new-booking"))) {
    console.log("[email-triggers] Skipping disabled trigger: staff-new-booking");
    return;
  }
  const contact = await loadHotelContact();
  // ETR-22.10: subject prefix from the booking's test-run
  // banner state. Staging auto-detects inside `sendEmail`.
  const banner = {
    isTestData: booking?.isTestData === true,
    testRunName: typeof booking?.testRunName === "string" ? booking.testRunName : undefined,
    testRunEnvironment: booking?.testRunEnvironment === "staging" || booking?.testRunEnvironment === "production"
      ? booking.testRunEnvironment
      : undefined
  };
  await sendEmail(
    ADMIN_EMAIL,
    `[${config.brandName}] New online booking: ${booking.bookingRef}`,
    renderWithContact(contact, () => staffNewBookingEmail(booking)),
    undefined,
    banner
  );
}

export async function sendStaffNewPaymentTrigger(booking: any, payment: any) {
  if (!(await isEmailTriggerEnabledServer("staff-new-payment"))) {
    console.log("[email-triggers] Skipping disabled trigger: staff-new-payment");
    return;
  }
  const contact = await loadHotelContact();
  // ETR-22.10: subject prefix from the booking's test-run
  // banner state. Staging auto-detects inside `sendEmail`.
  const banner = {
    isTestData: booking?.isTestData === true,
    testRunName: typeof booking?.testRunName === "string" ? booking.testRunName : undefined,
    testRunEnvironment: booking?.testRunEnvironment === "staging" || booking?.testRunEnvironment === "production"
      ? booking.testRunEnvironment
      : undefined
  };
  await sendEmail(
    ADMIN_EMAIL,
    `[${config.brandName}] New payment proof: ${booking.bookingRef}`,
    renderWithContact(contact, () => staffNewPaymentEmail(booking, payment)),
    undefined,
    banner
  );
}

interface StaffGuestCancellationParams {
  booking: any;
  scope: "room" | "reservation";
  cancelledCount: number;
  netCollected: number;
  retainedAmount: number;
  policyRefund: number;
  reason: string;
}

function staffGuestCancellationEmail(params: StaffGuestCancellationParams) {
  const { booking, scope, cancelledCount, netCollected, retainedAmount, policyRefund, reason } = params;
  const ref = booking.bookingRef || "—";
  const hasRefund = policyRefund > 0;
  const preheaderRefundText = hasRefund
    ? ` (${formatMoney(policyRefund)} refund owed)`
    : " (₱0 refund)";
  const scopeLabel = scope === "reservation" && cancelledCount > 1
    ? `Entire reservation (${cancelledCount} rooms)`
    : "Single room";
  const calloutBlock = hasRefund
    ? callout(
        "warm",
        `Refund review needed (${formatMoney(policyRefund)})`,
        `No refund is issued automatically. Open the booking in Admin, verify the collected amount (${formatMoney(netCollected)}), and record the ${formatMoney(policyRefund)} refund via Folio → Refund.`
      )
    : callout(
        "warm",
        "No refund owed (₱0)",
        netCollected > 0
          ? `Collected ${formatMoney(netCollected)} is retained under the active cancellation policy. No refund is due.`
          : "No payment had been collected for this booking. Room inventory has been released."
      );
  return emailLayout({
    preheader: `Guest cancelled booking ${ref}${preheaderRefundText}.`,
    eyebrow: "Guest self-cancellation",
    title: `Guest cancelled ${ref}`,
    intro: `A guest cancelled their booking via <strong>/my-booking</strong>. Room inventory has been released automatically.`,
    body: `
      ${calloutBlock}
      ${card("Cancellation summary", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Booking ref", escapeHtml(ref))}
        ${row("Scope", escapeHtml(scopeLabel))}
        ${row("Guest", escapeHtml(booking.guestName || "—"))}
        ${row("Email", escapeHtml(booking.guestEmail || "—"))}
        ${row("Phone", escapeHtml(booking.guestPhone || "—"))}
        ${row("Room", booking.roomNumber ? escapeHtml(`Room ${booking.roomNumber} (${booking.roomType || ""})`) : escapeHtml(booking.roomType || "—"))}
        ${row("Check-in", `${formatDate(booking.checkIn)} from ${config.checkInTime || "14:00"}`)}
        ${row("Check-out", `${formatDate(booking.checkOut)} by ${config.checkOutTime || "12:00"}`)}
        ${row("Net collected", formatMoney(netCollected))}
        ${row("Retained (penalty)", formatMoney(retainedAmount))}
        ${row("Refund owed", hasRefund ? formatMoney(policyRefund) : "₱0")}
        ${reason ? row("Reason", escapeHtml(reason)) : ""}
      </table>`)}
    `,
    ctaLabel: "Open in Admin",
    ctaUrl: adminUrl(`/bookings?ref=${encodeURIComponent(booking.bookingRef || "")}`),
    bannerHtml: environmentBannerFromBooking(booking)
  });
}

export async function sendStaffGuestCancellationTrigger(params: StaffGuestCancellationParams) {
  if (!(await isEmailTriggerEnabledServer("staff-guest-cancellation"))) {
    console.log("[email-triggers] Skipping disabled trigger: staff-guest-cancellation");
    return;
  }
  const contact = await loadHotelContact();
  const booking = params.booking || {};
  const banner = {
    isTestData: booking?.isTestData === true,
    testRunName: typeof booking?.testRunName === "string" ? booking.testRunName : undefined,
    testRunEnvironment: booking?.testRunEnvironment === "staging" || booking?.testRunEnvironment === "production"
      ? booking.testRunEnvironment
      : undefined
  };
  const refundSuffix = params.policyRefund > 0
    ? ` (${formatMoney(params.policyRefund)} refund)`
    : " (₱0 refund)";
  await sendEmail(
    ADMIN_EMAIL,
    `[${config.brandName}] Guest cancelled booking: ${booking.bookingRef || ""}${refundSuffix}`,
    renderWithContact(contact, () => staffGuestCancellationEmail(params)),
    undefined,
    banner
  );
}

// Per CRL-04 (2026-08-02): a paid GCash store order was
// cancelled by the guest. The guest still gets the standard
// `store-order-cancelled` email (which now states that no
// refund is automatic per CRL-04's copy pass), but the
// staff also needs a separate, dedicated alert: the
// "front desk will reach out" sentence in the guest email
// is a single sentence; the staff alert is a queue item
// the front desk can triage. Without this, a paid order
// can disappear into the booking's audit log with no
// operator owning the refund follow-up.
function staffRefundReviewEmail(order: any) {
  return emailLayout({
    preheader: `Paid store order ${order.orderRef} was cancelled.`,
    eyebrow: "Refund review needed",
    title: "A guest cancelled a paid store order",
    intro: `A guest cancelled a paid store order at <strong>${escapeHtml(config.brandName)}</strong>. The guest was charged via the order's payment method; review the payment proof and record a refund through the order's booking if appropriate.`,
    body: `
      ${callout("warm", "Action required", "No refund is issued automatically by the cancellation. Open the order's payment screenshot, confirm the amount, and record a refund via the linked booking's Folio → Refund action.")}
      ${card("Cancelled order", `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse: collapse;">
        ${row("Order ref", order.orderRef)}
        ${row("Room", order.roomNumber || "—")}
        ${row("Guest", order.guestName || "—")}
        ${row("Amount", formatMoney(Number(order.totalAmount || 0)))}
        ${row("Method", order.paymentMethod || "—")}
        ${row("Reason", order.cancellationReason ? escapeHtml(order.cancellationReason) : "—")}
        ${order.paymentProofUrl ? rowHtml("Payment proof", `<a href="${escapeHtml(order.paymentProofUrl)}" style="color: ${config.colors.primary}; text-decoration: none;">View screenshot</a>`) : ""}
      </table>`)}
    `,
    ctaLabel: "Open booking",
    ctaUrl: order.bookingId
      ? adminUrl(`/bookings?ref=${encodeURIComponent(order.bookingId)}`)
      : adminUrl("/bookings"),
    bannerHtml: environmentBanner({})
  });
}

export async function sendStaffRefundReviewTrigger(order: any) {
  if (!(await isEmailTriggerEnabledServer("staff-refund-review"))) {
    console.log("[email-triggers] Skipping disabled trigger: staff-refund-review");
    return;
  }
  const contact = await loadHotelContact();
  await sendEmail(
    ADMIN_EMAIL,
    `[${config.brandName}] Refund review: cancelled paid store order ${order.orderRef}`,
    renderWithContact(contact, () => staffRefundReviewEmail(order))
  );
}

// Per CNE-01 (2026-11-19): the BR-08 late-served guest email
// (the service-feedback solicitation the kitchen sent when a
// breakfast crossed the published cutoff) is REMOVED. It fired
// from the BR-05 mark-served handler when a serve action
// crossed the cutoff (`occurredAfterCutoff === true` on the
// audit doc). The client asked to cut the guest's service-
// solicitation notifications: a late-served breakfast is an
// operational fact, and the guest is standing at the breakfast
// table when it happens.
//
// The kitchen list (BR-07) still surfaces late changes to STAFF,
// and the audit doc still records `occurredAfterCutoff` — only
// the guest-facing email is gone.


async function getTomorrowConfirmedBookings() {
  // Per BF-42 (booking-flow audit 2026-06-26): this is NOT
  // a duplicate of getManilaDateInfo() — it computes a
  // "tomorrow at 00:00 local" range for the cron query. Use
  // the shared helper to anchor "today" in the property's
  // timezone, then add 1 day.
  const { manilaDate } = getManilaDateInfo(config.timezone);
  const start = new Date(manilaDate);
  start.setDate(start.getDate() + 1);
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  const snapshot = await adminDb
    .collection("bookings")
    .where("status", "==", "confirmed")
    .where("checkIn", ">=", start)
    .where("checkIn", "<", end)
    .get();

  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

export async function sendBookingTrigger(action: EmailAction, booking: any, options?: EmailTriggerGateOptions) {
  if (!(await isEmailTriggerEnabledServer(action, options))) {
    console.log(`[email-triggers] Skipping disabled trigger: ${action}`);
    return;
  }
  // Per ECE-01 (2026-07-24): payment-confirmed email may include a
  // "House rules" card sourced from `settings.websiteContent.houseRules`.
  // Per ECE-02 (2026-07-26, decision #139): the same card also
  // appends to booking-confirmed + checkin-reminder so the guest
  // sees the rules at every "you're arriving soon" touchpoint.
  // We only read the doc for the three actions that need it — every
  // other template skips the round-trip. The doc is read
  // non-transactionally (settings updates are infrequent, and a stale
  // rules string on a single email is harmless — the next email picks
  // up the latest). Omit block on blank value (no fallback copy).
  const HOUSE_RULES_ACTIONS = new Set<EmailAction>([
    "payment-confirmed",
    "booking-confirmed",
    "checkin-reminder"
  ]);
  let houseRules: string | null = null;
  if (HOUSE_RULES_ACTIONS.has(action)) {
    try {
      const doc = await adminDb.collection("settings").doc("websiteContent").get();
      houseRules = typeof doc.data()?.houseRules === "string" ? doc.data()?.houseRules : null;
    } catch (error) {
      console.warn(`Failed to load websiteContent.houseRules for ${action} email; continuing without it.`, error);
      houseRules = null;
    }
    // Per HC-02 (decision #329): resolve the check-in / check-out time
    // tokens against the LIVE `settings/hotelConfig` values, so the
    // rules can never quote a time the booking flow contradicts.
    houseRules = await resolveHouseRulesTimes(houseRules);
  }

  // Per HC-01 (decision #328): the templates below render the hotel's
  // contact details, so they are built INSIDE the contact render
  // context. The context is set and cleared synchronously, so the
  // concurrent fan-out in `handleEmailTrigger` cannot interleave two
  // different contacts.
  const contact = await loadHotelContact();
  const templates: Record<string, { subject: string; html: string; attachments?: Array<{ filename: string; content: Buffer }> }> = renderWithContact(contact, () => ({
    "booking-submitted": {
      // Per MRB-09 (2026-08-02, per decision #168): the
      // subject uses the reservation ref when the view
      // is reservation-scope (N>1). N=1 keeps the
      // legacy `Booking request received: <bookingRef>`
      // subject byte-equivalent.
      subject: booking.reservationRef
        ? `[${config.brandName}] Booking request received: ${booking.reservationRef} (${booking.roomCount || 1} room${booking.roomCount === 1 ? "" : "s"})`
        : `[${config.brandName}] Booking request received: ${booking.bookingRef}`,
      html: bookingSubmittedEmail(booking)
    },
    "payment-confirmed": {
      subject: booking.reservationRef
        ? `[${config.brandName}] Payment confirmed: ${booking.reservationRef} (${booking.roomCount || 1} room${booking.roomCount === 1 ? "" : "s"})`
        : `[${config.brandName}] Payment confirmed: ${booking.bookingRef}`,
      html: paymentConfirmedEmail(booking, houseRules)
    },
    "booking-confirmed": {
      subject: booking.reservationRef
        ? `[${config.brandName}] Booking confirmed: ${booking.reservationRef} (${booking.roomCount || 1} room${booking.roomCount === 1 ? "" : "s"})`
        : `[${config.brandName}] Booking confirmed: ${booking.bookingRef}`,
      html: bookingConfirmedEmail(booking, houseRules),
      // G-03 (E2E audit 2026-07-17): attach the receipt PDF required
      // by Decision #82. Generated server-side from persisted
      // booking/folio data. Does not expose private payment-proof
      // or ID URLs.
      attachments: [{
        filename: booking.reservationRef
          ? `receipt-${String(booking.reservationRef).replace(/[^a-zA-Z0-9_-]/g, "")}.pdf`
          : `receipt-${String(booking.bookingRef || "booking").replace(/[^a-zA-Z0-9_-]/g, "")}.pdf`,
        content: generateReceiptPdf(booking)
      }]
    },
    "checkin-reminder": {
      subject: booking.reservationRef
        ? `[${config.brandName}] Check-in reminder: ${booking.reservationRef} (${booking.roomCount || 1} room${booking.roomCount === 1 ? "" : "s"})`
        : `[${config.brandName}] Check-in reminder: ${booking.bookingRef}`,
      html: checkinReminderEmail(booking, houseRules)
    },
    "booking-cancelled": {
      subject: booking.reservationRef
        ? `[${config.brandName}] Booking cancelled: ${booking.reservationRef} (${booking.roomCount || 1} room${booking.roomCount === 1 ? "" : "s"})`
        : `[${config.brandName}] Booking cancelled: ${booking.bookingRef}`,
      html: bookingCancelledEmail(booking)
    },
    // Per MRB-09 (2026-08-02, per decision #168): the
    // reservation-scope cancel. Fires from MRB-13's
    // reservation-scope cancel path (`scope: "reservation"`
    // in `POST /api/bookings/cancel`). The body lists every
    // cancelled room with its own ref + final state. The
    // subject uses the reservation ref (never a per-room
    // ref) so the email is unambiguous about which
    // reservation it covers. A partial reservation-scope
    // action (e.g. one room cancelled out of three) sends
    // this same action with the surviving rooms'
    // `status`/`cancelledAt` fields set on the projection
    // — the template's "rooms affected" / "rooms remaining"
    // split makes the partial state explicit.
    "booking-cancelled-reservation": {
      subject: booking.reservationRef
        ? `[${config.brandName}] Reservation updated: ${booking.reservationRef} (${booking.roomCount || 1} room${booking.roomCount === 1 ? "" : "s"})`
        : `[${config.brandName}] Reservation updated: ${booking.bookingRef}`,
      html: bookingCancelledReservationEmail(booking)
    },
    "discount-rejected": {
      subject: `[${config.brandName}] Discount verification update: ${booking.bookingRef}`,
      html: discountRejectedEmail(booking)
    },
    "booking-rescheduled": {
      subject: booking.reservationRef
        ? `[${config.brandName}] Reservation updated: ${booking.reservationRef} (${booking.roomCount || 1} room${booking.roomCount === 1 ? "" : "s"})`
        : `[${config.brandName}] Booking updated: ${booking.bookingRef}`,
      html: bookingRescheduledEmail(booking)
    },
    "payment-rejected": {
      subject: `[${config.brandName}] Action needed: payment proof rejected for ${booking.bookingRef}`,
      html: paymentRejectedEmail(booking)
    },
    // Per CRL-08 (2026-08-03, per decision #174):
    // the refund-state email. The template function
    // returns `{ subject, html }` because the
    // subject depends on the `liabilityProjection`
    // field (`"Refund update: <ref>"` with no
    // room-count parenthetical). The handler fires
    // this action when a successful `add-refund`
    // commit changes the liability state (the
    // state-change gate is the trigger, not the
    // refund entry itself — a sub-state partial
    // does not re-send). The booking view passed
    // by the handler carries `liabilityProjection`
    // (the live `computeCancellationLiabilityState`
    // result) + `latestRefund` (the just-committed
    // refund entry, used for the "Latest refund"
    // row).
    "booking-refund-processed": bookingRefundProcessedEmail(booking)
  }));

  const template = templates[action];
  if (!template) {
    throw new Error("Unsupported booking email trigger.");
  }

  // ETR-22.10: pass the booking view's test-run fields so
  // `sendEmail` can prepend the subject prefix (`[PROD TEST] ` /
  // `[STG TEST] `). Staging auto-detects inside `sendEmail`.
  const banner = {
    isTestData: booking?.isTestData === true,
    testRunName: typeof booking?.testRunName === "string" ? booking.testRunName : undefined,
    testRunEnvironment: booking?.testRunEnvironment === "staging" || booking?.testRunEnvironment === "production"
      ? booking.testRunEnvironment
      : undefined
  };
  await sendEmail(booking.guestEmail, template.subject, template.html, template.attachments, banner);
}

// Per CWB-02 / decision #122 (2026-07-23): confirm-with-balance
// is a dedicated trigger because the email body needs the
// original balance and staff reason, not just the booking
// document. Mirrors the dedicated `staffNewBookingEmail` /
// `staffNewPaymentEmail` pattern. Fired from
// `handleConfirmBookingWithBalance` after the transaction
// commits so the booking snapshot reflects the new status
// (`confirmed`) and the four `confirmedWithBalance*` fields.
//
// Room number is intentionally omitted (booking is not yet
// `checked-in` per the room-number-visibility rule). The
// template uses the room type the same way
// `bookingConfirmedEmail` does.
export async function sendBookingConfirmedWithBalanceTrigger(booking: any, balance: number, reason: string) {
  if (!(await isEmailTriggerEnabledServer("booking-confirmed-with-balance"))) {
    console.log("[email-triggers] Skipping disabled trigger: booking-confirmed-with-balance");
    return;
  }
  const safeBalance = Number.isFinite(balance) ? Math.max(Number(balance), 0) : 0;
  const safeReason = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
  const subject = `[${config.brandName}] Booking confirmed: ${booking.bookingRef} (₱${safeBalance.toLocaleString("en-PH")} due at check-in)`;
  // Per HC-01 (decision #328): both the body AND the receipt PDF
  // render the hotel's contact details, so they are built inside the
  // contact render context.
  const contact = await loadHotelContact();
  const { html, attachments } = renderWithContact(contact, () => ({
    html: bookingConfirmedWithBalanceEmail(booking, safeBalance, safeReason),
    // Reuse the same receipt PDF attached to the standard
    // booking-confirmed email — the folio snapshot at confirm
    // time is the same.
    attachments: [{
      filename: `receipt-${String(booking.bookingRef || "booking").replace(/[^a-zA-Z0-9_-]/g, "")}.pdf`,
      content: generateReceiptPdf(booking)
    }]
  }));
  // ETR-22.10: pass the booking's test-run banner state for
  // the subject prefix. Staging auto-detects inside `sendEmail`.
  const banner = {
    isTestData: booking?.isTestData === true,
    testRunName: typeof booking?.testRunName === "string" ? booking.testRunName : undefined,
    testRunEnvironment: booking?.testRunEnvironment === "staging" || booking?.testRunEnvironment === "production"
      ? booking.testRunEnvironment
      : undefined
  };
  await sendEmail(booking.guestEmail, subject, html, attachments, banner);
}

// Per RSQ-01 (2026-11-19): the reservation-scope view for the
// staff RESEND of the `booking-rescheduled` template.
//
// The inline reschedule path (`handleRescheduleBooking` +
// `handleAddRoomToReservation`) hands the trigger a
// reservation-scope view built from the transaction's
// post-commit state — every room in the block is listed. The
// generic resend path hands the trigger the single booking doc,
// which for an N-room reservation renders ONLY the lead room — so
// a manually re-sent "your booking changed" email would show the
// guest one room while their reservation has N.
//
// This helper closes that gap by rebuilding the same view
// (`buildReservationEmailView`) from the CURRENT state. The
// resend renders the live state, not the state at the moment of
// the original move — which is what the desk wants when they
// re-send after a delivery failure.
//
// A legacy booking with no `reservationId` (pre-MRB-01) has no
// reservation header; the per-child view is correct for it and is
// returned unchanged.
async function buildRescheduledEmailView(booking: any): Promise<any> {
  const reservationId = String(booking?.reservationId || "").trim();
  if (!reservationId) return booking;
  try {
    const [reservationSnap, childrenSnap] = await Promise.all([
      adminDb.collection("reservations").doc(reservationId).get(),
      adminDb.collection("bookings").where("reservationId", "==", reservationId).get()
    ]);
    if (!reservationSnap.exists) return booking;
    const children = childrenSnap.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
    return buildReservationEmailView({ id: reservationId, ...reservationSnap.data() }, children) ?? booking;
  } catch (viewErr) {
    // A failed view build must not block the resend — the
    // per-child view is a lesser email, not a missing one.
    console.error("Failed to build the reservation view for the booking-rescheduled resend:", viewErr);
    return booking;
  }
}

export async function handleEmailTrigger(req: VercelRequest, res: VercelResponse, action: EmailAction) {
  const isCronReminderRequest = action === "checkin-reminder" && req.method === "GET";

  if (req.method !== "POST" && !isCronReminderRequest) {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  try {
    if (action === "corporate-inquiry") {
      const inquiry = req.body?.inquiry || req.body || {};
      await sendCorporateInquiryTrigger(inquiry);
      return res.status(200).json({ success: true });
    }

    if (action === "early-checkin-request") {
      // Per EC-02 (2026-08-21): defense-in-depth gate on the
      // admin Rewards Settings toggle. The guest-side UI hides
      // the button when `earlyCheckInEnabled === false`, but a
      // member could craft a direct API call regardless. Re-read
      // `settings/rewardsConfig` on every request (not memoized
      // — the admin toggle can flip at any time) and reject
      // with 403 if disabled. Mirrors the existing
      // `memberDiscountEnabled` / `pointsEnabled` reads at
      // `guest-app/server/handlers/bookings.ts:2582` /
      // `:11102`. The flag defaults to `true` (the pre-EC-02
      // behavior) when absent — non-breaking for deployments
      // that haven't explicitly turned the perk off.
      try {
        const rewardsRef = adminDb.doc("settings/rewardsConfig");
        const rewardsSnap = await rewardsRef.get();
        const rewardsCfg = rewardsSnap.exists ? rewardsSnap.data() : null;
        if (rewardsCfg && rewardsCfg.earlyCheckInEnabled === false) {
          return res.status(403).json({
            success: false,
            error: "Early check-in requests are currently disabled by the hotel."
          });
        }
      } catch (gateErr) {
        // Per the existing pattern at bookings.ts:2582-2586
        // (the catch is logged + the perk proceeds with the
        // default-true assumption so a transient read failure
        // doesn't accidentally lock members out). The
        // console.error matches the admin-notification write
        // pattern at lib/notifications.ts:74.
        console.error("[early-checkin] Failed to read rewardsConfig gate:", gateErr);
      }

      const hasStaff = Boolean((req as any).staff?.success);
      const booking = await findBooking(req, { requireGuestMatch: !hasStaff });
      if (!booking) {
        return res.status(404).json({ success: false, error: "Booking not found." });
      }

      // Per fix/early-checkin-payment-uploaded-allowlist (2026-08-21):
      // loosen the status gate from a single-string `"confirmed"`
      // check to a 3-status allowlist. The pre-fix gate rejected
      // every `payment-uploaded` and `payment-confirmed` booking
      // with a 400 even though the booking was definitely happening
      // — a guest who paid (GCash/bank) was forced to wait for
      // staff verification before they could request early
      // check-in. The expanded allowlist covers the three states
      // where the booking is real and upcoming:
      //   - `payment-uploaded` — guest paid, awaiting staff
      //     verification (the common case for online payments)
      //   - `payment-confirmed` — staff verified, not yet
      //     transitioned to `confirmed` (rare but valid)
      //   - `confirmed` — fully confirmed (the existing case)
      // All other statuses (`pending`, `checked-in`, `checked-out`,
      // `cancelled`) still reject with a clear 400. The matching
      // client gate lives in `BookingConfirmPage.tsx`
      // (`showEarlyCheckInButton`) so the button only appears
      // when the booking is in one of the three allowed states
      // — the two sides stay in sync so a guest never sees a
      // button that secretly won't work.
      const ALLOWED_EARLY_CHECKIN_STATUSES = [
        "payment-uploaded",
        "payment-confirmed",
        "confirmed"
      ] as const;
      if (!ALLOWED_EARLY_CHECKIN_STATUSES.includes(booking.status as typeof ALLOWED_EARLY_CHECKIN_STATUSES[number])) {
        return res.status(400).json({ success: false, error: `Early check-in request is not allowed for bookings with status '${booking.status}'.` });
      }

      // Enforce check-in date has not passed
      const checkInDateObj = toDate(booking.checkIn);
      if (!checkInDateObj) {
        return res.status(400).json({ success: false, error: "Invalid check-in date." });
      }
      const year = checkInDateObj.getFullYear();
      const month = String(checkInDateObj.getMonth() + 1).padStart(2, "0");
      const day = String(checkInDateObj.getDate()).padStart(2, "0");
      const checkInStr = `${year}-${month}-${day}`;

      const { todayStr } = getManilaDateInfo(config.timezone);
      if (checkInStr < todayStr) {
        return res.status(400).json({ success: false, error: "Early check-in request is not allowed as the check-in date has already passed." });
      }

      // Block if already approved
      if (booking.earlyCheckIn?.status === "approved") {
        return res.status(400).json({ success: false, error: "Early check-in has already been approved for this booking." });
      }

      const earlyCheckinRequestSchema = z.object({
        requestedCheckInTime: z.string().trim().min(1).max(20).optional().default("12:00 PM"),
        notes: z.string().trim().max(500).optional().default("")
      });

      const bodyData = req.body?.request || req.body || {};
      const parsed = earlyCheckinRequestSchema.safeParse(bodyData);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: "Please provide a valid requested check-in time (max 20 characters) and notes (max 500 characters)." });
      }
      const request = parsed.data;

      const earlyCheckIn = {
        source: "guest-request",
        status: "requested",
        requestedTime: request.requestedCheckInTime,
        notes: request.notes || "",
        requestedAt: new Date().toISOString(),
        resolvedAt: null,
        resolvedBy: null,
        staffNote: null
      };

      await adminDb.collection("bookings").doc(booking.id).update({
        earlyCheckIn
      });

      await sendEarlyCheckinRequestTrigger(booking, request);
      // Per EC-01 (2026-08-21): fan out a `notifications` doc
      // so the staff bell + dashboard widget pick it up in
      // addition to the email above. Mirrors the post-NC-01
      // pattern — MUST be awaited (not `void`-ed), so Vercel
      // cannot freeze/recycle between the email and the doc
      // write. Title is PII-safe: bookingRef + room number
      // only — never guestEmail. Room number is looked up from
      // the booking's `roomNumber` field (may be `null` for
      // confirmed-but-pre-room-assignment stays; writeNotification
      // handles null gracefully).
      await writeNotification({
        type: "early-checkin-request",
        title: `Early check-in requested — ${booking.bookingRef || "pending"}`,
        entityType: "booking",
        entityId: booking.id,
        roomNumber: (booking as any).roomNumber ?? null,
        bookingRef: booking.bookingRef ?? null
      });
      return res.status(200).json({ success: true });
    }

    // Per W4.4 / decision #104: voucher-issued is a staff-triggered
    // re-send path. The normal addVoucher flow fires the email
    // inline from the AdminContext; this endpoint exists for the
    // "Email to guest" action on an existing voucher. The
    // recipient (voucher.guestEmail) is server-controlled from
    // the voucher doc.
    if (action === "voucher-issued") {
      if (!(req as any).staff?.success) {
        return res.status(401).json({ success: false, error: "Staff authentication is required to issue voucher emails." });
      }
      const voucherInput = req.body?.voucher;
      if (!voucherInput?.code || !voucherInput?.guestEmail) {
        return res.status(400).json({ success: false, error: "Voucher code and guestEmail are required." });
      }
      await sendVoucherIssuedTrigger(voucherInput);
      return res.status(200).json({ success: true });
    }

    if (action === "checkin-reminder" && !req.body?.bookingId && !req.body?.bookingRef) {
      if (!(await isEmailTriggerEnabledServer("checkin-reminder"))) {
        console.log("[email-triggers] Skipping disabled cron trigger: checkin-reminder");
        const disabledData = { sent: 0, skipped: 0, disabled: true, reservations: 0, legacySingles: 0 };
        res.status(200).json({ success: true, data: disabledData });
        return;
      }
      const bookings = await getTomorrowConfirmedBookings();
      // Per MRB-09 (2026-08-02, per decision #168): the
      // reservation-scope cron. The pre-MRB-09 code sent
      // one email per booking doc, which produced N
      // duplicate reminders for an N-room reservation —
      // the cron would fire N identical-looking emails
      // (same subject, same body, same guest email) at
      // the same time, all carrying the same room info
      // because the body rendered only the first room.
      // The new shape groups children by `reservationId`
      // and sends ONE email per reservation, using the
      // reservation-scope view (every room listed).
      // Legacy pre-MRB-01 bookings (no `reservationId`)
      // continue through the per-child path.
      const pending = bookings.filter((booking: any) => !booking?.reminderSentAt);
      const reservationGroups = new Map<string, any[]>();
      const legacySingles: any[] = [];
      for (const booking of pending) {
        const reservationId = String(booking?.reservationId || "").trim();
        if (reservationId) {
          const list = reservationGroups.get(reservationId) || [];
          list.push(booking);
          reservationGroups.set(reservationId, list);
        } else {
          legacySingles.push(booking);
        }
      }
      // For each reservation, pick the first child as
      // the "anchor" booking (carries the
      // `reminderSentAt` flag) and pass the per-child
      // data as the basis for the reservation view.
      // The view is built from the captured per-child
      // snapshot — for the cron, we use the child
      // doc's `reservationId` + the live read of the
      // sibling children to populate the rooms list.
      const reservationAnchors: Array<{ anchor: any; reservationId: string }> = [];
      for (const [reservationId, children] of reservationGroups.entries()) {
        // Skip reservations that have already been
        // reminded via any sibling's `reminderSentAt`
        // (the filter above already removed children
        // with `reminderSentAt`, so the first child
        // here is a fresh anchor). The other children
        // get their own `reminderSentAt` stamp in
        // the same loop below.
        reservationAnchors.push({ anchor: children[0], reservationId });
      }
      // Build the reservation views in parallel.
      const reservationViewPromises = reservationAnchors.map(async ({ anchor, reservationId }) => {
        const reservationRef = adminDb.collection("reservations").doc(reservationId);
        const [reservationSnap, childrenSnap] = await Promise.all([
          reservationRef.get(),
          adminDb.collection("bookings")
            .where("reservationId", "==", reservationId)
            .get()
        ]);
        if (!reservationSnap.exists) {
          // Reservation doc missing — fall back to the
          // anchor's per-child data so the cron
          // doesn't skip the reminder.
          return { anchor, view: anchor };
        }
        const children = childrenSnap.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
        return { anchor, view: buildReservationEmailView({ id: reservationId, ...reservationSnap.data() }, children) };
      });
      const resolvedReservationViews = await Promise.all(reservationViewPromises);
      // Send one email per reservation (using the view) + one per legacy
      // single-room booking, stamping `reminderSentAt` immediately per
      // succeeded send so a single failure never causes duplicate emails on retry.
      const stamp = new Date();
      let sentCount = 0;
      let failedCount = 0;
      const reservationTasks = resolvedReservationViews.map(async ({ anchor, view }) => {
        const resId = String((anchor as any).reservationId || "");
        const children = reservationGroups.get(resId) || [anchor];
        await sendBookingTrigger(action, view || anchor);
        await Promise.all(
          children.map((child: any) =>
            adminDb.collection("bookings").doc(child.id).update({ reminderSentAt: stamp }).catch(() => null)
          )
        );
        sentCount += children.length;
      });
      const singleTasks = legacySingles.map(async (single: any) => {
        await sendBookingTrigger(action, single);
        await adminDb.collection("bookings").doc(single.id).update({ reminderSentAt: stamp }).catch(() => null);
        sentCount += 1;
      });
      const settled = await Promise.allSettled([...reservationTasks, ...singleTasks]);
      for (const r of settled) {
        if (r.status === "rejected") {
          failedCount += 1;
          console.error("[checkin-reminder] per-booking send failed:", r.reason);
        }
      }
      return res.status(200).json({
        success: true,
        data: {
          sent: sentCount,
          failed: failedCount,
          skipped: bookings.length - pending.length,
          // Diagnostic — the cron response surfaces
          // the grouping (how many reservation-scope
          // emails vs legacy single-room emails) so
          // the next audit can verify the
          // consolidation worked.
          reservations: reservationAnchors.length,
          legacySingles: legacySingles.length
        }
      });
    }

    const hasStaff = Boolean((req as any).staff?.success);
    const booking = await findBooking(req, { requireGuestMatch: !hasStaff });
    if (!booking) {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }

    // Per RSQ-01 (2026-11-19): the `booking-rescheduled` resend
    // renders the reservation-scope view (every room in the
    // block), matching what the inline reschedule path sent.
    // Every other action keeps the per-child view.
    const emailView = action === "booking-rescheduled"
      ? await buildRescheduledEmailView(booking)
      : booking;

    await sendBookingTrigger(action, emailView, { bypassTriggerToggle: hasStaff });

    if (hasStaff && booking?.id) {
      try {
        const staffUid = String((req as any).staff?.uid || "");
        const staffEmail = String((req as any).staff?.email || "Staff");
        const sentByName = (staffUid ? await resolveStaffDisplayName(staffUid) : "") || staffEmail;
        await adminDb
          .collection("bookings")
          .doc(String(booking.id))
          .update({
            emailResendHistory: FieldValue.arrayUnion({
              action,
              recipient: String((booking as any).guestEmail || ""),
              sentBy: staffUid,
              sentByName,
              sentAt: new Date().toISOString(),
            }),
          });
      } catch (historyErr) {
        console.error("[email] failed to record emailResendHistory:", historyErr);
      }
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Email trigger failed:", error);
    const message = error instanceof Error ? error.message : "Unable to send email. Please try again.";
    const status = message.includes("required") ? 400 : 500;
    return res.status(status).json({ success: false, error: message });
  }
}

export async function handleEmailPreview(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  // Double check staff auth
  if (!(req as any).staff?.success) {
    return res.status(401).json({ success: false, error: "Staff authentication is required." });
  }

  const { template } = req.body || {};
  if (!template) {
    return res.status(400).json({ success: false, error: "Template parameter is required." });
  }
  // The staff preview sends the hotel's house rules so the preview
  // matches what the guest actually receives. It is resolved against
  // the LIVE check-in / check-out times below, exactly like the live
  // send path, so the two can never disagree (HC-02, decision #329).
  let houseRules: string | null =
    typeof (req.body || {}).houseRules === "string" ? (req.body || {}).houseRules : null;

  const mockBooking = {
    bookingRef: "BK-2026-MOCK",
    guestName: "Juan Dela Cruz",
    guestEmail: "juan.delacruz@example.com",
    guestPhone: "+63 917 123 4567",
    roomNumber: "201",
    roomName: "Deluxe Ocean View",
    roomType: "deluxe",
    checkIn: new Date(Date.now() + 86400000 * 2), // 2 days from now
    checkOut: new Date(Date.now() + 86400000 * 4), // 4 days from now
    numNights: 2,
    totalPrice: 8500,
    paymentMethod: "gcash",
    status: "confirmed",
    specialRequests: "High floor requested. Anniversary trip.",
    discountType: "senior",
    discountRejectionReason: "ID photo was blurred and expired.",
    cancellationReason: "Flight cancelled due to weather.",
    lookupToken: "mock-lookup-token-xyz"
  };

  const mockInquiry = {
    companyName: "Acme Tech Solutions Inc.",
    contactPerson: "Jane Smith",
    email: "corporate@acme.com",
    phone: "+63 2 8123 4567",
    numRooms: "5 rooms",
    preferredDates: "Oct 12 - Oct 15, 2026",
    specialRequirements: "Requires high-speed Wi-Fi, early breakfast setup, and project room space."
  };

  const mockContactInquiry = {
    name: "Maria Santos",
    email: "maria.santos@example.com",
    phone: "+63 917 555 0123",
    subject: "Airport transfer availability",
    message: "Do you offer airport pickup for two guests arriving in the afternoon?"
  };

  const mockEarlyCheckinRequest = {
    requestedCheckInTime: "10:30 AM",
    notes: "Arriving early from Bohol airport. Hoping to check in early to rest."
  };

  const mockVoucher = {
    code: "SPARKWELCOME10",
    guestEmail: "juan.delacruz@example.com",
    discountType: "percent",
    discountValue: 10,
    applicableRoomTypes: ["deluxe", "executive"],
    expiresAt: new Date(Date.now() + 86400000 * 30), // 30 days from now
    usageCap: 1
  };

  const mockStoreOrder = {
    orderRef: "ORD-2026-MOCK",
    roomNumber: "201",
    guestEmail: "juan.delacruz@example.com",
    paymentMethod: "add-to-bill",
    totalAmount: 450,
    status: "confirmed",
    items: [
      { name: "Pork Silog Extra", quantity: 2, price: 150 },
      { name: "Mineral Water 1L", quantity: 2, price: 75 }
    ],
    cancellationReason: "Decided to dine out instead."
  };

  const mockPaymentProof = {
    amount: 8500,
    method: "gcash",
    note: "GCash reference ID: 123456789",
    paymentProofUrl: "https://example.com/mock-receipt.png"
  };

  try {
    // ETR-22.b: enrich `mockBooking` with the most-recent active
    // test run in the current deployment environment, so the
    // preview renders the same banner the guest would actually
    // see when the email fires. Falls back to no test-run banner
    // when (a) the read fails, (b) no active run exists in this
    // environment, or (c) the request body explicitly overrides
    // the auto-detect. The override path is opt-in — staff set
    // `{ isTestData: true, testRunName: "...", testRunEnvironment:
    // "staging"|"production" }` in the JSON body to force a
    // specific scenario (useful for QAing a closed run without
    // re-opening it).
    let enrichedMockBooking = { ...mockBooking };
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const overrideFlag = body.isTestData === true;
      const overrideNameRaw = typeof body.testRunName === "string" ? body.testRunName.trim() : "";
      const overrideEnvRaw = body.testRunEnvironment;
      const overrideEnv = overrideEnvRaw === "staging" || overrideEnvRaw === "production"
        ? overrideEnvRaw
        : null;
      if (overrideFlag || overrideNameRaw || overrideEnv) {
        enrichedMockBooking = {
          ...enrichedMockBooking,
          isTestData: true,
          testRunName: overrideNameRaw,
          testRunEnvironment: overrideEnv || undefined
        };
      } else {
        // Auto-detect: query testRuns for the most recent active
        // run in the current deployment environment. Scoped
        // query (status + environment equality + orderBy
        // createdAt) — uses the existing testRuns collection
        // composite index.
        const currentEnv = isStagingProject() ? "staging" : "production";
        const snap = await adminDb.collection("testRuns")
          .where("status", "==", "active")
          .where("environment", "==", currentEnv)
          .orderBy("createdAt", "desc")
          .limit(1)
          .get();
        if (!snap.empty) {
          const run = snap.docs[0].data() || {};
          const runEnv = run.environment === "staging" || run.environment === "production"
            ? run.environment
            : currentEnv;
          enrichedMockBooking = {
            ...enrichedMockBooking,
            isTestData: true,
            testRunName: typeof run.name === "string" ? run.name : "",
            testRunEnvironment: runEnv
          };
        }
      }
    } catch (previewRunErr) {
      // Best-effort: never block the preview on a failed
      // read. Falls back to no test-run banner (the staging
      // banner still fires inside `environmentBanner` if the
      // deployment is staging).
      console.error("Failed to enrich preview with active test run:", previewRunErr);
    }

    // Per HC-01 (decision #328): the preview renders the hotel's
    // contact details exactly as the guest will see them, so it
    // resolves the same runtime contact the real send does.
    const contact = await loadHotelContact();
    // Per HC-02 (decision #329): same for the house-rules times.
    houseRules = await resolveHouseRulesTimes(houseRules);
    const restoreContact = beginContactRender(contact);
    let html = "";
    try {
      switch (template) {
        case "booking-submitted":
          html = bookingSubmittedEmail(enrichedMockBooking);
          break;
        case "payment-confirmed":
          // ECE-01: pass houseRules from request body so the staff can
          // preview exactly what the guest will see.
          html = paymentConfirmedEmail(enrichedMockBooking, typeof houseRules === "string" ? houseRules : null);
          break;
        case "booking-confirmed":
          // ECE-02: pass houseRules from request body so the staff can
          // preview exactly what the guest will see (mirrors the
          // payment-confirmed preview above).
          html = bookingConfirmedEmail(enrichedMockBooking, typeof houseRules === "string" ? houseRules : null);
          break;
        case "booking-confirmed-with-balance":
          // Per CWB-02: preview uses mock balance + reason so
          // the design / copy is reviewable from the email
          // preview panel without a real confirm-with-balance
          // flow. The room number is intentionally omitted
          // (booking is not yet `checked-in`).
          html = bookingConfirmedWithBalanceEmail(
            { ...enrichedMockBooking, roomNumber: "" },
            2750,
            "Guest paid a 70% deposit; remaining 30% will be collected at check-in."
          );
          break;
        case "checkin-reminder":
          // ECE-02: pass houseRules from request body so the staff can
          // preview exactly what the guest will see (mirrors the
          // payment-confirmed preview above).
          html = checkinReminderEmail(enrichedMockBooking, typeof houseRules === "string" ? houseRules : null);
          break;
        case "booking-cancelled":
          html = bookingCancelledEmail(enrichedMockBooking);
          break;
        case "booking-cancelled-reservation":
          // Per MRB-09 (2026-08-02, per decision #168):
          // the reservation-scope cancel preview. Use a
          // mock reservation view (3 rooms, one
          // cancelled) so staff can sanity-check both
          // the full-cancel and the partial-cancel
          // shape from the preview pane.
          html = bookingCancelledReservationEmail({
            ...enrichedMockBooking,
            reservationRef: "R-20260802-00001",
            reservationId: "rsv-mock",
            isReservation: true,
            roomCount: 3,
            activeRoomCount: 2,
            rooms: [
              { position: 1, bookingRef: "SI-20260802-00001", roomType: "Deluxe Sea View", numAdults: 2, numChildren: 0, extraBedCount: 0, hasAnyBreakfast: false, totalPrice: 7200 },
              { position: 2, bookingRef: "SI-20260802-00002", roomType: "Standard Twin", numAdults: 1, numChildren: 0, extraBedCount: 0, hasAnyBreakfast: false, totalPrice: 3600, cancelledAt: new Date().toISOString() },
              { position: 3, bookingRef: "SI-20260802-00003", roomType: "Family Suite", numAdults: 2, numChildren: 1, extraBedCount: 0, hasAnyBreakfast: true, totalPrice: 9800 }
            ],
            cancellationReason: "Guest requested partial cancellation.",
            cancellationSource: "guest"
          });
          break;
        case "discount-rejected":
          html = discountRejectedEmail(enrichedMockBooking);
          break;
        case "payment-rejected":
          html = paymentRejectedEmail({
            ...enrichedMockBooking,
            // Per 2026-07-24 (refactor/unify-payment-reference-fields):
            // the canonical reference lives on the payment ledger,
            // not on the booking doc. Mock a single onsitePayments
            // entry so the "Reference on file" callout renders in
            // the preview.
            onsitePayments: [{ transactionReference: "1234567890" }],
            paymentRejectionReason: "Reference number does not match the bank record. Please re-upload a corrected proof with the correct reference number."
          });
          break;
        case "corporate-inquiry":
          html = corporateInquiryEmail(mockInquiry);
          break;
        case "corporate-inquiry-confirmation":
          html = corporateInquiryConfirmationEmail(mockInquiry);
          break;
        case "contact-inquiry":
          html = contactInquiryEmail(mockContactInquiry);
          break;
        case "contact-confirmation":
          html = contactConfirmationEmail(mockContactInquiry);
          break;
        case "early-checkin-request":
          html = earlyCheckinRequestEmail(enrichedMockBooking, mockEarlyCheckinRequest);
          break;
        case "early-checkin-resolve":
          const bookingForResolve = {
            ...enrichedMockBooking,
            earlyCheckIn: {
              status: "approved",
              requestedTime: "10:30 AM",
              confirmedTime: "11:00 AM",
              notes: "Arriving early from Bohol airport. Hoping to check in early to rest."
            }
          };
          html = earlyCheckinResolveEmail(bookingForResolve, "approved", "Room will be ready by 11:00 AM. Safe travels!");
          break;
        case "booking-rescheduled":
          html = bookingRescheduledEmail(enrichedMockBooking);
          break;
        case "voucher-issued":
          html = voucherIssuedEmail(mockVoucher);
          break;
        case "store-order-delivered":
          html = storeOrderDeliveredEmail(mockStoreOrder);
          break;
        case "store-order-cancelled":
          html = storeOrderCancelledEmail(mockStoreOrder);
          break;
        case "staff-new-booking":
          html = staffNewBookingEmail(enrichedMockBooking);
          break;
        case "staff-new-payment":
          html = staffNewPaymentEmail(enrichedMockBooking, mockPaymentProof);
          break;
        case "booking-refund-processed":
          html = bookingRefundProcessedEmail({
            ...enrichedMockBooking,
            liabilityProjection: {
              state: "partially-processed",
              stateLabel: "Partially refunded",
              processedAmount: 2000,
              outstandingAmount: 2250,
              retentionAmount: 0,
              liability: {
                approvedAmount: 4250,
                policyResult: {
                  netCollected: 8500,
                  refundPct: 50,
                  policyRefund: 4250,
                  retainedAmount: 4250,
                  policyText: "50% refundable up to 48 hours before check-in."
                }
              }
            },
            latestRefund: {
              amount: 2000,
              method: "gcash",
              transactionReference: "RF-2026-MOCK"
            }
          }).html;
          break;
        case "staff-guest-cancellation":
          html = staffGuestCancellationEmail({
            booking: enrichedMockBooking,
            scope: "room",
            cancelledCount: 1,
            netCollected: 8500,
            retainedAmount: 4250,
            policyRefund: 4250,
            reason: "Flight cancelled due to weather."
          });
          break;
        case "staff-refund-review":
          html = staffRefundReviewEmail({
            ...mockStoreOrder,
            guestName: "Juan Dela Cruz",
            paymentMethod: "gcash",
            paymentProofUrl: "https://example.com/mock-receipt.png",
            bookingId: "booking-mock-id"
          });
          break;
        case "spark-rewards-email-verification":
          html = sparkRewardsEmailVerificationEmail({
            guestName: "Maria Santos",
            email: "maria.santos@example.com",
            verificationLink: siteUrl("/verify-email?oobCode=sample-preview-code")
          });
          break;
        default:
          return res.status(400).json({ success: false, error: `Unknown email template: ${template}` });
      }
    } finally {
      restoreContact();
    }

    res.setHeader("Content-Type", "text/html");
    return res.status(200).send(html);
  } catch (error) {
    console.error("Email preview generation failed:", error);
    const message = error instanceof Error ? error.message : "Unable to generate preview. Please try again.";
    return res.status(500).json({ success: false, error: message });
  }
}
