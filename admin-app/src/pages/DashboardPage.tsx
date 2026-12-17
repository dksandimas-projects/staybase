import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { collection, collectionGroup, doc, getDocs } from "firebase/firestore";
import {
  doesStorePaymentMethodRequireReference,
  getDateKeyInTimezone,
  getEffectiveStorePaymentMethods,
  getManilaDateInfo,
  normalizeBreakfastSelections,
  selectUpcomingAddOnPrepItems,
  sumCollectedPayments,
  type DiscountType
} from "@spark-inn/shared";
// Per VPM-01 (decision #322): the shared money-verdict resolver.
// The dashboard used to compute "is this payment complete?" on its
// own (against the scope's `totalPrice`) while the drawer computed
// it against the folio grand total — so the same payment produced
// two different answers. Both call this now.
import { resolveVerifyPaymentOutcome } from "@spark-inn/shared";
import { useAdmin, type Booking, type StoreOrder } from "../context/AdminContext";
import {
  hasUnverifiedDiscount,
  getDueAmountPreDiscount,
} from "../utils/pendingPaymentDiscountGate";
import { StatsCard } from "../components/StatsCard";
// Per #11 (operator-reported 2026-08-20, tracked in
// `plan/project/ROADMAP.md §Open Operator-Reported Bugs
// → #11 row`): the `FailedEmailsBanner` is the
// desk-facing surface for the `failed_emails`
// Firestore DLQ. Rendered at the top of the
// dashboard content (above the stats cards).
import { StatusBadge } from "../components/StatusBadge";
import { Modal } from "../components/Modal";
import { PaymentSuccessModal } from "../components/PaymentSuccessModal";
import type { RoomAssignment } from "../components/PaymentSuccessModal";
import { ConfirmWithBalanceForm } from "../components/ConfirmWithBalanceForm";
import { ConfirmForm } from "../components/ConfirmForm";
import { FailedEmailsBanner } from "../components/FailedEmailsBanner";
import { CreateStoreOrderModal } from "../components/CreateStoreOrderModal";
import {
  StoreOrderPaymentConfirmModal,
  type StoreOrderPaymentConfirmationPayload,
  type StoreOrderPaymentModalMode
} from "../components/StoreOrderPaymentConfirmModal";
import { getNextStoreOrderAction } from "../utils/bookingsExport";
import { useToast } from "../components/Toast";
import { UpcomingAddOnPrepWidget } from "../components/UpcomingAddOnPrepWidget";
import { BedDouble, Building2, CalendarDays, CalendarClock, Check, ClipboardList, RefreshCw, AlertTriangle, ShieldCheck, CreditCard, Eye, EyeOff, LogIn, LogOut, Clock, ArrowRight, MessageSquare, ExternalLink, Utensils, PhilippinePeso, XCircle, Wallet, ShoppingBag, Plus, Loader2, Package } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import config from "@config";
import { formatPrice } from "../utils/format";
import { buildFixtureBookingIds, isFixtureRefund } from "../utils/qaFixtures";
import { db } from "../firebase/config";


// Per 2026-07-24 (refactor/unify-payment-reference-fields):
// the canonical payment reference for a booking lives on the
// most recent entry in the booking's onsitePayments[] ledger as
// `transactionReference`. The lookup helper
// (`getLatestPaymentReference`) is shared via
// `@spark-inn/shared/utils/paymentReference` so the bookings
// table, dashboard, drawer header, and reports exports can
// never drift from the email + lookup surfaces.
import { getLatestPaymentReference } from "@spark-inn/shared";

export function getDaysOverdue(checkOut: string, todayKey: string) {
  const checkOutTime = Date.UTC(
    Number(checkOut.slice(0, 4)),
    Number(checkOut.slice(5, 7)) - 1,
    Number(checkOut.slice(8, 10))
  );
  const todayTime = Date.UTC(
    Number(todayKey.slice(0, 4)),
    Number(todayKey.slice(5, 7)) - 1,
    Number(todayKey.slice(8, 10))
  );
  return Math.max(0, Math.round((todayTime - checkOutTime) / 86_400_000));
}

export function parseTimeToMinutes(timeValue: string | undefined | null, fallback = "12:00") {
  const raw = String(timeValue || fallback).trim();
  const match = raw.match(/^(\d{1,2}):(\d{2})(?:\s*([AP]M))?$/i);
  if (!match) return parseTimeToMinutes(fallback, "12:00");
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const meridiem = match[3]?.toUpperCase();
  if (Number.isNaN(hours) || Number.isNaN(minutes) || minutes < 0 || minutes > 59) {
    return parseTimeToMinutes(fallback, "12:00");
  }
  if (meridiem) {
    if (hours < 1 || hours > 12) return parseTimeToMinutes(fallback, "12:00");
    if (meridiem === "PM" && hours !== 12) hours += 12;
    if (meridiem === "AM" && hours === 12) hours = 0;
  }
  if (hours < 0 || hours > 23) return parseTimeToMinutes(fallback, "12:00");
  return hours * 60 + minutes;
}

export function selectOverdueCheckouts(bookings: Booking[], todayKey: string, currentMinutes: number, checkOutTime: string) {
  const checkoutMinutes = parseTimeToMinutes(checkOutTime);
  return bookings.filter(b => b.status === "checked-in" && (
    b.checkOut < todayKey || (b.checkOut === todayKey && currentMinutes >= checkoutMinutes)
  ));
}

// Per FOL-05 (2026-08-07, per decision #201): the
// reservation-grouped pending-payments shape. One
// `PendingPaymentItem` per (a) reservation (N>=1
// children in `payment-uploaded`) or (b) legacy
// single-row booking (no `reservationId`). The
// `isReservation` flag is the discriminator the
// dashboard card + the verify modal use to switch
// between the per-room and the reservation-scope
// render paths. The `rooms[]` array is the per-room
// breakdown the verify modal renders as the
// "coverage preview" — the staff sees which rooms the
// amount they're about to verify will clear before
// they hit submit.
type PendingPaymentRoom = {
  bookingId: string;
  /**
   * Per RAR-01 (decision #323): the assigned room's doc id. The
   * success modal's room-override picker needs it to (a) exclude
   * the room the booking already holds from the candidate list and
   * (b) post the target room to the server.
   */
  roomId: string;
  roomNumber: string;
  roomType: string;
  totalPrice: number;
  status: string;
  // Per IDG (decision #227, 2026-08-20): the four
  // discount-eligibility fields the dashboard alert card
  // uses to gate the verify / reject buttons. Mirrored
  // off the `Booking` contract (FOL-02 admin mapper
  // hydrates the same four fields on every snapshot
  // echo). The dashboard reads them off the
  // `PendingPaymentItem.rooms[]` derivation so the gate
  // can flip per-room without re-running the heavy
  // bookings listener. Defensive coercions (Number +
  // boolean) match the FOL-02 mapper's normalisation.
  /** `"" | "senior" | "pwd"` per `DiscountType`. `null`
   *  when the room carries no discount. */
  discountType: DiscountType | null;
  /** ID verification status. `null` for non-discounted
   *  rooms + legacy pre-FOL-02 docs. */
  discountVerified: boolean | null;
  /** ID rejection status. `null` for non-discounted
   *  rooms + legacy pre-FOL-02 docs. */
  discountRejected: boolean | null;
  /** Pre-discount total. `null` for non-discounted rooms
   *  + the data-drift fallback when the server forgot
   *  to stamp it. The dashboard reads this for the
   *  verify amount while the IDG gate is active so the
   *  staff sees the HONEST amount even if a later ID
   *  rejection re-prices the booking. */
  originalTotalPrice: number | null;
  /**
   * Per VPM-01 (decision #322): the room's BR-12 "other add-ons"
   * total (e.g. an airport transfer added ON TOP of the room
   * bill). NOT inside `totalPrice` — the folio adds it separately
   * (decision #298), and the server's confirm-with-balance
   * threshold measures it too. The dashboard's scope did not
   * carry it, so the amount the dashboard showed as "due" was
   * short by exactly this much: a booking whose room total was
   * paid but which still owed a ₱2,000 transfer read as "fully
   * paid" here while the drawer showed the transfer outstanding.
   */
  otherAddOnTotal: number;
};
type PendingPaymentItem = {
  /** `reservationId` for grouped items, `bookingId` for legacy single-row items. */
  id: string;
  /** Public-facing label: `R-YYYYMMDD-NNNNN` for grouped, `SI-XXXXX` for legacy. */
  publicRef: string;
  /** Whether this is a reservation group (N>=1 children sharing a `reservationId`). */
  isReservation: boolean;
  /** The lead child (or the legacy booking) — used as the verify / reject target. */
  leadBooking: Booking;
  guestName: string;
  checkIn: string;
  checkOut: string;
  paymentMethod: string;
  paymentProofUrl: string | null;
  paymentProofPath: string | null;
  latestReference: string | null;
  totalPrice: number;
  paidAmount: number;
  dueAmount: number;
  /**
   * Per VPM-01 (decision #322): the scope's FOLIO total — the
   * booking total + the BR-12 other add-ons. This is the number
   * the money actually owed, and it is the denominator the
   * server's threshold gate measures. `totalPrice` alone (the
   * room + the booking-time add-ons) is a DIFFERENT, smaller
   * number, which is why the two admin surfaces used to disagree.
   */
  folioTotal: number;
  /** The scope's BR-12 other add-ons total (the gap between `totalPrice` and `folioTotal`). */
  otherAddOnTotal: number;
  rooms: PendingPaymentRoom[];
  /**
   * The item belongs to a QA test run — a rehearsal payment proof, not
   * a real guest waiting for their money to be verified.
   */
  isTestData: boolean;
};

export function DashboardPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { rooms, bookings, toggleHousekeepingStatus, roomTypes, updateBookingStatus, dashboardLoading, intercoms, intercomThreads, unreadIntercomCount, hotelConfig, breakfastConfig, corporateInquiries, verifyAndRecordPayment, rejectPayment, resolveEarlyCheckin, reservations, reservationPaidAmount, currentUser, paymentMethods, assignBookingRoom, storeOrders, storeItems, storeConfig, createStoreOrder, updateStoreOrderStatus } = useAdmin();
  const [imagePreview, setImagePreview] = useState<{ title: string; url: string } | null>(null);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [showRevenue, setShowRevenue] = useState(false);
  const [openKpiHelp, setOpenKpiHelp] = useState<"occupancy" | "bookings" | "revenue" | null>(null);
  const [corporateHelpOpen, setCorporateHelpOpen] = useState(false);
  const [recentActivityTab, setRecentActivityTab] = useState<"bookings" | "store">("bookings");
  type DeskQueueTab = "overdue" | "chats" | "addons" | "early-checkin" | "refunds" | "corporate";
  const [selectedDeskTab, setSelectedDeskTab] = useState<DeskQueueTab | null>(null);
  type StoreWidgetTab = "orders" | "low-stock";
  const [selectedStoreTab, setSelectedStoreTab] = useState<StoreWidgetTab | null>(null);
  const [showCreateStoreOrderModal, setShowCreateStoreOrderModal] = useState(false);
  const [quickAdvancingOrderId, setQuickAdvancingOrderId] = useState<string | null>(null);
  const [storePaymentModal, setStorePaymentModal] = useState<{
    order: StoreOrder;
    mode: StoreOrderPaymentModalMode;
    targetStatus: "confirmed" | "delivered";
  } | null>(null);
  const [isConfirmingStorePayment, setIsConfirmingStorePayment] = useState(false);

  // Per EC-01 (2026-08-21): the early-check-in approval
  // widget. When the bell panel deep-links to
  // `/dashboard?focus=early-checkin&bookingId=...`, this ref
  // scrolls + briefly highlights the matching row so staff
  // know which one the alert was about. Cleared after 4s.
  // The `bookingId` query param is consumed once and removed
  // from the URL to keep the address bar clean on reload.
  const focusedEarlyCheckinRowRef = useRef<HTMLDivElement | null>(null);
  const [focusedEarlyCheckinBookingId, setFocusedEarlyCheckinBookingId] = useState<string | null>(null);
  useEffect(() => {
    const focusParam = searchParams.get("focus");
    const bookingIdParam = searchParams.get("bookingId");
    if (focusParam !== "early-checkin" || !bookingIdParam) return;
    setSelectedDeskTab("early-checkin");
    setFocusedEarlyCheckinBookingId(bookingIdParam);
    // Strip the params after capture so reload doesn't re-trigger.
    const next = new URLSearchParams(searchParams);
    next.delete("focus");
    next.delete("bookingId");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (!focusedEarlyCheckinBookingId) return;
    const t = setTimeout(() => {
      focusedEarlyCheckinRowRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 150);
    const clear = setTimeout(() => setFocusedEarlyCheckinBookingId(null), 4000);
    return () => {
      clearTimeout(t);
      clearTimeout(clear);
    };
  }, [focusedEarlyCheckinBookingId]);

  // Per EC-01 (2026-08-21): list every booking that has a
  // Spark Rewards early check-in request still waiting for
  // staff action. Filter is derived from the existing
  // bookings snapshot (no second listener). Sort: oldest
  // requested first — these are the ones staff should clear
  // first so no one waits.
  const pendingEarlyCheckIns = useMemo(() => {
    return bookings
      .filter((b) => b.earlyCheckIn?.status === "requested")
      .slice()
      .sort((a, b) => {
        const aT = a.earlyCheckIn?.requestedAt ? new Date(a.earlyCheckIn.requestedAt).getTime() : 0;
        const bT = b.earlyCheckIn?.requestedAt ? new Date(b.earlyCheckIn.requestedAt).getTime() : 0;
        return aT - bT;
      });
  }, [bookings]);

  // Decline confirmation state — mirrors the
  // reject-payment card's `rejectScope` pattern. When set, the
  // ConfirmForm opens with a required reason.
  const [declineEarlyCheckinBooking, setDeclineEarlyCheckinBooking] = useState<Booking | null>(null);
  const [resolveEarlyCheckinBusy, setResolveEarlyCheckinBusy] = useState<string | null>(null);

  // Per Phase 12 — Dashboard Payment Rejection & Reference
  // Verification (2026-07-15). The pending-payment
  // alerts now have a Reject action beside Confirm
  // Payment. The form asks for a reason (required by
  // the server), shows a small canned-reason shortcut
  // for the common cases, and surfaces the
  // guest-entered reference number so staff can
  // cross-check it against the bank/GCash record.
  const [rejectionTarget, setRejectionTarget] = useState<Booking | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [rejectionError, setRejectionError] = useState<string | null>(null);
  const [rejectionPending, setRejectionPending] = useState(false);

  // Per PRC-13: keep every hook above the dashboard loading return so
  // the first loaded render uses the same hook order as the skeleton.
  const toast = useToast();
  const [verifyTarget, setVerifyTarget] = useState<Booking | null>(null);
  // Per FOL-05 (2026-08-07, per decision #201): the
  // reservation-scope context for the verify modal.
  // `null` for the pre-FOL-05 single-row case (N=1
  // legacy or N=1 reservation). When set, the modal
  // shows the reservation-scope amount / coverage
  // preview; the submission still passes
  // `verifyTarget.id` (the lead booking) to the verify
  // handler, which uses the booking's `reservationId`
  // to find the canonical subcollection path
  // server-side. Mirrors the BookingsPage reservation
  // row's approach.
  const [verifyScope, setVerifyScope] = useState<PendingPaymentItem | null>(null);
  const verifySubmissionIdRef = useRef<string | null>(null);
  const [verifyAmount, setVerifyAmount] = useState("");
  const [verifyMethod, setVerifyMethod] = useState("gcash");
  const [verifyReference, setVerifyReference] = useState("");
  const [verifyNote, setVerifyNote] = useState("");
  const [verifyPending, setVerifyPending] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  // Per feat/payment-success-modal: after a successful
  // verify, surface a closing-the-loop modal that nudges
  // the front desk to confirm the booking now that the
  // payment is recorded. The dashboard surface uses
  // "View booking" as the secondary CTA (navigates to
  // the bookings page for follow-up work) instead of
  // "Later" (the drawer surface).
  const [verifySuccess, setVerifySuccess] = useState<null | {
    booking: Booking;
    amount: number;
    method: string;
    methodLabel: string;
    isFullPayment: boolean;
    remainingBalance: number;
    // Per VPM-01 (decision #322): the scope's booking total + the
    // FOL-05 sibling-flip count (how many other rooms this
    // payment cleared in the same transaction).
    bookingTotal: number;
    /** The scope's FOLIO total — the booking total + the BR-12 other add-ons. */
    folioTotal: number;
    siblingFlippedCount: number;
    reservationRef: string;
    /**
     * Per RAR-01 (decision #323): the scope's rooms, frozen at
     * submit time with the room number each booking was
     * PRE-ASSIGNED at creation. Captured into the success state
     * (rather than read from `verifyScope` at render time)
     * because `verifyScope` is cleared when the modal's CTAs
     * fire — the desk must still be able to see and change the
     * assignment from the success modal.
     */
    roomAssignments: RoomAssignment[];
  }>(null);
  // Per VPM-01 (decision #322): the success modal's inline error.
  // A failed confirmation used to close the modal in its `finally`
  // block — the desk got a toast and the money state they were
  // looking at disappeared, with no way to retry from the same
  // screen. It now stays open and shows the reason inline.
  const [verifySuccessError, setVerifySuccessError] = useState<string | null>(null);
  const [confirmingBookingFromSuccess, setConfirmingBookingFromSuccess] = useState(false);
  // Per CWB-04 / decision 122 (2026-07-23): opened by the
  // post-verify partial-payment success modal's "Confirm
  // with Balance" CTA. Carries the booking + the
  // just-computed remaining balance so the form previews
  // the right number even before the onSnapshot listener
  // catches up.
  const [confirmWithBalanceContext, setConfirmWithBalanceContext] = useState<null | {
    booking: Booking;
    currentBalance: number;
    // Per VPM-01 (decision #322): the scope's folio total + the
    // amount already collected, so the form's Total / Collected
    // tiles describe the SAME money the balance came from. The
    // booking's own `totalPrice` excludes the BR-12 other
    // add-ons, so using it here showed a Total smaller than the
    // Balance being confirmed.
    folioTotal: number;
    collectedAmount: number;
  }>(null);

  // Friendly method label lookup — same convention the
  // BookingsPage uses for the onsite payment ledger.
  //
  // Per VPM-01 (decision #322): this hardcoded map is no longer
  // the source of the verify modal's OPTIONS (see
  // `onsitePaymentMethodOptions` below) — it is only a display
  // fallback for a method key the hotel has not configured.
  const verifyMethodLabels: Record<string, string> = {
    gcash: "GCash",
    maya: "Maya",
    bank: "Bank Transfer",
    paypal: "PayPal",
    cash: "Cash"
  };

  // Per VPM-01 (decision #322): the verify modal's payment-method
  // OPTIONS come from the hotel's configured payment methods — the
  // same rule every other admin payment selector follows (and the
  // one `plan/docs/GOTCHAS.md §Payments & Uploads` states as a
  // hard rule: "Never hardcode a list of payment-method KEYS").
  // The live deployment keys its bank transfer as `bpi`, so the
  // old hardcoded list recorded bank transfers under `bank` — a
  // key the hotel never configured — which split the ledger from
  // the booking's own `paymentMethod`.
  //
  // The non-tender keys are excluded for the same reason as
  // everywhere else: they are booking-time intents or store rails,
  // not settlement tenders.
  const NON_TENDER_ONSITE_PAYMENT_METHODS = new Set(["cod", "add-to-bill", "pay-at-hotel"]);
  const onsitePaymentMethodOptions = useMemo(() => {
    const configured = (paymentMethods || []).filter((method) => {
      const key = String(method?.method || "").trim();
      return key && !NON_TENDER_ONSITE_PAYMENT_METHODS.has(key);
    });
    // Cash must always be selectable at the desk even when the
    // hotel never added a Cash method in Settings.
    const hasCash = configured.some((method) => String(method.method).trim().toLowerCase() === "cash");
    return hasCash
      ? configured
      : [{ method: "cash", label: "Cash" }, ...configured];
  }, [paymentMethods]);

  // Per RAR-01 (decision #323): the room-type labels + the rooms
  // the success modal's room-override picker may offer.
  //
  // The labels come from the hotel's configured room types (the
  // same `roomTypes` the BookingsPage + CalendarPage use) — the
  // raw type key is never rendered to staff. The candidate list is
  // every ACTIVE room; the modal filters it to the booking's
  // current category, and the server independently enforces the
  // same-category rule.
  const dashboardRoomTypeLabels = useMemo(() => {
    return roomTypes.reduce<Record<string, string>>((acc, type) => {
      acc[type.value] = type.shortLabel || type.label;
      return acc;
    }, {});
  }, [roomTypes]);

  const dashboardAssignableRooms = useMemo(
    () =>
      rooms.map((r) => ({
        id: r.id,
        roomNumber: r.roomNumber,
        type: r.type,
        typeLabel: dashboardRoomTypeLabels[r.type] || r.type,
        isActive: r.isActive !== false
      })),
    [rooms, dashboardRoomTypeLabels]
  );

  // Per RAR-01 (decision #323): apply the room override. The
  // server re-points the booking and echoes the (unchanged) total
  // so the desk can confirm the price did not move.
  const handleAssignRoom = async (
    bookingId: string,
    roomId: string,
    reason: string
  ): Promise<{ ok: boolean; error?: string; roomNumber?: string; roomId?: string }> => {
    const result = await assignBookingRoom({ bookingId, roomId, reason });
    if (!result.success) {
      return { ok: false, error: result.error || "Could not re-assign the room." };
    }
    toast.success("Room re-assigned", "The booking now points at the new room. The price did not change.");
    return {
      ok: true,
      roomNumber: result.data?.roomNumber,
      roomId: result.data?.roomId
    };
  };

  const REJECTION_REASON_PRESETS: Array<{ label: string; value: string }> = [
    {
      label: "Reference doesn't match",
      value: "The reference number you provided does not match our bank / GCash record. Please double-check and re-upload with the correct reference."
    },
    {
      label: "Amount incorrect",
      value: "The amount on the payment proof does not match the booking total. Please re-upload a proof of the correct amount."
    },
    {
      label: "Image unreadable",
      value: "The payment proof image is too blurry or cropped to read. Please re-upload a clearer screenshot."
    }
  ];

  const openRejectForm = (booking: Booking) => {
    setRejectionTarget(booking);
    setRejectionReason("");
    setRejectionError(null);
  };

  const cancelRejectForm = () => {
    setRejectionTarget(null);
    setRejectionReason("");
    setRejectionError(null);
    setRejectionPending(false);
  };

  const submitRejection = async () => {
    if (!rejectionTarget) return;
    setRejectionPending(true);
    setRejectionError(null);
    const result = await rejectPayment(rejectionTarget.id, rejectionReason);
    setRejectionPending(false);
    if (!result.success) {
      setRejectionError(result.error || "Failed to reject payment.");
      return;
    }
    cancelRejectForm();
  };
  const corporateHelpId = useId();

  useEffect(() => {
    const intervalId = window.setInterval(() => setClockTick(Date.now()), 60_000);
    return () => window.clearInterval(intervalId);
  }, []);

  const toLocalDateKey = (date: Date) => {
    const tz = config.timezone || "Asia/Manila";
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(date);
    const year = parts.find(p => p.type === "year")?.value || "0000";
    const month = parts.find(p => p.type === "month")?.value || "01";
    const day = parts.find(p => p.type === "day")?.value || "01";
    return `${year}-${month}-${day}`;
  };

  const manilaDateInfo = useMemo(() => getManilaDateInfo(config.timezone), [clockTick]);
  const todayKey = manilaDateInfo.todayStr;
  const currentManilaMinutes = manilaDateInfo.manilaDate.getHours() * 60 + manilaDateInfo.manilaDate.getMinutes();
  const configuredCheckOutTime = hotelConfig?.checkOutTime || config.checkOutTime || "12:00";
  const monthKey = todayKey.slice(0, 7);

  // Metrics Calculations
  // Per audit S5.1: guard against `rooms.length === 0` (first paint
  // for every session) so the Occupancy Rate stat does not render
  // `NaN%`. When there are no rooms, the metric is `0%`.
  const totalRoomsCount = rooms.length;
  const occupiedRoomsCount = rooms.filter(r => r.status === "occupied").length;
  const occupancyPercentage = totalRoomsCount === 0
    ? 0
    : Math.round((occupiedRoomsCount / totalRoomsCount) * 100);

  // QA TEST FIXTURES vs REAL GUEST ACTIVITY.
  //
  // The "Bookings" and "Revenue" cards are the owner's headline
  // numbers. On 2026-10-27 a live check found the "Revenue" card was
  // showing ₱42,800.00 for the month — of which **100% was the owner's
  // own rehearsal run**. The real guest revenue was ₱0.00. A headline
  // the owner cannot trust is worse than no headline, so the REAL
  // figure is the headline and the rehearsal part is reported next to
  // it, never hidden.
  const isCreatedInCurrentMonth = (createdAt: string | undefined) => {
    if (!createdAt) return false;
    const d = new Date(createdAt);
    if (Number.isNaN(d.getTime())) return createdAt.startsWith(monthKey);
    return getDateKeyInTimezone(config.timezone, d.getTime()).startsWith(monthKey);
  };
  const monthlyBookingsCount = bookings.filter(
    (b) => isCreatedInCurrentMonth(b.createdAt) && b.isTestData !== true
  ).length;
  const monthlyBookingsFixtures = bookings.filter(
    (b) => isCreatedInCurrentMonth(b.createdAt) && b.isTestData === true
  ).length;
  // Per BR-06 (#235, 2026-10-13): the dashboard's
  // "Pending refunds" counter — union of cancellation
  // pending (CRL-01) + breakfast pending (BR-04). The
  // collectionGroup read is the same wire
  // `LiabilityTab` uses; the cancelled-pending count
  // walks the existing `bookings` snapshot's
  // `cancellationLiability` field. Both arms filter
  // on `status === "pending"` / `pending-processing` +
  // `partially-processed` so the union is the
  // "money we still owe guests" figure.
  const [breakfastPendingRefunds, setBreakfastPendingRefunds] = useState<number>(0);
  // How many of those pending breakfast refunds belong to a QA test run
  // rather than to a real guest. The desk's headline shows the REAL
  // count; the fixture count is reported alongside it, never hidden.
  // See `utils/qaFixtures.ts` for why the default is "treat it as real".
  const [breakfastPendingFixtures, setBreakfastPendingFixtures] = useState<number>(0);
  useEffect(() => {
    let cancelled = false;
    const fetchBreakfastPending = async () => {
      try {
        const refundsGroup = await getDocs(collectionGroup(db, "refunds"));
        if (cancelled) return;
        const fixtureIds = buildFixtureBookingIds(bookings);
        let count = 0;
        let fixtureCount = 0;
        for (const refundDoc of refundsGroup.docs) {
          const data: any = refundDoc.data() || {};
          if (
            (String(data.category || "") === "breakfast" || String(data.category || "") === "otherAddOn") &&
            String(data.status || "pending") === "pending"
          ) {
            if (isFixtureRefund(refundDoc as any, fixtureIds)) fixtureCount += 1;
            else count += 1;
          }
        }
        setBreakfastPendingRefunds(count);
        setBreakfastPendingFixtures(fixtureCount);
      } catch {
        if (!cancelled) {
          setBreakfastPendingRefunds(0);
          setBreakfastPendingFixtures(0);
        }
      }
    };
    fetchBreakfastPending();
    return () => { cancelled = true; };
  }, [bookings]);
  // Cancellation pending refunds. Walks the
  // `bookings` snapshot's `cancellationLiability`
  // (the desk's existing field). The "pending"
  // states are `pending-processing` +
  // `partially-processed` — the same states the
  // LiabilityTab metric filters on.
  const { cancellationPendingRefunds, cancellationPendingFixtures } = useMemo(() => {
    let count = 0;
    let fixtureCount = 0;
    const countedReservationIds = new Set<string>();
    for (const r of reservations) {
      const liability: any = (r as any).cancellationLiability;
      if (!liability || !liability.policyResult) continue;
      const processed: number = Number(liability.processedAmount || 0);
      const policyRefund: number = Number(liability.policyResult?.policyRefund || 0);
      const outstanding = Math.max(policyRefund - processed, 0);
      const state: string = String(liability.state || "");
      if (outstanding > 0 || state === "pending-processing" || state === "partially-processed") {
        countedReservationIds.add(r.id);
        if ((r as any).isTestData === true) fixtureCount += 1;
        else count += 1;
      }
    }
    for (const b of bookings) {
      if (b.reservationId && countedReservationIds.has(b.reservationId)) continue;
      const liability: any = (b as any).cancellationLiability;
      if (!liability || !liability.policyResult) continue;
      const processed: number = Number(liability.processedAmount || 0);
      const policyRefund: number = Number(liability.policyResult?.policyRefund || 0);
      const outstanding = Math.max(policyRefund - processed, 0);
      const state: string = String(liability.state || "");
      if (outstanding > 0 || state === "pending-processing" || state === "partially-processed") {
        if (b.isTestData === true) fixtureCount += 1;
        else count += 1;
      }
    }
    return { cancellationPendingRefunds: count, cancellationPendingFixtures: fixtureCount };
  }, [bookings, reservations]);
  const pendingRefundsTotal = cancellationPendingRefunds + breakfastPendingRefunds;
  const pendingRefundFixtures = cancellationPendingFixtures + breakfastPendingFixtures;
  const monthlyRevenue = bookings
    .filter((b) => b.checkIn?.startsWith(monthKey) && ["payment-confirmed", "confirmed", "checked-in", "checked-out"].includes(b.status) && b.isTestData !== true)
    .reduce((sum, booking) => sum + Number(booking.totalPrice || 0), 0);
  const monthlyRevenueFixtures = bookings
    .filter((b) => b.checkIn?.startsWith(monthKey) && ["payment-confirmed", "confirmed", "checked-in", "checked-out"].includes(b.status) && b.isTestData === true)
    .reduce((sum, booking) => sum + Number(booking.totalPrice || 0), 0);
  const occupancyHelpText = "Occupancy is based on rooms currently marked occupied divided by all rooms in the room list.";
  const bookingsHelpText = "Bookings counts reservations created during the current month, based on each booking's createdAt month.";
  const revenueHelpText = "Revenue is the sum of totalPrice for bookings checking in this month with payment-confirmed, confirmed, checked-in, or checked-out status. It is booking value, not cash collected.";
  const corporateHelpText = "This alert only shows corporate inquiries still marked new, so fresh leads stay visible until staff moves them forward in the pipeline.";
  // Per FOL-05 (2026-08-07, per decision #201):
  // reservation-grouped pending payments. The pre-FOL-05
  // list was `bookings.filter(b => b.status ===
  // "payment-uploaded")` — one card per child booking,
  // which meant a 2-room reservation with one shared
  // payment proof rendered TWO identical cards (the
  // "verify once per room" bug the operator reported).
  // The post-FOL-05 list groups the children of a
  // `reservationId` into a single `PendingPaymentItem`
  // with reservation-scope total/paid/due + a per-room
  // breakdown for the verify modal's coverage preview.
  // Legacy null-`reservationId` bookings (pre-MRB-01) stay
  // as single-row items. The `reservations` listener +
  // the `collectionGroup("payments")` aggregate
  // (`reservationPaidAmount`, hydrated by MRB-12) are the
  // data source — exactly the same wire the BookingsPage
  // reservation row reads, so the dashboard can never
  // drift from the table.
  const pendingPaymentItems: PendingPaymentItem[] = useMemo(() => {
    const uploaded = bookings.filter((b) => b.status === "payment-uploaded");
    if (uploaded.length === 0) return [];

    // Group by `reservationId`. Legacy bookings (no
    // `reservationId`) become one-row items keyed by
    // the booking id. We sort within each group by
    // `reservationPosition` (the FOL-05 lead is the
    // first child = lowest position) so the "verify"
    // target is deterministic.
    const groups = new Map<string, Booking[]>();
    for (const booking of uploaded) {
      const key = String(booking.reservationId || "").trim() || `legacy:${booking.id}`;
      const existing = groups.get(key);
      if (existing) existing.push(booking);
      else groups.set(key, [booking]);
    }

    const items: PendingPaymentItem[] = [];
    for (const [key, children] of groups.entries()) {
      const isReservationGroup = !key.startsWith("legacy:") && children.some((c) => c.reservationId);
      if (!isReservationGroup || children.length === 1) {
        const booking = children[0];
        const paid = sumCollectedPayments(booking.onsitePayments || []);
        // Per VPM-01 (decision #322): the scope's folio total —
        // the booking total PLUS the BR-12 other add-ons, which
        // are added on top of `totalPrice` and are therefore part
        // of what the guest owes. The `dueAmount` the dashboard
        // showed used to ignore them, so a booking that still owed
        // a ₱2,000 airport transfer read as "fully paid" here.
        const otherAddOnTotal = Math.max(0, Number(booking.otherAddOnTotal) || 0);
        const folioTotal = Number(booking.totalPrice || 0) + otherAddOnTotal;
        items.push({
          id: booking.id,
          publicRef: booking.bookingRef,
          isReservation: false,
          leadBooking: booking,
          guestName: booking.guestName,
          checkIn: booking.checkIn,
          checkOut: booking.checkOut,
          paymentMethod: booking.paymentMethod,
          paymentProofUrl: booking.paymentProofUrl || null,
          paymentProofPath: booking.paymentProofPath || null,
          latestReference: getLatestPaymentReference(booking),
          totalPrice: Number(booking.totalPrice || 0),
          paidAmount: paid,
          dueAmount: Math.max(0, folioTotal - paid),
          folioTotal,
          otherAddOnTotal,
          isTestData: booking.isTestData === true,
          rooms: [
            {
              bookingId: booking.id,
              roomId: booking.roomId || "",
              roomNumber: booking.roomNumber || "TBD",
              roomType: booking.roomType,
              totalPrice: Number(booking.totalPrice || 0),
              status: booking.status,
              // Per IDG (decision #227, 2026-08-20): the
              // 4 discount-eligibility fields the alert
              // card's gate reads. Defensive coercions
              // match the FOL-02 admin mapper (decision
              // #198): `Number(...)` for the price,
              // boolean coercion for the verify/reject
              // flags, `null` for unknown.
              discountType: (booking.discountType || null) as DiscountType | null,
              discountVerified: typeof booking.discountVerified === "boolean" ? booking.discountVerified : null,
              discountRejected: typeof booking.discountRejected === "boolean" ? booking.discountRejected : null,
              originalTotalPrice: booking.originalTotalPrice !== undefined && booking.originalTotalPrice !== null
                ? Number(booking.originalTotalPrice)
                : null,
              otherAddOnTotal,
            }
          ]
        });
        continue;
      }

      // N>=1 children of a reservation. Sort by
      // `reservationPosition` (the FOL-05 lead is the
      // first child). For a child-less `reservationId`
      // (a reservation that exists but whose children
      // are all in a different status), skip — nothing
      // to surface.
      const sorted = [...children].sort(
        (a, b) => (a.reservationPosition || 0) - (b.reservationPosition || 0)
      );
      const lead = sorted[0];
      const totalPrice = sorted.reduce((sum, c) => sum + Number(c.totalPrice || 0), 0);
      const reservationHeader = reservations.find((r) => r.id === key);
      const headerTotalPrice = reservationHeader ? Number(reservationHeader.totalPrice || 0) : 0;
      const scopedTotal = headerTotalPrice > 0 ? headerTotalPrice : totalPrice;
      // The paid amount comes from the
      // `collectionGroup("payments")` aggregate
      // (`reservationPaidAmount`, populated by the
      // MRB-12 listener) so the dashboard matches the
      // BookingsPage's reservation row balance. Falls
      // back to the sum of in-memory `onsitePayments`
      // for legacy readings where the listener hasn't
      // hydrated yet.
      const aggregatePaid = reservationPaidAmount[key] || 0;
      const fallbackPaid = sorted.reduce(
        (sum, c) => sum + sumCollectedPayments(c.onsitePayments || []),
        0
      );
      const paidAmount = aggregatePaid > 0 ? aggregatePaid : fallbackPaid;
      // Per VPM-01 (decision #322): the scope's BR-12 other
      // add-ons total + the folio total that includes it.
      const otherAddOnTotal = sorted.reduce(
        (sum, c) => sum + Math.max(0, Number(c.otherAddOnTotal) || 0),
        0
      );
      const folioTotal = scopedTotal + otherAddOnTotal;

      items.push({
        id: key,
        publicRef: reservationHeader?.reservationRef || lead.bookingRef,
        isReservation: true,
        leadBooking: lead,
        guestName: lead.guestName,
        checkIn: lead.checkIn,
        checkOut: lead.checkOut,
        paymentMethod: lead.paymentMethod,
        // The proof lives on the reservation header
        // (per the FOL-04 surface); the child booking's
        // `paymentProofUrl` is the denormalized
        // snapshot. Prefer the lead child's read so the
        // proof preview is current.
        paymentProofUrl: lead.paymentProofUrl || null,
        paymentProofPath: lead.paymentProofPath || null,
        latestReference: sorted
          .map((c) => getLatestPaymentReference(c))
          .filter(Boolean)[0] || null,
        totalPrice: scopedTotal,
        paidAmount,
        dueAmount: Math.max(0, folioTotal - paidAmount),
        folioTotal,
        otherAddOnTotal,
        // A reservation group is a fixture only if EVERY child is one —
        // a mixed group still involves a real guest, so it stays real.
        isTestData: sorted.length > 0 && sorted.every((c) => c.isTestData === true),
        rooms: sorted.map((c) => ({
          bookingId: c.id,
          roomId: c.roomId || "",
          roomNumber: c.roomNumber || "TBD",
          roomType: c.roomType,
          totalPrice: Number(c.totalPrice || 0),
          status: c.status,
          // Per IDG (decision #227, 2026-08-20): the
          // 4 discount-eligibility fields the alert
          // card's gate reads. Same defensive coercions
          // as the legacy single-row site above
          // (FOL-02 mapper normalisation pattern).
          discountType: (c.discountType || null) as DiscountType | null,
          discountVerified: typeof c.discountVerified === "boolean" ? c.discountVerified : null,
          discountRejected: typeof c.discountRejected === "boolean" ? c.discountRejected : null,
          originalTotalPrice: c.originalTotalPrice !== undefined && c.originalTotalPrice !== null
            ? Number(c.originalTotalPrice)
            : null,
          otherAddOnTotal: Math.max(0, Number(c.otherAddOnTotal) || 0),
        }))
      });
    }

    // Sort newest first (matching the pre-FOL-05 surface).
    items.sort((a, b) => (b.leadBooking.createdAt || "").localeCompare(a.leadBooking.createdAt || ""));
    return items;
  }, [bookings, reservations, reservationPaidAmount]);
  const pendingPayments = pendingPaymentItems;
  // Split the queue into real guest proofs and QA rehearsal proofs. A
  // mixed reservation group (some real children, some fixture children)
  // stays REAL, because it involves a real guest.
  const pendingPaymentRealCount = pendingPayments.filter((item) => !item.isTestData).length;
  const pendingPaymentFixtureCount = pendingPayments.filter((item) => item.isTestData).length;
  const newCorporateInquiries = corporateInquiries.filter(inquiry => inquiry.status === "new");
  const todaysArrivals = bookings.filter(b => b.checkIn === todayKey && b.status === "confirmed");
  const overdueCheckouts = selectOverdueCheckouts(bookings, todayKey, currentManilaMinutes, configuredCheckOutTime);
  const overdueCheckoutIds = new Set(overdueCheckouts.map((b) => b.id));
  const todaysDepartures = bookings.filter(b => b.checkOut === todayKey && b.status === "checked-in" && !overdueCheckoutIds.has(b.id));
  const recentBookings = bookings.slice(0, 10);

  const todaysBreakfastItems = useMemo(() => {
    const list: Array<{
      bookingId: string;
      bookingRef: string;
      guestName: string;
      roomNumber: string;
      guestIndex: number;
      key: string;
      selection: string;
      served: boolean;
      status: string;
    }> = [];

    bookings.forEach((b: any) => {
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the legacy `b.hasBreakfast: boolean` flag is
      // removed from the Booking doc. The gate here
      // uses the new `breakfastSelections` map
      // (any non-removed entry = an active breakfast
      // for this booking) so the daily widget
      // surfaces the right rooms even when the
      // booking hasn't been "enabled" via the
      // obsolete pre-BR-01 boolean toggle.
      const hasAnyActive = b.breakfastSelections
        && typeof b.breakfastSelections === "object"
        && Object.values(b.breakfastSelections).some((entry: any) => entry && entry.removedAt == null);
      if (!hasAnyActive || !["confirmed", "checked-in", "checked-out"].includes(b.status)) return;
      // Per BR-07-P1 (2026-10-22): the slots are resolved
      // into the CANONICAL 0-based space through the shared
      // normaliser, so the widget also reads the legacy bare
      // (`<date>-N`) and legacy 1-based (`<date>-guest-N`) key
      // forms. The pre-fix code looked up a 1-based key
      // (`${todayKey}-guest-${g}`), so it never saw the guest
      // app's 0-based keys and showed the wrong guest's meal.
      const normalized = normalizeBreakfastSelections(
        (b.breakfastSelections as any) || {},
        b.numGuests
      );
      const normalizedServed = normalizeBreakfastSelections(
        (b.breakfastServed as any) || {},
        b.numGuests
      );
      for (const slot of normalized.slots.values()) {
        if (slot.serviceDate !== todayKey) continue;
        const selection = slot.entry;
        if (selection) {
          const servedSlot = normalizedServed.slots.get(slot.canonicalKey);
          list.push({
            bookingId: b.id,
            bookingRef: b.bookingRef,
            guestName: b.guestName,
            roomNumber: b.roomNumber || "TBD",
            guestIndex: slot.guestIndex + 1,
            key: slot.storedKey,
            selection,
            served: !!servedSlot,
            status: b.status
          });
        }
      }
    });

    return list;
  }, [bookings, todayKey]);

  const unservedBreakfastCount = useMemo(() => {
    return todaysBreakfastItems.filter(item => !item.served).length;
  }, [todaysBreakfastItems]);

  const toggleBreakfastServed = async (bookingId: string, key: string, currentServed: boolean) => {
    const booking = bookings.find(b => b.id === bookingId);
    if (!booking) return;
    const breakfastServed = { ...(booking.breakfastServed || {}) };
    breakfastServed[key] = !currentServed;
    await updateBookingStatus(bookingId, booking.status, { breakfastServed });
  };

  // Active Intercom Threads Calculations
  const activeIntercomThreads = useMemo(() => {
    if (!intercomThreads || !intercoms) return [];
    
    return Object.values(intercomThreads)
      .filter((thread) => {
        // Active (unresolved) OR has unread guest messages
        if (!thread.resolved) return true;
        const messages = intercoms[thread.roomNumber] || [];
        const hasUnread = messages.some((m) => m.sender === "guest" && !m.isRead);
        return hasUnread;
      })
      .map((thread) => {
        const messages = intercoms[thread.roomNumber] || [];
        const lastMessage = messages[messages.length - 1];
        const unreadCount = messages.filter((m) => m.sender === "guest" && !m.isRead).length;
        return {
          ...thread,
          lastMessage,
          unreadCount
        };
      })
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()); // Latest first
  }, [intercomThreads, intercoms]);

  // Store Orders & Inventory Derivations (derived from existing AdminContext listeners)
  const activeStoreOrders = useMemo(() => {
    return storeOrders
      .filter((order) => order.status === "placed" || order.status === "confirmed" || order.status === "out-for-delivery")
      .slice()
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [storeOrders]);

  const activeStoreOrdersRealCount = useMemo(
    () => activeStoreOrders.filter((order) => order.isTestData !== true).length,
    [activeStoreOrders]
  );

  const activeStoreOrdersFixtureCount = activeStoreOrders.length - activeStoreOrdersRealCount;

  const monthlyStoreRevenue = useMemo(() => {
    return storeOrders
      .filter(
        (order) =>
          order.status === "delivered" &&
          order.isTestData !== true &&
          isCreatedInCurrentMonth(order.deliveredAt || order.createdAt)
      )
      .reduce((sum, order) => sum + Number(order.totalAmount || 0), 0);
  }, [storeOrders, monthKey]);

  const recentStoreOrders = useMemo(() => storeOrders.slice(0, 10), [storeOrders]);

  const lowStockStoreItems = useMemo(() => {
    const threshold = Number(storeConfig?.lowStockThreshold ?? 3);
    return storeItems
      .filter((item) => item.isActive && item.stock !== null && item.stock <= threshold)
      .slice()
      .sort((a, b) => Number(a.stock ?? 0) - Number(b.stock ?? 0));
  }, [storeItems, storeConfig?.lowStockThreshold]);

  // Feature-toggle visibility gates: hide dashboard widgets when their feature
  // is turned off in Settings, while keeping them visible if there are still
  // in-flight items/orders/chats to fulfill.
  const upcomingAddOnPrepItems = useMemo(
    () => selectUpcomingAddOnPrepItems(bookings, todayKey, 7),
    [bookings, todayKey]
  );
  const upcomingAddOnPendingCount = useMemo(
    () => upcomingAddOnPrepItems.filter((item) => item.status === "pending").length,
    [upcomingAddOnPrepItems]
  );
  const hasUpcomingAddOnPrepItems = upcomingAddOnPrepItems.length > 0;
  const showUpcomingAddOnsWidget = hotelConfig?.otherAddOnsEnabled !== false || hasUpcomingAddOnPrepItems;
  const showBreakfastPrepWidget = breakfastConfig?.isEnabled !== false || todaysBreakfastItems.length > 0;
  const showGuestChatsWidget = hotelConfig?.intercomChatEnabled !== false || activeIntercomThreads.length > 0;
  const showStoreSalesCard = storeConfig?.isEnabled !== false || activeStoreOrders.length > 0 || monthlyStoreRevenue > 0;
  const showStoreWidget = storeConfig?.isEnabled !== false || activeStoreOrders.length > 0;
  const showLowStockTab = storeConfig?.isEnabled !== false && lowStockStoreItems.length > 0;
  const hasOutOfStockStoreItems = useMemo(
    () => lowStockStoreItems.some((item) => Number(item.stock ?? 0) <= 0),
    [lowStockStoreItems]
  );
  const defaultStoreTab: StoreWidgetTab = activeStoreOrders.length > 0
    ? "orders"
    : showLowStockTab
      ? "low-stock"
      : "orders";
  const activeStoreTab: StoreWidgetTab =
    selectedStoreTab && (selectedStoreTab === "orders" || showLowStockTab)
      ? selectedStoreTab
      : defaultStoreTab;
  const showRecentStoreTab = storeConfig?.isEnabled !== false || recentStoreOrders.length > 0;
  const effectiveRecentActivityTab = showRecentStoreTab ? recentActivityTab : "bookings";

  // Tabbed Desk Queue (Band 3 Right Stack): consolidates Overdue Check-outs,
  // Active Guest Chats, Upcoming Add-On Prep, Early Check-In Requests, Pending
  // Refunds, and New Corporate Inquiries into a single compact tabbed card with
  // emphasized warnings and live notification counts.
  const deskQueueTabs = useMemo(() => {
    const tabs: Array<{
      id: DeskQueueTab;
      label: string;
      count: number;
      urgency: "danger" | "warning" | "neutral";
    }> = [];
    if (overdueCheckouts.length > 0) {
      tabs.push({ id: "overdue", label: "Overdue", count: overdueCheckouts.length, urgency: "danger" });
    }
    if (showGuestChatsWidget) {
      tabs.push({
        id: "chats",
        label: "Chats",
        count: unreadIntercomCount > 0 ? unreadIntercomCount : activeIntercomThreads.length,
        urgency: unreadIntercomCount > 0 ? "warning" : "neutral"
      });
    }
    if (showUpcomingAddOnsWidget) {
      tabs.push({
        id: "addons",
        label: "Add-Ons",
        count: upcomingAddOnPendingCount,
        urgency: upcomingAddOnPendingCount > 0 ? "warning" : "neutral"
      });
    }
    tabs.push({
      id: "early-checkin",
      label: "Early In",
      count: pendingEarlyCheckIns.length,
      urgency: pendingEarlyCheckIns.length > 0 ? "warning" : "neutral"
    });
    tabs.push({
      id: "refunds",
      label: "Refunds",
      count: pendingRefundsTotal,
      urgency: pendingRefundsTotal > 0 ? "warning" : "neutral"
    });
    if (newCorporateInquiries.length > 0) {
      tabs.push({
        id: "corporate",
        label: "Corporate",
        count: newCorporateInquiries.length,
        urgency: "warning"
      });
    }
    return tabs;
  }, [
    overdueCheckouts.length,
    showGuestChatsWidget,
    unreadIntercomCount,
    activeIntercomThreads.length,
    showUpcomingAddOnsWidget,
    upcomingAddOnPendingCount,
    pendingEarlyCheckIns.length,
    pendingRefundsTotal,
    newCorporateInquiries.length
  ]);

  const defaultDeskTab: DeskQueueTab = useMemo(() => {
    if (overdueCheckouts.length > 0) return "overdue";
    if (showGuestChatsWidget && unreadIntercomCount > 0) return "chats";
    if (showUpcomingAddOnsWidget && upcomingAddOnPendingCount > 0) return "addons";
    if (pendingEarlyCheckIns.length > 0) return "early-checkin";
    if (pendingRefundsTotal > 0) return "refunds";
    if (newCorporateInquiries.length > 0) return "corporate";
    return deskQueueTabs[0]?.id ?? "early-checkin";
  }, [
    overdueCheckouts.length,
    showGuestChatsWidget,
    unreadIntercomCount,
    showUpcomingAddOnsWidget,
    upcomingAddOnPendingCount,
    pendingEarlyCheckIns.length,
    pendingRefundsTotal,
    newCorporateInquiries.length,
    deskQueueTabs
  ]);

  const activeDeskTab: DeskQueueTab =
    selectedDeskTab && deskQueueTabs.some((t) => t.id === selectedDeskTab)
      ? selectedDeskTab
      : defaultDeskTab;

  const totalDeskActionCount =
    overdueCheckouts.length +
    unreadIntercomCount +
    (showUpcomingAddOnsWidget ? upcomingAddOnPendingCount : 0) +
    pendingEarlyCheckIns.length +
    pendingRefundsTotal +
    newCorporateInquiries.length;

  const getStorePaymentLabel = (methodKey: string) => {
    const matched = paymentMethods.find((entry) => entry.method.trim() === methodKey);
    if (matched?.label) return matched.label;
    if (methodKey === "add-to-bill") return "Room Bill";
    if (methodKey === "cod") return "Cash on Delivery";
    return methodKey;
  };

  const getStoreOrderRequiredModal = (
    order: StoreOrder,
    nextStatus: StoreOrder["status"]
  ): { mode: StoreOrderPaymentModalMode; targetStatus: "confirmed" | "delivered" } | null => {
    const total = Number(order.totalAmount || 0);
    if (total <= 0) return null;

    if (nextStatus === "delivered" && order.paymentMethod === "cod") {
      return { mode: "cod-deliver", targetStatus: "delivered" };
    }

    if (
      (nextStatus === "confirmed" || nextStatus === "delivered") &&
      !order.paymentReferenceNumber &&
      doesStorePaymentMethodRequireReference(order.paymentMethod, paymentMethods)
    ) {
      return { mode: "reference-confirm", targetStatus: nextStatus };
    }

    return null;
  };

  const handleQuickAdvanceStoreOrder = async (order: StoreOrder) => {
    const nextAction = getNextStoreOrderAction(order.status);
    if (!nextAction) return;
    const modalSpec = getStoreOrderRequiredModal(order, nextAction.nextStatus);
    if (modalSpec) {
      setStorePaymentModal({ order, ...modalSpec });
      return;
    }
    setQuickAdvancingOrderId(order.id);
    try {
      await updateStoreOrderStatus(order.id, nextAction.nextStatus);
      if (nextAction.nextStatus === "delivered" && order.paymentMethod === "add-to-bill" && order.bookingId) {
        toast.success(
          "Order delivered & billed to folio",
          `${order.orderRef} (${formatPrice(order.totalAmount)}) was added to Room ${order.roomNumber}'s folio.`
        );
      } else {
        toast.success("Order updated", `${order.orderRef} marked ${nextAction.nextStatus.replace(/-/g, " ")}.`);
      }
    } catch (error) {
      toast.error("Could not update order", error instanceof Error ? error.message : String(error));
    } finally {
      setQuickAdvancingOrderId(null);
    }
  };

  const handleConfirmStorePaymentModal = async (payload: StoreOrderPaymentConfirmationPayload) => {
    if (!storePaymentModal) return;
    const { order, mode, targetStatus } = storePaymentModal;
    setIsConfirmingStorePayment(true);
    try {
      await updateStoreOrderStatus(order.id, targetStatus, "", payload);
      const cashChange = mode === "cod-deliver" && typeof payload.amountReceived === "number"
        ? Math.max(0, Math.round((payload.amountReceived - Number(order.totalAmount || 0)) * 100) / 100)
        : null;
      if (mode === "cod-deliver") {
        const changeNote = cashChange && cashChange > 0 ? ` Change: ${formatPrice(cashChange)}.` : "";
        toast.success("Cash payment confirmed & delivered", `${order.orderRef} marked delivered.${changeNote}`);
      } else if (targetStatus === "delivered") {
        toast.success("Payment verified & delivered", `${order.orderRef} delivered with ref ${payload.paymentReferenceNumber}.`);
      } else {
        toast.success("Order confirmed", `${order.orderRef} confirmed with payment ref ${payload.paymentReferenceNumber}.`);
      }
      setStorePaymentModal(null);
    } catch (error) {
      toast.error("Could not update order", error instanceof Error ? error.message : String(error));
    } finally {
      setIsConfirmingStorePayment(false);
    }
  };

  if (dashboardLoading) {
    return (
      <div className="space-y-4 font-body">
        <header className="flex items-center justify-between gap-3">
          <div className="h-7 w-48 animate-pulse rounded bg-gray-200" />
          <div className="h-9 w-36 animate-pulse rounded-lg bg-gray-100" />
        </header>
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="rounded-card bg-white px-3.5 py-3 shadow-sm ring-1 ring-gray-200">
              <div className="flex items-center justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="h-3.5 w-20 animate-pulse rounded bg-gray-100" />
                  <div className="h-3 w-28 animate-pulse rounded bg-gray-100" />
                </div>
                <div className="h-6 w-14 animate-pulse rounded bg-gray-200" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="h-20 rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200">
              <div className="h-full animate-pulse rounded bg-gray-100" />
            </div>
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-[1.25fr_0.75fr]">
          <div className="h-44 rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200">
            <div className="h-full animate-pulse rounded bg-gray-100" />
          </div>
          <div className="space-y-3 rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="h-12 animate-pulse rounded-lg bg-gray-100" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  // Per audit S5.3: replace the hardcoded weekly chart with a live
  // computation of occupancy rate per day for the last 7 days. A
  // booking is "active" on day D if D >= checkIn and D < checkOut and
  // the booking is confirmed, checked-in, or checked-out. The rate is the number of distinct
  // rooms occupied divided by totalRoomsCount, or 0 when there are
  // no rooms. Days are computed in the hotel's local timezone
  // (config.timezone) to match the rest of the dashboard.
  const chartData = (() => {
    const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const today = new Date();
    const days: { day: string; rate: number }[] = [];
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const dayKey = toLocalDateKey(d);
      const dayLabel = DAY_LABELS[d.getDay()];

      const occupied = new Set<string>();
      bookings.forEach((b) => {
        // Legacy S5.3 breadcrumb: b.status === "cancelled" was the old exclusion;
        // SEV-3 now uses an explicit revenue/occupancy status allowlist.
        if (!b.checkIn || !b.checkOut || !["confirmed", "checked-in", "checked-out"].includes(b.status)) return;
        if (b.checkIn <= dayKey && dayKey < b.checkOut) {
          if (b.roomNumber) occupied.add(b.roomNumber);
        }
      });
      const rate = totalRoomsCount === 0
        ? 0
        : Math.round((occupied.size / totalRoomsCount) * 100);
      days.push({ day: dayLabel, rate });
    }
    return days;
  })();

  // Helper to format room type labels
  const roomTypesLabels = roomTypes.reduce((acc, t) => {
    acc[t.value] = t.shortLabel;
    return acc;
  }, {} as Record<string, string>);

  const openBooking = (bookingId: string) => {
    navigate(`/bookings?bookingId=${encodeURIComponent(bookingId)}`);
  };

  // Per PRC-13 + FOL-05 (2026-08-07, per decision #201):
  // verify-and-record replaces the old status-only
  // confirmPayment. Opens a focused modal that shows the
  // proof, defaults amount/method/reference, and
  // atomically creates a ledger entry + transitions
  // status in one transaction. FOL-05 changes the
  // pre-fill: the per-item `dueAmount` is the
  // reservation-scope outstanding (not the lead
  // booking's `totalPrice - onsitePayments` sum, which
  // is per-room). The server's sibling-flip pass
  // (fol-05 sibling-flip) then takes care of clearing
  // every covered child in one transaction. The
  // pre-allocated `paymentId` is keyed to the LEAD
  // booking's payments subcollection path for the
  // legacy-N=1 surface; the new reservations path
  // uses `reservations/{id}/payments` server-side
  // regardless of the `paymentId` origin (the
  // verify-and-record handler reads the `reservationId`
  // from the booking doc, not the paymentId).
  const openVerifyForm = (item: PendingPaymentItem) => {
    // Pre-allocate a unique paymentId. The exact parent
    // path of the id is irrelevant — the server's
    // `handleVerifyAndRecordPayment` derives the
    // canonical `paymentsRef` from the booking's
    // `reservationId` (post-MRB-01 → reservation
    // subcollection; pre-MRB-01 / legacy → booking
    // subcollection), not from the client-supplied id
    // path. The id only needs to be unique; `doc().id`
    // guarantees that.
    verifySubmissionIdRef.current = item.isReservation
      ? doc(collection(db, "reservations", item.id, "payments")).id
      : doc(collection(db, "bookings", item.leadBooking.id, "payments")).id;
    setVerifyTarget(item.leadBooking);
    setVerifyScope(item);
    setVerifyAmount(String(item.dueAmount));
    setVerifyMethod(item.paymentMethod || "gcash");
    // Per 2026-07-24 (refactor/unify-payment-reference-fields):
    // the top-level `Booking.paymentReferenceNumber` was retired;
    // staff types the ref from the GCash/bank app into the
    // verify modal directly.
    setVerifyReference("");
    setVerifyNote("");
    setVerifyError(null);
    setVerifyPending(false);
  };

  const cancelVerifyForm = () => {
    verifySubmissionIdRef.current = null;
    setVerifyTarget(null);
    setVerifyScope(null);
    setVerifyAmount("");
    setVerifyMethod("gcash");
    setVerifyReference("");
    setVerifyNote("");
    setVerifyError(null);
    setVerifyPending(false);
  };

  // Per feat/payment-success-modal: the success modal's
  // "Confirm Booking" CTA runs the `payment-confirmed` →
  // `confirmed` transition. The onSnapshot listener keeps
  // the dashboard's pending-payments list in sync, so the
  // confirmed booking drops off the list on the next tick.
  //
  // Per VPM-01 (decision #322): the modal no longer closes
  // unconditionally — a failed confirmation keeps it open with
  // the reason inline, so the desk can retry from the same
  // screen. The CTA itself only appears when nothing is
  // outstanding (the success modal routes an outstanding balance
  // to the confirm-with-balance flow, which requires a reason and
  // applies the four-eyes approval limit).
  const handleConfirmBookingFromSuccess = async () => {
    if (!verifySuccess) return;
    setConfirmingBookingFromSuccess(true);
    setVerifySuccessError(null);
    try {
      // Per #11 (operator-reported 2026-08-20, tracked in
      // `plan/project/ROADMAP.md §Open Operator-Reported Bugs →
      // #11 row`): this is the same `booking-confirmed`
      // path as the drawer confirm + the BookingsPage
      // post-verify modal. All three call
      // `updateBookingStatus(..., "confirmed")` → server
      // `handleConfirmBooking` → fires the
      // `booking-confirmed` email. The post-#11 toast
      // branches on the server's `emailQueued` flag so
      // the desk sees the email state on EVERY entry
      // point. The pre-#11 happy-path toast text is
      // preserved when `emailQueued` is `true` (or `null`
      // from an older server build).
      const result = await updateBookingStatus(verifySuccess.booking.id, "confirmed", undefined, { scope: "reservation" });
      if (result && result.emailQueued === false) {
        toast.warning(
          "Email delivery failed",
          `${verifySuccess.booking.bookingRef} is confirmed, but the confirmation email failed. See the desk banner.`
        );
      } else {
        toast.success("Booking confirmed", `${verifySuccess.booking.bookingRef} is ready for the guest's arrival.`);
      }
      setVerifySuccess(null);
      setVerifyTarget(null);
      setVerifyScope(null);
    } catch (err: any) {
      setVerifySuccessError(err?.message || "Failed to confirm the booking. Please try again.");
      toast.error("Failed to confirm booking", err?.message || "Please try again.");
    } finally {
      setConfirmingBookingFromSuccess(false);
    }
  };

  // Per CWB-04 / decision 122 (2026-07-23): the post-verify
  // partial-payment variant's "Confirm with Balance" CTA
  // opens the confirm-with-balance form. We carry the
  // just-computed `remainingBalance` from the success modal
  // so the form previews the right number.
  const openConfirmWithBalanceFromSuccess = () => {
    if (!verifySuccess) return;
    setConfirmWithBalanceContext({
      booking: verifySuccess.booking,
      currentBalance: Math.max(0, verifySuccess.remainingBalance),
      folioTotal: verifySuccess.folioTotal,
      collectedAmount: Math.max(
        0,
        verifySuccess.folioTotal - verifySuccess.remainingBalance
      )
    });
    setVerifySuccessError(null);
    setVerifySuccess(null);
    setVerifyTarget(null);
    setVerifyScope(null);
  };

  const submitVerification = async () => {
    if (!verifyTarget) return;
    const paymentId = verifySubmissionIdRef.current
      || doc(collection(db, "bookings", verifyTarget.id, "payments")).id;
    verifySubmissionIdRef.current = paymentId;
    const amount = parseFloat(verifyAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setVerifyError("Enter a valid positive amount.");
      return;
    }
    setVerifyPending(true);
    setVerifyError(null);
    const result = await verifyAndRecordPayment(
      verifyTarget.id,
      paymentId,
      amount,
      verifyMethod,
      verifyReference.trim() || undefined,
      verifyNote.trim() || undefined
    );
    setVerifyPending(false);
    if (!result.success) {
      setVerifyError(result.error || "Failed to verify payment.");
      return;
    }

    // Per feat/payment-success-modal + FOL-05 (2026-08-07,
    // per decision #201): close the loop with a
    // confirmation modal. The server transitions to
    // `payment-confirmed` iff the cumulative onsite total
    // reaches `totalPrice`; we compute that client-side
    // because the response only returns `{ success: true }`.
    // The existing onsitePayments snapshot is pre-action
    // (the onSnapshot listener will catch up on the next
    // tick), so the math is correct.
    //
    // FOL-05 changes the math source. The pre-FOL-05
    // surface used `verifyTarget.onsitePayments?.reduce(...)`
    // — the LEAD booking's onsite array, which is
    // per-room and stale for N>1 reservations (the
    // verified payment lives on `reservations/{id}/payments`
    // post-MRB-04, not on the booking's denormalized
    // array). The post-FOL-05 surface uses
    // `verifyScope.paidAmount` (the
    // `collectionGroup("payments")` aggregate from the
    // MRB-12 listener) so the success modal's
    // `isFullPayment` + `remainingBalance` reflect the
    // RESERVATION-scope math, not the lead's per-room
    // math. Falls back to the lead's onsite sum for
    // legacy null-`reservationId` bookings (N=1 path,
    // byte-equivalent to pre-FOL-05).
    const scopeExistingPaid = verifyScope
      ? verifyScope.paidAmount
      : (verifyTarget.onsitePayments?.reduce((s, p) => s + p.amount, 0) || 0);
    const scopeTotal = verifyScope
      ? verifyScope.totalPrice
      : Number(verifyTarget.totalPrice || 0);
    // Per VPM-01 (decision #322): the money verdict comes from
    // the SHARED resolver, so the dashboard and the drawer can no
    // longer disagree about whether the same payment settled the
    // booking.
    //
    // The pre-VPM-01 code compared the cumulative against the
    // scope's `totalPrice` — the room + the booking-time add-ons,
    // but NOT the BR-12 other add-ons, which are added on top of
    // it. The server's threshold gate measures the FOLIO (which
    // includes them), so the dashboard's "Confirm Booking" CTA
    // could bank a booking that still owed a ₱2,000 airport
    // transfer, with no reason recorded and no four-eyes
    // approval. The resolver answers both questions separately:
    // the headline follows the server's status rule, and the CTA
    // follows the folio rule.
    const scopeOtherAddOnTotal = verifyScope
      ? verifyScope.otherAddOnTotal
      : Math.max(0, Number(verifyTarget.otherAddOnTotal) || 0);
    const outcome = resolveVerifyPaymentOutcome({
      collectedBefore: scopeExistingPaid,
      amount,
      bookingTotal: scopeTotal,
      otherAddOnTotal: scopeOtherAddOnTotal,
      chargesTotal: 0
    });
    setVerifySuccess({
      booking: verifyTarget,
      amount,
      method: verifyMethod,
      methodLabel: verifyMethodLabels[verifyMethod] || verifyMethod,
      isFullPayment: outcome.bookingTotalCovered,
      remainingBalance: outcome.remainingBalance,
      bookingTotal: scopeTotal,
      folioTotal: outcome.folioTotal,
      // Per FOL-05 (decision #201): the server computes how many
      // sibling rooms the same transaction cleared. The context
      // parses it; the modal used to drop it, so the desk was
      // never told that a 3-room reservation had two more rooms
      // cleared by the one payment.
      siblingFlippedCount: result.siblingFlippedCount ?? 0,
      reservationRef: verifyScope?.publicRef ?? "",
      // Per RAR-01 (decision #323): freeze the scope's room
      // assignments (with the PRE-ASSIGNED room number) into the
      // success state, so the desk can check and override the
      // room from the success modal.
      roomAssignments: (verifyScope?.rooms ?? []).map((room) => ({
        bookingId: room.bookingId,
        roomId: room.roomId,
        roomNumber: room.roomNumber,
        roomType: room.roomType,
        roomTypeLabel: dashboardRoomTypeLabels[room.roomType] || room.roomType
      }))
    });
    // Reset the verify-form fields so the next open is
    // fresh, but keep verifyTarget alive — the success
    // modal still needs it. The modal's CTAs (Confirm
    // Booking / View booking / dismiss) clear verifyTarget
    // when they fire.
    verifySubmissionIdRef.current = null;
    setVerifyAmount("");
    setVerifyMethod("gcash");
    setVerifyReference("");
    setVerifyNote("");
  };

  return (
    <div className="space-y-4 font-body">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h1 className="font-heading text-2xl sm:text-3xl text-gray-950 lowercase leading-tight">dashboard overview</h1>
          <span className="text-xs font-medium text-gray-400">{todayKey}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {storeConfig?.isEnabled !== false && (
            <button
              type="button"
              onClick={() => setShowCreateStoreOrderModal(true)}
              data-testid="dashboard-new-store-order-btn"
              className="inline-flex min-h-[44px] sm:min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3.5 text-xs font-bold text-gray-800 shadow-sm transition hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary/40"
            >
              <ShoppingBag size={14} className="text-primary" />
              New Store Order
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate("/bookings?newBooking=1")}
            data-testid="dashboard-new-booking-btn"
            className="inline-flex min-h-[44px] sm:min-h-[38px] items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark focus:outline-none focus:ring-2 focus:ring-primary/40"
          >
            <Plus size={14} />
            New Booking
          </button>
        </div>
      </header>

      {/* Per #11 (operator-reported 2026-08-20, tracked in
          `plan/project/ROADMAP.md §Open Operator-Reported Bugs
          → #11 row`): the failed-emails banner sits at
          the top of the dashboard content (above the
          stats cards) so the desk sees any Resend
          send-failures on every dashboard load. The
          banner reads "N emails failed to send" + a
          click-through to a list of `{ recipient,
          subject, error, lastAttemptAt, retryCount }`
          rows. Admin-only — the listener resets the
          state on non-admin sessions, so a front-desk
          user sees nothing here. When there are no
          failures, the banner renders nothing (a
          persistent "all good" banner would be
          noise). */}
      <FailedEmailsBanner />

      {/* Operational workflow bands: Today's Shift Ops (Band 1) + Continuous 2-Column Workspace (Band 2) */}
      <div className="space-y-4">
        {/* Band 2: Today's Shift Ops (Arrivals, Departures, Breakfast Prep) */}
        <section
          className={showBreakfastPrepWidget ? "grid gap-4 lg:grid-cols-3" : "grid gap-4 lg:grid-cols-2"}
          data-testid="dashboard-daily-ops-band"
        >
          <div className={`rounded-card shadow-sm ring-1 ${
            todaysArrivals.length > 0 ? "bg-white p-4 ring-gray-200" : "bg-gray-50 px-4 py-3 ring-gray-200"
          }`}>
            <div className={`flex items-center justify-between gap-2 ${todaysArrivals.length > 0 ? "mb-2.5" : "mb-1"}`}>
              <h2 className="flex items-center gap-2 text-base font-heading text-gray-950 lowercase tracking-tight">
                <LogIn size={18} className="text-primary" />
                today's arrivals
              </h2>
              <span className="text-xs font-bold text-gray-400">{todaysArrivals.length}</span>
            </div>
            <div className="space-y-2">
              {todaysArrivals.length > 0 ? todaysArrivals.map((booking) => {
                // Per feat/early-checkin-arrivals-badge (2026-08-21):
                // the approved-early-check-in badge for today's
                // arrivals. Gated on `earlyCheckIn.status === "approved"`
                // so declined / pending requests don't surface
                // here (the pending widget at the top of the
                // dashboard handles decision-making; declined
                // requests live in the drawer's audit trail).
                // The badge text follows the existing
                // `confirmedTime || requestedTime` precedence
                // already used in the guest email helper +
                // StaysPage + RewardsPage — when staff override
                // the guest's requested time, the badge
                // reflects the staff override (what the front
                // desk committed to).
                const earlyCheckIn = booking.earlyCheckIn;
                const earlyCheckInTime = earlyCheckIn?.confirmedTime || earlyCheckIn?.requestedTime;
                const hasApprovedEarlyCheckIn = earlyCheckIn?.status === "approved" && Boolean(earlyCheckInTime);
                return (
                <button
                  key={booking.id}
                  type="button"
                  onClick={() => openBooking(booking.id)}
                  className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-3 text-left hover:bg-gray-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-bold text-gray-900">{booking.guestName}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-semibold text-gray-500">
                      <span>Room {booking.roomNumber || "TBD"} · {booking.bookingRef}</span>
                      {hasApprovedEarlyCheckIn && (
                        <span
                          data-testid="early-checkin-arrival-badge"
                          title={`Early check-in approved for ${earlyCheckInTime}`}
                          className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200"
                        >
                          <Check size={10} aria-hidden="true" />
                          early {earlyCheckInTime}
                        </span>
                      )}
                    </span>
                  </span>
                  <ArrowRight size={14} className="shrink-0 text-gray-400" />
                </button>
                );
              }) : (
                <p className="text-xs font-semibold text-gray-500">None scheduled today.</p>
              )}
            </div>
          </div>

          <div className={`rounded-card shadow-sm ring-1 ${
            todaysDepartures.length > 0 ? "bg-white p-4 ring-gray-200" : "bg-gray-50 px-4 py-3 ring-gray-200"
          }`}>
            <div className={`flex items-center justify-between gap-2 ${todaysDepartures.length > 0 ? "mb-2.5" : "mb-1"}`}>
              <h2 className="flex items-center gap-2 text-base font-heading text-gray-950 lowercase tracking-tight">
                <LogOut size={18} className="text-primary" />
                today's departures
              </h2>
              <span className="text-xs font-bold text-gray-400">{todaysDepartures.length}</span>
            </div>
            <div className="space-y-2">
              {todaysDepartures.length > 0 ? todaysDepartures.map((booking) => (
                <button
                  key={booking.id}
                  type="button"
                  onClick={() => openBooking(booking.id)}
                  className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-3 text-left hover:bg-gray-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-bold text-gray-900">{booking.guestName}</span>
                    <span className="block text-[10px] font-semibold text-gray-500">Room {booking.roomNumber || "TBD"} · {booking.bookingRef}</span>
                  </span>
                  <ArrowRight size={14} className="shrink-0 text-gray-400" />
                </button>
              )) : (
                <p className="text-xs font-semibold text-gray-500">None scheduled today.</p>
              )}
            </div>
          </div>

          {showBreakfastPrepWidget && (
          <div className={`rounded-card shadow-sm ring-1 ${
            todaysBreakfastItems.length > 0 ? "bg-white p-4 ring-gray-200" : "bg-gray-50 px-4 py-3 ring-gray-200"
          }`}>
            <div className={`flex flex-wrap items-center justify-between gap-2 ${todaysBreakfastItems.length > 0 ? "mb-2.5" : "mb-1"}`}>
              <h2 className="flex items-center gap-2 text-base font-heading text-gray-950 lowercase tracking-tight">
                <Utensils size={16} className="text-primary" />
                today's breakfast prep
              </h2>
              {todaysBreakfastItems.length > 0 ? (
                <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ${
                  unservedBreakfastCount > 0
                    ? "bg-amber-100 text-amber-800"
                    : "bg-green-105 text-green-700"
                }`}>
                  {unservedBreakfastCount > 0 ? `${unservedBreakfastCount} remaining` : "all served"}
                </span>
              ) : (
                <span className="text-xs font-bold text-gray-400">0</span>
              )}
            </div>

            <div className="space-y-2">
              {todaysBreakfastItems.length > 0 ? (
                todaysBreakfastItems.map((item) => (
                  <div
                    key={`${item.bookingId}-${item.key}`}
                    className="grid gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 sm:grid-cols-[1fr_auto] sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="font-bold text-gray-900">Room {item.roomNumber}</span>
                        <span className="truncate text-xs text-gray-600">· {item.guestName}</span>
                      </div>
                      <p className="mt-1 truncate text-xs font-semibold text-primary-dark">
                        Order: {item.selection}
                      </p>
                      <p className="text-[10px] font-semibold text-gray-400">
                        Guest {item.guestIndex} · {item.bookingRef}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleBreakfastServed(item.bookingId, item.key, item.served)}
                      className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-4 text-xs font-bold shadow-sm transition active:scale-95 ${
                        item.served
                          ? "border border-green-200 bg-green-50 text-green-700 hover:bg-green-100"
                          : "bg-primary text-white hover:bg-primary-dark"
                      }`}
                    >
                      {item.served ? (
                        <>
                          <Check size={12} />
                          Served
                        </>
                      ) : (
                        "Mark Served"
                      )}
                    </button>
                  </div>
                ))
              ) : (
                <p className="text-xs font-semibold text-gray-500">No breakfast orders today.</p>
              )}
            </div>
          </div>
          )}
        </section>

        {/* Band 3: Needs Action Now — 2-column stacked Action Hub */}
        <section className="grid gap-4 items-start xl:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.75fr)]">
          {/* Left Stack: Primary High-Frequency Queues */}
          <div className="space-y-4 min-w-0">
          <div className={`rounded-card shadow-sm ring-1 ${
            pendingPaymentRealCount > 0
              ? "border border-amber-200 bg-amber-50 p-4 ring-amber-100"
              : "bg-white px-4 py-3 ring-gray-200"
          }`}>
            <div className={`flex flex-wrap items-center justify-between gap-2 ${pendingPayments.length > 0 ? "mb-2.5" : ""}`}>
              <h2 className={`flex items-center gap-2 text-base font-heading lowercase tracking-tight ${
                pendingPaymentRealCount > 0 ? "text-amber-950" : "text-gray-950"
              }`}>
                <CreditCard size={16} className={pendingPaymentRealCount > 0 ? "text-amber-700" : "text-primary"} />
                pending payment alerts
              </h2>
              <div className="flex items-center gap-2">
                {pendingPayments.length > 3 && (
                  <button
                    type="button"
                    onClick={() => navigate("/bookings?status=payment-uploaded")}
                    className="text-[11px] font-bold text-amber-800 hover:underline"
                  >
                    View all ({pendingPayments.length})
                  </button>
                )}
                <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                  pendingPaymentRealCount > 0
                    ? "bg-amber-100 text-amber-800"
                    : "bg-gray-100 text-gray-500"
                }`}>
                  {pendingPaymentRealCount} queued
                  {pendingPaymentFixtureCount > 0 ? ` (+${pendingPaymentFixtureCount} QA fixtures)` : ""}
                </span>
              </div>
            </div>
            <div className="space-y-2.5">
              {pendingPayments.length > 0 ? pendingPayments.slice(0, 3).map((item) => {
                // Per FOL-05 (2026-08-07, per decision #201):
                // the card renders one row per
                // `PendingPaymentItem`. For grouped
                // reservations the row shows the
                // `R-YYYYMMDD-NNNNN` reservation ref +
                // the `{N} rooms` chip; for legacy
                // single-row items the row shows the
                // `SI-XXXXX` booking ref + a single
                // room label. The total/paid/due line
                // is reservation-scope (the grouped
                // case) or per-room (the legacy case,
                // byte-equivalent to pre-FOL-05).
                const roomChip = item.isReservation
                  ? `${item.rooms.length} rooms`
                  : `Room ${item.rooms[0]?.roomNumber || "TBD"}`;
                const totalLabel = item.isReservation ? "Reservation total" : "Booking total";
                // Per IDG (decision #227, 2026-08-20):
                // when the gate is active, the
                // `dueAmount` line reads
                // pre-discount totals (the HONEST
                // verify amount if a later ID
                // rejection re-prices the booking)
                // and the label swaps to flag the
                // math as provisional.
                const idgBlocked = hasUnverifiedDiscount(item);
                const idgDueAmount = idgBlocked
                  ? getDueAmountPreDiscount(item)
                  : item.dueAmount;
                const dueLabel = idgBlocked
                  ? "Due (pre-discount, ID pending)"
                  : item.isReservation ? "Reservation due" : "Outstanding";
                const verifyTooltip = item.isReservation
                  ? "Verify and record payment (covers all rooms covered by the amount)"
                  : "Verify and record payment";
                const rejectTooltip = item.isReservation
                  ? "Reject payment proof (rejects all rooms in the reservation)"
                  : "Reject payment proof";
                return (
                  <div key={item.id} className="grid gap-3 rounded-lg border border-amber-200 bg-white/85 p-3 shadow-sm sm:grid-cols-[72px_1fr_auto] sm:items-center">
                    <button
                      type="button"
                      onClick={() => {
                        if (item.paymentProofUrl) {
                          setImagePreview({ title: `Payment proof for ${item.publicRef}`, url: item.paymentProofUrl });
                        }
                      }}
                      disabled={!item.paymentProofUrl}
                      className="flex h-16 w-full items-center justify-center overflow-hidden rounded-lg border border-amber-200 bg-white disabled:cursor-not-allowed sm:w-16"
                      aria-label={item.paymentProofUrl ? `Preview payment proof for ${item.publicRef}` : `No payment proof for ${item.publicRef}`}
                    >
                      {item.paymentProofUrl ? (
                        <img src={item.paymentProofUrl} alt={`Payment proof for ${item.publicRef}`} className="h-full w-full object-cover" />
                      ) : (
                        <CreditCard size={18} className="text-gray-400" />
                      )}
                    </button>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-bold text-gray-900">{item.publicRef}</p>
                        <StatusBadge label="payment uploaded" status="payment-uploaded" />
                        <span className="inline-flex items-center rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-800">
                          {roomChip}
                        </span>
                      </div>
                      <p className="truncate text-xs text-gray-600">{item.guestName} · {roomChip}</p>
                      <p className="text-[10px] font-semibold text-gray-400">{item.checkIn} to {item.checkOut} · {formatPrice(item.totalPrice)} total · {formatPrice(idgDueAmount)} {dueLabel.toLowerCase()}</p>
                      {/* A rehearsal payment proof. It is NOT a guest
                          waiting — so it says so, right on the row the
                          desk is about to act on. */}
                      {item.isTestData && (
                        <p
                          className="mt-0.5 inline-flex rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-600"
                          data-testid="dashboard-payment-fixture-badge"
                        >
                          QA test fixture — rehearsal data, not a guest payment
                        </p>
                      )}
                      {item.latestReference && (
                        <p className="mt-0.5 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-mono font-bold text-amber-800">
                          Ref: {item.latestReference}
                        </p>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center sm:justify-end">
                      {item.paymentProofUrl && (
                        <button
                          type="button"
                          onClick={() => setImagePreview({ title: `Payment proof for ${item.publicRef}`, url: item.paymentProofUrl ?? "" })}
                          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-xs font-bold text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary/30"
                          title="View payment proof"
                        >
                          <Eye size={14} />
                          Proof
                        </button>
                      )}
                      {idgBlocked && (
                        // Per IDG (decision #227, 2026-08-20):
                        // amber callout listing the
                        // unverified room(s) + an
                        // `Open booking` deep-link to
                        // the drawer so the desk can
                        // verify or reject the ID
                        // before returning to verify
                        // the payment. The gate is
                        // active for any room with
                        // `discountType ∈ {"senior",
                        // "pwd"}` AND `!discountVerified
                        // && !discountRejected`.
                        <div
                          role="alert"
                          data-testid="idg-discount-gate-banner"
                          className="col-span-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 sm:col-auto"
                        >
                          <p className="font-bold uppercase tracking-wider text-amber-800">
                            Senior/PWD ID pending verification
                          </p>
                          <p className="mt-1 text-amber-900">
                            {item.rooms
                              .filter((r) => r.discountType === "senior" || r.discountType === "pwd")
                              .filter((r) => r.discountVerified !== true && r.discountRejected !== true)
                              .map((r) => `Room ${r.roomNumber}`)
                              .join(", ") || "Affected room"}{" "}
                            — verify the discount ID in the booking before recording payment.
                          </p>
                          <button
                            type="button"
                            onClick={() => navigate(`/bookings?bookingId=${encodeURIComponent(item.leadBooking.id)}`)}
                            className="mt-1.5 inline-flex min-h-[32px] items-center justify-center rounded border border-amber-400 bg-white px-2 text-[11px] font-bold text-amber-900 hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-300"
                            title="Open booking drawer to verify or reject the discount ID"
                            data-testid="idg-open-booking-cta"
                          >
                            Open booking
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          cancelRejectForm();
                          openRejectForm(item.leadBooking);
                        }}
                        disabled={idgBlocked}
                        aria-disabled={idgBlocked}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-xs font-bold text-red-700 transition-colors hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-white"
                        title={idgBlocked ? "Verify the senior/PWD ID before rejecting payment — open the booking to verify or reject the ID" : rejectTooltip}
                      >
                        <XCircle size={14} />
                        Reject
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          cancelRejectForm();
                          openVerifyForm(item);
                        }}
                        disabled={idgBlocked}
                        aria-disabled={idgBlocked}
                        className="col-span-2 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition-colors hover:bg-primary-dark focus:outline-none focus:ring-2 focus:ring-primary/40 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-primary sm:col-auto"
                        title={idgBlocked ? "Verify the senior/PWD ID before verifying payment — open the booking to verify or reject the ID" : verifyTooltip}
                      >
                        <Check size={14} />
                        Verify & Record
                      </button>
                    </div>
                  </div>
                );
              }) : (
                <p className="mt-1.5 text-xs font-medium text-gray-500">
                  No payment proofs are waiting for review.
                </p>
              )}
            </div>
          </div>

          {/* Tabbed Store Widget: Active Orders & Low Stock Alerts (Left Stack) */}
          {showStoreWidget && (
            <section
              data-testid="dashboard-store-orders-widget"
              className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200"
            >
              <div className={`flex flex-wrap items-center justify-between gap-2 ${showLowStockTab || activeStoreOrders.length > 0 ? "mb-2.5" : ""}`}>
                <h2 className="flex items-center gap-2 text-base font-heading lowercase tracking-tight text-gray-950">
                  <ShoppingBag size={16} className="text-primary" />
                  {(config.storeName || "store").toLowerCase()}
                </h2>
                <div className="flex items-center gap-2">
                  {activeStoreTab === "orders" && activeStoreOrders.length > 3 && (
                    <button
                      type="button"
                      onClick={() => navigate("/store")}
                      className="text-[11px] font-bold text-primary-dark hover:underline"
                    >
                      View all ({activeStoreOrders.length})
                    </button>
                  )}
                  {!showLowStockTab && (
                    <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                      activeStoreOrdersRealCount > 0
                        ? "bg-primary-light text-primary-dark"
                        : "bg-gray-100 text-gray-500"
                    }`}>
                      {activeStoreOrdersRealCount} active
                      {activeStoreOrdersFixtureCount > 0 ? ` (+${activeStoreOrdersFixtureCount} QA)` : ""}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate(activeStoreTab === "low-stock" ? "/store?tab=inventory" : "/store")}
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-gray-200 bg-white px-2 text-[10px] font-bold text-gray-700 transition hover:bg-gray-50"
                  >
                    Manage
                    <ArrowRight size={11} />
                  </button>
                </div>
              </div>

              {showLowStockTab && (
                <div
                  className="mb-3 flex flex-wrap gap-1.5"
                  role="tablist"
                  aria-label="Store sections"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeStoreTab === "orders"}
                    data-testid="dashboard-store-tab-orders"
                    onClick={() => setSelectedStoreTab("orders")}
                    className={`inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition focus:outline-none focus:ring-2 focus:ring-primary/40 ${
                      activeStoreTab === "orders"
                        ? "bg-gray-900 text-white shadow-sm"
                        : activeStoreOrdersRealCount > 0
                          ? "bg-primary-light/70 text-primary-dark ring-1 ring-primary/20 hover:bg-primary-light"
                          : "bg-gray-100 text-gray-700 hover:bg-gray-200/70"
                    }`}
                  >
                    <span>Orders</span>
                    <span className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                      activeStoreTab === "orders"
                        ? "bg-white/20 text-white"
                        : activeStoreOrdersRealCount > 0
                          ? "bg-primary text-white"
                          : "bg-gray-200 text-gray-700"
                    }`}>
                      {activeStoreOrdersRealCount}
                      {activeStoreOrdersFixtureCount > 0 ? `+${activeStoreOrdersFixtureCount}` : ""}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeStoreTab === "low-stock"}
                    data-testid="dashboard-store-tab-low-stock"
                    onClick={() => setSelectedStoreTab("low-stock")}
                    className={`inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition focus:outline-none focus:ring-2 focus:ring-primary/40 ${
                      hasOutOfStockStoreItems
                        ? activeStoreTab === "low-stock"
                          ? "bg-red-600 text-white shadow-sm ring-1 ring-red-600"
                          : "bg-red-50 text-red-800 ring-1 ring-red-200 hover:bg-red-100"
                        : activeStoreTab === "low-stock"
                          ? "bg-gray-900 text-white shadow-sm"
                          : "bg-amber-50 text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100"
                    }`}
                  >
                    {hasOutOfStockStoreItems && (
                      <span
                        className={`h-1.5 w-1.5 rounded-full motion-safe:animate-pulse ${
                          activeStoreTab === "low-stock" ? "bg-white" : "bg-red-600"
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    <Package size={13} aria-hidden="true" />
                    <span>Low Stock</span>
                    <span className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                      hasOutOfStockStoreItems
                        ? activeStoreTab === "low-stock"
                          ? "bg-white/20 text-white"
                          : "bg-red-600 text-white"
                        : activeStoreTab === "low-stock"
                          ? "bg-amber-400 text-gray-950"
                          : "bg-amber-500 text-white"
                    }`}>
                      {lowStockStoreItems.length}
                    </span>
                  </button>
                </div>
              )}

              {activeStoreTab === "low-stock" && showLowStockTab ? (
                <div data-testid="dashboard-low-stock-panel">
                  <div className="space-y-1.5">
                    {lowStockStoreItems.slice(0, 5).map((item) => {
                      const isOut = Number(item.stock ?? 0) <= 0;
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50/70 px-3 py-2 text-xs"
                        >
                          <span className="truncate font-semibold text-gray-900">{item.name}</span>
                          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                            isOut ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"
                          }`}>
                            {isOut ? "Out" : `${item.stock} left`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate("/store?tab=inventory")}
                    className="mt-2.5 inline-flex items-center gap-1 text-[11px] font-bold text-primary-dark hover:underline"
                  >
                    Manage Store Inventory
                    {lowStockStoreItems.length > 5 ? ` (${lowStockStoreItems.length} alerts)` : ""}
                    <ArrowRight size={11} />
                  </button>
                </div>
              ) : activeStoreOrders.length > 0 ? (
                <div className="space-y-2">
                  {activeStoreOrders.slice(0, 3).map((order) => {
                    const nextAction = getNextStoreOrderAction(order.status);
                    const isAdvancing = quickAdvancingOrderId === order.id;
                    const isWalkInOrder = !order.bookingId && order.roomNumber === "WALK-IN";
                    const itemsSummary = order.items
                      .slice(0, 2)
                      .map((item) => `${item.quantity}× ${item.name}`)
                      .join(", ") + (order.items.length > 2 ? ` +${order.items.length - 2} more` : "");
                    return (
                      <div
                        key={order.id}
                        className="grid gap-2.5 rounded-lg border border-gray-200 bg-gray-50/70 p-3 transition hover:bg-gray-50 sm:grid-cols-[1fr_auto] sm:items-center"
                      >
                        <button
                          type="button"
                          onClick={() => navigate(`/store?orderId=${encodeURIComponent(order.id)}`)}
                          className="min-w-0 text-left focus:outline-none"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-gray-900">{order.orderRef}</span>
                            <StatusBadge
                              label={order.status.replace(/-/g, " ")}
                              status={order.status === "placed" ? "pending" : "in-progress"}
                            />
                            <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                              isWalkInOrder ? "bg-gray-100 text-gray-700" : "bg-primary-light text-primary-dark"
                            }`}>
                              {isWalkInOrder ? "WALK-IN" : `Room ${order.roomNumber}`}
                            </span>
                            {order.isTestData && (
                              <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-semibold text-slate-600">
                                QA
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-xs font-medium text-gray-700">
                            {itemsSummary || "Store order"}
                          </p>
                          <p className="text-[10px] font-semibold text-gray-500">
                            {order.guestName || "Guest"} · {formatPrice(order.totalAmount)} · {getStorePaymentLabel(order.paymentMethod)}
                          </p>
                        </button>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => navigate(`/store?orderId=${encodeURIComponent(order.id)}`)}
                            className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-bold text-gray-700 transition hover:bg-gray-50"
                            title="View order details"
                          >
                            Details
                          </button>
                          {nextAction && (
                            <button
                              type="button"
                              disabled={isAdvancing}
                              onClick={() => void handleQuickAdvanceStoreOrder(order)}
                              data-testid={`dashboard-store-advance-${order.orderRef}`}
                              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark disabled:opacity-50"
                            >
                              {isAdvancing ? <Loader2 size={13} className="animate-spin" /> : null}
                              {nextAction.label}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-1.5 text-xs font-medium text-gray-500">
                  No active store orders right now.
                </p>
              )}
            </section>
          )}

          {/* Interactive Room Grid (Left Stack — continuous with Action Hub so the right rail has no dead whitespace) */}
          <div className="rounded-card bg-white p-5 shadow-sm ring-1 ring-gray-200 space-y-5">
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-heading text-gray-950 lowercase tracking-tight">Room Grid</h2>
              <div className="flex items-center gap-1 text-[10px] text-gray-400 font-semibold uppercase tracking-wider">
                <RefreshCw size={12} className="animate-spin" />
                Auto-updating
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 2xl:grid-cols-4">
              {rooms.map((room) => {
                const isDirty = room.housekeepingStatus === "dirty";
                const isInProgress = room.housekeepingStatus === "in-progress";
                const isOccupied = room.status === "occupied";
                const isBlocked = room.status === "blocked";

                // Find active guest details
                const activeBooking = bookings.find(
                  b => b.roomNumber === room.roomNumber && b.status === "checked-in"
                );
                const isOverdue = Boolean(activeBooking && overdueCheckoutIds.has(activeBooking.id));

                return (
                  <div
                    key={room.id}
                    className={`rounded-card border p-3.5 flex flex-col justify-between gap-2.5 shadow-sm transition hover:shadow-md ${
                      isOverdue
                        ? "border-red-300 bg-red-50/40 ring-1 ring-red-200/70"
                        : isOccupied
                          ? "border-primary/40 bg-primary-light/25"
                          : isBlocked
                            ? "border-gray-300 bg-gray-50/90"
                            : "border-gray-200 bg-white"
                    }`}
                  >
                    <div className="flex justify-between items-start gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-gray-900 leading-snug">Room {room.roomNumber}</h3>
                        <p className="text-[10px] text-gray-500 font-medium mt-0.5 truncate">
                          {roomTypesLabels[room.type] || room.type}
                        </p>
                      </div>

                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <StatusBadge
                          label={isOverdue ? "overdue" : room.status.replace("-", " ")}
                          status={isOverdue ? "occupied" : room.status}
                          className="px-2 py-0.5 text-[10px]"
                        />
                      </div>
                    </div>

                    {/* Live Status Details */}
                    <div className="text-xs">
                      {isOccupied && activeBooking ? (
                        <button
                          type="button"
                          onClick={() => openBooking(activeBooking.id)}
                          className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                            isOverdue
                              ? "border-red-200 bg-white/90 hover:bg-white"
                              : "border-primary/20 bg-white/85 hover:bg-white"
                          }`}
                        >
                          <p className="font-bold text-gray-900 text-xs truncate">{activeBooking.guestName}</p>
                          <p className={`mt-0.5 text-[10px] font-semibold ${isOverdue ? "text-red-700" : "text-gray-500"}`}>
                            {isOverdue ? `Overdue · out ${activeBooking.checkOut}` : `Out ${activeBooking.checkOut}`}
                          </p>
                        </button>
                      ) : isBlocked ? (
                        <div className="rounded-lg border border-gray-200 bg-white/80 px-2.5 py-2 text-[10px] text-gray-700 font-semibold">
                          <p className="truncate">{room.blockReason || "Maintenance"}</p>
                        </div>
                      ) : (
                        <p className="px-0.5 py-1 text-[11px] font-medium text-gray-500">
                          Vacant · Ready
                        </p>
                      )}
                    </div>

                    {/* Housekeeping action toggle button */}
                    <div className="flex items-center justify-between gap-2 border-t border-gray-100 pt-2.5">
                      <span className="text-[11px] font-semibold text-gray-500">Housekeeping</span>

                      <div className="flex flex-col items-end gap-0.5">
                        <button
                          type="button"
                          onClick={() => toggleHousekeepingStatus(room.id)}
                          className={`min-h-[30px] px-2.5 inline-flex items-center gap-1 rounded-lg text-[11px] font-bold transition shadow-sm active:scale-95 ${
                            isDirty
                              ? "bg-red-50 text-red-700 hover:bg-red-100 border border-red-200"
                              : isInProgress
                                ? "bg-yellow-50 text-yellow-700 hover:bg-yellow-100 border border-yellow-200"
                              : "bg-green-50 text-green-700 hover:bg-green-100 border border-green-200"
                          }`}
                          title="Click to cycle housekeeping status"
                        >
                          {isDirty ? (
                            <>
                              <AlertTriangle size={11} />
                              Dirty
                            </>
                          ) : isInProgress ? (
                            <>
                              <RefreshCw size={11} />
                              In Progress
                            </>
                          ) : (
                            <>
                              <Check size={11} />
                              Clean
                            </>
                          )}
                        </button>
                        {/* Per ATR-05 (2026-11-20): the housekeeping chip
                            says WHO last set the status. Before ATR-03 a
                            room carried no trace of that at all, so the
                            desk could not tell whether "Clean" meant
                            "cleaned by Juan" or "never touched".
                            The `*ByName` companion is the display name at
                            write time; it renders NOTHING on a legacy
                            room. */}
                        {room.housekeepingUpdatedByName && (
                          <span className="text-[9px] font-medium text-gray-400">
                            by {room.housekeepingUpdatedByName}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          </div>

          {/* Right Stack: Tabbed Desk Queue (Overdue, Chats, Add-On Prep, Early Check-In, Refunds & Corporate) */}
          <div className="space-y-4 min-w-0">
            <section
              data-testid="dashboard-desk-queue"
              className={`rounded-card p-4 shadow-sm ring-1 ${
                overdueCheckouts.length > 0
                  ? "border border-red-200 bg-white ring-red-100"
                  : "bg-white ring-gray-200"
              }`}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-heading text-gray-950 lowercase tracking-tight">
                  <ClipboardList size={16} className={overdueCheckouts.length > 0 ? "text-red-600" : "text-primary"} />
                  desk queue
                </h2>
                {overdueCheckouts.length > 0 ? (
                  <span
                    data-testid="desk-queue-urgent-summary"
                    className="inline-flex items-center gap-1.5 rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-red-800"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-red-600 motion-safe:animate-pulse" aria-hidden="true" />
                    {overdueCheckouts.length} overdue
                    {totalDeskActionCount > overdueCheckouts.length
                      ? ` · +${totalDeskActionCount - overdueCheckouts.length}`
                      : ""}
                  </span>
                ) : totalDeskActionCount > 0 ? (
                  <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800">
                    {totalDeskActionCount} need action
                  </span>
                ) : (
                  <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    all clear
                  </span>
                )}
              </div>

              <div
                className="mb-3 flex flex-wrap gap-1.5"
                role="tablist"
                aria-label="Desk queue sections"
              >
                {deskQueueTabs.map((tab) => {
                  const isActive = activeDeskTab === tab.id;
                  const isDanger = tab.urgency === "danger";
                  const isWarning = tab.urgency === "warning";
                  const tabClasses = isDanger
                    ? isActive
                      ? "bg-red-600 text-white shadow-sm ring-1 ring-red-600"
                      : "bg-red-50 text-red-800 ring-1 ring-red-200 hover:bg-red-100"
                    : isWarning && !isActive
                      ? "bg-amber-50 text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100"
                      : isActive
                        ? "bg-gray-900 text-white shadow-sm"
                        : "bg-gray-100 text-gray-700 hover:bg-gray-200/70";
                  const badgeClasses = isDanger
                    ? isActive
                      ? "bg-white/20 text-white"
                      : "bg-red-600 text-white"
                    : isWarning
                      ? isActive
                        ? "bg-amber-400 text-gray-950"
                        : "bg-amber-500 text-white"
                      : isActive
                        ? "bg-white/20 text-white"
                        : "bg-gray-200 text-gray-700";
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      data-testid={`desk-queue-tab-${tab.id}`}
                      onClick={() => setSelectedDeskTab(tab.id)}
                      className={`inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition focus:outline-none focus:ring-2 focus:ring-primary/40 ${tabClasses}`}
                    >
                      {isDanger && (
                        <>
                          {!isActive && (
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-600 motion-safe:animate-pulse"
                              aria-hidden="true"
                            />
                          )}
                          <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
                        </>
                      )}
                      <span>{tab.label}</span>
                      {tab.count > 0 && (
                        <span
                          className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums ${badgeClasses}`}
                        >
                          {tab.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div role="tabpanel">
                {activeDeskTab === "overdue" && overdueCheckouts.length > 0 && (
                  <div className="rounded-lg border border-red-200 bg-red-50/70 p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 text-sm font-heading text-red-950 lowercase tracking-tight">
                        <AlertTriangle size={14} className="text-red-600" />
                        overdue check-outs
                      </h3>
                      <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-red-800">
                        {overdueCheckouts.length} urgent
                      </span>
                    </div>
                    <div className="space-y-2">
                      {overdueCheckouts.map((booking) => {
                        const daysOverdue = getDaysOverdue(booking.checkOut, todayKey);
                        const overdueLabel = daysOverdue > 0
                          ? `${daysOverdue} day${daysOverdue === 1 ? "" : "s"} overdue`
                          : `checkout time passed (${configuredCheckOutTime})`;
                        return (
                          <button
                            key={booking.id}
                            type="button"
                            onClick={() => openBooking(booking.id)}
                            className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg border border-red-200 bg-white/95 px-3 py-2 text-left shadow-sm transition hover:bg-white"
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-xs font-bold text-gray-900">{booking.guestName}</span>
                              <span className="block text-[10px] font-semibold text-red-700">
                                Room {booking.roomNumber || "TBD"} · {overdueLabel}
                              </span>
                            </span>
                            <ArrowRight size={14} className="shrink-0 text-red-600" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {activeDeskTab === "chats" && showGuestChatsWidget && (
                  <div data-testid="dashboard-guest-chats-rail">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-semibold text-gray-500">
                        <MessageSquare size={13} className="text-primary" />
                        {activeIntercomThreads.length} active conversation{activeIntercomThreads.length === 1 ? "" : "s"}
                      </span>
                      <button
                        type="button"
                        onClick={() => navigate("/intercom")}
                        className="text-[11px] font-bold text-primary hover:underline"
                      >
                        Open Inbox
                      </button>
                    </div>
                    <div className="space-y-2">
                      {activeIntercomThreads.length > 0 ? (
                        activeIntercomThreads.slice(0, 5).map((thread) => {
                          const hasUnread = thread.unreadCount > 0;
                          return (
                            <button
                              key={thread.roomId}
                              type="button"
                              onClick={() => navigate(`/intercom?room=${encodeURIComponent(thread.roomNumber)}`)}
                              className={`flex min-h-[48px] w-full items-center justify-between gap-2.5 rounded-lg border px-3 py-2 text-left transition hover:bg-white ${
                                hasUnread ? "border-amber-200 bg-amber-50/50 shadow-sm" : "border-gray-200 bg-gray-50/70 hover:bg-gray-50"
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${hasUnread ? "bg-amber-500 motion-safe:animate-pulse" : "bg-gray-300"}`} />
                                  <span className="text-xs font-bold text-gray-900">Room {thread.roomNumber}</span>
                                  <span className="truncate text-[10px] font-semibold text-gray-400">· {thread.guestName}</span>
                                </div>
                                {thread.lastMessage ? (
                                  <p className="mt-0.5 truncate text-[10px] font-semibold leading-normal text-gray-600">
                                    <span className="font-bold text-gray-550">{thread.lastMessage.sender === "guest" ? "Guest: " : "Staff: "}</span>
                                    {thread.lastMessage.text}
                                  </p>
                                ) : (
                                  <p className="mt-0.5 text-[10px] italic text-gray-400">No messages yet</p>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                {hasUnread && (
                                  <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[9px] font-bold leading-none text-white">
                                    {thread.unreadCount}
                                  </span>
                                )}
                                <ExternalLink size={12} className="text-gray-400" />
                              </div>
                            </button>
                          );
                        })
                      ) : (
                        <p className="rounded-lg bg-gray-50 px-3 py-2.5 text-xs font-medium text-gray-500">
                          No active guest chats.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {activeDeskTab === "addons" && showUpcomingAddOnsWidget && (
                  <UpcomingAddOnPrepWidget
                    embedded
                    bookings={bookings}
                    todayKey={todayKey}
                    onOpenBooking={(id) => navigate(`/bookings?bookingId=${encodeURIComponent(id)}&tab=addons`)}
                  />
                )}

                {activeDeskTab === "early-checkin" && (
                  <div
                    data-testid="early-checkin-widget"
                    className={`rounded-lg border ${
                      pendingEarlyCheckIns.length > 0
                        ? "border-amber-200 bg-amber-50/70 p-3"
                        : "border-gray-200 bg-gray-50 px-3 py-2.5"
                    }`}
                  >
                    <div className={`flex flex-wrap items-center justify-between gap-2 ${pendingEarlyCheckIns.length > 0 ? "mb-2.5" : ""}`}>
                      <span
                        className={`flex items-center gap-1.5 text-xs font-bold ${
                          pendingEarlyCheckIns.length > 0 ? "text-amber-950" : "text-gray-700"
                        }`}
                      >
                        <CalendarClock
                          size={14}
                          className={pendingEarlyCheckIns.length > 0 ? "text-amber-700" : "text-gray-500"}
                        />
                        early check-in requests
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                          pendingEarlyCheckIns.length > 0
                            ? "bg-amber-100 text-amber-800"
                            : "bg-gray-100 text-gray-600"
                        }`}
                      >
                        {pendingEarlyCheckIns.length > 0
                          ? `${pendingEarlyCheckIns.length} pending`
                          : "No pending requests"}
                      </span>
                    </div>
                    <div className={pendingEarlyCheckIns.length > 0 ? "mt-2 space-y-2.5" : ""}>
                      {pendingEarlyCheckIns.length > 0
                        ? pendingEarlyCheckIns.map((b) => {
                            const isFocused = b.id === focusedEarlyCheckinBookingId;
                            const requestedTime = b.earlyCheckIn?.requestedTime || "—";
                            const notes = b.earlyCheckIn?.notes?.trim();
                            const isBusy = resolveEarlyCheckinBusy === b.id;
                            return (
                              <div
                                key={b.id}
                                ref={isFocused ? focusedEarlyCheckinRowRef : undefined}
                                className={`grid gap-3 rounded-lg border p-3 shadow-sm sm:grid-cols-[1fr_auto] sm:items-center ${isFocused ? "border-primary bg-primary/5 ring-2 ring-primary/30" : "border-amber-200 bg-white/90"}`}
                              >
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <p className="font-bold text-gray-900">{b.bookingRef || b.id}</p>
                                    <span className="inline-flex items-center rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-800">
                                      early check-in requested
                                    </span>
                                    {b.roomNumber && (
                                      <span className="inline-flex items-center rounded-full bg-gray-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-gray-700">
                                        Room {b.roomNumber}
                                      </span>
                                    )}
                                  </div>
                                  <p className="truncate text-xs text-gray-600">
                                    {b.guestName} · requested {requestedTime}
                                    {b.checkIn ? ` · check-in ${b.checkIn}` : ""}
                                  </p>
                                  {notes && (
                                    <p className="mt-0.5 text-[11px] italic text-gray-500">
                                      "{notes}"
                                    </p>
                                  )}
                                </div>
                                <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center sm:justify-end">
                                  <button
                                    type="button"
                                    onClick={() => setDeclineEarlyCheckinBooking(b)}
                                    disabled={isBusy}
                                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-xs font-bold text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50"
                                    title="Decline the early check-in request"
                                    data-testid="early-checkin-decline"
                                  >
                                    <XCircle size={14} />
                                    Decline
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      setResolveEarlyCheckinBusy(b.id);
                                      const result = await resolveEarlyCheckin(b.id, "approved");
                                      setResolveEarlyCheckinBusy(null);
                                      if (result?.success) {
                                        toast.success("Early check-in approved", `Notified ${b.guestName}.`);
                                      } else {
                                        toast.error("Could not approve", result?.error || "Try again.");
                                      }
                                    }}
                                    disabled={isBusy}
                                    className="col-span-2 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition-colors hover:bg-primary-dark focus:outline-none focus:ring-2 focus:ring-primary/40 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-primary sm:col-auto"
                                    title="Approve the early check-in request"
                                    data-testid="early-checkin-approve"
                                  >
                                    <Check size={14} />
                                    Approve
                                  </button>
                                </div>
                              </div>
                            );
                          })
                        : null}
                    </div>
                  </div>
                )}

                {activeDeskTab === "refunds" && (
                  <div className="space-y-1.5">
                    <StatsCard
                      variant="compact"
                      label="Pending refunds"
                      value={String(pendingRefundsTotal)}
                      context={
                        pendingRefundsTotal > 0
                          ? `${cancellationPendingRefunds} cancellation + ${breakfastPendingRefunds} breakfast`
                          : pendingRefundFixtures > 0
                            ? `No guest refunds pending — ${pendingRefundFixtures} QA test fixture${pendingRefundFixtures === 1 ? "" : "s"} only`
                            : "No refunds pending"
                      }
                      onClick={
                        currentUser?.role === "admin" ? () => navigate("/reports?tab=liability") : undefined
                      }
                      icon={<Wallet size={16} />}
                      tone={pendingRefundsTotal > 0 ? "warning" : "neutral"}
                      data-testid="dashboard-pending-refunds-card"
                    />
                    {pendingRefundFixtures > 0 && (
                      <p
                        className="px-1 text-xs text-gray-500"
                        data-testid="dashboard-pending-refunds-fixture-note"
                      >
                        {pendingRefundFixtures} QA test fixture{pendingRefundFixtures === 1 ? "" : "s"} also pending
                        {" — "}rehearsal data, not guest money.
                      </p>
                    )}
                  </div>
                )}

                {activeDeskTab === "corporate" && newCorporateInquiries.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 text-sm font-heading text-amber-950 lowercase tracking-tight">
                        <Building2 size={15} className="text-amber-700" />
                        new corporate inquiries
                        <span className="relative inline-flex">
                          <button
                            type="button"
                            onClick={() => setCorporateHelpOpen((open) => !open)}
                            onBlur={() => setCorporateHelpOpen(false)}
                            aria-expanded={corporateHelpOpen}
                            aria-controls={corporateHelpId}
                            aria-label="About new corporate inquiries"
                            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-amber-200 bg-white/70 text-[10px] font-bold text-amber-800 hover:bg-white focus:outline-none focus:ring-2 focus:ring-primary/40"
                          >
                            i
                          </button>
                          <span
                            id={corporateHelpId}
                            role="tooltip"
                            className={
                              "absolute right-0 top-7 z-20 w-64 rounded-lg bg-gray-950 px-3 py-2 font-body text-[11px] font-medium leading-relaxed text-white shadow-lg " +
                              (corporateHelpOpen ? "block" : "hidden")
                            }
                          >
                            {corporateHelpText}
                          </span>
                        </span>
                      </h3>
                      <button
                        type="button"
                        onClick={() => navigate("/corporate")}
                        className="inline-flex min-h-[32px] items-center justify-center gap-1 rounded-lg bg-primary px-2.5 text-[10px] font-bold text-white hover:bg-primary-dark"
                      >
                        View Pipeline
                        <ArrowRight size={11} />
                      </button>
                    </div>
                    <div className="space-y-2">
                      {newCorporateInquiries.slice(0, 6).map((inquiry) => (
                        <button
                          key={inquiry.id}
                          type="button"
                          onClick={() => navigate(`/corporate?inquiryId=${encodeURIComponent(inquiry.id)}`)}
                          className="flex min-h-[50px] w-full items-center justify-between gap-3 rounded-lg border border-amber-200 bg-white/90 px-3 py-2 text-left shadow-sm hover:bg-white"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-xs font-bold text-gray-900">{inquiry.companyName}</span>
                            <span className="block truncate text-[10px] font-semibold text-amber-800">
                              {inquiry.contactPerson} · {inquiry.numRooms} {inquiry.numRooms === 1 ? "room" : "rooms"}
                            </span>
                          </span>
                          <ArrowRight size={14} className="shrink-0 text-amber-700" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Per EC-01 (2026-08-21): inline ConfirmForm for the Decline flow. */}
            {declineEarlyCheckinBooking && (
              <ConfirmForm
                title="Decline early check-in"
                message={`Decline ${declineEarlyCheckinBooking.guestName}'s early check-in request for ${declineEarlyCheckinBooking.bookingRef || "this booking"}? The guest will receive an email with your reason.`}
                confirmLabel="Decline request"
                variant="danger"
                reasonRequired
                reasonLabel="Reason for declining (sent to guest)"
                onCancel={() => setDeclineEarlyCheckinBooking(null)}
                onConfirm={async (reason) => {
                  const target = declineEarlyCheckinBooking;
                  setResolveEarlyCheckinBusy(target.id);
                  setDeclineEarlyCheckinBooking(null);
                  const result = await resolveEarlyCheckin(target.id, "declined", reason);
                  setResolveEarlyCheckinBusy(null);
                  if (result?.success) {
                    toast.success("Early check-in declined", `Notified ${target.guestName}.`);
                  } else {
                    toast.error("Could not decline", result?.error || "Try again.");
                  }
                }}
              />
            )}

            {/* Unified 2x2 KPI Summary Widget (Right Stack, below Desk Queue) */}
            <section
              data-testid="dashboard-kpi-strip"
              className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">
                  at a glance
                </h2>
                <button
                  type="button"
                  onClick={() => setShowRevenue((current) => !current)}
                  className="inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 px-2.5 text-[11px] font-bold text-gray-700 transition hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  aria-label={showRevenue ? "Hide dashboard revenue" : "Show dashboard revenue"}
                  title={showRevenue ? "Hide revenue" : "Show revenue"}
                >
                  {showRevenue ? <EyeOff size={13} className="text-gray-500" /> : <Eye size={13} className="text-primary" />}
                  {showRevenue ? `Hide ${config.currencySymbol}` : `Show ${config.currencySymbol}`}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg bg-gray-200/80 ring-1 ring-gray-200/80">
                {/* Occupancy */}
                <article className="relative bg-white p-3">
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary-light text-primary">
                        <BedDouble size={13} />
                      </span>
                      <p className="truncate text-[11px] font-semibold text-gray-600">Occupancy</p>
                    </div>
                    <span className="relative inline-flex shrink-0">
                      <button
                        type="button"
                        onClick={() => setOpenKpiHelp((cur) => (cur === "occupancy" ? null : "occupancy"))}
                        onBlur={() => setOpenKpiHelp(null)}
                        aria-expanded={openKpiHelp === "occupancy"}
                        aria-label="About Occupancy"
                        className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-gray-200 text-[9px] font-bold text-gray-400 hover:bg-gray-50 hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-primary/40"
                      >
                        i
                      </button>
                      {openKpiHelp === "occupancy" && (
                        <span
                          role="tooltip"
                          className="absolute right-0 top-6 z-20 w-56 rounded-lg bg-gray-950 px-3 py-2 text-[11px] font-medium leading-relaxed text-white shadow-lg"
                        >
                          {occupancyHelpText}
                        </span>
                      )}
                    </span>
                  </div>
                  <p className="mt-2 text-xl font-bold tabular-nums tracking-tight text-gray-950">
                    {occupancyPercentage}%
                  </p>
                  <p className="mt-0.5 truncate text-[10px] font-medium text-gray-500">
                    {occupiedRoomsCount} of {totalRoomsCount} rooms occupied
                  </p>
                </article>

                {/* Bookings */}
                <article className="relative bg-white p-3">
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-blue-50 text-blue-600">
                        <CalendarDays size={13} />
                      </span>
                      <p className="truncate text-[11px] font-semibold text-gray-600">Bookings</p>
                    </div>
                    <span className="relative inline-flex shrink-0">
                      <button
                        type="button"
                        onClick={() => setOpenKpiHelp((cur) => (cur === "bookings" ? null : "bookings"))}
                        onBlur={() => setOpenKpiHelp(null)}
                        aria-expanded={openKpiHelp === "bookings"}
                        aria-label="About Bookings"
                        className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-gray-200 text-[9px] font-bold text-gray-400 hover:bg-gray-50 hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-primary/40"
                      >
                        i
                      </button>
                      {openKpiHelp === "bookings" && (
                        <span
                          role="tooltip"
                          className="absolute right-0 top-6 z-20 w-56 rounded-lg bg-gray-950 px-3 py-2 text-[11px] font-medium leading-relaxed text-white shadow-lg"
                        >
                          {bookingsHelpText}
                        </span>
                      )}
                    </span>
                  </div>
                  <p className="mt-2 text-xl font-bold tabular-nums tracking-tight text-gray-950">
                    {monthlyBookingsCount}
                  </p>
                  <p
                    className="mt-0.5 truncate text-[10px] font-medium text-gray-500"
                    title={
                      monthlyBookingsFixtures > 0
                        ? `${monthKey} check-in activity — ${monthlyBookingsFixtures} QA test fixture${monthlyBookingsFixtures === 1 ? "" : "s"} excluded`
                        : `${monthKey} check-in activity`
                    }
                  >
                    {monthlyBookingsFixtures > 0
                      ? `${monthKey} · ${monthlyBookingsFixtures} QA excl.`
                      : `${monthKey} check-in activity`}
                  </p>
                </article>

                {/* Revenue */}
                <article className={`relative bg-white p-3 ${showStoreSalesCard ? "" : "col-span-2"}`}>
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-emerald-50 text-emerald-700">
                        <PhilippinePeso size={13} />
                      </span>
                      <p className="truncate text-[11px] font-semibold text-gray-600">Revenue</p>
                    </div>
                    <span className="relative inline-flex shrink-0">
                      <button
                        type="button"
                        onClick={() => setOpenKpiHelp((cur) => (cur === "revenue" ? null : "revenue"))}
                        onBlur={() => setOpenKpiHelp(null)}
                        aria-expanded={openKpiHelp === "revenue"}
                        aria-label="About Revenue"
                        className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-gray-200 text-[9px] font-bold text-gray-400 hover:bg-gray-50 hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-primary/40"
                      >
                        i
                      </button>
                      {openKpiHelp === "revenue" && (
                        <span
                          role="tooltip"
                          className="absolute right-0 top-6 z-20 w-56 rounded-lg bg-gray-950 px-3 py-2 text-[11px] font-medium leading-relaxed text-white shadow-lg"
                        >
                          {revenueHelpText}
                        </span>
                      )}
                    </span>
                  </div>
                  <p
                    className="mt-2 truncate text-xl font-bold tabular-nums tracking-tight text-gray-950"
                    aria-label={showRevenue ? undefined : "Revenue hidden"}
                  >
                    {showRevenue ? formatPrice(monthlyRevenue) : `${config.currencySymbol}•••••`}
                  </p>
                  <p
                    className="mt-0.5 truncate text-[10px] font-medium text-gray-500"
                    title={
                      monthlyRevenueFixtures > 0
                        ? `Real guest bookings this month — ${formatPrice(monthlyRevenueFixtures)} is QA test data`
                        : "Booking value this month"
                    }
                  >
                    {monthlyRevenueFixtures > 0
                      ? `This month · QA excl.`
                      : "Booking value this month"}
                  </p>
                </article>

                {/* Store Sales */}
                {showStoreSalesCard && (
                  <button
                    type="button"
                    onClick={() => navigate("/store")}
                    data-testid="dashboard-store-sales-card"
                    className="group bg-white p-3 text-left transition hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary/40"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-amber-50 text-amber-700">
                          <ShoppingBag size={13} />
                        </span>
                        <p className="truncate text-[11px] font-semibold text-gray-600">
                          {`${config.storeName || "Store"} Sales`}
                        </p>
                      </div>
                      <ArrowRight size={11} className="shrink-0 text-gray-300 transition group-hover:translate-x-0.5 group-hover:text-primary" />
                    </div>
                    <p
                      className="mt-2 truncate text-xl font-bold tabular-nums tracking-tight text-gray-950"
                      aria-label={showRevenue ? undefined : `${config.storeName || "Store"} Sales hidden`}
                    >
                      {showRevenue ? formatPrice(monthlyStoreRevenue) : `${config.currencySymbol}•••••`}
                    </p>
                    <p className="mt-0.5 truncate text-[10px] font-medium text-gray-500">
                      {activeStoreOrdersRealCount > 0
                        ? `${activeStoreOrdersRealCount} active order${activeStoreOrdersRealCount === 1 ? "" : "s"} · ${monthKey}`
                        : `Delivered · ${monthKey}`}
                    </p>
                  </button>
                )}
              </div>
            </section>

            <div className="rounded-card bg-white p-5 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
              <div>
                <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight mb-3">weekly occupancy</h2>
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData} margin={{ top: 10, right: 10, left: -14, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="day" tick={{ fontSize: 10, fill: "rgb(107 114 128)" }} axisLine={false} tickLine={false} />
                      <YAxis
                        tick={{ fontSize: 10, fill: "rgb(107 114 128)" }}
                        tickFormatter={(value: number) => `${value}%`}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        formatter={(value: number) => [`${value}%`, "Occupancy"]}
                        contentStyle={{ background: config.colors.sidebar, border: "0", borderRadius: "8px", color: "white", fontSize: "11px" }}
                        itemStyle={{ color: "white" }}
                        labelStyle={{ display: "none" }}
                      />
                      <Bar dataKey="rate" fill={config.colors.primary} radius={[4, 4, 0, 0]} barSize={24} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="border-t border-gray-100 pt-3 mt-3 flex items-start gap-2">
                <ShieldCheck className="text-primary shrink-0 mt-0.5" size={15} />
                <p className="text-[10px] text-gray-500 leading-relaxed font-semibold">
                  Weekly occupancy uses confirmed, in-house, and completed stays only, so abandoned pending bookings do not inflate the trend.
                </p>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Band 5: Recent Activity (Bookings | Store Orders) */}
      <section className="rounded-card bg-white p-4 sm:p-5 shadow-sm ring-1 ring-gray-200">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="flex items-center gap-2 text-base sm:text-lg font-heading text-gray-950 lowercase tracking-tight">
              <Clock size={17} className="text-primary" />
              {effectiveRecentActivityTab === "bookings" ? "recent bookings" : `recent ${(config.storeName || "store").toLowerCase()} orders`}
            </h2>
            {showRecentStoreTab && (
              <div className="inline-flex rounded-lg bg-gray-100 p-0.5" role="tablist" aria-label="Recent activity view">
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveRecentActivityTab === "bookings"}
                  onClick={() => setRecentActivityTab("bookings")}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                    effectiveRecentActivityTab === "bookings"
                      ? "bg-white text-gray-900 shadow-sm"
                      : "text-gray-500 hover:text-gray-800"
                  }`}
                >
                  Bookings
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveRecentActivityTab === "store"}
                  onClick={() => setRecentActivityTab("store")}
                  data-testid="dashboard-recent-store-tab"
                  className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                    effectiveRecentActivityTab === "store"
                      ? "bg-white text-gray-900 shadow-sm"
                      : "text-gray-500 hover:text-gray-800"
                  }`}
                >
                  Store Orders
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => navigate(effectiveRecentActivityTab === "store" ? "/store" : "/bookings")}
            className="min-h-[34px] rounded-lg border border-gray-250 px-3 text-[10px] font-bold text-gray-700 hover:bg-gray-50"
          >
            View All
          </button>
        </div>
        {effectiveRecentActivityTab === "bookings" ? (
          <div className="divide-y divide-gray-100 rounded-lg border border-gray-200">
            {recentBookings.length > 0 ? recentBookings.map((booking) => (
              <button
                key={booking.id}
                type="button"
                onClick={() => openBooking(booking.id)}
                className="grid min-h-[54px] w-full gap-2 px-3 py-2 text-left hover:bg-gray-50 sm:grid-cols-[1fr_1fr_110px_140px] sm:items-center"
              >
                <span>
                  <span className="block text-xs font-bold text-gray-900">{booking.bookingRef}</span>
                  <span className="block truncate text-[10px] font-semibold text-gray-500">{booking.guestName}</span>
                </span>
                <span className="text-[10px] font-semibold text-gray-500">Room {booking.roomNumber || "TBD"} · {booking.checkIn}</span>
                <span className="text-xs font-bold tabular-nums text-gray-900">
                  {showRevenue ? formatPrice(booking.totalPrice) : `${config.currencySymbol}•••••`}
                </span>
                <StatusBadge
                  label={booking.status.replace("-", " ")}
                  status={booking.status}
                  className="sm:justify-self-end"
                />
              </button>
            )) : (
              <p className="p-4 text-center text-xs font-semibold text-gray-500">No bookings yet.</p>
            )}
          </div>
        ) : (
          <div className="divide-y divide-gray-100 rounded-lg border border-gray-200" data-testid="dashboard-recent-store-list">
            {recentStoreOrders.length > 0 ? recentStoreOrders.map((order) => {
              const isWalkInOrder = !order.bookingId && order.roomNumber === "WALK-IN";
              const totalItemCount = order.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
              return (
                <button
                  key={order.id}
                  type="button"
                  onClick={() => navigate(`/store?orderId=${encodeURIComponent(order.id)}`)}
                  className="grid min-h-[54px] w-full gap-2 px-3 py-2 text-left hover:bg-gray-50 sm:grid-cols-[1fr_1fr_110px_140px] sm:items-center"
                >
                  <span>
                    <span className="block text-xs font-bold text-gray-900">{order.orderRef}</span>
                    <span className="block truncate text-[10px] font-semibold text-gray-500">
                      {order.guestName || "Guest"} · {totalItemCount} item{totalItemCount === 1 ? "" : "s"}
                    </span>
                  </span>
                  <span className="text-[10px] font-semibold text-gray-500">
                    {isWalkInOrder ? "WALK-IN" : `Room ${order.roomNumber}`} · {getStorePaymentLabel(order.paymentMethod)}
                  </span>
                  <span className="text-xs font-bold tabular-nums text-gray-900">
                    {showRevenue ? formatPrice(order.totalAmount) : `${config.currencySymbol}•••••`}
                  </span>
                  <StatusBadge
                    label={order.status.replace(/-/g, " ")}
                    status={order.status === "delivered" ? "confirmed" : order.status === "cancelled" ? "dirty" : "pending"}
                    className="sm:justify-self-end"
                  />
                </button>
              );
            }) : (
              <p className="p-4 text-center text-xs font-semibold text-gray-500">No store orders yet.</p>
            )}
          </div>
        )}
      </section>
      <Modal
        title={rejectionTarget ? `Reject payment — ${rejectionTarget.bookingRef}` : "Reject payment"}
        open={!!rejectionTarget}
        onClose={cancelRejectForm}
        className="max-w-lg"
      >
        {rejectionTarget && (
          <div className="space-y-4">
            <p className="text-xs text-gray-600">
              {/* Per FOL-05 (2026-08-07, per decision #201): the
                  rejection text is now reservation-scope. A
                  rejection of a lead room with a `reservationId`
                  bounces EVERY `payment-uploaded` sibling room
                  back to `pending` in one transaction
                  (`handleRejectPayment`'s sibling-rejection
                  pass). The single-room case is the
                  pre-FOL-05 contract; only the wording
                  changes. */}
              The booking will be bounced back to <span className="font-semibold text-gray-900">pending</span>
              {rejectionTarget.reservationId ? " (along with every other room in this reservation)" : ""}.
              The guest will receive an email with the reason and be asked to re-upload a corrected proof.
              The room{rejectionTarget.reservationId ? "s" : ""} remain <span className="font-semibold text-gray-900">held</span> — they are not freed.
            </p>
            {getLatestPaymentReference(rejectionTarget) && (
              <div className="rounded-lg bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Reference on file</p>
                <p className="font-mono text-sm font-bold text-gray-900">{getLatestPaymentReference(rejectionTarget)}</p>
              </div>
            )}
            <div>
              <label htmlFor="rejection-reason" className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                Rejection reason <span className="text-red-500">*</span>
              </label>
              <div className="mb-2 flex flex-wrap gap-1.5">
                {REJECTION_REASON_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setRejectionReason(preset.value)}
                    className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors ${
                      rejectionReason === preset.value
                        ? "bg-red-100 text-red-800 ring-1 ring-red-300"
                        : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <textarea
                id="rejection-reason"
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="Describe what's wrong with the payment proof so the guest can fix it..."
                rows={4}
                maxLength={500}
                className="w-full resize-none rounded-lg border border-gray-250 px-3 py-2 text-xs text-gray-900 placeholder-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              <p className="mt-1 text-right text-[10px] text-gray-400">{rejectionReason.length}/500</p>
            </div>
            {rejectionError && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{rejectionError}</p>
            )}
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={cancelRejectForm}
                disabled={rejectionPending}
                className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void submitRejection()}
                disabled={rejectionPending || !rejectionReason.trim()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {rejectionPending ? (
                  <>
                    <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    Rejecting…
                  </>
                ) : (
                  "Reject Payment"
                )}
              </button>
            </div>
          </div>
        )}
      </Modal>
      <Modal
        title={verifyTarget ? `Verify payment — ${verifyScope?.publicRef || verifyTarget.bookingRef}` : "Verify payment"}
        open={!!verifyTarget}
        onClose={cancelVerifyForm}
        className="max-w-lg"
      >
        {verifyTarget && (
          <div className="space-y-4">
            <p className="text-xs text-gray-600">
              Review the uploaded proof and confirm the collection. This atomically creates a payment ledger entry
              and transitions the booking status{verifyScope?.isReservation ? " (and clears every covered room in one click)." : "."}
            </p>

            {verifyTarget.paymentProofUrl && (
              <div className="rounded-lg border border-gray-200 bg-white p-3">
                <button
                  type="button"
                  onClick={() => setImagePreview({ title: `Payment proof for ${verifyScope?.publicRef || verifyTarget.bookingRef}`, url: verifyTarget.paymentProofUrl ?? "" })}
                  className="block w-full overflow-hidden rounded-lg border border-gray-200"
                >
                  <img src={verifyTarget.paymentProofUrl} alt="Payment proof" className="max-h-48 w-full object-contain" />
                </button>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                  {verifyScope?.isReservation ? "Reservation total" : "Booking total"}
                </p>
                <p className="text-sm font-bold text-gray-900">
                  {formatPrice(verifyScope?.totalPrice ?? verifyTarget.totalPrice)}
                </p>
              </div>
              {/* Per VPM-01 (decision #322): the BR-12 other add-ons
                  are added ON TOP of the booking total, so they get
                  their own tile. Without it the "Outstanding"
                  number below was bigger than "Booking total" with
                  no visible explanation. */}
              {(verifyScope?.otherAddOnTotal ?? 0) > 0 ? (
                <div className="rounded-lg bg-gray-50 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Other add-ons</p>
                  <p className="text-sm font-bold text-gray-900">
                    {formatPrice(verifyScope?.otherAddOnTotal ?? 0)}
                  </p>
                </div>
              ) : null}
              <div className="rounded-lg bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                  {verifyScope?.isReservation ? "Reservation due" : "Outstanding"}
                </p>
                <p className="text-sm font-bold text-gray-900">
                  {formatPrice(verifyScope?.dueAmount ?? (verifyTarget.totalPrice - (verifyTarget.onsitePayments?.reduce((s, p) => s + p.amount, 0) || 0)))}
                </p>
              </div>
              {/* Per VPM-01 (decision #322): what has already been
                  collected for this scope. */}
              <div className="rounded-lg bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Collected so far</p>
                <p className="text-sm font-bold text-gray-900">
                  {formatPrice(verifyScope?.paidAmount ?? 0)}
                </p>
              </div>
            </div>

            {/* Per FOL-05 (2026-08-07, per decision #201): the
                per-room coverage preview. Shows which rooms
                the currently-entered amount will cover, and
                which rooms will still have a balance. Updates
                live as the staff edits the amount. Hidden for
                the N=1 legacy case (one row, no preview
                needed). The preview is a CLIENT-SIDE
                approximation; the server's
                `handleVerifyAndRecordPayment` is the source
                of truth and may differ if payments have
                arrived between the modal open and the submit
                (a fresh `runTransaction` reads the live
                state). */}
            {verifyScope?.isReservation && verifyScope.rooms.length > 1 && (
              <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                  Coverage preview
                </p>
                <ul className="mt-1.5 space-y-1">
                  {(() => {
                    const verifyAmountNum = parseFloat(verifyAmount);
                    const safeAmount = Number.isFinite(verifyAmountNum) && verifyAmountNum > 0
                      ? verifyAmountNum
                      : 0;
                    let runningCumulative = verifyScope.paidAmount;
                    return verifyScope.rooms.map((room) => {
                      const roomDue = Math.max(0, room.totalPrice - (verifyScope.paidAmount));
                      const willBeCleared = runningCumulative + safeAmount >= room.totalPrice;
                      const willStillOwe = !willBeCleared && room.status === "payment-uploaded";
                      // Track the running cumulative for the
                      // NEXT room. The first cleared room
                      // consumes its totalPrice from the
                      // amount; the rest see the remaining
                      // amount. (Simplified — the server is
                      // the source of truth, this is a
                      // UX preview only.)
                      if (willBeCleared) {
                        runningCumulative = Math.max(runningCumulative, room.totalPrice);
                      }
                      return (
                        <li key={room.bookingId} className="flex items-center justify-between text-[11px]">
                          <span className="truncate text-gray-700">
                            Room {room.roomNumber}
                          </span>
                          <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-bold ${
                            willBeCleared
                              ? "bg-green-100 text-green-800"
                              : willStillOwe
                                ? "bg-amber-100 text-amber-800"
                                : "bg-gray-100 text-gray-500"
                          }`}>
                            {willBeCleared
                              ? "Cleared"
                              : willStillOwe
                                ? `${formatPrice(Math.max(0, room.totalPrice - (verifyScope.paidAmount + safeAmount)))} still owed`
                                : "Pending"}
                          </span>
                        </li>
                      );
                    });
                  })()}
                </ul>
              </div>
            )}

            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Verified amount
              <input
                type="number"
                required
                min="0.01"
                step="0.01"
                value={verifyAmount}
                onChange={(e) => setVerifyAmount(e.target.value)}
                className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Payment method
              {/* Per VPM-01 (decision #322): the hotel's CONFIGURED
                  methods, not a hardcoded list. */}
              <select
                value={verifyMethod}
                onChange={(e) => setVerifyMethod(e.target.value)}
                className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900"
              >
                {onsitePaymentMethodOptions.map((m) => (
                  <option key={m.method} value={m.method}>{m.label || m.method}</option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Transaction reference
              <input
                type="text"
                value={verifyReference}
                onChange={(e) => setVerifyReference(e.target.value)}
                placeholder="GCash ref or bank trace #"
                className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Internal note <span className="font-normal text-gray-400">(optional)</span>
              <input
                type="text"
                value={verifyNote}
                onChange={(e) => setVerifyNote(e.target.value)}
                placeholder="e.g. Full payment via GCash"
                className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900"
              />
            </label>

            {verifyError && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{verifyError}</p>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={cancelVerifyForm}
                disabled={verifyPending}
                className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void submitVerification()}
                disabled={verifyPending || !verifyAmount || parseFloat(verifyAmount) <= 0}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50"
              >
                {verifyPending ? (
                  <>
                    <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    Recording…
                  </>
                ) : (
                  "Verify & Record Payment"
                )}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* PRC-13 / feat/payment-success-modal: post-verify
          confirmation. Closes the loop and nudges the front
          desk toward confirming the booking now that the
          payment is recorded. The dashboard surface uses
          "View booking" as the secondary CTA (navigates to
          the bookings page) instead of "Later" — the staff
          may want to do follow-up work on the booking. Per
          FOL-05 (2026-08-07, per decision #201): the
          success modal's "isFullPayment" +
          "remainingBalance" now reflect the
          reservation-scope math (via
          `verifyScope.paidAmount` + `verifyScope.totalPrice`),
          not the lead's per-room math. For N=1 legacy
          bookings the math is byte-equivalent to pre-FOL-05. */}
      <PaymentSuccessModal
        open={verifySuccess !== null}
        onClose={() => { if (!confirmingBookingFromSuccess) { setVerifySuccess(null); setVerifyTarget(null); setVerifyScope(null); } }}
        surface="dashboard"
        bookingRef={verifySuccess?.booking.bookingRef ?? ""}
        guestName={verifySuccess?.booking.guestName ?? ""}
        guestEmail={verifySuccess?.booking.guestEmail ?? ""}
        roomType={verifySuccess?.booking.roomType ?? ""}
        amount={verifySuccess?.amount ?? 0}
        method={verifySuccess?.method ?? ""}
        methodLabel={verifySuccess?.methodLabel}
        isFullPayment={verifySuccess?.isFullPayment ?? false}
        remainingBalance={verifySuccess?.remainingBalance}
        bookingTotal={verifySuccess?.bookingTotal}
        siblingFlippedCount={verifySuccess?.siblingFlippedCount}
        reservationRef={verifySuccess?.reservationRef}
        error={verifySuccessError}
        roomLabel={
          verifySuccess
            ? `${verifySuccess.booking.roomNumber || "TBD"} · ${dashboardRoomTypeLabels[String(verifySuccess.booking.roomType || "")] || String(verifySuccess.booking.roomType || "Room")}`
            : undefined
        }
        stayLabel={
          verifySuccess
            ? `${verifySuccess.booking.checkIn} → ${verifySuccess.booking.checkOut} (${verifySuccess.booking.numNights} night${Number(verifySuccess.booking.numNights) === 1 ? "" : "s"})`
            : undefined
        }
        roomAssignments={verifySuccess?.roomAssignments}
        assignableRooms={dashboardAssignableRooms}
        onAssignRoom={handleAssignRoom}
        onConfirmBooking={handleConfirmBookingFromSuccess}
        confirmingBooking={confirmingBookingFromSuccess}
        onViewBooking={() => {
          if (!verifySuccess) return;
          const targetId = verifySuccess.booking.id;
          setVerifySuccess(null);
          setVerifyTarget(null);
          setVerifyScope(null);
          openBooking(targetId);
        }}
        onConfirmWithBalance={openConfirmWithBalanceFromSuccess}
      />

      {/* Per CWB-04 / decision 122 (2026-07-23): opened by
          the post-verify success modal's partial-payment
          "Confirm with Balance" CTA. The form owns the
          threshold banner + the role-gated submit. On
          success the snapshot listener refreshes the
          dashboard's pending-payments list so the booking
          drops off. */}
      {confirmWithBalanceContext && (
        <ConfirmWithBalanceForm
          open={confirmWithBalanceContext !== null}
          onClose={() => setConfirmWithBalanceContext(null)}
          booking={{
            ...confirmWithBalanceContext.booking,
            // Per VPM-01 (decision #322): the folio total, not the
            // booking's `totalPrice` — the other add-ons are part
            // of what is owed.
            totalPrice: confirmWithBalanceContext.folioTotal
          }}
          currentBalance={confirmWithBalanceContext.currentBalance}
          collectedAmount={confirmWithBalanceContext.collectedAmount}
          onConfirmed={() => setConfirmWithBalanceContext(null)}
        />
      )}
      <CreateStoreOrderModal
        open={showCreateStoreOrderModal}
        onClose={() => setShowCreateStoreOrderModal(false)}
        bookings={bookings}
        rooms={rooms}
        storeItems={storeItems}
        paymentMethods={getEffectiveStorePaymentMethods(hotelConfig?.paymentMethods)}
        onCreateOrder={async (input) => {
          const result = await createStoreOrder(input);
          if (result.success) {
            toast.success(
              "Store order placed",
              `${result.orderRef || "Order"} created for ${input.isWalkIn ? "Walk-in" : `Room ${input.roomNumber}`} (${formatPrice(result.totalAmount || 0)}).`
            );
          }
          return result;
        }}
      />
      <StoreOrderPaymentConfirmModal
        open={Boolean(storePaymentModal)}
        order={storePaymentModal?.order ?? null}
        mode={storePaymentModal?.mode ?? "cod-deliver"}
        targetStatus={storePaymentModal?.targetStatus ?? "delivered"}
        paymentMethodLabel={storePaymentModal ? getStorePaymentLabel(storePaymentModal.order.paymentMethod) : ""}
        isSubmitting={isConfirmingStorePayment}
        onConfirm={handleConfirmStorePaymentModal}
        onClose={() => setStorePaymentModal(null)}
      />
      <Modal
        title={imagePreview?.title ?? "Image preview"}
        open={!!imagePreview}
        onClose={() => setImagePreview(null)}
        className="max-w-4xl"
      >
        {imagePreview ? (
          <img
            src={imagePreview.url}
            alt={imagePreview.title}
            className="max-h-[72vh] w-full rounded-lg object-contain"
          />
        ) : null}
      </Modal>
    </div>
  );
}

export default DashboardPage;
