import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { Calendar, Sparkles, ArrowRight, HelpCircle, Loader2, AlertCircle, CheckCircle2, Clock } from "lucide-react";
import config from "@config";
import { auth } from "../firebase/config";
import { AccountLayout } from "../components/AccountLayout";
import { StatusBadge } from "../components/StatusBadge";
import { EmailVerifyBanner } from "../components/EmailVerifyBanner";
import { formatPrice } from "../utils/format";
import { useGuestAuth } from "../context/GuestAuthContext";

interface StayRecord {
  id: string;
  bookingRef: string;
  // Per H2 (hardening batch 2026-06-26): the lookup
  // deep-link URL param. See `BookingLookupPage` +
  // `handleLookupBooking` for the matching server
  // changes.
  lookupToken: string;
  roomNumber: string;
  roomType: string;
  checkIn: string;
  checkOut: string;
  numNights: number;
  totalPrice: number;
  status: string;
  // Per BR-08 (decision #238, 2026-10-14 — close-out):
  // the legacy `hasBreakfast: boolean` flat-rate flag is
  // removed from the Booking doc. The My Stays card
  // derives the "+ Breakfast" pill from
  // `breakfastSelections` (any non-removed entry) so
  // it stays correct post-close-out.
  breakfastSelections?: Record<string, unknown> | null;
  // Per Spark Rewards audit 2026-07-18 LOW-5: surface the
  // early check-in status on My Stays too (the spec lists
  // both My Stays and My Rewards as surfaces; only My
  // Rewards rendered it). The shape mirrors the
  // `Booking.earlyCheckIn` map from `shared/types/index.ts`.
  earlyCheckIn?: {
    source?: "guest-request" | "staff-granted";
    status: "requested" | "approved" | "declined";
    requestedTime?: string;
    notes?: string;
    requestedAt?: string;
    resolvedAt?: string | null;
    resolvedBy?: string | null;
    staffNote?: string | null;
    confirmedTime?: string;
  } | null;
}

function toDateStr(value: any): string {
  if (!value) return "";
  if (value instanceof Date) return value.toLocaleDateString(config.locale, { month: "short", day: "numeric", year: "numeric" });
  if (typeof value === "object" && typeof value.toDate === "function") {
    return value.toDate().toLocaleDateString(config.locale, { month: "short", day: "numeric", year: "numeric" });
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T00:00:00`).toLocaleDateString(config.locale, { month: "short", day: "numeric", year: "numeric" });
  }
  return String(value);
}

export function StaysPage() {
  const { user, refreshAuthUser } = useGuestAuth();
  const [stays, setStays] = useState<StayRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);

  const isEmailVerified = user?.emailVerified === true;

  useEffect(() => {
    if (!user) {
      setIsLoading(false);
      setNeedsEmailVerification(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setLoadError("");
    setNeedsEmailVerification(false);

    async function fetchStays() {
      try {
        // If the client still sees `emailVerified === false`, check Firebase
        // once before calling `/api/members/stays` in case the guest verified
        // in another tab or device. If still unverified, skip the doomed 403
        // and let `EmailVerifyBanner` guide them.
        if (!user!.emailVerified) {
          await refreshAuthUser();
          if (cancelled) return;
          if (auth.currentUser?.emailVerified !== true) {
            setStays([]);
            setNeedsEmailVerification(true);
            return;
          }
        }

        const activeUser = auth.currentUser || user!;
        let idToken = await activeUser.getIdToken();
        let response = await fetch("/api/members/stays", {
          method: "GET",
          headers: { Authorization: `Bearer ${idToken}` }
        });
        let result = await response.json().catch(() => null);

        // Firebase caches ID tokens for up to 1 hour and `user.reload()` does
        // not mint a new JWT automatically. If the server rejects a stale token
        // with 403 EMAIL_NOT_VERIFIED, force-refresh the user + token and retry
        // once before treating the email as unverified.
        if (response.status === 403 && result?.code === "EMAIL_NOT_VERIFIED") {
          await refreshAuthUser();
          if (cancelled) return;
          if (auth.currentUser?.emailVerified === true) {
            idToken = await auth.currentUser.getIdToken(true);
            response = await fetch("/api/members/stays", {
              method: "GET",
              headers: { Authorization: `Bearer ${idToken}` }
            });
            result = await response.json().catch(() => null);
          }
        }

        if (response.status === 403 && result?.code === "EMAIL_NOT_VERIFIED") {
          if (!cancelled) {
            setStays([]);
            setNeedsEmailVerification(true);
          }
          return;
        }

        if (!response.ok || !result?.success) {
          throw new Error(result?.error || "We could not load your stays right now.");
        }
        if (cancelled) return;
        const records: StayRecord[] = (result.data?.stays || []).map((stay: StayRecord) => ({
          ...stay,
          checkIn: toDateStr(stay.checkIn),
          checkOut: toDateStr(stay.checkOut)
        }));
        setStays(records);
      } catch (err: any) {
        console.error("Failed to fetch stays:", err);
        if (!cancelled) setLoadError(err?.message || "We could not load your stays right now.");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    fetchStays();
    return () => { cancelled = true; };
    // `isEmailVerified` is a primitive boolean so clicking "I already verified"
    // (which mutates `auth.currentUser` in place) re-triggers the fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, isEmailVerified]);

  const upcomingStays = stays.filter((s) => ["pending", "payment-uploaded", "payment-confirmed", "confirmed", "checked-in"].includes(s.status));
  const pastStays = stays.filter((s) => s.status === "checked-out");
  const cancelledStays = stays.filter((s) => s.status === "cancelled");

  return (
    <AccountLayout activeTab="stays" title="My Stays" subtitle={`Your booking history at ${config.brandName}.`}>
      {/*
        Per Spark Rewards audit 2026-07-18 HIGH-1: an
        unverified email/password user can't see their
        past-booking list (the server returns 403 on
        /api/members/stays). The banner explains why and
        offers a Resend action.
      */}
      {(user?.emailVerified === false || needsEmailVerification) && (
        <div className="mb-6">
          <EmailVerifyBanner reason="past-stays" />
        </div>
      )}
      {isLoading ? (
        <div className="flex items-center justify-center py-20 text-gray-400">
          <Loader2 size={24} className="animate-spin mr-2" />
          <span className="text-sm">Loading your stays...</span>
        </div>
      ) : needsEmailVerification ? null : loadError ? (
        <div className="rounded-card bg-white p-5 shadow-sm ring-1 ring-red-100 sm:p-8">
          <div className="flex items-start gap-3 text-red-700">
            <AlertCircle size={18} className="mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-bold">Unable to load your stays.</p>
              <p className="mt-1 text-xs text-red-600">{loadError} Please refresh or contact the front desk if this continues.</p>
            </div>
          </div>
        </div>
      ) : stays.length === 0 ? (
        <div className="rounded-card bg-white p-6 text-center shadow-sm ring-1 ring-gray-200 sm:p-12">
          <Calendar size={40} className="mx-auto text-gray-300 mb-4" />
          <p className="text-sm font-semibold text-gray-600">No stays yet.</p>
          <p className="text-xs text-gray-400 mt-1">Your bookings will appear here after your first stay.</p>
          <Link to="/book" className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline mt-4">
            Book your first stay <ArrowRight size={12} />
          </Link>
        </div>
      ) : (
        <div className="space-y-8">
          {/* Upcoming stays */}
          {upcomingStays.length > 0 && (
            <section>
              <h2 className="text-sm font-bold text-gray-900 uppercase tracking-wider mb-4 flex items-center gap-2">
                <Sparkles size={14} className="text-primary" />
                Upcoming Stays
              </h2>
              <div className="space-y-4">
                {upcomingStays.map((stay) => (
                  <StayCard key={stay.id} stay={stay} />
                ))}
              </div>
            </section>
          )}

          {/* Past stays */}
          {pastStays.length > 0 && (
            <section>
              <h2 className="text-sm font-bold text-gray-900 uppercase tracking-wider mb-4 flex items-center gap-2">
                <Calendar size={14} className="text-gray-400" />
                Past Stays
              </h2>
              <div className="space-y-4">
                {pastStays.map((stay) => (
                  <StayCard key={stay.id} stay={stay} />
                ))}
              </div>
            </section>
          )}

          {/* Cancelled */}
          {cancelledStays.length > 0 && (
            <section>
              <h2 className="text-sm font-bold text-gray-500 uppercase tracking-wider mb-4">Cancelled</h2>
              <div className="space-y-4">
                {cancelledStays.map((stay) => (
                  <StayCard key={stay.id} stay={stay} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </AccountLayout>
  );
}

function StayCard({ stay }: { stay: StayRecord }) {
  // Per Spark Rewards audit 2026-07-18 LOW-5: render the
  // early check-in status line on the StayCard. Mirrors the
  // My Rewards surface so the spec's "My Stays + My Rewards
  // show the request status on the relevant booking" rule is
  // satisfied. The card layout is unchanged for stays without
  // an early check-in request — the line is conditional.
  const earlyCheckIn = stay.earlyCheckIn;
  return (
    <div className="flex min-w-0 flex-col gap-4 rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200 sm:flex-row sm:items-center sm:p-5">
      <div className="flex-1 min-w-0">
        <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
          <span className="break-all text-xs font-mono font-bold text-primary">{stay.bookingRef}</span>
          <StatusBadge label={stay.status.replace(/-/g, " ")} status={stay.status} />
        </div>
        <p className="text-sm font-semibold text-gray-900">
          {/* Per the refactor/room-number-visibility change: only
              surface the assigned room number once the stay is
              checked-in or checked-out. For pre-check-in stays the
              front desk can still reshuffle rooms, so the number
              is hidden until the assignment is firm. */}
          {stay.roomNumber &&
          (stay.status === "checked-in" || stay.status === "checked-out")
            ? `Room ${stay.roomNumber} — ${stay.roomType}`
            : stay.roomType}
        </p>
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
          <span className="flex min-w-0 items-start gap-1">
            <Calendar size={12} className="mt-0.5 shrink-0" />
            {stay.checkIn} → {stay.checkOut}
          </span>
          <span>{stay.numNights} night{stay.numNights !== 1 ? "s" : ""}</span>
          {stay.breakfastSelections &&
            Object.values(stay.breakfastSelections).some((entry: any) =>
              entry && entry.removedAt == null
            ) && <span className="text-amber-600 font-semibold">+ Breakfast</span>}
        </div>
        {earlyCheckIn && <EarlyCheckInStatusLine earlyCheckIn={earlyCheckIn} />}
      </div>
      <div className="text-left sm:shrink-0 sm:text-right">
        <p className="text-lg font-bold text-primary-dark">{formatPrice(stay.totalPrice)}</p>
        <Link
          // Per H2 (hardening batch 2026-06-26): the
          // lookup deep-link now carries the per-booking
          // `lookupToken` instead of the (currently
          // empty) `email` URL param. The `lookupToken`
          // is part of `StayRecord` because the StaysPage
          // already hydrates the full booking record
          // (member view of their own bookings).
          to={`/my-booking?ref=${stay.bookingRef}&token=${stay.lookupToken}`}
          className="text-[10px] font-semibold text-primary hover:underline mt-1 inline-flex items-center gap-0.5"
        >
          View details <ArrowRight size={10} />
        </Link>
      </div>
    </div>
  );
}

// Per Spark Rewards audit 2026-07-18 LOW-5: My Stays is now
// a full surface for the early check-in status, mirroring
// `My Rewards` (per `plan/features/SPARK-REWARDS.md §Guest
// visibility`). The three states use the same color tokens
// as the My Rewards card (green = approved, red = declined,
// blue = requested) so the visual language is consistent
// across the two surfaces.
function EarlyCheckInStatusLine({ earlyCheckIn }: { earlyCheckIn: NonNullable<StayRecord["earlyCheckIn"]> }) {
  if (earlyCheckIn.status === "approved") {
    const readyAt = earlyCheckIn.confirmedTime || earlyCheckIn.requestedTime;
    return (
      <p className="mt-2 flex max-w-full items-start gap-1.5 rounded-md bg-green-50 px-2 py-1 text-[11px] font-semibold text-green-800">
        <CheckCircle2 size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">Early check-in approved — ready from {readyAt || "TBA"}{earlyCheckIn.staffNote && <span className="font-normal italic text-green-700"> · "{earlyCheckIn.staffNote}"</span>}</span>
      </p>
    );
  }
  if (earlyCheckIn.status === "declined") {
    return (
      <p className="mt-2 flex max-w-full items-start gap-1.5 rounded-md bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-800">
        <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">Early check-in unavailable{earlyCheckIn.staffNote && <span className="font-normal italic text-red-700"> · "{earlyCheckIn.staffNote}"</span>}</span>
      </p>
    );
  }
  // status === "requested"
  return (
    <p className="mt-2 flex max-w-full items-start gap-1.5 rounded-md bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-800">
      <Clock size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">Early check-in requested — awaiting front desk</span>
    </p>
  );
}
