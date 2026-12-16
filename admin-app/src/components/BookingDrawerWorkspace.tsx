import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  BedDouble,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  ClipboardCheck,
  Copy,
  CreditCard,
  History,
  LayoutDashboard,
  Loader2,
  Mail,
  MessageSquareText,
  MoreHorizontal,
  Phone,
  Save,
  Sparkles,
  StickyNote,
  Utensils,
  User,
  Users,
  Wallet,
  XCircle
} from "lucide-react";
import type { Booking } from "../context/AdminContext";
import { useAdmin } from "../context/AdminContext";
import {
  computeBreakfastCutoffState,
  getLatestPaymentReference,
  MIN_BREAKFAST_OVERRIDE_REASON_LENGTH,
  recomputeBreakfastTotal,
  // Per BR-07-P1 (2026-10-22): the CANONICAL breakfast
  // slot-key contract + the normaliser that folds the
  // legacy bare (`<date>-N`) and legacy 1-based
  // (`<date>-guest-N`) forms into it. The drawer, the guest
  // app, and the server all resolve slots through these
  // helpers, so the admin app cannot drift onto a
  // different index base than the guest app again.
  buildBreakfastSlotKey,
  buildBreakfastSlotKeyForBase,
  normalizeBreakfastSelections,
  // Per BR-12.1 (2026-10-15, decision #247): the
  // booking-drawer "Other Add-Ons" tab full edit UI
  // uses the same shared helpers as the public
  // booking flow (`computeOtherAddOnCutoffState`,
  // `recomputeOtherAddOnTotal`) — the source of truth is
  // shared across the guest-app + admin-app surfaces.
  //
  // NOTE: `getEnabledAddOnsByHotel` is NOT applied to the public
  // catalog payload. The endpoint already applied the `isEnabled`
  // filter and the hotel-wide master switch, and the public payload
  // carries no `isEnabled` field — re-filtering client-side would
  // drop every row.
  computeOtherAddOnCutoffState,
  recomputeOtherAddOnTotal,
  OTHER_ADD_ON_PREP_STATUS_LABELS,
  MAX_OTHER_ADD_ON_PREP_NOTE_LENGTH,
  normalizeOtherAddOnPrepStatus,
  isOtherAddOnBookingMutable,
  type OtherAddOnPrepStatus,
  type BreakfastSelectionEntry,
  type BreakfastServedEntry,
  type OtherAddOnSelectionEntry,
  type OtherAddOnsCatalogResponse,
  type OtherAddOnsCatalogRow,
  type PublicBreakfastConfig,
  type PublicBreakfastMeal,
  // Per ATR-05 (2026-11-20): the ONE shared staff-UID →
  // display-name resolver.
  buildStaffNameMap,
  staffNameFor
} from "@spark-inn/shared";
import { cn } from "../utils/cn";
// Per ATR-05 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the
// booking drawer's provenance line — who created this booking, who
// checked the guest in, who checked them out.
import { BookingProvenanceLine } from "./BookingProvenanceLine";
import { formatPrice } from "../utils/format";
// Per P0-ADMIN-API-BASE (2026-10-22): the admin app is a SEPARATE
// Vercel project from the guest app that serves `/api/*`. The admin
// project's `vercel.json` rewrites every unmatched path to
// `index.html`, so a relative `/api/...` fetch lands on the SPA shell
// (HTTP 200 `text/html`) instead of the API. Every staff API call must
// therefore go through `getApiBaseUrl()`, which resolves the guest
// origin (prod / staging / localhost) from the admin hostname.
import { getApiBaseUrl } from "../utils/apiBaseUrl";
import {
  ADDONS_CATALOG_LOAD_ERROR,
  resolveAddOnsCatalogView
} from "../utils/addOnsCatalogView";
import {
  BREAKFAST_CATALOG_LOAD_ERROR,
  resolveBreakfastCatalogView,
  type PublicBreakfastConfigResponse
} from "../utils/breakfastCatalogView";
import { auth } from "../firebase/auth";
import { useToast } from "./Toast";
import { StatusBadge } from "./StatusBadge";
import { Modal } from "./Modal";
// Per BR-06 (decision #235, 2026-10-13): the refund
// category filter chip + the standalone "Mark as paid"
// modal for the Refunds admin surface. The categories
// match the BR-01 `OnsitePayment` extension
// (`category?: "cancellation" | "breakfast" | null`).
const REFUND_CATEGORY_OPTIONS = [
  { key: "all", label: "All" },
  { key: "cancellation", label: "Cancellation" },
  { key: "breakfast", label: "Breakfast" },
  // Per BR-12.1 (2026-10-15, decision #247): the
  // Refunds admin surface filter chip gains the new
  // "Other add-on" category — mirrors the unified
  // `markRefundPaid` helper's `category` union.
  { key: "otherAddOn", label: "Other add-on" }
] as const;
type RefundCategoryFilterKey = (typeof REFUND_CATEGORY_OPTIONS)[number]["key"];

// Per BR-06: the standalone "Mark as paid" modal posts
// to `/api/refunds/mark-paid` (the new endpoint the
// BR-06 spec wired into the existing catch-all handler).
async function postMarkRefundPaid(input: {
  bookingId: string;
  refundId: string;
  method: string;
  transactionReference?: string | null;
  note?: string | null;
}): Promise<{ success: boolean; newBookingPaidAmount?: number; refundEntry?: any; alreadyPaid?: boolean; error?: string }> {
  // The admin-app posts to the same `apiBaseUrl` the rest
  // of the staff app uses (mirrors the existing
  // `markBreakfastRefundPaid` wrapper in AdminContext).
  //
  // Per P0-ADMIN-API-BASE (2026-10-22): the pre-fix code read a
  // `window.__API_BASE_URL` global that is injected NOWHERE, so it
  // silently fell back to the relative "/api" — which, on the admin
  // origin, hits the SPA rewrite and returns HTML. The endpoint also
  // requires a staff Bearer token (`authenticateStaff`), which the
  // pre-fix call never sent. Both are fixed here.
  const apiBaseUrl = getApiBaseUrl().replace(/\/$/, "");
  try {
    const token = await auth.currentUser?.getIdToken();
    const resp = await fetch(`${apiBaseUrl}/api/refunds/mark-paid`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: token ? `Bearer ${token}` : ""
      },
      // No `credentials: "include"` — the guest API echoes the admin
      // origin but does NOT send `Access-Control-Allow-Credentials`,
      // so a credentialed cross-origin request would have its
      // response blocked by the browser. The staff Bearer token is
      // the credential.
      body: JSON.stringify({
        bookingId: input.bookingId,
        refundId: input.refundId,
        method: input.method,
        transactionReference: input.transactionReference || null,
        note: input.note || null
      })
    });
    const payload = await resp.json().catch(() => ({}));
    return {
      success: Boolean(resp.ok && payload?.success),
      newBookingPaidAmount: payload?.newBookingPaidAmount,
      refundEntry: payload?.refundEntry,
      alreadyPaid: Boolean(payload?.alreadyPaid),
      error: payload?.error
    };
  } catch (err: any) {
    return { success: false, error: err?.message || "Network error." };
  }
}

export type BookingDrawerSection =
  | "overview"
  | "check-in"
  | "folio"
  | "breakfast"
  | "addons"
  | "history"
  | "more";

interface BookingDrawerWorkspaceHeaderProps {
  booking: Booking;
  activeSection: BookingDrawerSection;
  onSectionChange: (section: BookingDrawerSection) => void;
  totalPaid: number;
  balance: number;
  /**
   * Per OCT-FOL-01 (2026-10-20, decision #298): the folio's grand
   * total for this booking — the base the `balance` is derived from
   * (room + breakfast + extra bed + other add-ons + store charges +
   * incidental charges).
   *
   * The strip's "Total" metric used to read `booking.totalPrice`,
   * which is NOT the balance's base: the folio also carries the
   * other add-ons and the extras, and for a multi-room reservation
   * `totalPrice` is the CHILD's while the balance is the
   * RESERVATION's. So the three strip metrics (Total / Paid /
   * Balance) did not reconcile. The parent passes the folio's grand
   * total; this component falls back to `booking.totalPrice` when
   * it is not supplied.
   */
  folioTotal?: number | null;
  // Per WPM-06 (2026-07-31): the header used to render the raw
  // `booking.paymentMethod` key (e.g. "gcash" instead of "GCash"). The
  // parent (BookingsPage) resolves the label via the same
  // `getOnsitePaymentMethodLabel` helper the four other selectors use
  // and passes the resolved string down.
  paymentMethodLabel: string;
  // Per FOL-02 (2026-08-06, decision #198): the latest payment
  // reference for the selected booking, computed by the parent
  // (BookingsPage) from the live subcollection listener state
  // (preferred) + the booking's denormalized onsitePayments
  // array (fallback). Pre-FOL-02, the header read the
  // shared payment-reference helper directly against the
  // booking — that helper returned null for new bookings
  // because the denormalized array was empty (the server's
  // verify / add-payment handlers write to the subcollection, not the
  // array), so the staff saw "Pending verification" forever
  // even after a verified payment. Passing the computed
  // reference as a prop keeps the header a pure function of
  // its inputs; the parent owns the live-vs-persisted
  // disambiguation.
  latestPaymentReference?: string | null;
  /**
   * When false, the status/source/copy-ref/test/early-checkin badges are
   * omitted from inside the card because the parent Drawer renders them
   * beside the booking reference in the top header bar.
   */
  showHeaderBadges?: boolean;
}

export function formatPhoneDisplay(phone: string | undefined | null): string {
  const raw = String(phone || "").trim();
  if (!raw) return "—";
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("09")) {
    return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  if (digits.length === 10 && digits.startsWith("9")) {
    return `0${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  }
  if (digits.length === 12 && digits.startsWith("639")) {
    return `+63 ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
  }
  return raw;
}

function formatShortStayDate(dateStr: string | undefined | null): string {
  if (!dateStr) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return dateStr;
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const sections: Array<{
  id: BookingDrawerSection;
  desktopLabel: string;
  mobileLabel: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: "overview", desktopLabel: "Overview", mobileLabel: "Summary", icon: LayoutDashboard },
  { id: "check-in", desktopLabel: "Check-in", mobileLabel: "Check-in", icon: ClipboardCheck },
  { id: "folio", desktopLabel: "Folio", mobileLabel: "Folio", icon: CreditCard },
  // Per BR-05 (2026-10-13): the staff breakfast tab
  // surfaces the per-date × per-guest meal grid +
  // served toggles + refund-liability panel. The
  // rendering lives in the `BreakfastTab` component
  // further down this file.
  { id: "breakfast", desktopLabel: "Breakfast", mobileLabel: "Breakfast", icon: Utensils },
  // Per BR-12 (2026-10-14, decision #245 reserved): the
  // staff other-add-ons tab mirrors the breakfast tab's
  // shape but uses the per-day × per-add-on (not
  // per-day × per-guest) selection map. Add-on names +
  // per-date quantity grid + served-stamp badge.
  { id: "addons", desktopLabel: "Other Add-Ons", mobileLabel: "Add-Ons", icon: Sparkles },
  // Per ATR-08 follow-up (2026-11-21): the booking drawer's
  // HISTORY tab — the per-booking timeline of who changed
  // what, and when.
  { id: "history", desktopLabel: "History", mobileLabel: "History", icon: History },
  { id: "more", desktopLabel: "Actions & Emails", mobileLabel: "Actions", icon: MoreHorizontal }
];

export function BookingDrawerWorkspaceHeader({
  booking,
  activeSection,
  onSectionChange,
  totalPaid,
  balance,
  folioTotal,
  paymentMethodLabel,
  latestPaymentReference,
  showHeaderBadges = true
}: BookingDrawerWorkspaceHeaderProps) {
  const needsPaymentReview = booking.status === "payment-uploaded";
  const needsEarlyCheckInReview = booking.earlyCheckIn?.status === "requested";
  const approvedEarlyCheckInTime = booking.earlyCheckIn?.confirmedTime || booking.earlyCheckIn?.requestedTime;
  const hasApprovedEarlyCheckIn = booking.earlyCheckIn?.status === "approved" && Boolean(approvedEarlyCheckInTime);
  // Per Decision #344 (2026-11-25) the header carries NO missing-records
  // alert any more — the guest registry, the desk's ID attestation and
  // the signed form are all optional, so nothing about a booking's
  // records can put it "behind" another task. The advisory list lives
  // in the Check-in tab's readiness card, where the form is.
  const lifecycleIndex = getLifecycleIndex(booking.status);
  const [copiedRef, setCopiedRef] = useState(false);
  const breakfastMealCount = booking.breakfastSelections
    ? Object.keys(booking.breakfastSelections).length
    : 0;
  const addOnSelectionCount = booking.otherAddOnSelections
    ? Object.keys(booking.otherAddOnSelections).length
    : 0;
  const hasRegistrationCaptured = Boolean(booking.guestRegistration);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % sections.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + sections.length) % sections.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = sections.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextSection = sections[nextIndex].id;
    onSectionChange(nextSection);
    window.requestAnimationFrame(() => {
      document.getElementById(`booking-drawer-tab-${nextSection}`)?.focus();
    });
  };

  const handleCopyBookingRef = () => {
    if (!booking.bookingRef || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(booking.bookingRef).then(() => {
      setCopiedRef(true);
      window.setTimeout(() => setCopiedRef(false), 1800);
    }).catch(() => undefined);
  };

  return (
    <div className="space-y-3">
      <div className="rounded-card border border-gray-200 bg-white p-3.5 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            {showHeaderBadges && (
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <StatusBadge label={booking.status.replace(/-/g, " ")} status={booking.status} />
                <span className="rounded-full bg-gray-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-gray-600">
                  {booking.source}
                </span>
                {booking.bookingRef && (
                  <button
                    type="button"
                    data-testid="copy-booking-ref-btn"
                    onClick={handleCopyBookingRef}
                    title="Copy booking reference"
                    className="inline-flex min-h-[26px] items-center gap-1 rounded-full border border-gray-200 bg-white px-2.5 py-0.5 text-[10px] font-semibold text-gray-600 transition hover:border-primary hover:text-primary"
                  >
                    {copiedRef ? <Check size={10} className="text-emerald-600" aria-hidden="true" /> : <Copy size={10} aria-hidden="true" />}
                    {copiedRef ? "Copied" : "Copy ref"}
                  </button>
                )}
                {hasApprovedEarlyCheckIn && (
                  <span
                    data-testid="booking-drawer-approved-early-checkin-badge"
                    title={`Early check-in approved for ${approvedEarlyCheckInTime}`}
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200"
                  >
                    <Check size={10} aria-hidden="true" />
                    early {approvedEarlyCheckInTime}
                  </span>
                )}
              </div>
            )}
            <p className="truncate text-lg font-bold text-gray-950">
              {booking.guestName}
              {showHeaderBadges && (booking as any).isTestData && (
                <span className="ml-2 inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">TEST</span>
              )}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-gray-600">
              <span className="inline-flex items-center gap-1.5">
                <BedDouble size={14} className="text-primary" aria-hidden="true" />
                Room {booking.roomNumber} · <span className="capitalize">{booking.roomType.replace(/-/g, " ")}</span>
              </span>
              <span title={`${booking.checkIn} to ${booking.checkOut}`}>
                {formatShortStayDate(booking.checkIn)} → {formatShortStayDate(booking.checkOut)}
              </span>
              <span>{booking.numNights} night{booking.numNights === 1 ? "" : "s"}</span>
              {/* Per BR-08 (decision #238, 2026-10-14 — close-out): the
                  legacy `booking.hasBreakfast: boolean` flag is
                  gone. The drawer's overview summary reads the
                  new rich `booking.breakfastSelections` map
                  directly (the meal count + the snapshotted
                  total).
                  NOTE: this MUST stay a JSX comment. A bare `//` line
                  inside JSX children is not a comment — JSX parses it
                  as literal text and the browser paints it, which is
                  how this note ended up rendered in the drawer header
                  in production. */}
                <span>
                  {(booking.breakfastSelections && Object.keys(booking.breakfastSelections).length > 0)
                    ? `${Object.keys(booking.breakfastSelections).length} meal${Object.keys(booking.breakfastSelections).length === 1 ? "" : "s"}`
                    : "No breakfast"}
                </span>
            </div>
            {/* Per ATR-05 (2026-11-20): the drawer's provenance
                line — "who made this booking, who checked the guest
                in, who checked them out". It renders NOTHING on a
                legacy booking that carries no attribution, so the
                header never shows an empty line. */}
            <BookingProvenanceLine booking={booking} />
          </div>

          <div className="rounded-lg bg-gray-50 px-3 py-2.5 lg:min-w-[260px]">
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-gray-500">
              <User size={13} className="text-primary" aria-hidden="true" />
              Guest information
            </p>
            <div className="mt-1.5 flex flex-col gap-1 text-[13px] text-gray-700">
              <a
                href={`mailto:${booking.guestEmail}`}
                className="inline-flex min-w-0 items-center gap-1.5 hover:text-primary hover:underline"
              >
                <Mail size={13} className="shrink-0 text-gray-400" aria-hidden="true" />
                <span className="truncate">{booking.guestEmail}</span>
              </a>
              <a
                href={`tel:${String(booking.guestPhone || "").replace(/[^\d+]/g, "")}`}
                className="inline-flex items-center gap-1.5 hover:text-primary hover:underline"
              >
                <Phone size={13} className="shrink-0 text-gray-400" aria-hidden="true" />
                <span>{formatPhoneDisplay(booking.guestPhone)}</span>
              </a>
            </div>
          </div>
        </div>

        <div className="mt-3 grid gap-2.5 border-t border-gray-100 pt-3 lg:grid-cols-[0.85fr_1.65fr]">

          {(() => {
            const hasAdults = typeof booking.numAdults === "number" && Number.isFinite(booking.numAdults);
            const hasChildren = typeof booking.numChildren === "number" && Number.isFinite(booking.numChildren);
            const hasExtra = typeof booking.extraBedCount === "number" && Number.isFinite(booking.extraBedCount);
            const adults = hasAdults ? booking.numAdults! : Math.max(0, Number(booking.numGuests || 0));
            const children = hasChildren ? booking.numChildren! : 0;
            const extraPersons = hasExtra ? booking.extraBedCount! : 0;
            return (
              <div
                data-testid="booking-guest-breakdown-card"
                className="rounded-lg bg-gray-50 px-3 py-2.5"
              >
                <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-gray-500">
                  <Users size={13} className="text-primary" aria-hidden="true" />
                  Guest breakdown
                </p>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <div>
                    <span className="block text-[11px] font-bold uppercase tracking-wide text-gray-500">Adults</span>
                    <p data-testid="breakdown-adults" className="mt-1 text-[15px] font-bold text-gray-900">{adults}</p>
                  </div>
                  <div>
                    <span className="block text-[11px] font-bold uppercase tracking-wide text-gray-500">Children</span>
                    <p data-testid="breakdown-children" className="mt-1 text-[15px] font-bold text-gray-900">{children}</p>
                  </div>
                  <div>
                    <span className="block text-[11px] font-bold uppercase tracking-wide text-gray-500">Extra</span>
                    <p data-testid="breakdown-extra" className="mt-1 text-[15px] font-bold text-gray-900">{extraPersons}</p>
                  </div>
                </div>
              </div>
            );
          })()}

          <div
            data-testid="booking-payment-summary-card"
            className="rounded-lg bg-gray-50 px-3 py-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-gray-500">
                <CreditCard size={13} className="text-primary" aria-hidden="true" />
                Payment method
              </p>
              <span className="truncate text-xs font-semibold text-gray-600">
                <strong className="font-bold uppercase text-gray-900">
                  {paymentMethodLabel || "Not specified"}
                </strong>
                {(latestPaymentReference ?? getLatestPaymentReference(booking)) ? (
                  <>
                    {" · "}
                    <span className="text-gray-600">
                      Ref: {latestPaymentReference ?? getLatestPaymentReference(booking)}
                    </span>
                  </>
                ) : booking.paymentMethod === "pay-at-hotel" ? null : (
                  <>
                    {" · "}
                    <span className="text-gray-400">Pending ref</span>
                  </>
                )}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              <SummaryMetric label="Total" value={formatPrice(folioTotal ?? booking.totalPrice)} />
              <SummaryMetric label="Paid" value={formatPrice(totalPaid)} />
              <SummaryMetric
                label={balance > 0 ? "Balance" : balance < 0 ? "Overpaid" : "Settled"}
                value={formatPrice(Math.abs(balance))}
                tone={balance > 0 ? "danger" : "success"}
              />
            </div>
          </div>
        </div>

        {(needsPaymentReview || needsEarlyCheckInReview) && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-gray-100 pt-3" aria-label="Booking alerts">
            {needsPaymentReview && <AlertChip label="Payment proof awaiting verification" onClick={() => onSectionChange("folio")} />}
            {needsEarlyCheckInReview && <AlertChip label="Early check-in needs a decision" onClick={() => onSectionChange("overview")} />}
          </div>
        )}

        <div className="mt-3 border-t border-gray-100 pt-2.5" aria-label="Booking lifecycle">
          {booking.status === "cancelled" ? (
            <div className="rounded-lg bg-red-50 px-3 py-2 text-center text-[10px] font-bold uppercase tracking-wide text-red-700">
              Booking cancelled
            </div>
          ) : (
            <ol className="grid grid-cols-4 gap-1">
              {["Pending", "Confirmed", "Checked in", "Checked out"].map((label, index) => {
                const complete = index < lifecycleIndex;
                const current = index === lifecycleIndex;
                return (
                  <li key={label} className="relative text-center">
                    <div className={cn(
                      "mx-auto flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-bold",
                      complete && "border-primary bg-primary text-white",
                      current && "border-primary bg-primary-light text-primary-dark",
                      !complete && !current && "border-gray-200 bg-white text-gray-400"
                    )}>
                      {complete ? <Check size={12} aria-hidden="true" /> : index + 1}
                    </div>
                    <p className={cn(
                      "mt-1 text-[11px] font-semibold",
                      current ? "text-primary-dark" : complete ? "text-gray-700" : "text-gray-400"
                    )}>
                      {label}
                    </p>
                    {index < 3 && (
                      <span className={cn(
                        "absolute left-[calc(50%+0.9rem)] right-[calc(-50%+0.9rem)] top-3 h-px",
                        index < lifecycleIndex ? "bg-primary" : "bg-gray-200"
                      )} aria-hidden="true" />
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>

      <nav
        className="sticky top-0 z-10 -mx-5 overflow-x-auto border-y border-gray-200/80 bg-gray-100/90 px-3 py-1.5 shadow-sm backdrop-blur-sm sm:mx-0 sm:rounded-card sm:border sm:p-1.5"
        aria-label="Booking drawer sections"
      >
        {/*
          Per ATR-08 follow-up (2026-11-21): the tab row is a
          CONTENT-WIDTH scrolling row, not a fixed-column grid.

          Grouped segmented bar: core stay tabs (Overview, Check-in,
          Folio, Breakfast, Other Add-Ons) sit on the left; utility tabs
          (History, Actions & Emails) sit on the right behind a subtle
          divider on desktop. `w-max min-w-full` keeps mobile scrolling
          smooth while letting `sm:ml-auto` anchor the right group on
          wide screens.
        */}
        <div className="flex min-w-full w-max items-center gap-1" role="tablist">
          {sections.map(({ id, desktopLabel, mobileLabel, icon: Icon }, index) => {
            const active = activeSection === id;
            const isUtilitySplit = id === "history";
            return (
              <div
                key={id}
                className={cn(
                  "flex shrink-0 items-center gap-1",
                  isUtilitySplit && "sm:ml-auto"
                )}
              >
                {isUtilitySplit && (
                  <span
                    className="mx-1 hidden h-5 w-px shrink-0 bg-gray-300/80 sm:block"
                    aria-hidden="true"
                  />
                )}
                <button
                  type="button"
                  role="tab"
                  tabIndex={active ? 0 : -1}
                  aria-selected={active}
                  aria-controls={`booking-drawer-panel-${id}`}
                  id={`booking-drawer-tab-${id}`}
                  onClick={() => onSectionChange(id)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                  className={cn(
                    "group inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[11px] font-bold transition sm:text-xs",
                    active
                      ? "bg-white text-primary-dark shadow-sm ring-1 ring-gray-200/90"
                      : "text-gray-600 hover:bg-white/60 hover:text-gray-900"
                  )}
                >
                  <Icon
                    size={15}
                    aria-hidden="true"
                    className={cn(
                      "shrink-0 transition-colors",
                      active ? "text-primary" : "text-gray-400 group-hover:text-gray-600"
                    )}
                  />
                  <span className="sm:hidden">{mobileLabel}</span>
                  <span className="hidden sm:inline">{desktopLabel}</span>
                  {id === "folio" && (balance > 0 || needsPaymentReview) && (
                    <span
                      data-testid="tab-badge-folio"
                      title={needsPaymentReview ? "Payment proof waiting" : "Balance due"}
                      className="h-2 w-2 rounded-full bg-red-500 ring-2 ring-red-500/20"
                    />
                  )}
                  {id === "breakfast" && breakfastMealCount > 0 && (
                    <span
                      data-testid="tab-badge-breakfast"
                      className={cn(
                        "inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none",
                        active ? "bg-primary-light text-primary-dark" : "bg-gray-200/90 text-gray-700"
                      )}
                    >
                      {breakfastMealCount}
                    </span>
                  )}
                  {id === "addons" && addOnSelectionCount > 0 && (
                    <span
                      data-testid="tab-badge-addons"
                      className={cn(
                        "inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none",
                        active ? "bg-primary-light text-primary-dark" : "bg-gray-200/90 text-gray-700"
                      )}
                    >
                      {addOnSelectionCount}
                    </span>
                  )}
                  {id === "check-in" && hasRegistrationCaptured && (
                    <Check
                      size={12}
                      data-testid="tab-badge-checkin"
                      className="text-emerald-600"
                      aria-hidden="true"
                    />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

// Per feat/staff-special-requests-capture (2026-08-21):
// the staff-only closed-loop editor for the booking's
// `specialRequests` field. The field is captured by the
// front desk after the guest contacts them by email or
// phone (see feat/special-requests-redirect, commit
// 78a79f7 — the public /book form no longer collects
// this). The editor lives in the Overview section of the
// drawer so the staff sees the request alongside guest
// identity. Save posts to the server endpoint which
// stamps the value + the last-edit metadata in a single
// transaction; the local state optimistically reflects the
// saved value on success.
const SPECIAL_REQUESTS_MAX_LENGTH = 1000;

function formatUpdatedAt(value: string | null | undefined): string {
  if (!value) return "Not yet captured";
  // The server writes a Firestore Timestamp which the
  // Firestore SDK normalizes to a `toDate()`-able object
  // on read; a pre-existing ISO string from before this
  // PR ships just passes through Date() parsing.
  const date = typeof (value as any)?.toDate === "function"
    ? (value as any).toDate()
    : new Date(value);
  if (isNaN(date.getTime())) return "Not yet captured";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

export function BookingGuestBreakdownCard({ booking }: { booking: Booking }) {
  const hasAdults = typeof booking.numAdults === "number" && Number.isFinite(booking.numAdults);
  const hasChildren = typeof booking.numChildren === "number" && Number.isFinite(booking.numChildren);
  const hasExtra = typeof booking.extraBedCount === "number" && Number.isFinite(booking.extraBedCount);
  const adults = hasAdults ? booking.numAdults! : Math.max(0, Number(booking.numGuests || 0));
  const children = hasChildren ? booking.numChildren! : 0;
  const extraPersons = hasExtra ? booking.extraBedCount! : 0;
  const totalGuests = Math.max(Number(booking.numGuests || 0), adults + children);

  return (
    <section
      data-testid="booking-guest-breakdown-card"
      className="rounded-lg border border-gray-200 bg-white p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
          Guest Breakdown
        </h4>
        <span className="text-xs font-semibold text-gray-700">
          {totalGuests} total guest{totalGuests === 1 ? "" : "s"}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        <div className="rounded-lg bg-gray-50 px-3 py-2 text-center">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Adults</p>
          <p data-testid="breakdown-adults" className="mt-0.5 text-base font-bold text-gray-900">{adults}</p>
        </div>
        <div className="rounded-lg bg-gray-50 px-3 py-2 text-center">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Children</p>
          <p data-testid="breakdown-children" className="mt-0.5 text-base font-bold text-gray-900">{children}</p>
        </div>
        <div className="rounded-lg bg-gray-50 px-3 py-2 text-center">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Extra Person</p>
          <p data-testid="breakdown-extra" className="mt-0.5 text-base font-bold text-gray-900">{extraPersons}</p>
        </div>
      </div>
    </section>
  );
}

interface BookingSpecialRequestsEditorProps {
  booking: Booking;
}

export function BookingSpecialRequestsEditor({ booking }: BookingSpecialRequestsEditorProps) {
  const { updateBookingSpecialRequests, staff } = useAdmin();
  const toast = useToast();
  // Per ATR-05 (2026-11-20): the SHARED staff-UID → display-name
  // resolver. The "Last edited by" line used to print the raw
  // 28-character Firebase Auth UID, which tells a front-desk user
  // nothing.
  const staffNameMap = useMemo(() => buildStaffNameMap(staff), [staff]);
  // Local state mirrors the booking's stored value; the
  // input is uncontrolled while the user is editing but
  // the source of truth is always the booking doc. We
  // re-sync on booking change so two drawers opening in
  // succession (e.g. drawer A closes, drawer B opens with
  // a different booking) reset cleanly.
  const [draft, setDraft] = useState<string>(booking.specialRequests ?? "");
  const [isSaving, setIsSaving] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  useEffect(() => {
    setDraft(booking.specialRequests ?? "");
  }, [booking.id, booking.specialRequests]);
  useEffect(() => {
    setIsExpanded(false);
  }, [booking.id]);

  const savedValue = (booking.specialRequests ?? "").trim();
  const trimmed = draft.trim();
  const isDirty = trimmed !== savedValue;
  const isOverLimit = trimmed.length > SPECIAL_REQUESTS_MAX_LENGTH;
  const canSave = isDirty && !isOverLimit && !isSaving;

  const handleSave = async () => {
    if (!canSave) return;
    setIsSaving(true);
    const result = await updateBookingSpecialRequests(booking.id, trimmed);
    setIsSaving(false);
    if (result.success) {
      toast.success("Special requests saved", "The booking now reflects the latest staff-captured request.");
      return;
    }
    toast.error("Could not save special requests", result.error || "Please try again in a moment.");
  };

  return (
    <section
      data-testid="special-requests-editor"
      className="overflow-hidden rounded-lg border border-amber-200 bg-amber-50/40"
    >
      <button
        type="button"
        data-testid="special-requests-editor-toggle"
        aria-expanded={isExpanded}
        onClick={() => setIsExpanded((prev) => !prev)}
        className="flex min-h-[44px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition hover:bg-amber-50/80"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="inline-flex shrink-0 items-center gap-2">
            <MessageSquareText size={14} className="text-amber-700" aria-hidden="true" />
            <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800">
              Special requests (staff-captured)
            </span>
          </span>
          {!isExpanded && (
            <span className={cn(
              "min-w-0 truncate text-xs",
              savedValue ? "italic text-amber-950/85" : "text-[11px] text-amber-800/70"
            )}>
              {savedValue ? `"${savedValue}"` : "Not yet captured"}
            </span>
          )}
          {!isExpanded && isDirty && (
            <span className="shrink-0 rounded-full bg-amber-200/80 px-2 py-0.5 text-[10px] font-bold text-amber-900">
              Unsaved
            </span>
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-amber-800">
          {isExpanded ? "Collapse" : (savedValue ? "Edit" : "Add")}
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={cn("transition-transform duration-150", isExpanded && "rotate-180")}
          />
        </span>
      </button>

      {isExpanded && (
        <div className="border-t border-amber-200/70 px-4 pb-4 pt-3">
          <p className="text-[11px] leading-relaxed text-amber-900/80">
            Captured from email or phone by the front desk. Guests never see this field.
          </p>
          <textarea
            data-testid="special-requests-editor-input"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={SPECIAL_REQUESTS_MAX_LENGTH}
            rows={3}
            placeholder="e.g. Late check-in ~11pm, extra pillows, vegetarian breakfast"
            className="mt-3 w-full rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs text-gray-900 placeholder:text-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary-light"
          />
          <div className="mt-2 flex items-center justify-between gap-2 text-[10px]">
            <span className={cn(
              "font-semibold",
              isOverLimit ? "text-red-700" : "text-gray-500"
            )}>
              {trimmed.length} / {SPECIAL_REQUESTS_MAX_LENGTH}
            </span>
            <span className="text-gray-500">
              {booking.specialRequestsUpdatedAt || booking.specialRequestsUpdatedBy ? (
                <>
                  Last edited by{" "}
                  <span className="font-bold text-gray-700">
                    {staffNameFor(staffNameMap, booking.specialRequestsUpdatedBy, "staff")}
                  </span>
                  {" · "}
                  {formatUpdatedAt(booking.specialRequestsUpdatedAt)}
                </>
              ) : (
                "Not yet captured"
              )}
            </span>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setDraft(booking.specialRequests ?? "")}
              disabled={!isDirty || isSaving}
              className="min-h-[36px] rounded-lg border border-gray-250 bg-white px-3 text-[11px] font-semibold text-gray-600 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={!canSave}
              data-testid="special-requests-editor-save"
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-primary px-3 text-[11px] font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSaving ? (
                <>
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                  Saving…
                </>
              ) : (
                <>
                  <Save size={12} aria-hidden="true" />
                  Save
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

interface BookingDrawerSectionPanelProps {
  section: BookingDrawerSection;
  activeSection: BookingDrawerSection;
  children: ReactNode;
  className?: string;
  primary?: boolean;
}

export function BookingDrawerSectionPanel({
  section,
  activeSection,
  children,
  className,
  primary = false
}: BookingDrawerSectionPanelProps) {
  return (
    <section
      id={primary ? `booking-drawer-panel-${section}` : undefined}
      role={primary ? "tabpanel" : undefined}
      aria-labelledby={primary ? `booking-drawer-tab-${section}` : undefined}
      hidden={activeSection !== section}
      className={cn("space-y-6", activeSection !== section && "!hidden", className)}
    >
      {children}
    </section>
  );
}

interface BookingCheckInReadinessProps {
  ready: boolean;
  missingItems: string[];
  /**
   * The guest records that are NOT filled in. ADVISORY ONLY — per
   * Decision #344 (2026-11-25) none of them blocks a check-in. They are
   * listed so the desk can still see (and later complete) what was
   * never written down, without reading as a blocker.
   */
  incompleteItems?: string[];
}

export function BookingCheckInReadiness({ ready, missingItems, incompleteItems = [] }: BookingCheckInReadinessProps) {
  const [showOptional, setShowOptional] = useState(false);

  if (ready) {
    const hasOptional = incompleteItems.length > 0;
    return (
      <div
        data-testid="checkin-readiness-card"
        className="overflow-hidden rounded-card border border-status-green-text/20 bg-status-green-bg"
      >
        {hasOptional ? (
          <button
            type="button"
            data-testid="checkin-readiness-optional-toggle"
            aria-expanded={showOptional}
            onClick={() => setShowOptional((prev) => !prev)}
            className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left transition hover:bg-black/[0.02]"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-status-green-text">
                <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
                Ready to check in
              </span>
              <span className="text-[11px] text-gray-600">
                · {incompleteItems.length} optional {incompleteItems.length === 1 ? "record" : "records"} not filled
              </span>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-status-green-text">
              {showOptional ? "Hide" : "Details"}
              <ChevronDown
                size={14}
                aria-hidden="true"
                className={cn("transition-transform duration-150", showOptional && "rotate-180")}
              />
            </span>
          </button>
        ) : (
          <div className="flex min-h-[44px] items-center justify-between gap-3 px-4 py-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-status-green-text">
              <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
              Ready to check in
            </span>
            <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-status-green-text">
              Ready
            </span>
          </div>
        )}

        {/* Per Decision #344 (2026-11-25): the registry fields, the desk's
            ID attestation and the signed form are all OPTIONAL now. They
            are still reported — the desk should know what was never
            written down — but they never block, so they never render in
            the blocking amber style below. */}
        {hasOptional && showOptional && (
          <div className="border-t border-gray-900/10 px-4 pb-3.5 pt-3">
            <p className="text-[9px] font-bold uppercase tracking-wide text-gray-500">
              Optional records not filled
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {incompleteItems.map((item) => (
                <div key={item} className="flex items-center gap-2 rounded-lg bg-white/70 px-3 py-2 text-[11px] font-medium text-gray-600">
                  <Circle size={10} className="shrink-0 text-gray-400" aria-hidden="true" />
                  {item}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="checkin-readiness-card"
      className="rounded-card border border-amber-200 bg-amber-50 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-gray-950">Check-in readiness</p>
          <p className="mt-1 text-[11px] text-gray-600">
            Complete these items before checking in the guest.
          </p>
        </div>
        <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-amber-700">
          {missingItems.length} missing
        </span>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {missingItems.map((item) => (
          <div key={item} className="flex items-center gap-2 rounded-lg bg-white/80 px-3 py-2 text-[11px] font-semibold text-amber-800">
            <XCircle size={14} className="shrink-0" aria-hidden="true" />
            {item}
          </div>
        ))}
      </div>
    </div>
  );
}

interface BookingDrawerActionFooterProps {
  primaryAction: ReactNode;
  onMoreActions: () => void;
  moreActionsActive: boolean;
}

export function BookingDrawerActionFooter({ primaryAction, onMoreActions, moreActionsActive }: BookingDrawerActionFooterProps) {
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div>{primaryAction}</div>
      <button
        type="button"
        onClick={onMoreActions}
        aria-pressed={moreActionsActive}
        className={cn(
          "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-4 text-xs font-bold transition",
          moreActionsActive
            ? "border-primary bg-primary-light text-primary-dark"
            : "border-gray-250 bg-white text-gray-700 hover:bg-gray-50"
        )}
      >
        <MoreHorizontal size={16} aria-hidden="true" />
        More actions
      </button>
    </div>
  );
}

function SummaryMetric({ label, value, tone = "default" }: { label: string; value: string; tone?: "default" | "danger" | "success" }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500">{label}</p>
      <p className={cn(
        "mt-1 truncate text-[15px] font-bold",
        tone === "danger" ? "text-red-700" : tone === "success" ? "text-status-green-text" : "text-gray-900"
      )}>
        {value}
      </p>
    </div>
  );
}

function AlertChip({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-[36px] items-center rounded-full bg-amber-50 px-3 text-[10px] font-bold text-amber-800 ring-1 ring-inset ring-amber-200 transition hover:bg-amber-100"
    >
      {label}
    </button>
  );
}

function getLifecycleIndex(status: Booking["status"]) {
  if (status === "checked-out") return 3;
  if (status === "checked-in") return 2;
  if (status === "confirmed" || status === "payment-confirmed") return 1;
  return 0;
}

// ============================================================================
// BR-05 (2026-10-13, decision #234): the staff breakfast tab.
//
// The tab mirrors the BR-03 Step 2 grid + the BR-04 manage page, but for the
// admin booking drawer. It surfaces:
//
//   - A per-date × per-guest meal dropdown grid (per BookingBreakfastSelections).
//   - A served toggle per slot (extends BSP-01) with the
//     `BreakfastConfig.servedGraceMinutes` window for in-grace un-serves.
//   - A per-date cutoff-status badge (locked vs ordering open) with a
//     red warning banner + override modal for staff changes past the
//     cutoff.
//   - A refund-liability panel that lists pending breakfast refunds with
//     a "Mark as paid" action mapped to the dedicated staff endpoint.
//   - A header summary: total breakfast amount + count + last-modified
//     timestamp + a "Manage meals" focus button.
//
// The tab reads the live `breakfastConfig` from the existing BR-03 public
// `/api/bookings/breakfast/config` GET endpoint — it doesn't depend on
// `useAdmin().breakfastConfig` (which still carries the legacy
// `ratePerPersonPerNight` shape) so the drawer reflects every change the
// settings tab saves without further admin-context plumbing.
//
// All edits are batched locally + flushed through the staff-token-gated
// `/api/bookings/breakfast/staff-update` endpoint in one transaction. The
// override gate (front-desk vs admin) is enforced server-side; the
// client only surfaces the "Mark as paid" + override flows.
// ============================================================================

import { Modal as BreakfastTabModal } from "./Modal";

interface PendingBatchOp {
  add: Array<{ slotKey: string; mealId: string; mealName: string; price: number }>;
  change: Array<{ slotKey: string; mealId: string; mealName: string; price: number }>;
  remove: Array<{ slotKey: string }>;
}

interface PendingServeAction {
  slotKey: string;
  action: "serve" | "unserve";
  reason: string | null;
}

interface PendingRefundPaid {
  refundId: string;
  method: string;
  transactionReference: string | null;
  note: string | null;
}

interface BookingDrawerBreakfastTabProps {
  booking: Booking;
  onAfterSave?: () => void | Promise<void>;
}

export function BookingDrawerBreakfastTab({
  booking,
  onAfterSave
}: BookingDrawerBreakfastTabProps) {
  const {
    staffUpdateBreakfast,
    markBreakfastServed,
    markBreakfastRefundPaid,
    currentUser
  } = useAdmin();
  const toast = useToast();

  // Live `PublicBreakfastConfig` (from the BR-03 endpoint).
  // Re-fetched on mount + after save so the staff sees the latest
  // meal catalog (a meal hidden by Settings doesn't keep a stale
  // dropdown option visible).
  const [config, setConfig] = useState<PublicBreakfastConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  // Per P0-9 (2026-10-22): a FAILED read is NOT the same thing as
  // "breakfast is switched off". The old code swallowed the failure and
  // fell through to the "Breakfast is not enabled" gate, which told the
  // staff to go change a setting that was already correct — and the tab
  // never re-fetched, so the wrong message stuck until the whole page
  // was reloaded. `configError` gives the failure its own state and
  // `configRetryToken` re-runs the read without a page reload.
  const [configError, setConfigError] = useState<string | null>(null);
  const [configRetryToken, setConfigRetryToken] = useState(0);

  // Local batch edits (slotKey -> { mealId: string, mealName: string,
  // price: number } | null). Null means "remove this slot".
  const [pendingOp, setPendingOp] = useState<PendingBatchOp>({
    add: [],
    change: [],
    remove: []
  });

  // Immediate-fire actions (the kitchen marking a meal served flips the
  // served entry without waiting for the next save — same shape as the
  // BR-04 manage page's per-slot server-side commit).
  const [pendingServe, setPendingServe] = useState<PendingServeAction[]>([]);
  const [pendingRefundPaid, setPendingRefundPaid] = useState<
    PendingRefundPaid[]
  >([]);

  // Override modal — opened when any locked-date op needs an
  // override reason before save proceeds.
  const [overrideModal, setOverrideModal] = useState<{
    open: boolean;
    lockedDates: string[];
    reason: string;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [serveBusySlot, setServeBusySlot] = useState<string | null>(null);
  const [refundBusyId, setRefundBusyId] = useState<string | null>(null);
  // Per BR-06 (#235, 2026-10-13): the Refunds admin
  // view's category filter chip + the standalone "Mark
  // as paid" modal state. Default is "all" — back-compat
  // with the pre-BR-06 view (which rendered every
  // refund row regardless of category).
  const [refundCategoryFilter, setRefundCategoryFilter] =
    useState<RefundCategoryFilterKey>("all");
  const [markRefundPaidModal, setMarkRefundPaidModal] = useState<{
    open: boolean;
    refundId: string | null;
    amount: number;
  }>({ open: false, refundId: null, amount: 0 });

  const firstDropdownRef = useRef<HTMLSelectElement | null>(null);

  // Config fetch on mount (and again on retry).
  useEffect(() => {
    let cancelled = false;
    setConfigLoading(true);
    setConfigError(null);
    (async () => {
      try {
        // Per P0-ADMIN-API-BASE (2026-10-22): the guest API lives on a
        // different origin. `window.location.origin` here pointed at the
        // admin app, whose catch-all rewrite returned the SPA shell —
        // `res.json()` then threw and `config` stayed null, which the
        // "Breakfast is not enabled" gate rendered. The endpoint itself
        // is public and returns `isEnabled: true` + the meal catalog.
        const res = await fetch(
          `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/breakfast/config`,
          { method: "GET" }
        );
        // The breakfast config endpoint answers
        // `{ success, data: { isEnabled, meals, ... } }` — the config
        // lives under `data` (this is the endpoint whose shape the
        // ADD-ONS consumers used to read by mistake).
        const data: PublicBreakfastConfigResponse<PublicBreakfastConfig> =
          await res.json();
        if (cancelled) return;
        if (!res.ok || !data?.success || !data?.data) {
          // Per P0-9: a failed read is its own state, NOT "breakfast is
          // switched off". Falling through to the disabled copy here is
          // what sent the staff to Settings to re-enable a service that
          // was already on.
          setConfig(null);
          setConfigError(BREAKFAST_CATALOG_LOAD_ERROR);
          return;
        }
        setConfig(data.data);
      } catch {
        if (cancelled) return;
        setConfig(null);
        setConfigError(BREAKFAST_CATALOG_LOAD_ERROR);
      } finally {
        if (!cancelled) setConfigLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [configRetryToken]);

  // ---------- Derived: dates × slots × per-date lock state ----------

  const breakfastDates = useMemo(() => {
    const startMs = Date.parse(
      `${(booking.checkIn || "").slice(0, 10)}T00:00:00Z`
    );
    const endMs = Date.parse(
      `${(booking.checkOut || "").slice(0, 10)}T00:00:00Z`
    );
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return [];
    const dates: string[] = [];
    for (let ms = startMs, i = 0; ms < endMs && i < 60; ms += 86_400_000, i += 1) {
      const d = new Date(ms);
      dates.push(
        `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
      );
    }
    return dates;
  }, [booking.checkIn, booking.checkOut]);

  const guestSlots = useMemo(() => {
    const n = Math.max(1, Number(booking.numGuests || 1));
    const slots: Array<{ id: string; label: string }> = [];
    // Per BR-07-P1 (2026-10-22): the slot id is the 0-based
    // guest index, matching the CANONICAL breakfast slot key
    // (`${date}-guest-${guestIndex}`, 0-based) the guest app
    // writes and the server resolves. The pre-fix code used a
    // 1-based index (`guest-1` … `guest-n`), so the drawer's
    // "Guest 1" row read the SECOND guest's meal and the last
    // guest's meal was never shown to staff — and staff wrote
    // to a key the guest page's universe does not contain, so a
    // staff-added meal for the last guest was invisible to the
    // guest.
    for (let i = 0; i < n; i += 1) {
      slots.push({ id: `guest-${i}`, label: `Guest ${i + 1}` });
    }
    return slots;
  }, [booking.numGuests]);

  const mealsById = useMemo(() => {
    const map = new Map<string, PublicBreakfastMeal>();
    if (!config?.meals) return map;
    // `normalizeBreakfastConfig` already filters to
    // `isActive === true`, so we don't re-check here.
    for (const meal of config.meals) {
      if (meal && meal.id) map.set(meal.id, meal);
    }
    return map;
  }, [config]);

  const sortedMeals = useMemo(() => {
    const list = config?.meals || [];
    // Display-order sort — the spec says meals render in
    // `displayOrder`, falling back to name asc. The
    // public config already strips admin-only fields
    // but keeps `displayOrder` + `name` intact.
    return [...list].sort((a, b) => {
      const ao = Number(a.displayOrder ?? Number.MAX_SAFE_INTEGER);
      const bo = Number(b.displayOrder ?? Number.MAX_SAFE_INTEGER);
      if (ao !== bo) return ao - bo;
      return String(a.name).localeCompare(String(b.name));
    });
  }, [config]);

  const perDayLocked = useMemo(() => {
    if (!config) return {} as Record<string, boolean>;
    const cutoffTime = String(config.cutoffTime || "20:00");
    const tz = String(config.cutoffTimezone || "Asia/Manila");
    // Per BR-10 (2026-10-14, decision #244 reserved —
    // Phase 14): thread the cut-off enforcement toggle
    // through. When the admin has cut-offs off on the
    // config, the drawer renders every date as
    // editable — the override flow becomes a no-op
    // (no date ever locks, nothing to bypass).
    const cutoffsEnabled =
      (config as { cutoffsEnabled?: boolean }).cutoffsEnabled !== false;
    const out: Record<string, boolean> = {};
    for (const d of breakfastDates) {
      const c = computeBreakfastCutoffState({
        serviceDate: d,
        now: new Date(),
        cutoffTime,
        timezone: tz,
        cutoffsEnabled
      });
      out[d] = Boolean(c.isLocked);
    }
    return out;
  }, [breakfastDates, config]);

  // Locked-date lookup when computing pending + active op list.
  const lockedDates = useMemo(
    () => Object.entries(perDayLocked).filter(([, v]) => v).map(([k]) => k),
    [perDayLocked]
  );

  // ---------- Existing data ----------
  //
  // Per BR-07-P1 (2026-10-22): the slot keys are resolved
  // through the shared normaliser
  // (`normalizeBreakfastSelections`) so the drawer reads the
  // CANONICAL 0-based space and still understands the two
  // legacy forms that live in production:
  //
  //   - the bare `<date>-N` form (0-based), and
  //   - the legacy 1-based `<date>-guest-N` form the
  //     pre-fix admin app wrote.
  //
  // `existingSelections` is keyed by the CANONICAL slot key
  // (`${date}-guest-${index}`), so the drawer row for guest
  // index `i` reads `existingSelections[buildBreakfastSlotKey(date, i)]`.
  // `slotKeyForIndex` maps a row back to the key the ops must
  // carry: the booking's STORED key when the slot already
  // exists (so a legacy booking keeps its own index space and
  // never ends up with two), otherwise a fresh key in that
  // same space.
  const normalizedBreakfast = useMemo(
    () =>
      normalizeBreakfastSelections(
        (booking.breakfastSelections || {}) as Record<string, any>,
        booking.numGuests
      ),
    [booking.breakfastSelections, booking.numGuests]
  );

  // Existing selection per slot, mirrored from booking.
  // The admin-context booking type is a union of the
  // legacy `Record<string, string>` shape + the BR-01
  // rich shape. We detect the rich shape by inspecting
  // a single value's `mealId` (string-key-only legacy
  // values stay in their own shape — the drawer
  // gracefully shows empty slots for those bookings).
  //
  // The map is keyed by the booking's STORED slot key, so the
  // diff + the ops below keep working against the key that is
  // actually on the doc. The normaliser guarantees one entry
  // per guest slot, so a booking that mixes the legacy bare
  // form with the canonical form cannot show the same guest
  // twice.
  const existingSelections: Record<string, BreakfastSelectionEntry> = useMemo(() => {
    const out: Record<string, BreakfastSelectionEntry> = {};
    for (const slot of normalizedBreakfast.slots.values()) {
      const value: any = slot.entry;
      if (value && typeof value === "object" && "mealId" in value) {
        out[slot.storedKey] = value as BreakfastSelectionEntry;
      }
    }
    return out;
  }, [normalizedBreakfast]);

  // The key an op for `guestIndex` on `date` must carry.
  // The booking's stored key wins (so an edit lands on the
  // entry that already exists); a new slot gets a key in the
  // booking's own index base (canonical 0-based for every
  // booking written today, 1-based for a legacy booking so
  // the two spaces never mix inside one booking).
  const slotKeyForIndex = useCallback(
    (date: string, guestIndex: number): string => {
      const canonicalKey = buildBreakfastSlotKey(date, guestIndex);
      const existing = normalizedBreakfast.slots.get(canonicalKey);
      if (existing) return existing.storedKey;
      return buildBreakfastSlotKeyForBase(
        date,
        guestIndex,
        normalizedBreakfast.base
      );
    },
    [normalizedBreakfast]
  );

  const existingServed: Record<string, BreakfastServedEntry> = useMemo(() => {
    const src: any = booking.breakfastServed;
    if (!src || typeof src !== "object") return {};
    const out: Record<string, BreakfastServedEntry> = {};
    // The served map is keyed by slot key too — normalise it
    // with the SAME base so the served badge lines up with the
    // selection it belongs to.
    const normalizedServed = normalizeBreakfastSelections(
      src as Record<string, any>,
      booking.numGuests
    );
    for (const slot of normalizedServed.slots.values()) {
      const value: any = slot.entry;
      if (value && typeof value === "object" && "servedAt" in value) {
        out[slot.canonicalKey] = value as BreakfastServedEntry;
      }
    }
    return out;
  }, [booking.breakfastServed, booking.numGuests]);

  // Pending refund liabilities (BR-01 `category: "breakfast"`).
  // Walk the booking's `refunds[]` (the existing OnsitePayment shape
  // — the staff UI already loads the full booking via the drawer).
  const pendingRefunds = useMemo(() => {
    const list = Array.isArray((booking as any).refunds)
      ? (booking as any).refunds
      : [];
    return list.filter((r: any) => r && r.category === "breakfast" && r.status === "pending");
  }, [booking]);

  // ---------- Diff (pending vs existing) for total + count ----------
  const diff = useMemo(() => {
    // Build a "next" map by applying pending ops + pending serves onto
    // existing selections.
    const next: Record<string, BreakfastSelectionEntry> = { ...existingSelections };
    for (const op of pendingOp.remove) {
      if (next[op.slotKey]) {
        next[op.slotKey] = {
          ...next[op.slotKey],
          removedAt: next[op.slotKey].removedAt ?? new Date().toISOString() as any,
          removedBy: "staff"
        };
      }
    }
    for (const op of pendingOp.add) {
      const meal = mealsById.get(op.mealId);
      if (!meal) continue;
      next[op.slotKey] = {
        mealId: meal.id,
        mealName: meal.name,
        price: meal.price,
        addedAt: new Date().toISOString() as any,
        addedBy: currentUser?.uid || "staff",
        lastModifiedAt: new Date().toISOString() as any,
        lastModifiedBy: currentUser?.uid || "staff",
        removedAt: null,
        removedBy: null,
        overrideCutoff: false,
        overrideReason: null
      };
    }
    for (const op of pendingOp.change) {
      const meal = mealsById.get(op.mealId);
      if (!meal || !next[op.slotKey]) continue;
      next[op.slotKey] = {
        ...next[op.slotKey],
        mealId: meal.id,
        mealName: meal.name,
        price: meal.price
      };
    }
    return next;
  }, [existingSelections, pendingOp, mealsById, currentUser]);

  const pendingTotal = useMemo(() => recomputeBreakfastTotal(diff as any), [diff]);
  const pendingCount = useMemo(
    () => Object.values(diff).filter((e) => !e.removedAt).length,
    [diff]
  );

  const dirty =
    pendingOp.add.length +
      pendingOp.change.length +
      pendingOp.remove.length >
    0;

  // ---------- Edit handlers ----------

  const handleSelectMeal = (slotKey: string, mealId: string) => {
    const prior = existingSelections[slotKey];
    const meal = mealId ? mealsById.get(mealId) : null;
    if (mealId && !meal) return; // ignore unknown
    if (!prior || prior.removedAt) {
      // Was empty (or removed) — fresh add
      if (!meal) return; // can't add "no meal"
      setPendingOp((p) => ({
        ...p,
        add: [
          ...p.add.filter((op) => op.slotKey !== slotKey),
          {
            slotKey,
            mealId: meal.id,
            mealName: meal.name,
            price: meal.price
          }
        ],
        change: p.change.filter((op) => op.slotKey !== slotKey),
        remove: p.remove.filter((op) => op.slotKey !== slotKey)
      }));
    } else {
      // Had a live entry — change (set to new meal) or remove (no meal)
      if (!meal) {
        setPendingOp((p) => ({
          ...p,
          add: p.add.filter((op) => op.slotKey !== slotKey),
          change: p.change.filter((op) => op.slotKey !== slotKey),
          remove: [...p.remove.filter((op) => op.slotKey !== slotKey), { slotKey }]
        }));
      } else if (prior.mealId === meal.id) {
        // Same meal — drop any pending
        setPendingOp((p) => ({
          ...p,
          add: p.add.filter((op) => op.slotKey !== slotKey),
          change: p.change.filter((op) => op.slotKey !== slotKey),
          remove: p.remove.filter((op) => op.slotKey !== slotKey)
        }));
      } else {
        setPendingOp((p) => ({
          ...p,
          add: p.add.filter((op) => op.slotKey !== slotKey),
          remove: p.remove.filter((op) => op.slotKey !== slotKey),
          change: [
            ...p.change.filter((op) => op.slotKey !== slotKey),
            {
              slotKey,
              mealId: meal.id,
              mealName: meal.name,
              price: meal.price
            }
          ]
        }));
      }
    }
  };

  // ---------- Serve toggle handlers ----------

  const handleToggleServe = async (slotKey: string, wasServed: boolean) => {
    const entry = existingSelections[slotKey];
    if (!entry || entry.removedAt) {
      toast.error(
        "No meal to mark served",
        "Add a meal to this slot first."
      );
      return;
    }
    setServeBusySlot(slotKey);
    const action: "serve" | "unserve" = wasServed ? "unserve" : "serve";
    const reason = null;
    const res = await markBreakfastServed({
      bookingId: booking.id,
      slotKey,
      action,
      reason
    });
    setServeBusySlot(null);
    if (!res.success) {
      // The beyond-grace un-serve surfaces a specific
      // human message — let the staff click into the
      // modal-style flow rather than via the inline
      // quick-reason prompt.
      toast.error(action === "serve" ? "Failed to mark served" : "Failed to un-mark served", res.error || "Please try again.");
      return;
    }
    setPendingServe((p) => [
      ...p.filter((x) => x.slotKey !== slotKey),
      { slotKey, action, reason }
    ]);
    // Also optimistically drop any pending remove on
    // this slot (the kitchen already plated it).
    if (action === "serve") {
      setPendingOp((p) => ({
        ...p,
        remove: p.remove.filter((op) => op.slotKey !== slotKey)
      }));
    }
    toast.success(
      action === "serve" ? "Marked served" : "Marked un-served",
      action === "serve"
        ? "The kitchen has plated this meal."
        : "Status reset to not-served."
    );
  };

  // ---------- Mark refund as paid handler ----------

  const handleMarkRefundPaid = async (refundId: string) => {
    setRefundBusyId(refundId);
    const res = await markBreakfastRefundPaid({
      bookingId: booking.id,
      refundId,
      method: "cash",
      transactionReference: null,
      note: null
    });
    setRefundBusyId(null);
    if (!res.success) {
      toast.error("Failed to mark refund paid", res.error || "Please try again.");
      return;
    }
    setPendingRefundPaid((p) => [...p, { refundId, method: "cash", transactionReference: null, note: null }]);
    toast.success("Refund marked paid", "Recorded against the booking's refund ledger.");
  };

  // ---------- Save handlers ----------

  const prepareSave = () => {
    if (saving) return;
    if (pendingOp.add.length + pendingOp.change.length + pendingOp.remove.length === 0) {
      toast.info("No changes to save", "You haven't edited any meal yet.");
      return;
    }
    if (lockedDates.length > 0) {
      // Open the override modal so the staff can supply a
      // free-text reason + we collect the locked-date list
      // for the banner.
      setOverrideModal({
        open: true,
        lockedDates,
        reason: ""
      });
      return;
    }
    void doSave(false, null);
  };

  const doSave = async (overrideCutoff: boolean, overrideReason: string | null) => {
    setSaving(true);
    try {
      const res = await staffUpdateBreakfast({
        bookingId: booking.id,
        add: pendingOp.add,
        change: pendingOp.change,
        remove: pendingOp.remove,
        overrideCutoff,
        overrideReason
      });
      if (!res.success) {
        toast.error("Failed to save breakfast changes", res.error || "Please try again.");
        return;
      }
      toast.success("Breakfast changes saved", `${res.data?.opsApplied || 0} op(s) applied.`);
      setPendingOp({ add: [], change: [], remove: [] });
      if (overrideModal?.open) {
        setOverrideModal(null);
      }
      if (onAfterSave) await onAfterSave();
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmOverride = () => {
    const reason = (overrideModal?.reason || "").trim();
    if (reason.length < MIN_BREAKFAST_OVERRIDE_REASON_LENGTH) {
      toast.error(
        "Reason too short",
        `Minimum ${MIN_BREAKFAST_OVERRIDE_REASON_LENGTH} characters — explain the late change.`
      );
      return;
    }
    setOverrideModal(null);
    void doSave(true, reason);
  };

  // ---------- Render ----------

  // Per P0-9: ONE resolver decides what this surface shows, so the
  // "a failed read is never rendered as an empty catalog" rule is unit
  // tested instead of only observable in a running browser.
  const breakfastView = resolveBreakfastCatalogView({
    loading: configLoading,
    error: configError,
    config
  });

  if (breakfastView.kind === "loading") {
    return (
      <div className="space-y-4" data-testid="booking-drawer-breakfast-loading">
        <div className="flex items-center gap-2 text-xs font-semibold text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading breakfast catalog…
        </div>
      </div>
    );
  }

  if (breakfastView.kind === "error") {
    // Per P0-9: the failed read gets its own state — the "Breakfast is
    // not enabled" copy is only true when the server actually said so.
    return (
      <div
        className="rounded-card border border-red-200 bg-red-50 p-4 text-xs text-red-800"
        data-testid="booking-drawer-breakfast-error"
      >
        <p className="font-bold">{breakfastView.message}</p>
        <p className="mt-1 text-red-700">
          The meals on this booking are untouched — only the catalog list failed to load.
        </p>
        <button
          type="button"
          onClick={() => setConfigRetryToken((n) => n + 1)}
          className="mt-3 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
        >
          Try again
        </button>
      </div>
    );
  }

  // The resolver carries the config on the ready branch, so the rest of
  // the tab does not have to re-narrow the nullable state.
  const breakfastConfig = breakfastView.kind === "ready" ? breakfastView.config : null;

  if (breakfastView.kind === "disabled") {
    return (
      <div className="rounded-card border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800" data-testid="booking-drawer-breakfast-disabled">
        <p className="font-bold">Breakfast is not enabled</p>
        <p className="mt-1 text-amber-700">
          Ask an admin to enable the breakfast service in Settings before editing meals.
        </p>
      </div>
    );
  }

  const lastModified = (booking as any).updatedAt
    ? (() => {
        const v = (booking as any).updatedAt;
        const d =
          typeof v?.toDate === "function" ? v.toDate() : new Date(v);
        return Number.isFinite(d.getTime()) ? d.toLocaleString() : "Not yet edited";
      })()
    : "Not yet edited";

  return (
    <div className="space-y-4" data-testid="booking-drawer-breakfast-tab">
      {/* Header */}
      <div className="flex flex-col gap-2 rounded-card border border-gray-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <p className="text-xs font-bold text-gray-950">
            Total: <span className="text-primary-dark">{formatPrice(pendingTotal)}</span>
          </p>
          <p className="text-[11px] text-gray-500">
            {pendingCount} meal{pendingCount === 1 ? "" : "s"} · Last edit {lastModified}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => firstDropdownRef.current?.focus()}
            className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-[11px] font-bold text-gray-700 hover:bg-gray-50"
          >
            Manage meals
          </button>
          <button
            type="button"
            onClick={prepareSave}
            disabled={saving || !dirty}
            className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg bg-primary px-3 text-[11px] font-bold text-white shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Saving…
              </>
            ) : (
              "Save changes"
            )}
          </button>
        </div>
      </div>

      {/* Per-date × per-guest grid */}
      {breakfastDates.length === 0 ? (
        <div className="rounded-card border border-gray-200 bg-gray-50 p-4 text-xs text-gray-500">
          No breakfast dates for this booking — check the check-in / check-out fields.
        </div>
      ) : (
        <div className="space-y-4">
          {breakfastDates.map((date) => {
            const locked = perDayLocked[date] === true;
            return (
              <section
                key={date}
                className={cn(
                  "rounded-card border p-4",
                  locked
                    ? "border-red-200 bg-red-50/40"
                    : "border-gray-200 bg-white"
                )}
                data-testid={`booking-drawer-breakfast-day-${date}`}
              >
                <header className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-gray-950">{date}</p>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold",
                      locked
                        ? "bg-red-100 text-red-800"
                        : "bg-status-green-bg text-status-green-text"
                    )}
                  >
                    {locked ? (
                      <>
                        <AlertTriangle size={12} aria-hidden="true" /> Cutoff passed — late changes logged
                      </>
                    ) : (
                      <>Order by {date}, {String(breakfastConfig?.cutoffTime || "20:00")}</>
                    )}
                  </span>
                </header>

                {locked && (
                  <div className="mt-3 rounded-lg border border-red-200 bg-white px-3 py-2 text-[11px] text-red-700">
                    Cutoff has passed. Continuing will mark this as a late order/change for the kitchen and is logged.
                  </div>
                )}

                <ul className="mt-3 space-y-2">
                  {guestSlots.map((slot, slotIdx) => {
                    // Per BR-07-P1 (2026-10-22): the row's
                    // canonical key is the 0-based guest index
                    // (the guest app's slot space), and the op
                    // key is the booking's stored key for that
                    // slot (or a fresh key in the booking's own
                    // index base).
                    const canonicalKey = buildBreakfastSlotKey(date, slotIdx);
                    const slotKey = slotKeyForIndex(date, slotIdx);
                    const existing = existingSelections[slotKey];
                    const served = existingServed[canonicalKey];
                    const hasMeal = existing && !existing.removedAt;
                    const isRemoved = existing && existing.removedAt;
                    const selectedMealId = pendingOp.change.find((op) => op.slotKey === slotKey)?.mealId
                      ?? pendingOp.add.find((op) => op.slotKey === slotKey)?.mealId
                      ?? existing?.mealId
                      ?? "";
                    const pendingRemove = pendingOp.remove.some((op) => op.slotKey === slotKey);
                    return (
                      <li
                        key={slotKey}
                        className="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-center"
                        data-testid={`booking-drawer-breakfast-slot-${slotKey}`}
                      >
                        <p className="text-xs font-semibold text-gray-700">{slot.label}</p>
                        <div>
                          <select
                            ref={slotIdx === 0 ? firstDropdownRef : undefined}
                            value={selectedMealId}
                            onChange={(e) => handleSelectMeal(slotKey, e.target.value)}
                            className="min-h-[36px] w-full rounded-lg border border-gray-200 bg-white px-2 text-xs text-gray-950 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
                          >
                            <option value="">No meal — skip</option>
                            {sortedMeals.map((meal) => (
                              <option key={meal.id} value={meal.id}>
                                {meal.name} — {formatPrice(meal.price)}
                              </option>
                            ))}
                          </select>
                          {(existing || pendingRemove) && (
                            <p className="mt-1 inline-flex items-center gap-1 text-[10px] text-gray-500">
                              {pendingRemove ? (
                                "Will be removed on save."
                              ) : (
                                <>
                                  {selectedMealId
                                    ? `${mealsById.get(selectedMealId)?.name || "Meal"} · ${formatPrice(mealsById.get(selectedMealId)?.price || 0)}`
                                    : "Will be removed on save."}
                                </>
                              )}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleToggleServe(slotKey, Boolean(served))}
                            disabled={!hasMeal || serveBusySlot === slotKey}
                            className={cn(
                              "inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-3 text-[11px] font-bold",
                              served
                                ? "border-status-green-text/40 bg-status-green-bg text-status-green-text"
                                : "border-gray-250 bg-white text-gray-600 hover:border-gray-300",
                              !hasMeal && "cursor-not-allowed opacity-60"
                            )}
                          >
                            {serveBusySlot === slotKey ? (
                              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                            ) : served ? (
                              <CheckCircle2 size={12} aria-hidden="true" />
                            ) : (
                              <Check size={12} aria-hidden="true" />
                            )}
                            {served ? "Served" : "Served"}
                          </button>
                          {served && (
                            <span className="text-[10px] text-gray-500">
                              {typeof (served as any).servedAt?.toDate === "function"
                                ? (served as any).servedAt.toDate().toLocaleTimeString()
                                : "served"}
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      {/* Refund liability panel (BR-05 + BR-06 extension) */}
      {/* Per BR-06 (#235, 2026-10-13): the BR-05 "Refunds due"
          panel is now the Refunds admin surface. It renders
          every refund row for the booking (any category, any
          status), with a category filter chip at the top
          ("All" / "Cancellation" / "Breakfast") + a
          "Breakfast" badge on breakfast-category rows. The
          legacy one-click "Mark as paid" handler is
          preserved for breakfast pending rows (the existing
          BR-05 button) + a new "Mark as paid (advanced)"
          link opens the modal that posts to the new
          `/api/refunds/mark-paid` endpoint. */}
      {pendingRefunds.length > 0 && (
        <section
          className="rounded-card border border-amber-200 bg-amber-50/50 p-4"
          data-testid="booking-drawer-breakfast-refunds"
        >
          <header className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-amber-700" aria-hidden="true" />
              <p className="text-xs font-bold uppercase tracking-wider text-amber-900">
                Refunds due
              </p>
            </div>
            {/* Category filter chip — per BR-06.
                Default "All" for back-compat with the
                pre-BR-06 view. */}
            <div
              className="inline-flex rounded-lg border border-amber-300 bg-white p-0.5 text-[10px] font-bold"
              role="group"
              aria-label="Filter refunds by category"
              data-testid="refund-category-filter"
            >
              {REFUND_CATEGORY_OPTIONS.map((option) => {
                const active = option.key === refundCategoryFilter;
                return (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() => setRefundCategoryFilter(option.key)}
                    aria-pressed={active}
                    data-testid={`refund-filter-${option.key}`}
                    className={
                      "min-h-[32px] rounded-md px-3 py-1 transition " +
                      (active
                        ? "bg-amber-700 text-white"
                        : "text-amber-800 hover:bg-amber-50")
                    }
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </header>
          <ul className="mt-3 space-y-2">
            {pendingRefunds
              .filter((r: any) => !pendingRefundPaid.some((p) => p.refundId === r.id))
              .filter((r: any) => {
                if (refundCategoryFilter === "all") return true;
                const category = String(r.category || "cancellation");
                return category === refundCategoryFilter;
              })
              .map((r: any) => {
                const category = String(r.category || "cancellation");
                const isBreakfast = category === "breakfast";
                const isPending = String(r.status || "pending") === "pending";
                return (
                  <li
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-[11px]"
                    data-testid={`refund-row-${r.id}`}
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <p className="font-bold text-gray-900">
                          {formatPrice(Math.abs(Number(r.amount || 0)))} refund due
                        </p>
                        {/* Category badge — per BR-06.
                            "Breakfast" badge in primary color
                            (amber to match the existing card);
                            "Cancellation" in gray. Legacy
                            `null` category reads as
                            "Cancellation" per BR-01. */}
                        <span
                          className={
                            isBreakfast
                              ? "rounded-full bg-amber-700 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white"
                              : "rounded-full bg-gray-200 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-gray-700"
                          }
                          data-testid={`refund-category-badge-${r.id}`}
                        >
                          {isBreakfast ? "Breakfast" : "Cancellation"}
                        </span>
                      </div>
                      <p className="text-[10px] text-gray-500">
                        Recorded by {r.recordedBy || "staff"} on{" "}
                        {r.recordedAt
                          ? (typeof r.recordedAt?.toDate === "function"
                              ? r.recordedAt.toDate()
                              : new Date(r.recordedAt)
                            ).toLocaleDateString()
                          : "—"}{" "}
                        · category: {category}
                      </p>
                    </div>
                    {/* Mark-as-paid actions. Two flavors:
                        (a) one-click "Mark as paid" — the
                        BR-05 prototype, hardcoded cash, posts
                        to the booking drawer's endpoint.
                        (b) "Mark as paid (advanced)" — opens
                        a modal that collects method + ref +
                        note + posts to the new `/api/refunds/mark-paid`
                        endpoint via the BR-06 unified
                        `markRefundPaid` helper. Both flows
                        exist so back-compat with the existing
                        BR-05 UI is preserved. */}
                    {isBreakfast && isPending && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleMarkRefundPaid(r.id)}
                          disabled={refundBusyId === r.id}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-amber-300 bg-white px-3 text-[11px] font-bold text-amber-800 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {refundBusyId === r.id ? (
                            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <CheckCircle2 size={12} aria-hidden="true" />
                          )}
                          Mark as paid
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setMarkRefundPaidModal({
                              open: true,
                              refundId: r.id,
                              amount: Math.abs(Number(r.amount || 0))
                            })
                          }
                          data-testid={`refund-mark-paid-advanced-${r.id}`}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-amber-300 bg-amber-700 px-3 text-[11px] font-bold text-white transition hover:bg-amber-800"
                        >
                          Mark as paid (advanced)
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
          </ul>
          {/* Standalone Mark-as-paid modal (BR-06).
              Posts to `/api/refunds/mark-paid`. On
              success the row updates in place (the
              `pendingRefundPaid` optimistic list drops
              the entry from the visible list). */}
          <Modal
            open={markRefundPaidModal.open}
            onClose={() => setMarkRefundPaidModal({ open: false, refundId: null, amount: 0 })}
            title="Mark breakfast refund as paid"
            footer={null}
          >
            {markRefundPaidModal.open && markRefundPaidModal.refundId && (
              <MarkRefundPaidAdvancedForm
                bookingId={booking.id}
                refundId={markRefundPaidModal.refundId}
                amount={markRefundPaidModal.amount}
                onSuccess={() => {
                  setMarkRefundPaidModal({ open: false, refundId: null, amount: 0 });
                  setPendingRefundPaid((p) => [
                    ...p.filter((x) => x.refundId !== markRefundPaidModal.refundId),
                    {
                      refundId: markRefundPaidModal.refundId as string,
                      method: "cash",
                      transactionReference: null,
                      note: null
                    }
                  ]);
                  toast.success("Refund marked paid", "Recorded against the booking's refund ledger.");
                }}
                onCancel={() => setMarkRefundPaidModal({ open: false, refundId: null, amount: 0 })}
              />
            )}
          </Modal>
        </section>
      )}

      {/* Override modal — locked-date late changes */}
      <BreakfastTabModal
        title="Late breakfast change"
        open={Boolean(overrideModal?.open)}
        onClose={() => setOverrideModal(null)}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setOverrideModal(null)}
              className="inline-flex min-h-[40px] items-center rounded-lg border border-gray-250 px-4 text-xs font-bold text-gray-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmOverride}
              disabled={(overrideModal?.reason || "").trim().length < MIN_BREAKFAST_OVERRIDE_REASON_LENGTH}
              className="inline-flex min-h-[40px] items-center rounded-lg bg-primary px-4 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              Save with override
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs text-gray-700">
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
            These dates have already crossed the breakfast cutoff:{" "}
            <strong>{overrideModal?.lockedDates.join(", ")}</strong>. Continuing will
            mark every op as a late change; the kitchen list's "Late
            changes" column (BR-07) will surface them. A reason is required.
          </p>
          <label className="flex flex-col gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
              Override reason (min {MIN_BREAKFAST_OVERRIDE_REASON_LENGTH} characters)
            </span>
            <textarea
              value={overrideModal?.reason || ""}
              onChange={(e) =>
                setOverrideModal((p) => (p ? { ...p, reason: e.target.value } : null))
              }
              rows={3}
              className="min-h-[80px] w-full rounded-lg border border-gray-250 bg-white px-3 py-2 text-xs"
              placeholder="e.g. Guest checked in late and asked for tomorrow's breakfast."
            />
          </label>
        </div>
      </BreakfastTabModal>
    </div>
  );
}

// Per BR-06 (decision #235, 2026-10-13): the standalone
// "Mark as paid" modal body used by the Refunds admin
// surface. Collects the payment method + transaction
// reference + note and posts to the unified
// `/api/refunds/mark-paid` endpoint (which delegates
// to `markRefundPaid` in `server/lib/refunds.ts`).
// Mirrors the existing `markBreakfastRefundPaid` context
// helper's URL contract but routes through the BR-06
// public route (so the staff drawer doesn't have to
// reach into the staff-app fetch wrapper).
//
// Payment method options are sourced from the same
// `storePaymentMethods` utility the calendar +
// settings surface use; the BR-06 spec defers the
// server-side method validation to the existing
// per-method catalog at `paymentMethodLabel.ts`.
const REFUND_PAID_METHODS = ["cash", "gcash", "bank-transfer", "card"] as const;

interface MarkRefundPaidAdvancedFormProps {
  bookingId: string;
  refundId: string;
  amount: number;
  onSuccess: () => void;
  onCancel: () => void;
}

function MarkRefundPaidAdvancedForm({
  bookingId,
  refundId,
  amount,
  onSuccess,
  onCancel
}: MarkRefundPaidAdvancedFormProps) {
  const toast = useToast();
  const [method, setMethod] = useState<string>("cash");
  const [transactionReference, setTransactionReference] = useState<string>("");
  const [note, setNote] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    const result = await postMarkRefundPaid({
      bookingId,
      refundId,
      method,
      transactionReference: transactionReference.trim() || null,
      note: note.trim() || null
    });
    setSubmitting(false);
    if (!result.success) {
      toast.error("Failed to mark refund paid", result.error || "Please try again.");
      return;
    }
    onSuccess();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3" data-testid="mark-refund-paid-advanced-form">
      <p className="text-[11px] text-gray-500">
        Recording a payment of {formatPrice(amount)} against the breakfast refund liability.
      </p>
      <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wider text-gray-500">
        Method
        <select
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-xs text-gray-900 outline-none"
          data-testid="mark-refund-paid-method"
        >
          {REFUND_PAID_METHODS.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wider text-gray-500">
        Transaction reference (optional)
        <input
          value={transactionReference}
          onChange={(e) => setTransactionReference(e.target.value)}
          maxLength={200}
          className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-xs text-gray-900 outline-none"
          placeholder="e.g. bank slip number"
        />
      </label>
      <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wider text-gray-500">
        Note (optional)
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
          rows={2}
          className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 py-2 text-xs text-gray-900 outline-none"
          placeholder="e.g. refunded via bank transfer"
        />
      </label>
      <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-[11px] font-bold text-gray-700 hover:bg-gray-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-amber-700 px-4 text-[11px] font-bold text-white hover:bg-amber-800 disabled:opacity-60"
        >
          {submitting ? "Submitting..." : "Mark as paid"}
        </button>
      </div>
    </form>
  );
}

// Per EXT-01 (2026-01-27): the Stay History panel renders the
// `rescheduleHistory[]` as a timeline in the "Activity & More"
// drawer section. Entries with `kind: "extend"` show only the
// check-out delta and an "Extended" label; entries with
// `kind: "move"` show room + date changes.
interface StayHistoryEntry {
  fromRoomId: string;
  fromRoomNumber: string;
  fromCheckIn: string;
  fromCheckOut: string;
  toRoomId: string;
  toRoomNumber: string;
  toCheckIn: string;
  toCheckOut: string;
  reason: string;
  by: string;
  at: string;
  pricingBasis: string;
  deltaTotalPrice: number;
  kind?: string;
}

function formatTimelineDate(isoString: string): string {
  if (!isoString) return "—";
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatTimelineDateShort(isoString: string): string {
  if (!isoString) return "—";
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatDelta(value: number): string {
  if (value === 0) return "No change";
  return (value > 0 ? "+" : "") + formatPrice(value);
}

interface StayHistoryProps {
  entries: StayHistoryEntry[];
}

export function StayHistory({ entries }: StayHistoryProps) {
  // Per ATR-10 (2026-11-21): the actor of a stay change is a STAFF
  // UID (the server writes `req.staff?.uid`). It resolves through the
  // ONE shared resolver — a raw 28-character uid tells the desk
  // nothing, and printing one is a PII leak (GOTCHAS §Security & PII).
  //
  // This panel used to print the uid verbatim. It was invisible while
  // the mapper dropped `rescheduleHistory[]` (so the panel never
  // rendered at all) — which is exactly how the raw-uid leak stayed
  // hidden. Now that the field is hydrated, the leak would ship.
  const { staff } = useAdmin();
  const staffNameMap = useMemo(() => buildStaffNameMap(staff), [staff]);

  if (!entries || entries.length === 0) {
    return (
      <section className="rounded-lg border border-gray-100 bg-gray-50 p-4">
        <h4 className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">
          <BedDouble size={13} className="text-primary" aria-hidden="true" />
          Stay history
        </h4>
        <p className="mt-2 text-[11px] text-gray-500">No stay changes recorded for this booking.</p>
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-gray-100 bg-gray-50 p-4">
      <h4 className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">
        <BedDouble size={13} className="text-primary" aria-hidden="true" />
        Stay history
      </h4>
      <ol className="mt-3 space-y-3" aria-label="Stay change timeline">
        {entries.slice().reverse().map((entry, index) => {
          const isExtend = entry.kind === "extend";
          // Per ATR-10 (2026-11-21): a room OVERRIDE (`kind: "room"`)
          // keeps the same dates and only swaps the room — the
          // "Moved / upgraded room" label would misdescribe it.
          const isRoomOverride = entry.kind === "room";
          const nightsDelta = (() => {
            const from = entry.fromCheckOut ? new Date(entry.fromCheckOut) : null;
            const to = entry.toCheckOut ? new Date(entry.toCheckOut) : null;
            if (!from || !to || isNaN(from.getTime()) || isNaN(to.getTime())) return null;
            const diff = Math.round((to.getTime() - from.getTime()) / 86400000);
            return diff !== 0 ? diff : null;
          })();
          // Per ATR-10 (2026-11-21): resolve the staff uid to a NAME
          // through the ONE shared resolver. The old line printed the
          // raw uid (or an email's local part) — a PII leak on a
          // staff-facing surface.
          const byLabel = staffNameFor(staffNameMap, entry.by, "Staff");

          return (
            <li key={index} className="relative pl-6">
              {/* Timeline line */}
              {index < entries.length - 1 && (
                <span className="absolute left-[9px] top-6 h-full w-px bg-gray-200" aria-hidden="true" />
              )}
              {/* Timeline dot */}
              <span className={cn(
                "absolute left-0 top-1.5 h-[18px] w-[18px] rounded-full border-2 flex items-center justify-center",
                isExtend
                  ? "border-primary bg-primary-light"
                  : "border-gray-300 bg-white"
              )}>
                {isExtend ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-gray-400" aria-hidden="true" />
                )}
              </span>

              <div className="rounded-lg border border-gray-100 bg-white px-3 py-2.5 shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold text-gray-900">
                      {isExtend ? "Extended stay" : isRoomOverride ? "Room changed" : "Moved / upgraded room"}
                    </p>
                    <p className="mt-0.5 text-[10px] text-gray-500">
                      {byLabel} · {formatTimelineDate(entry.at)}
                    </p>
                  </div>
                  <span className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-[9px] font-bold",
                    entry.deltaTotalPrice > 0
                      ? "bg-amber-50 text-amber-700"
                      : entry.deltaTotalPrice < 0
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-gray-100 text-gray-500"
                  )}>
                    {formatDelta(entry.deltaTotalPrice)}
                  </span>
                </div>

                {/* Date change summary */}
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-gray-600">
                  {isExtend ? (
                    // Extend: show only checkout change
                    <>
                      <span>Check-out:</span>
                      <span className="font-semibold text-gray-400 line-through">{formatTimelineDateShort(entry.fromCheckOut)}</span>
                      <span className="text-gray-400">→</span>
                      <span className="font-semibold text-gray-900">{formatTimelineDateShort(entry.toCheckOut)}</span>
                      {nightsDelta !== null && (
                        <span className="rounded-full bg-primary-light px-1.5 py-0.5 text-[9px] font-bold text-primary-dark">
                          {nightsDelta > 0 ? "+" : ""}{nightsDelta} night{nightsDelta === 1 ? "" : "s"}
                        </span>
                      )}
                    </>
                  ) : (
                    // Move: show room + date change
                    <>
                      <span>
                        Room <span className="font-semibold">{entry.fromRoomNumber || "—"}</span>
                        {entry.fromRoomNumber && entry.toRoomNumber && entry.fromRoomNumber !== entry.toRoomNumber ? (
                          <span className="text-gray-400"> → <span className="font-semibold text-gray-900">{entry.toRoomNumber}</span></span>
                        ) : null}
                      </span>
                      <span>·</span>
                      <span>
                        {formatTimelineDateShort(entry.fromCheckIn)} → {formatTimelineDateShort(entry.toCheckOut)}
                      </span>
                    </>
                  )}
                </div>

                {entry.reason && (
                  <p className="mt-1.5 text-[10px] italic text-gray-500">
                    {entry.reason}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// ============================================================================
// BR-12 (Phase 14 — Other Add-Ons, decision #245 reserved, 2026-10-14)
// ============================================================================
// The staff "Other Add-Ons" booking-drawer tab. Per BR-12.1
// (2026-10-15, decision #247) the tab ships the full edit
// UI: a per-day × per-add-on grid with quantity inputs,
// an "add" row at the bottom of each date, a remove
// button on each row, a locked-date badge for past
// cutoffs, an override modal for late edits, and a
// "Save changes" button that POSTs to
// `/api/bookings/addons/staff-update`. The
// `otherAddOnServed` map renders a "Served" badge on
// stamped rows; a per-row "Mark served" action
// fire-forwards through `/api/bookings/addons/mark-served`.
// The "Refund due" banner mirrors the breakfast tab's
// pattern and shows when the desk removes a paid entry
// (the server stamps a `bookings/{id}/refunds/{refundId}`
// row with `category: "otherAddOn"` + `status: "pending"`).

interface BookingDrawerOtherAddOnsTabProps {
  booking: Booking;
  onAfterSave?: () => void | Promise<void>;
}

/**
 * The fields the other-add-ons quantity editor needs from a catalog row.
 *
 * The PUBLIC catalog row (`OtherAddOnsCatalogRow`) satisfies it, and so
 * does the snapshot rebuilt from a booking's frozen entry — which is why
 * the old `as AddOn` cast was a lie: the internal `AddOn` also demands
 * `isEnabled` + `updatedAt` + `updatedBy`, and NEITHER source carries
 * them (the public payload drops `isEnabled` on purpose).
 */
type OtherAddOnQuantityFields = {
  id: string;
  name: string;
  price: number;
  unit: "per-person" | "per-stay";
  cutoffHoursBeforeCheckIn: number;
};

export function BookingDrawerOtherAddOnsTab({
  booking,
  onAfterSave
}: BookingDrawerOtherAddOnsTabProps) {
  const {
    staffUpdateOtherAddOns,
    markOtherAddOnServed,
    updateOtherAddOnPrep
  } = useAdmin();
  const toast = useToast();

  // Live `addOns` catalog from the public config endpoint
  // — same source the public Step 2 grid reads. Re-fetched
  // on mount + after save so the staff sees the latest
  // enabled rows (a row hidden by Settings doesn't keep
  // a stale dropdown option visible).
  const [catalog, setCatalog] = useState<OtherAddOnsCatalogRow[] | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  // Per OCT-M1 (decision #295): the hotel-wide "Add-ons enabled"
  // master switch, echoed by the public catalog endpoint. It lets the
  // empty state tell "the hotel took other add-ons off sale" apart
  // from "the hotel has no other add-ons" — the two need different
  // copy, and only the first is a state the staff can change.
  const [catalogEnabled, setCatalogEnabled] = useState(true);
  // Per P0-9 (2026-10-22): a FAILED read is NOT the same thing as an
  // empty catalog, and the tab used to conflate them. A failed fetch
  // left `catalog` null, which rendered "The add-on catalog is empty.
  // Add a row in Settings → Other Add-Ons to start selling add-ons." —
  // telling the staff to go create an add-on when the real problem was
  // that the REQUEST failed. The tab also never re-fetched (the fetch
  // runs once on mount), so a single transient failure pinned that
  // misleading copy until the whole page was reloaded.
  //
  // `catalogError` gives the failure its own state, and
  // `catalogRetryToken` re-runs the fetch without a page reload.
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogRetryToken, setCatalogRetryToken] = useState(0);

  // Local `pending` map: { date-addOnId: { kind, quantity, ... } }.
  // Edits accumulate here; the "Save changes" button flushes
  // them in one `staffUpdateOtherAddOns` call.
  const [pending, setPending] = useState<Record<
    string,
    {
      kind: "add" | "change" | "remove";
      quantity: number;
      priceSnapshot: number;
      nameSnapshot: string;
      unitSnapshot: "per-person" | "per-stay";
      cutoffHoursBeforeCheckInSnapshot: number;
    }
  >>({});

  // Per-row served-busy key (when the staff taps "Mark
  // served" on a single row, we lock the button + show
  // a spinner so a double-tap doesn't double-fire).
  const [serveBusyKey, setServeBusyKey] = useState<string | null>(null);

  // Override modal — opened when any locked-date op needs
  // an override reason before save proceeds. The
  // `frontDeskOverrideEnabled` flag from the existing
  // `BreakfastConfig` governs the override path for
  // other add-ons in BR-12.1 v1 (the brief's decision
  // #247 mirrors the existing toggle rather than
  // duplicating it).
  const [overrideModal, setOverrideModal] = useState<{
    open: boolean;
    lockedSelectionKeys: string[];
    reason: string;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [servedRefresh, setServedRefresh] = useState(0);

  // Catalog fetch on mount (and again on retry).
  useEffect(() => {
    let cancelled = false;
    setCatalogLoading(true);
    setCatalogError(null);
    (async () => {
      try {
        // Per P0-ADMIN-API-BASE (2026-10-22): the add-ons catalog lives
        // on the guest origin, not the admin origin — see the breakfast
        // config fetch above. Without this the catalog stayed null and
        // the Add-Ons tab rendered no rows at all.
        const res = await fetch(
          `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/addons/config`,
          { method: "GET" }
        );
        const data: OtherAddOnsCatalogResponse = await res.json();
        // The public add-ons catalog endpoint answers
        // `{ success, addOns: [...], otherAddOnsEnabled, preSeeded }` —
        // the rows live under `addOns`, NOT under `data` (that is the
        // BREAKFAST config endpoint's shape). The pre-fix check read
        // `data.data`, which is always undefined here, so the catalog
        // stayed null and the tab rendered "The add-on catalog is
        // empty" even while the endpoint was serving rows.
        //
        // The rows are used AS-IS: the endpoint already applied the
        // `isEnabled` filter and the hotel-wide master switch, and the
        // public payload does not carry `isEnabled` at all — so
        // re-running `getEnabledAddOnsByHotel` client-side would drop
        // EVERY row.
        if (cancelled) return;
        if (!res.ok || !data?.success || !Array.isArray(data?.addOns)) {
          // Per P0-9: a failed read is its own state, NOT "the catalog
          // is empty". Falling through to the empty copy here is what
          // made the owner's report ("the catalog is empty even though
          // it was turned on") impossible to act on.
          setCatalog(null);
          setCatalogError(ADDONS_CATALOG_LOAD_ERROR);
          return;
        }
        setCatalog(data.addOns);
        setCatalogEnabled(data?.otherAddOnsEnabled !== false);
      } catch {
        if (cancelled) return;
        setCatalog(null);
        setCatalogError(ADDONS_CATALOG_LOAD_ERROR);
      } finally {
        if (!cancelled) setCatalogLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [catalogRetryToken]);

  // Stay dates from the booking (one card per service date).
  const dates = useMemo(() => {
    const startMs = Date.parse(
      `${String(booking.checkIn || "").slice(0, 10)}T00:00:00Z`
    );
    const endMs = Date.parse(
      `${String(booking.checkOut || "").slice(0, 10)}T00:00:00Z`
    );
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return [];
    const out: string[] = [];
    for (let ms = startMs, i = 0; ms < endMs && i < 60; ms += 86_400_000, i += 1) {
      const d = new Date(ms);
      out.push(
        `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
      );
    }
    return out;
  }, [booking.checkIn, booking.checkOut]);

  // Existing selections (per day) — these are the rows
  // the staff can edit. Removed entries (`removedAt !==
  // null`) are still visible (read-only) for audit
  // history but excluded from the live total.
  const selections = booking.otherAddOnSelections || {};
  const served = (booking as any).otherAddOnServed || {};
  const prepMap = booking.otherAddOnPrep || {};
  const bookingMutable = isOtherAddOnBookingMutable(booking.status);
  const paidAmount = Math.max(0, Number(booking.paidAmount || 0));

  // Per (date, addOnId) lock state. The lock is per-add-on
  // (not per-hotel) so we walk every row + every catalog
  // row to compute the union of locked keys.
  //
  // Per OCT-M5 (2026-10-20, decision #292): the cut-off anchor
  // is the BOOKING's check-in date, NOT the row's own service
  // date. The rule (per OTHER-ADD-ONS.md §Cutoff Model) is
  // "`cutoffHoursBeforeCheckIn` hours before each `checkIn`
  // date", and the field is literally named
  // `cutoffHoursBeforeCheckIn`. The per-service-date anchor slid
  // the lock forward one day per row, so the guest could add a
  // transfer a full day past the hotel's stated cut-off — and
  // this drawer showed the SAME wrong lock state to the desk.
  const perSelectionLocked = useMemo(() => {
    const out: Record<string, boolean> = {};
    if (!catalog) return out;
    // The admin mapper stores `checkIn` as a `YYYY-MM-DD` key.
    const bookingCheckIn = String(booking.checkIn || "").trim();
    if (!bookingCheckIn) {
      // No check-in date → the server refuses the write outright
      // (`BOOKING_CHECK_IN_MISSING`), so the drawer must not offer
      // an editable row either.
      for (const date of dates) {
        for (const cat of catalog) {
          out[`${date}-${cat.id}`] = true;
        }
      }
      return out;
    }
    for (const date of dates) {
      for (const cat of catalog) {
        const key = `${date}-${cat.id}`;
        const c = computeOtherAddOnCutoffState({
          checkInDate: bookingCheckIn,
          addOn: cat
        });
        out[key] = Boolean(c.isLocked);
      }
    }
    return out;
  }, [catalog, dates, booking.checkIn]);

  // Refund-due calc: any row the desk is removing AND
  // its entry had a non-zero `priceSnapshot * quantity`
  // AND the booking has a non-zero `paidAmount`. The
  // banner mirrors the breakfast tab's pattern.
  const refundDueAmount = useMemo(() => {
    let total = 0;
    for (const [key, op] of Object.entries(pending)) {
      if (op.kind !== "remove") continue;
      const parsed = parseSelectionKey(key);
      if (!parsed) continue;
      const prior = (selections[parsed.date] || []).find(
        (e) => e && e.addOnId === parsed.addOnId
      );
      if (!prior) continue;
      const price = Math.max(0, Number(prior.priceSnapshot) || 0);
      const qty = Math.max(0, Math.floor(Number(prior.quantity) || 0));
      if (price * qty > 0 && paidAmount > 0) total += price * qty;
    }
    return total;
  }, [pending, selections, paidAmount]);

  const dirty = Object.keys(pending).length > 0;

  // ---------- Handlers ----------

  const setRowPending = (key: string, op: typeof pending[string] | null) => {
    setPending((p) => {
      const next = { ...p };
      if (op === null) delete next[key];
      else next[key] = op;
      return next;
    });
  };

  const handleQuantityChange = (date: string, addOn: OtherAddOnQuantityFields, nextQty: number) => {
    const key = `${date}-${addOn.id}`;
    const q = Math.max(0, Math.min(50, Math.floor(Number(nextQty) || 0)));
    const prior = (selections[date] || []).find((e) => e && e.addOnId === addOn.id);
    if (!prior) {
      // No prior — queue as `add`.
      if (q === 0) {
        setRowPending(key, null);
        return;
      }
      setRowPending(key, {
        kind: "add",
        quantity: q,
        priceSnapshot: addOn.price,
        nameSnapshot: addOn.name,
        unitSnapshot: addOn.unit,
        cutoffHoursBeforeCheckInSnapshot: addOn.cutoffHoursBeforeCheckIn
      });
      return;
    }
    if (q === 0) {
      setRowPending(key, {
        kind: "remove",
        quantity: 0,
        priceSnapshot: prior.priceSnapshot,
        nameSnapshot: prior.nameSnapshot,
        unitSnapshot: prior.unitSnapshot,
        cutoffHoursBeforeCheckInSnapshot: prior.cutoffHoursBeforeCheckInSnapshot
      });
      return;
    }
    if (q === Math.max(0, Math.floor(Number(prior.quantity) || 0))) {
      // No effective change — clear the pending op.
      setRowPending(key, null);
      return;
    }
    setRowPending(key, {
      kind: "change",
      quantity: q,
      priceSnapshot: addOn.price,
      nameSnapshot: addOn.name,
      unitSnapshot: addOn.unit,
      cutoffHoursBeforeCheckInSnapshot: addOn.cutoffHoursBeforeCheckIn
    });
  };

  const handleRemove = (date: string, addOnId: string) => {
    const key = `${date}-${addOnId}`;
    const prior = (selections[date] || []).find((e) => e && e.addOnId === addOnId);
    if (!prior) {
      setRowPending(key, null);
      return;
    }
    setRowPending(key, {
      kind: "remove",
      quantity: 0,
      priceSnapshot: prior.priceSnapshot,
      nameSnapshot: prior.nameSnapshot,
      unitSnapshot: prior.unitSnapshot,
      cutoffHoursBeforeCheckInSnapshot: prior.cutoffHoursBeforeCheckInSnapshot
    });
  };

  const handleAdd = (date: string, addOnId: string, qty: number) => {
    if (!catalog) return;
    const cat = catalog.find((a) => a.id === addOnId);
    if (!cat) return;
    const q = Math.max(0, Math.min(50, Math.floor(Number(qty) || 0)));
    if (q <= 0) return;
    const key = `${date}-${addOnId}`;
    setRowPending(key, {
      kind: "add",
      quantity: q,
      priceSnapshot: cat.price,
      nameSnapshot: cat.name,
      unitSnapshot: cat.unit,
      cutoffHoursBeforeCheckInSnapshot: cat.cutoffHoursBeforeCheckIn
    });
  };

  const handleMarkServed = async (date: string, addOnId: string) => {
    const key = `${date}-${addOnId}`;
    setServeBusyKey(key);
    try {
      const res = await markOtherAddOnServed({
        bookingId: booking.id,
        selectionKey: key
      });
      if (res?.success) {
        toast.success("Served", `${key} marked as served.`);
        setServedRefresh((n) => n + 1);
        await onAfterSave?.();
      } else {
        toast.error("Failed to mark served", res?.error || "Please try again.");
      }
    } finally {
      setServeBusyKey(null);
    }
  };

  const handleSave = async () => {
    if (!dirty || saving) return;
    // Compute locked selection keys to gate save.
    const lockedKeys: string[] = [];
    for (const key of Object.keys(pending)) {
      if (perSelectionLocked[key]) lockedKeys.push(key);
    }
    if (lockedKeys.length > 0) {
      setOverrideModal({ open: true, lockedSelectionKeys: lockedKeys, reason: "" });
      return;
    }
    await flushSave(null);
  };

  const flushSave = async (overrideReason: string | null) => {
    setSaving(true);
    try {
      const add: Array<any> = [];
      const change: Array<any> = [];
      const remove: Array<any> = [];
      for (const [selectionKey, op] of Object.entries(pending)) {
        if (op.kind === "add") {
          add.push({
            selectionKey,
            addOnId: selectionKey.split("-").slice(3).join("-") || selectionKey,
            quantity: op.quantity,
            priceSnapshot: op.priceSnapshot,
            nameSnapshot: op.nameSnapshot,
            unitSnapshot: op.unitSnapshot,
            cutoffHoursBeforeCheckInSnapshot: op.cutoffHoursBeforeCheckInSnapshot
          });
        } else if (op.kind === "change") {
          change.push({
            selectionKey,
            addOnId: selectionKey.split("-").slice(3).join("-") || selectionKey,
            quantity: op.quantity,
            priceSnapshot: op.priceSnapshot,
            nameSnapshot: op.nameSnapshot,
            unitSnapshot: op.unitSnapshot,
            cutoffHoursBeforeCheckInSnapshot: op.cutoffHoursBeforeCheckInSnapshot
          });
        } else {
          remove.push({ selectionKey });
        }
      }
      const res = await staffUpdateOtherAddOns({
        bookingId: booking.id,
        add,
        change,
        remove,
        overrideReason
      });
      if (res?.success) {
        toast.success("Saved", "Other add-ons updated.");
        setPending({});
        setOverrideModal(null);
        await onAfterSave?.();
      } else {
        toast.error("Save failed", res?.error || "Please try again.");
      }
    } finally {
      setSaving(false);
    }
  };

  // ---------- Render ----------

  // Per P0-9: ONE resolver decides what this surface shows, so the
  // "a failed read is never rendered as an empty catalog" rule is
  // unit-tested (`admin-app/src/__tests__/p1-addons-catalog-view.test.ts`)
  // instead of only observable in a running browser.
  const catalogView = resolveAddOnsCatalogView({
    loading: catalogLoading,
    error: catalogError,
    catalog,
    enabled: catalogEnabled
  });

  if (catalogView.kind === "loading") {
    return (
      <div className="flex items-center gap-2 text-xs text-gray-500">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading add-on catalog…
      </div>
    );
  }

  if (catalogView.kind === "error") {
    // Per P0-9: the failed read gets its own state. The "add a row in
    // Settings" copy is only true when the catalog really IS empty.
    return (
      <div
        data-testid="booking-drawer-addons-error"
        className="rounded-card border border-red-200 bg-red-50 p-4"
      >
        <p className="font-heading text-base text-gray-950">Other Add-Ons</p>
        <p className="mt-2 text-xs text-red-800">{catalogView.message}</p>
        <p className="mt-1 text-xs text-gray-600">
          Your add-ons on this booking are untouched — only the catalog list failed to load.
        </p>
        <button
          type="button"
          onClick={() => setCatalogRetryToken((n) => n + 1)}
          className="mt-3 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
        >
          Try again
        </button>
      </div>
    );
  }

  if (catalogView.kind === "empty") {
    return (
      <div
        data-testid="booking-drawer-addons-empty"
        className="rounded-card border border-amber-200 bg-amber-50 p-4"
      >
        <p className="font-heading text-base text-gray-950">Other Add-Ons</p>
        <p className="mt-2 text-xs text-amber-800">
          {catalogView.reason === "switched-off"
            ? "Other add-ons are switched off for the hotel. Turn them back on in Settings → Other Add-Ons."
            : "The add-on catalog is empty. Add a row in Settings → Other Add-Ons to start selling add-ons."}
        </p>
      </div>
    );
  }

  const catalogRows = catalogView.rows;

  return (
    <div className="space-y-4" data-testid="booking-drawer-addons-tab">
      <div className="rounded-card border border-gray-200 bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <p className="font-heading text-lg text-gray-950">Other Add-Ons</p>
          <p className="text-xs text-gray-600">
            Total: ₱{Number(booking.otherAddOnTotal || 0).toLocaleString()}
          </p>
        </div>
      </div>

      {refundDueAmount > 0 ? (
        <div
          data-testid="booking-drawer-addons-refund-due"
          className="rounded-card border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
        >
          <p className="font-bold">Refund due: ₱{refundDueAmount.toLocaleString()}</p>
          <p className="mt-1 text-amber-700">
            Removing a paid add-on creates a pending refund liability in
            <code> bookings/{`{id}`}/refunds</code>.
          </p>
        </div>
      ) : null}

      <div className="space-y-3">
        {dates.map((date) => {
          const list = (selections[date] || []).filter(
            (e: any) => e && e.removedAt === null
          );
          return (
            <div
              key={date}
              className="rounded-card border border-gray-200 bg-white p-4 shadow-sm"
              data-testid={`booking-drawer-addons-${date}`}
            >
              <p className="font-semibold text-gray-950">{date}</p>
              <div className="mt-3 space-y-2">
                {list.length === 0 ? (
                  <p className="text-[11px] text-gray-500">No add-ons for this date.</p>
                ) : (
                  list.map((entry: any) => {
                    const key = `${date}-${entry.addOnId}`;
                    const isLocked = Boolean(perSelectionLocked[key]);
                    const pendingOp = pending[key];
                    const isRemoved = pendingOp?.kind === "remove";
                    const effectiveQty = isRemoved
                      ? 0
                      : pendingOp
                        ? Math.max(0, Math.floor(Number(pendingOp.quantity) || 0))
                        : Math.max(0, Math.floor(Number(entry.quantity) || 0));
                    const price = Math.max(
                      0,
                      Number(pendingOp?.priceSnapshot ?? entry.priceSnapshot) || 0
                    );
                    const isServed = Boolean(served[key]);
                    return (
                      <div
                        key={key}
                        data-testid={`booking-drawer-addons-row-${key}`}
                        className={cn(
                          "space-y-2 rounded-lg p-3 ring-1",
                          isRemoved
                            ? "bg-red-50 ring-red-200"
                            : isLocked
                              ? "bg-amber-50 ring-amber-200"
                              : "bg-gray-50 ring-gray-100"
                        )}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-gray-950">
                            {entry.nameSnapshot || entry.addOnId}
                          </p>
                          <p className="text-xs text-gray-600">
                            {effectiveQty} guest{effectiveQty === 1 ? "" : "s"} · ₱{price.toLocaleString()} / unit
                          </p>
                          {isLocked ? (
                            <p
                              data-testid={`booking-drawer-addons-locked-${key}`}
                              className="mt-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-700"
                            >
                              Cut-off was {date} — late edit requires override
                            </p>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={0}
                            max={50}
                            value={effectiveQty}
                            disabled={isLocked}
                            onChange={(e) => handleQuantityChange(date, {
                              id: entry.addOnId,
                              name: entry.nameSnapshot || entry.addOnId,
                              price,
                              unit: entry.unitSnapshot || "per-person",
                              cutoffHoursBeforeCheckIn: entry.cutoffHoursBeforeCheckInSnapshot || 24
                            }, Number(e.target.value))}
                            className="min-h-[36px] w-16 rounded border border-gray-250 bg-white px-2 text-center text-[11px] disabled:opacity-50"
                            aria-label={`Quantity for ${entry.nameSnapshot} on ${date}`}
                          />
                          <span className="w-20 text-right text-sm font-semibold text-gray-950">
                            ₱{(effectiveQty * price).toLocaleString()}
                          </span>
                          {!isServed ? (
                            <button
                              type="button"
                              onClick={() => handleMarkServed(date, entry.addOnId)}
                              disabled={serveBusyKey === key}
                              data-testid={`booking-drawer-addons-serve-${key}`}
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2 text-[10px] font-bold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                            >
                              {serveBusyKey === key ? (
                                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              ) : (
                                <CheckCircle2 size={12} aria-hidden="true" />
                              )}
                              Serve
                            </button>
                          ) : (
                            <span
                              data-testid={`booking-drawer-addons-served-${key}`}
                              className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700"
                            >
                              Served
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemove(date, entry.addOnId)}
                            disabled={isLocked}
                            className="inline-flex h-8 w-8 items-center justify-center rounded text-red-600 hover:bg-red-50 disabled:opacity-50"
                            aria-label={`Remove ${entry.nameSnapshot} for ${date}`}
                          >
                            <XCircle size={14} aria-hidden="true" />
                          </button>
                        </div>
                        </div>

                        {!isRemoved ? (
                          <OtherAddOnPrepControls
                            bookingId={booking.id}
                            selectionKey={key}
                            prepEntry={prepMap[key]}
                            isServed={isServed}
                            mutable={bookingMutable}
                            onUpdate={updateOtherAddOnPrep}
                            onAfterSave={onAfterSave}
                          />
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
              {/* "Add" row for this date — surfaces the
                  enabled catalog not already on the day. */}
              <OtherAddOnAddRow
                date={date}
                catalog={catalogRows}
                alreadyAddedIds={list.map((e: any) => e.addOnId)}
                onAdd={(addOnId, qty) => handleAdd(date, addOnId, qty)}
              />
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-end gap-2 pt-2">
        {dirty ? (
          <span className="text-[10px] font-bold text-amber-700">Unsaved changes</span>
        ) : null}
        <button
          type="button"
          onClick={handleSave}
          disabled={!dirty || saving}
          data-testid="booking-drawer-addons-save"
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-primary px-5 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95 disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}
          Save changes
        </button>
      </div>

      {overrideModal ? (
        <Modal
          open={overrideModal.open}
          onClose={() => setOverrideModal(null)}
          title="Override add-on cutoff"
          footer={null}
        >
          <div className="space-y-3 text-sm">
            <p className="text-gray-700">
              {overrideModal.lockedSelectionKeys.length} locked selection
              {overrideModal.lockedSelectionKeys.length === 1 ? "" : "s"} need an override reason.
            </p>
            <label className="flex flex-col gap-1 text-xs font-semibold text-gray-700">
              Override reason (≥ 8 chars)
              <textarea
                rows={2}
                value={overrideModal.reason}
                onChange={(e) =>
                  setOverrideModal((m) => (m ? { ...m, reason: e.target.value } : m))
                }
                placeholder="e.g. Late check-in — guest asked at the desk."
                className="min-h-[60px] rounded border border-amber-200 bg-white px-2 py-1 text-[11px]"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOverrideModal(null)}
                className="min-h-[44px] rounded-lg border border-gray-200 px-4 text-xs font-bold text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={overrideModal.reason.trim().length < 8}
                onClick={() => flushSave(overrideModal.reason.trim())}
                data-testid="booking-drawer-addons-override-confirm"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-primary px-5 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95 disabled:opacity-50"
              >
                Save with override
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

// Per-day "Add" row. Renders the enabled add-on select
// + quantity input + Add button. Hidden when every
// enabled add-on is already on the day.
function OtherAddOnAddRow({
  date,
  catalog,
  alreadyAddedIds,
  onAdd
}: {
  date: string;
  catalog: OtherAddOnsCatalogRow[];
  alreadyAddedIds: string[];
  onAdd: (addOnId: string, qty: number) => void;
}) {
  const available = catalog.filter((a) => !alreadyAddedIds.includes(a.id));
  const [selectedId, setSelectedId] = useState("");
  const [qty, setQty] = useState(1);
  if (available.length === 0) {
    return (
      <p className="mt-2 text-[10px] text-gray-500">
        All enabled add-ons already added for this date.
      </p>
    );
  }
  return (
    <div className="mt-2 flex items-center gap-2 border-t border-gray-100 pt-2">
      <select
        value={selectedId}
        onChange={(e) => setSelectedId(e.target.value)}
        aria-label={`Add add-on for ${date}`}
        className="min-h-[36px] flex-1 rounded border border-gray-250 bg-white px-2 text-[11px]"
      >
        <option value="">— Select add-on —</option>
        {available.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} — ₱{a.price.toLocaleString()}
          </option>
        ))}
      </select>
      <input
        type="number"
        min={1}
        max={50}
        value={qty}
        onChange={(e) => setQty(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
        aria-label={`Quantity for ${date}`}
        className="min-h-[36px] w-16 rounded border border-gray-250 bg-white px-2 text-center text-[11px]"
      />
      <button
        type="button"
        onClick={() => {
          if (!selectedId || qty <= 0) return;
          onAdd(selectedId, qty);
          setSelectedId("");
          setQty(1);
        }}
        disabled={!selectedId || qty <= 0}
        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-primary px-3 text-[11px] font-semibold text-white disabled:opacity-50"
      >
        <Save size={12} aria-hidden="true" /> Add
      </button>
    </div>
  );
}

// Per AOP-05 (decision #348): 3-state prep status + inline staff logistics note
// rendered inside each active add-on row in BookingDrawerOtherAddOnsTab.
function OtherAddOnPrepControls({
  bookingId,
  selectionKey,
  prepEntry,
  isServed,
  mutable,
  onUpdate,
  onAfterSave
}: {
  bookingId: string;
  selectionKey: string;
  prepEntry?: { status?: string; note?: string | null; updatedByName?: string };
  isServed: boolean;
  mutable: boolean;
  onUpdate: (input: {
    bookingId: string;
    selectionKey: string;
    status: OtherAddOnPrepStatus;
    note?: string | null;
  }) => Promise<{ success: boolean; error?: string }>;
  onAfterSave?: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");

  const prepStatus: OtherAddOnPrepStatus = prepEntry
    ? normalizeOtherAddOnPrepStatus(prepEntry.status)
    : isServed
      ? "done"
      : "pending";
  const prepNote = prepEntry?.note ?? null;

  const handleStatusClick = async (nextStatus: OtherAddOnPrepStatus) => {
    if (prepStatus === nextStatus || !mutable) return;
    setBusy(true);
    const res = await onUpdate({
      bookingId,
      selectionKey,
      status: nextStatus,
      note: prepNote
    });
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to update prep status.");
      return;
    }
    onAfterSave?.();
  };

  const handleSaveNote = async () => {
    if (!mutable) return;
    setBusy(true);
    const res = await onUpdate({
      bookingId,
      selectionKey,
      status: prepStatus,
      note: noteDraft
    });
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to save logistics note.");
      return;
    }
    setEditingNote(false);
    toast.success("Logistics note saved.");
    onAfterSave?.();
  };

  return (
    <div className="border-t border-gray-200/80 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
            Prep:
          </span>
          {(["pending", "arranged", "done"] as OtherAddOnPrepStatus[]).map((st) => {
            const active = prepStatus === st;
            const tone = !active
              ? "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
              : st === "pending"
                ? "border-amber-300 bg-amber-100 text-amber-900"
                : st === "arranged"
                  ? "border-sky-300 bg-sky-100 text-sky-900"
                  : "border-emerald-300 bg-emerald-100 text-emerald-900";
            return (
              <button
                key={st}
                type="button"
                disabled={!mutable || busy}
                data-testid={`booking-drawer-addons-prep-${st}-${selectionKey}`}
                onClick={() => handleStatusClick(st)}
                aria-pressed={active}
                className={`inline-flex min-h-[32px] items-center rounded-lg border px-2 text-[11px] font-bold transition disabled:opacity-50 ${tone}`}
              >
                {OTHER_ADD_ON_PREP_STATUS_LABELS[st]}
              </button>
            );
          })}
          {prepEntry?.updatedByName ? (
            <span className="text-[10px] text-gray-400">by {prepEntry.updatedByName}</span>
          ) : null}
        </div>
        {mutable ? (
          <button
            type="button"
            disabled={busy}
            data-testid={`booking-drawer-addons-note-btn-${selectionKey}`}
            onClick={() => {
              if (editingNote) {
                setEditingNote(false);
              } else {
                setEditingNote(true);
                setNoteDraft(prepNote || "");
              }
            }}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-gray-200 bg-white px-2 text-[11px] font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            <StickyNote size={12} aria-hidden="true" />
            {prepNote ? "Edit note" : "Add note"}
          </button>
        ) : null}
      </div>

      {prepNote && !editingNote ? (
        <p
          data-testid={`booking-drawer-addons-note-preview-${selectionKey}`}
          className="mt-1.5 flex items-start gap-1.5 rounded-md bg-white px-2 py-1 text-xs text-gray-700 ring-1 ring-gray-200"
        >
          <StickyNote size={12} className="mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
          <span className="break-words">{prepNote}</span>
        </p>
      ) : null}

      {editingNote ? (
        <div className="mt-2 flex flex-col gap-1.5 sm:flex-row sm:items-center">
          <input
            type="text"
            value={noteDraft}
            maxLength={MAX_OTHER_ADD_ON_PREP_NOTE_LENGTH}
            onChange={(e) => setNoteDraft(e.target.value)}
            placeholder="Staff logistics note (max 300 chars)"
            data-testid={`booking-drawer-addons-note-input-${selectionKey}`}
            className="min-h-[44px] flex-1 rounded-lg border border-gray-300 bg-white px-2.5 text-xs text-gray-900 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveNote}
              data-testid={`booking-drawer-addons-note-save-${selectionKey}`}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-primary px-3 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50"
            >
              <Check size={12} aria-hidden="true" />
              Save
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditingNote(false)}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// Composite selection key parser (`yyyy-mm-dd-addOnId`).
// Lives at module scope so the `pending` state reads
// don't have to re-parse the key on every render.
function parseSelectionKey(key: string): { date: string; addOnId: string } | null {
  const m = key.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/);
  if (!m) return null;
  return { date: m[1], addOnId: m[2] };
}
