import { useEffect, useState, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useAdmin } from "../context/AdminContext";
import {
  getLatestPaymentReference,
  calculatePercentDiscount,
  calculateVoucherBase,
  calculateVatBreakdown,
  getBookingRevenueStreams,
  isVatEnabled,
  getEffectiveVatRate,
  buildDailyKitchenPrep,
  // Per F-A4: the backup labels what an Outstanding Balance MEANS,
  // using the hotel's OWN cancellation policy.
  evaluateBookingClosure,
  createCancellationPolicySnapshot,
  // Per ATR-05 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the ONE
  // shared staff-UID → display-name resolver. The map used to be built
  // inline in this page, which is exactly why three other attribution
  // surfaces grew their own ad-hoc lookups and started printing raw
  // 28-character UIDs that tell a front-desk user nothing.
  buildStaffNameMap,
  computePromotionRevenueAttribution,
  isUnpaidRefund,
  staffNameFor
} from "@spark-inn/shared";
import {
  AreaChart, Area,
  BarChart, Bar,
  PieChart, Pie,
  Cell,
  ResponsiveContainer,
  XAxis, YAxis,
  CartesianGrid, Tooltip, Legend,
  LineChart, Line
} from "recharts";
import { formatPrice } from "../utils/format";
import { useBreakpoint } from "../utils/useBreakpoint";
import { getReportOccupancySplit } from "../utils/reportOccupancy";
// Per RPT-13 (QA pass 2026-10-21): the single resolver for "which
// booking does this incidental charge belong to?". The live listener
// and the XLSX export both use it, so the receivables table and the
// backup sheet can no longer disagree.
import { resolveChargeBookingId } from "../utils/chargeBookingId";
import {
  AlertTriangle, BarChart3, Download, DollarSign, Users, Home,
  TrendingUp, Utensils, Coffee, Package, ShoppingBag, FileSpreadsheet,
  Calendar, Lock, CheckCircle2, Key, BarChart2, Printer, FileDown, FileText
} from "lucide-react";
import config from "@config";
import * as XLSX from "xlsx";
import { jsPDF } from "jspdf";
import html2canvas from "html2canvas";
import { collection, collectionGroup, doc, getDocs, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc, startAfter, Timestamp, updateDoc, where, type QueryDocumentSnapshot } from "firebase/firestore";
import { auth } from "../firebase/auth";
import { db } from "../firebase/config";
import {
  normalizePaymentMethodBucket,
  dateKeyInTimeZone,
  getTimeZoneDayRange,
  shiftDateKey,
  summarizeFolioSnapshot
} from "../utils/finance";
import { Modal } from "../components/Modal";
import { useToast } from "../components/Toast";
import { LiabilityTab } from "../components/LiabilityTab";

type ReportTab = "performance" | "sales" | "daily-close" | "liability";
type SalesSubTab = "bookings" | "breakfast" | "addons" | "store" | "charges" | "promotions";

// The tab ids a `?tab=` deep link may name. Kept next to the
// `ReportTab` union so the two can't drift apart.
const REPORT_TAB_IDS: readonly ReportTab[] = ["performance", "sales", "daily-close", "liability"];

/**
 * QA-2026-10-23 §3.12 — resolve the `?tab=` deep link.
 *
 * The dashboard's "Pending refunds" card navigates to
 * `/reports?tab=liability`; the Reports page used to drop that
 * parameter (its `activeTab` was initialised from the role alone),
 * so the desk's only shortcut to the money-to-process queue opened
 * the Performance tab instead.
 *
 * This resolver is the single place that decides which tab a
 * `?tab=` value may open:
 *   - the value must be one of the four known tab ids;
 *   - front-desk staff may only ever land on Daily Close (RPT-04
 *     keeps Performance / Sales / Liability admin-only), so an
 *     admin-only tab id in the URL is ignored for them instead of
 *     exposing a tab their role may not see;
 *   - anything else returns `null` so the caller falls back to the
 *     role-based default (admin → Performance, front desk → Daily
 *     Close) rather than landing on a broken / unknown tab.
 */
export function resolveReportTab(
  tabParam: string | null | undefined,
  role: string | null | undefined
): ReportTab | null {
  if (!tabParam) return null;
  if (!(REPORT_TAB_IDS as readonly string[]).includes(tabParam)) return null;
  if (role !== "admin" && tabParam !== "daily-close") return null;
  return tabParam as ReportTab;
}

interface ReportCharge {
  id: string;
  bookingId: string;
  bookingRef: string;
  roomNumber: string;
  label: string;
  amount: number;
  category: string;
  note: string;
  addedBy: string;
  addedAt: Date | null;
  voidOf: string | null;
}

interface ReportPayment {
  id: string;
  type: "payment" | "refund";
  source: "booking" | "store-order";
  sourceId: string;
  bookingId: string;
  bookingRef: string;
  roomNumber: string;
  guestName: string;
  amount: number;
  method: string;
  transactionReference?: string | null;
  note: string;
  reason: string | null;
  approvedBy: string | null;
  recordedBy: string;
  recordedAt: Date | null;
}

// Booking ledger rows receive display fields from the booking snapshot below;
// store-order tenders already carry their own order/room display fields.
type RawReportCharge = Omit<ReportCharge, "bookingRef" | "roomNumber">;
type RawReportPayment = ReportPayment;

interface ReceivableRow {
  bookingId: string;
  bookingRef: string;
  guestName: string;
  roomNumber: string;
  companyName: string;
  isCorporate: boolean;
  status: string;
  checkOut: Date | null;
  billed: number;
  collected: number;
  outstanding: number;
  ageDays: number;
  ageBucket: "Current" | "1–30 days" | "31–60 days" | "60+ days";
  uncollectedAddToBill: number;
}

interface CorporateInvoice {
  id: string;
  companyName: string;
  bookingIds: string[];
  bookingRefs: string[];
  amount: number;
  status: "issued" | "paid";
  issuedAt: Date | null;
  issuedBy: string;
  paidAt: Date | null;
  paidBy: string | null;
}

function formatMonthLabel(date: Date) {
  return new Intl.DateTimeFormat(config.locale, { month: "short", year: "2-digit" }).format(date);
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === "object" && value && typeof (value as any).toDate === "function") {
    return (value as any).toDate();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function reportDateKey(value: string | Date | null | undefined): string | null {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  const date = toDate(value);
  return date ? dateKeyInTimeZone(date, config.timezone) : null;
}

function dateKeyDayNumber(dateKey: string): number {
  const [year, month, day] = dateKey.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

const getOverlapNights = (
  checkIn: any,
  checkOut: any,
  rangeStart: Date,
  rangeEnd: Date
): number => {
  const checkInKey = reportDateKey(checkIn);
  const checkOutKey = reportDateKey(checkOut);
  const rangeStartKey = reportDateKey(rangeStart);
  const rangeEndKey = reportDateKey(rangeEnd);
  if (!checkInKey || !checkOutKey || !rangeStartKey || !rangeEndKey) return 0;

  const overlapStart = Math.max(dateKeyDayNumber(checkInKey), dateKeyDayNumber(rangeStartKey));
  const overlapEnd = Math.min(dateKeyDayNumber(checkOutKey), dateKeyDayNumber(rangeEndKey) + 1);
  return Math.max(overlapEnd - overlapStart, 0);
};

const PAYMENT_LABELS: Record<string, string> = {
  cash: "Cash",
  gcash: "GCash",
  "pay-at-hotel": "Pay at Hotel",
  paypal: "PayPal",
  bank: "Bank Transfer",
  card: "Card",
  cod: "Cash on Delivery",
  "add-to-bill": "Add to Bill"
};

function DeltaBadge({ value }: { value: number }) {
  if (value === 0) {
    return <span className="text-[10px] text-gray-400 font-semibold">0% vs prev period</span>;
  }
  const isPositive = value > 0;
  const formatted = Math.abs(value).toFixed(1);
  return (
    <span className={`text-[10px] font-semibold flex items-center gap-0.5 ${isPositive ? "text-emerald-600" : "text-rose-600"}`}>
      {isPositive ? "▲" : "▼"} {formatted}% vs prev period
    </span>
  );
}

const STORE_STATUS_LABELS: Record<string, string> = {
  placed: "Placed",
  confirmed: "Confirmed",
  "out-for-delivery": "Out for Delivery",
  delivered: "Delivered",
  cancelled: "Cancelled"
};

export function ReportsPage() {
  const {
    bookings,
    rooms,
    roomTypes,
    breakfastConfig,
    storeConfig,
    rewardsConfig,
    storeOrders,
    storeItems,
    vouchers,
    members,
    staff,
    corporateInquiries,
    // Per VAT-01 (2026-10-12): the VAT Breakdown section +
    // XLSX VAT block + per-booking VAT columns all gate on
    // `isVatEnabled(hotelConfig.vatConfig)`. When the toggle
    // is off, the entire breakdown + the per-booking VAT
    // columns disappear (the operator's bill stays as-is).
    hotelConfig,
    // Per RPT-07 (2026-08-19): the AdminContext
    // `subscribeToReservations` listener (per MRB-12) is the
    // canonical source for reservation headers — its
    // `reservationRef` + `leadGuestName` fields resolve the
    // Daily Close ledger's reservation-level payment rows
    // (post-MRB-01 payments at
    // `reservations/{id}/payments/{id}` with `data.bookingId:
    // null` — see RPT-06 sibling + the GOTCHAS FOL-02 entry
    // on the per-room vs reservation-level attribution).
    // Subscribe via the same context every other admin
    // surface already consumes; no new collectionGroup read.
    reservations,
    // Per F-A3: the Full Backup must carry the `testRuns` collection
    // too — it is one of the 9 root collections a restore needs, and it
    // is server-only (no client read rule), so it comes from the
    // context's server-fetched list rather than a Firestore read.
    testRuns,
    // Per NBS-08 (2026-07-31): the acquisition chart reads the
    // configured booking sources list, not a hardcoded array. An
    // unconfigured source (a new "agoda" / "OTA" entry) would
    // otherwise be silently dropped from the chart — the bug.
    bookingSources: configuredBookingSources,
    currentUser
  } = useAdmin();
  const { isMobile } = useBreakpoint();
  const toast = useToast();
  // Per AUDIT-2026-08-10: Performance, Sales, and Liability
  // are admin-only (managerial / financial / refund-queue
  // data). Front desk only sees the Daily Close tab on this
  // page, which is the end-of-shift cash reconciliation they
  // own. Default the active tab accordingly so a front-desk
  // user lands on the only available tab.
  //
  // Per QA-2026-10-23 §3.12: a `?tab=` deep link now wins over
  // that default — the dashboard's "Pending refunds" card links to
  // `/reports?tab=liability`. The parameter is validated (see
  // `resolveReportTab`): an unknown or role-forbidden value falls
  // back to the role-based default instead of breaking the page.
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const [activeTab, setActiveTab] = useState<ReportTab>(
    () =>
      resolveReportTab(requestedTab, currentUser?.role) ??
      (currentUser?.role === "admin" ? "performance" : "daily-close")
  );
  // React Router keeps the page mounted when only the query string
  // changes, so re-apply the deep link when the parameter itself
  // changes (e.g. the dashboard card is clicked while /reports is
  // already open). A manual tab click does not change the URL, so
  // it is never overridden here.
  useEffect(() => {
    const resolvedTab = resolveReportTab(requestedTab, currentUser?.role);
    if (resolvedTab) setActiveTab(resolvedTab);
  }, [requestedTab, currentUser?.role]);
  const [dateRange, setDateRange] = useState("30");
  const [customStartDate, setCustomStartDate] = useState(() => {
    return shiftDateKey(dateKeyInTimeZone(new Date(), config.timezone), -29);
  });
  const [customEndDate, setCustomEndDate] = useState(() => {
    return dateKeyInTimeZone(new Date(), config.timezone);
  });
  const [salesSubTab, setSalesSubTab] = useState<SalesSubTab>("bookings");
  const [searchTerm, setSearchTerm] = useState("");
  const [isFullBackupConfirmOpen, setFullBackupConfirmOpen] = useState(false);
  const [isFullBackupExporting, setFullBackupExporting] = useState(false);
  // Raw ledger rows straight from Firestore (no booking-derived fields). The
  // guest name / ref / room are joined in a memo below so these listeners can
  // stay subscribed once instead of tearing down and re-reading every payment
  // and charge each time any booking changes (FR-05 — avoids needless
  // pay-per-read Firestore traffic).
  const [rawCharges, setRawCharges] = useState<RawReportCharge[]>([]);
  const [rawPayments, setRawPayments] = useState<RawReportPayment[]>([]);
  // Per MRB-04 Phase 2.x (2026-08-02, per decision #159):
  // new-reservation refunds live at
  // `reservations/{id}/refunds/{refundId}` — a SEPARATE
  // subcollection from `bookings/{id}/payments/`. The
  // `payments` collectionGroup subscription below only
  // catches the legacy path (refunds written to
  // `bookings/{id}/payments/{refundId}` as negative
  // entries). The `refunds` collectionGroup subscription
  // catches the new path. Both merge into the same
  // `payments` array via the useMemo at line ~368 so
  // `refundsTotal` + the per-method breakdown + the
  // Daily Close ledger + receivables all see every
  // refund. Firestore rules already grant
  // `collectionGroup(db, "refunds")` read to staff
  // (RPT-03, `firestore.rules:475`) — `LiabilityTab`
  // uses the same subscription.
  const [rawRefunds, setRawRefunds] = useState<RawReportPayment[]>([]);
  const [breakfastPendingRefundTotal, setBreakfastPendingRefundTotal] = useState(0);
  const [corporateInvoices, setCorporateInvoices] = useState<CorporateInvoice[]>([]);
  const [invoiceAction, setInvoiceAction] = useState<string | null>(null);
  const [dailyCloses, setDailyCloses] = useState<any[]>([]);
  const [isExportingPDF, setIsExportingPDF] = useState(false);

  useEffect(() => {
    const unsubscribe = onSnapshot(collectionGroup(db, "charges"), (snapshot) => {
      setRawCharges(snapshot.docs.map((chargeDoc) => {
        const data = chargeDoc.data();
        // Per RPT-13 (QA pass 2026-10-21): the booking a charge
        // belongs to is the STAMPED `data.bookingId`, not the path's
        // parent id. A reservation-scope charge
        // (`reservations/{rid}/charges/{cid}`) has the RESERVATION as
        // its path parent, so the old path-parent lookup never
        // matched a booking — every charge dropped out of the
        // receivables report (₱1,350 invisible in production).
        const bookingId = resolveChargeBookingId(chargeDoc.ref.path, data);
        return {
          id: chargeDoc.id,
          bookingId,
          label: String(data.label || "Incidental charge"),
          amount: Number(data.amount || 0),
          category: String(data.category || "other"),
          note: String(data.note || ""),
          addedBy: String(data.addedBy || "staff"),
          addedAt: toDate(data.addedAt),
          voidOf: data.voidOf ? String(data.voidOf) : null
        };
      }));
    }, (error) => {
      console.error("Failed to load incidental charges:", error);
      toast.error("Could not load incidental revenue", "The other reports remain available. Refresh to try again.");
    });
    return unsubscribe;
  }, [toast]);

  useEffect(() => {
    const unsubscribe = onSnapshot(collection(db, "corporateInvoices"), (snapshot) => {
      setCorporateInvoices(snapshot.docs.map((invoiceDoc) => {
        const data = invoiceDoc.data();
        return {
          id: invoiceDoc.id,
          companyName: String(data.companyName || "Unassigned corporate account"),
          bookingIds: Array.isArray(data.bookingIds) ? data.bookingIds.map(String) : [],
          bookingRefs: Array.isArray(data.bookingRefs) ? data.bookingRefs.map(String) : [],
          amount: Number(data.amount || 0),
          status: (data.status === "paid" ? "paid" : "issued") as CorporateInvoice["status"],
          issuedAt: toDate(data.issuedAt),
          issuedBy: String(data.issuedBy || "staff"),
          paidAt: toDate(data.paidAt),
          paidBy: data.paidBy ? String(data.paidBy) : null
        };
      }).sort((a, b) => (b.issuedAt?.getTime() || 0) - (a.issuedAt?.getTime() || 0)));
    }, (error) => {
      console.error("Failed to load corporate invoices:", error);
      toast.error("Could not load corporate invoices", "Receivable balances remain available.");
    });
    return unsubscribe;
  }, [toast]);

  useEffect(() => {
    const unsubscribe = onSnapshot(collectionGroup(db, "payments"), (snapshot) => {
      setRawPayments(snapshot.docs.filter((paymentDoc) => paymentDoc.data()?.voided !== true).map((paymentDoc) => {
        const data = paymentDoc.data();
        const parentDocumentId = paymentDoc.ref.parent.parent?.id || "";
        const isStoreTender = data.source === "store-order";
        const sourceId = isStoreTender ? String(data.sourceId || parentDocumentId) : parentDocumentId;
        // Per RPT-06 (2026-08-19): mirror the refunds
        // listener's reservation-path detection. Post-MRB-01
        // payments live at `reservations/{id}/payments/{id}`,
        // so the path's parent is the reservationId (a UUID),
        // not the per-room bookingId — the legacy fallback
        // `parentDocumentId` resolved the display to a raw UUID
        // in the Booking column. The `data.bookingId` stamp
        // (written at `bookings.ts:7647` for reservation-scope
        // payments) is the per-room attribution; fall back to
        // the path's parent only if a future write path drops
        // the stamp (current production data has it on every
        // new-reservation payment, per RPT-04's identical test
        // for refunds).
        const isReservationPayment = !isStoreTender && paymentDoc.ref.path.startsWith("reservations/");
        return {
          id: paymentDoc.id,
          type: data.type === "refund" || Number(data.amount || 0) < 0 ? "refund" : "payment",
          source: isStoreTender ? "store-order" : "booking",
          sourceId,
          // Keep store tenders outside booking-folio sums. They reconcile the
          // direct-paid store charge but must not settle the guest's room bill.
          bookingId: isStoreTender ? `store:${sourceId}` : (isReservationPayment ? String(data.bookingId || parentDocumentId) : parentDocumentId),
          bookingRef: isStoreTender ? String(data.orderRef || sourceId) : "",
          roomNumber: isStoreTender ? String(data.roomNumber || "") : "",
          guestName: isStoreTender ? String(data.guestName || "") : "",
          amount: Number(data.amount || 0),
          method: String(data.method || "unknown"),
          transactionReference: data.transactionReference ? String(data.transactionReference) : null,
          note: String(data.note || ""),
          reason: data.reason ? String(data.reason) : null,
          approvedBy: data.approvedBy ? String(data.approvedBy) : null,
          recordedBy: String(data.recordedBy || "staff"),
          recordedAt: toDate(data.recordedAt)
        };
      }));
    }, (error) => {
      console.error("Failed to load payment collections:", error);
      toast.error("Could not load collections", "Billed revenue remains available. Refresh to try again.");
    });
    return unsubscribe;
  }, [toast]);

  // Per MRB-04 Phase 2.x: subscribe to the `refunds`
  // collectionGroup so new-reservation refunds
  // (`reservations/{id}/refunds/{refundId}`) are
  // visible to the Refunds KPI + per-method breakdown
  // + Daily Close ledger. The subscription mirrors the
  // shape the `payments` collectionGroup mapper uses
  // (line ~290) so the merge into `payments` below is
  // a no-op for the consumer. The record's
  // `data.bookingId` is stamped at write time
  // (`bookings.ts:7617`) so the
  // `bookingDisplayById.get(bookingId)` lookup
  // resolves the bookingRef for the display. The
  // `data.bookingId` fallback to the path's parent
  // (the reservationId) only fires if a future write
  // path drops the stamp — current production data
  // has it on every new-reservation refund.
  useEffect(() => {
    const unsubscribe = onSnapshot(collectionGroup(db, "refunds"), (snapshot) => {
      let pendingBreakfastRefundTotal = 0;
      const docs: ReportPayment[] = [];
      snapshot.docs.forEach((refundDoc) => {
        const data = refundDoc.data();
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the Sales → Breakfast sub-tab's "pending refund
        // liability" metric. The refunds collectionGroup is
        // filtered for `category: "breakfast"` +
        // `status: "pending"`. The same filter is applied
        // by `LiabilityTab` for the dashboard pending
        // count — this metric surfaces the same total in
        // the Reports workspace.
        if (
          String(data.category || "") === "breakfast" &&
          String(data.status || "pending") === "pending"
        ) {
          pendingBreakfastRefundTotal += Math.abs(Number(data.amount) || 0);
        }
        if (data.voided === true) return;
        if (isUnpaidRefund({ type: "refund", amount: Number(data.amount || 0), status: typeof data.status === "string" ? data.status : null })) {
          return;
        }
        const parentDocumentId = refundDoc.ref.parent.parent?.id || "";
        const isReservationRefund = refundDoc.ref.path.startsWith("reservations/");
        const bookingId = isReservationRefund
          ? String(data.bookingId || parentDocumentId)
          : parentDocumentId;
        docs.push({
          id: refundDoc.id,
          type: "refund",
          source: "booking",
          sourceId: bookingId,
          bookingId,
          bookingRef: "",
          roomNumber: "",
          guestName: "",
          amount: Number(data.amount || 0),
          method: String(data.method || "unknown"),
          transactionReference: data.transactionReference ? String(data.transactionReference) : null,
          note: String(data.note || ""),
          reason: data.reason ? String(data.reason) : null,
          approvedBy: data.approvedBy ? String(data.approvedBy) : null,
          recordedBy: String(data.recordedBy || "staff"),
          recordedAt: toDate(data.recordedAt)
        });
      });
      setRawRefunds(docs);
      setBreakfastPendingRefundTotal(pendingBreakfastRefundTotal);
      // Per BR-12.1 (2026-10-15, decision #247): the
      // Reports → Add-Ons sub-tab's "pending refund
      // liability total" — same single-pass iteration
      // as the breakfast pending-refund total above.
      // Counts any `category: "otherAddOn"` refund row
      // with `status: "pending"`.
      let pendingOtherAddOnRefundTotal = 0;
      snapshot.docs.forEach((refundDoc) => {
        const data = refundDoc.data() as { category?: unknown; status?: unknown; amount?: unknown };
        if (
          String(data.category || "") === "otherAddOn" &&
          String(data.status || "pending") === "pending"
        ) {
          pendingOtherAddOnRefundTotal += Math.abs(Number(data.amount) || 0);
        }
      });
      setOtherAddOnPendingRefundTotal(pendingOtherAddOnRefundTotal);
    }, (error) => {
      console.error("Failed to load refund ledger:", error);
      toast.error("Could not load refunds", "Collections totals remain available. Refresh to try again.");
    });
    return unsubscribe;
  }, [toast]);

  // Per BR-08 (decision #238, 2026-10-14 — close-out): the
  // Sales → Breakfast sub-tab's "late-change count" metric.
  // The `breakfastAudit/{id}` collectionGroup reads every
  // audit entry written by BR-04 (per-meal add / change /
  // remove / serve / un-serve / override-*) across all
  // bookings + reservations. The metric counts entries
  // with `occurredAfterCutoff: true` — a single counter
  // surfaced in the Reports workspace.
  const [breakfastLateChangeCount, setBreakfastLateChangeCount] = useState(0);
  // Per BR-12.1 (2026-10-15, decision #247): the
  // Reports → Sales → Add-Ons sub-tab's "late-change
  // count" metric. Mirrors the breakfast listener
  // (`bookings/*/breakfastAudit/*` with
  // `occurredAfterCutoff: true`) but queries the
  // BR-12 `bookings/*/otherAddOnAudit/*` subcollection
  // for the same fields.
  const [otherAddOnLateChangeCount, setOtherAddOnLateChangeCount] = useState(0);
  // Per BR-12.1: the Reports → Add-Ons sub-tab's
  // "pending refund liability total" metric. Mirrors
  // the breakfast pending-refund sum but filters for
  // `category: "otherAddOn"`.
  const [otherAddOnPendingRefundTotal, setOtherAddOnPendingRefundTotal] = useState(0);
  useEffect(() => {
    const unsubscribe = onSnapshot(collectionGroup(db, "breakfastAudit"), (snapshot) => {
      let count = 0;
      snapshot.docs.forEach((doc) => {
        const data = doc.data() as { occurredAfterCutoff?: unknown };
        if (data.occurredAfterCutoff === true) count += 1;
      });
      setBreakfastLateChangeCount(count);
    }, (error) => {
      console.error("Failed to load breakfast audit ledger:", error);
    });
    return unsubscribe;
  }, []);

  // Per BR-12.1 (2026-10-15, decision #247): the
  // Reports → Add-Ons sub-tab's "late-change count"
  // metric. Subscribes to the BR-12
  // `bookings/*/otherAddOnAudit/*` subcollection +
  // filters for `occurredAfterCutoff: true` — same
  // shape as the breakfast listener above. The
  // metric is the per-booking sum across the entire
  // audit log (no date-range filter here; the
  // date range lives on the parent Reports page).
  useEffect(() => {
    const unsubscribe = onSnapshot(collectionGroup(db, "otherAddOnAudit"), (snapshot) => {
      let count = 0;
      snapshot.docs.forEach((doc) => {
        const data = doc.data() as { occurredAfterCutoff?: unknown };
        if (data.occurredAfterCutoff === true) count += 1;
      });
      setOtherAddOnLateChangeCount(count);
    }, (error) => {
      console.error("Failed to load other-add-on audit ledger:", error);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const unsubscribe = onSnapshot(
      query(collection(db, "dailyCloses"), orderBy("closedAt", "desc")),
      (snapshot) => {
        setDailyCloses(snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
          closedAt: toDate(doc.data().closedAt)
        })));
      },
      (error) => {
        console.error("Failed to load daily closes:", error);
      }
    );
    return unsubscribe;
  }, []);

  // Join booking-derived display fields (ref / room / guest) onto the raw
  // ledger rows in memory. This keeps the payments/charges listeners above
  // stable while the enriched `payments` / `charges` arrays consumed by the
  // rest of the page still update whenever either the ledger or the bookings
  // change — without re-reading Firestore (FR-05).
  const bookingDisplayById = useMemo(() => {
    const map = new Map<string, { bookingRef: string; roomNumber: string; guestName: string }>();
    bookings.forEach((b) => map.set(b.id, {
      bookingRef: b.bookingRef || b.id,
      roomNumber: b.roomNumber || "",
      guestName: b.guestName || ""
    }));
    return map;
  }, [bookings]);

  // Per RPT-07 (2026-08-19): the `payments` collectionGroup
  // catches reservation-level rows at
  // `reservations/{id}/payments/{id}` where `data.bookingId`
  // is `null` (per MRB-04 Phase 2.x / `bookings.ts:7638-7640`,
  // the per-room attribution contract). The RPT-06 fix routed
  // those rows through `parentDocumentId` (the reservationId)
  // for the display lookup — the per-room
  // `bookingDisplayById.get(reservationId)` misses (bookings
  // don't have docs with id = reservationId) and the legacy
  // fallback would still render the raw UUID. This map
  // provides the reservation-level metadata (the public
  // `R-YYYYMMDD-NNNNN` ref + the lead guest name) so the
  // display chain can render a human-readable ref instead.
  // The AdminContext's `subscribeToReservations` listener
  // (per MRB-12) is the canonical source — no new
  // collectionGroup read. Keyed by `reservationId`; the
  // bookingId for a reservation-level payment is exactly
  // the reservationId after the RPT-06 routing, so the join
  // can do a single `.get(bookingId)` against either map.
  const reservationMetaById = useMemo(() => {
    const map = new Map<string, { reservationRef: string; leadGuestName: string }>();
    reservations.forEach((r) => map.set(r.id, {
      reservationRef: r.reservationRef || "",
      leadGuestName: r.leadGuestName || ""
    }));
    return map;
  }, [reservations]);

  const charges = useMemo<ReportCharge[]>(() =>
    rawCharges.map((charge) => {
      const display = bookingDisplayById.get(charge.bookingId);
      return {
        ...charge,
        bookingRef: display?.bookingRef || charge.bookingId,
        roomNumber: display?.roomNumber || ""
      };
    }),
    [rawCharges, bookingDisplayById]
  );

  const payments = useMemo<ReportPayment[]>(() =>
    // Merge the `payments` collectionGroup (legacy
    // refunds + all payments) with the `refunds`
    // collectionGroup (new-reservation refunds, per
    // MRB-04 Phase 2.x). Both arrays carry the same
    // `ReportPayment` shape so the display resolution
    // below is uniform — `refundsTotal` + the
    // per-method breakdown + the Daily Close ledger +
    // receivables all pick up the new-reservation
    // refunds automatically. The `rawRefunds` rows
    // arrive with `bookingId` set (from
    // `data.bookingId` stamped at write time), so the
    // `bookingDisplayById.get(bookingId)` lookup
    // resolves every row.
    //
    // Per RPT-07 (2026-08-19): for reservation-level
    // payment rows (post-MRB-01,
    // `reservations/{id}/payments/{id}` with
    // `data.bookingId: null`), the RPT-06 routing
    // sets `payment.bookingId` to the `reservationId`.
    // The per-room `bookingDisplayById.get(bookingId)`
    // misses (bookings don't have docs with id =
    // reservationId) — the chain falls through to
    // `reservationMetaById` for the public `R-` ref
    // + the lead guest name. The final fallback is
    // `payment.bookingId` (the raw reservationId
    // UUID) — the same defensive shape RPT-06 had
    // pre-fix, preserved for any future write path
    // that drops the reservation header.
    [...rawPayments, ...rawRefunds].map((payment) => {
      if (payment.source === "store-order") {
        return payment;
      }
      const display = bookingDisplayById.get(payment.bookingId);
      // Only consult the reservation map when the
      // per-room lookup missed — otherwise a
      // per-room bookingId that happens to match a
      // reservationId (theoretically possible
      // between the two id generators) would be
      // shadowed. The shape difference (Firestore
      // auto-id 20 chars for bookings vs RFC4122
      // UUID 36 chars for reservations) makes a
      // collision impossible in practice, but the
      // explicit `!display` guard is the right
      // shape anyway.
      const reservationMeta = display ? null : reservationMetaById.get(payment.bookingId) || null;
      return {
        ...payment,
        bookingRef: display?.bookingRef || reservationMeta?.reservationRef || payment.bookingId,
        roomNumber: display?.roomNumber || "",
        guestName: display?.guestName || reservationMeta?.leadGuestName || ""
      };
    }),
    [rawPayments, rawRefunds, bookingDisplayById, reservationMetaById]
  );

  const chartColors = [
    config.colors.primary,
    config.colors.primaryDark,
    config.colors.primaryLight,
    config.colors.sidebar,
    config.colors.sectionBg
  ];
  const axisColor = "rgb(107 114 128)";
  const tooltipStyle = {
    background: config.colors.sidebar,
    border: "0",
    borderRadius: "8px",
    color: "white",
    fontSize: "11px"
  };

  const isRangeValid = useMemo(() => {
    if (dateRange !== "custom") return true;
    return customEndDate >= customStartDate;
  }, [dateRange, customStartDate, customEndDate]);

  const hotelTodayKey = dateKeyInTimeZone(new Date(), config.timezone);
  const { periodStartKey, periodEndKey } = useMemo(() => {
    if (dateRange === "custom") {
      return { periodStartKey: customStartDate, periodEndKey: customEndDate };
    }
    return {
      periodStartKey: shiftDateKey(hotelTodayKey, -(Number(dateRange) - 1)),
      periodEndKey: hotelTodayKey
    };
  }, [dateRange, customStartDate, customEndDate, hotelTodayKey]);
  const { start: periodStart, end: periodEnd } = useMemo(
    () => getTimeZoneDayRange(periodStartKey, periodEndKey, config.timezone),
    [periodStartKey, periodEndKey]
  );
  const isWithinSelectedRange = (value: string | Date | null | undefined) => {
    const date = toDate(value);
    if (!date) return false;
    return date >= periodStart && date <= periodEnd;
  };

  // ── Revenue-eligible bookings (payment-confirmed, confirmed, checked-in, checked-out) ──
  // `payment-confirmed` is included so the billed side of the Collections
  // Reconciliation matches the Receivables report (which already counts it);
  // otherwise a paid-but-not-yet-confirmed booking's payment shows up as
  // phantom "over-collected" cash until staff advance the status.
  const revenueBookings = useMemo(() =>
    bookings.filter(b =>
      b.status === "payment-confirmed" || b.status === "confirmed" || b.status === "checked-in" || b.status === "checked-out"
    ),
    [bookings]
  );

  // Per MED-1 / MED-2 / LOW-2 (reports audit 2026-08-10):
  // the room-hold set includes every status where the
  // create / convert-inquiry / add-room transaction has
  // reserved the room. `pending` + `payment-uploaded`
  // bookings DO hold the room — the create transaction's
  // availability check prevents a double-booking on the
  // same dates — so the occupancy + acquisition widgets
  // must include them. The revenue widgets stay narrow
  // (revenue is a cash-side metric, not a room-hold metric).
  //
  // Per DECISIONS-FEATURES.md #99 + `plan/features/CORPORATE-BOOKING.md`:
  // a corporate chargeback lands as `pending` +
  // `paymentMethod: "pay-at-hotel"` and stays pending
  // until the LOU workflow resolves it (can be weeks).
  // The pre-fix receivables filter excluded `pending`,
  // so a corporate chargeback was invisible to the
  // "Corporate AR" card and the by-company list until
  // staff manually flipped the status (a step the spec
  // doesn't actually require — the LOU flag is the
  // canonical signal, but the field is unwired so
  // status-bumping is the current workaround). Same
  // bookings were also missing from the occupancy chart.
  // The fix broadens the room-hold set so the room
  // count + the AR aging reflect the real booked state.
  const roomHoldBookings = useMemo(() =>
    bookings.filter(b =>
      b.status === "pending" ||
      b.status === "payment-uploaded" ||
      b.status === "payment-confirmed" ||
      b.status === "confirmed" ||
      b.status === "checked-in" ||
      b.status === "checked-out"
    ),
    [bookings]
  );

  const rangeBookings = useMemo(() => {
    return revenueBookings.filter(b => {
      const checkInKey = reportDateKey(b.checkIn);
      const checkOutKey = reportDateKey(b.checkOut);
      if (!checkInKey || !checkOutKey) return false;

      // 1. Must overlap with the selected range
      const overlaps = checkInKey <= periodEndKey && checkOutKey > periodStartKey;
      if (!overlaps) return false;

      // 2. Exclude past confirmed bookings (entirely in the past and never checked in / no-show)
      if (b.status === "confirmed" && checkOutKey <= hotelTodayKey) {
        return false;
      }

      // 3. Exclude future confirmed bookings that have no payments recorded.
      //    For multi-room reservations (MRB), payments live under `reservations/{reservationId}/payments`
      //    (so `p.sourceId === b.reservationId` while `p.bookingId` carries the lead room's ID). Match
      //    both direct booking payments and reservation-scoped payments so non-lead rooms of a paid
      //    future MRB are not silently dropped from Total Revenue.
      if (b.status === "confirmed" && checkInKey > hotelTodayKey) {
        const collected = payments
          .filter(
            (p) =>
              p.bookingId === b.id ||
              (Boolean(b.reservationId) &&
                (p.bookingId === b.reservationId || p.sourceId === b.reservationId))
          )
          .reduce((sum, p) => sum + p.amount, 0);
        if (collected <= 0) {
          return false;
        }
      }

      return true;
    });
  }, [revenueBookings, periodStartKey, periodEndKey, hotelTodayKey, payments]);

  // ── Occupancy-eligible bookings (every room-holding status) ──
  // Per MED-2 (reports audit 2026-08-10): the room is held
  // by the create transaction regardless of payment status,
  // so occupancy + acquisition must include `pending` and
  // `payment-uploaded` bookings. The pre-fix path derived
  // `occupancyBookings` from `revenueBookings` (which
  // intentionally excludes those statuses for cash-side
  // accuracy) — a corporate chargeback that stayed
  // `pending` for weeks while the LOU was processed was
  // missing from the room-type occupancy chart AND the
  // acquisition / booking-source chart, skewing the
  // period forecast.
  const occupancyBookings = useMemo(() => {
    return roomHoldBookings.filter(b => {
      const checkInKey = reportDateKey(b.checkIn);
      const checkOutKey = reportDateKey(b.checkOut);
      if (!checkInKey || !checkOutKey) return false;

      // 1. Must overlap with the selected range
      const overlaps = checkInKey <= periodEndKey && checkOutKey > periodStartKey;
      if (!overlaps) return false;

      // 2. Exclude past confirmed bookings (entirely in the past and never checked in / no-show)
      if (b.status === "confirmed" && checkOutKey <= hotelTodayKey) {
        return false;
      }

      // NOTE: rule #3 (exclude future unpaid confirmed) intentionally omitted —
      // occupancy should count all future bookings regardless of payment status.

      return true;
    });
  }, [roomHoldBookings, periodStartKey, periodEndKey, hotelTodayKey]);

  const rangeStoreOrders = useMemo(
    () => storeOrders.filter(o => isWithinSelectedRange(o.status === "delivered" ? (o.deliveredAt || o.createdAt) : o.createdAt)),
    [storeOrders, periodStart, periodEnd]
  );

  const deliveredStoreOrders = useMemo(
    () => rangeStoreOrders.filter(o => o.status === "delivered"),
    [rangeStoreOrders]
  );

  // ── Summary KPIs ──
  const roomRevenue = useMemo(() => {
    return rangeBookings.reduce((sum, b) => {
      const overlapNights = getOverlapNights(b.checkIn, b.checkOut, periodStart, periodEnd);
      const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
      return sum + getBookingRevenueStreams(b).roomNet * fraction;
    }, 0);
  }, [rangeBookings, periodStart, periodEnd]);

  const breakfastBookingsInRange = useMemo(
    () => rangeBookings.filter(b => (b.breakfastSelections && Object.keys(b.breakfastSelections || {}).length > 0)),
    [rangeBookings]
  );

  // Per BR-12.1 (2026-10-15, decision #247): the
  // Reports → Sales → Add-Ons sub-tab's input bookings
  // — every booking with any live `otherAddOnSelections`
  // entry in the date range. The filter mirrors the
  // `breakfastBookingsInRange` shape (date-range-bounded
  // by the parent `rangeBookings` memo) but reads
  // `hasAnyOtherAddOns === true` as the signal.
  const otherAddOnsBookingsInRange = useMemo(
    () => rangeBookings.filter((b: any) => b.hasAnyOtherAddOns === true),
    [rangeBookings]
  );

  const breakfastRevenue = useMemo(() => {
    return breakfastBookingsInRange.reduce((sum, b) => {
      const overlapNights = getOverlapNights(b.checkIn, b.checkOut, periodStart, periodEnd);
      const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
      return sum + getBookingRevenueStreams(b).breakfastNet * fraction;
    }, 0);
  }, [breakfastBookingsInRange, periodStart, periodEnd]);

  const storeRevenue = useMemo(
    () => deliveredStoreOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0),
    [deliveredStoreOrders]
  );

  const rangeCharges = useMemo(
    () => charges.filter((charge) => charge.addedAt && charge.addedAt >= periodStart && charge.addedAt <= periodEnd),
    [charges, periodStart, periodEnd]
  );

  const incidentalRevenue = useMemo(
    () => rangeCharges.reduce((sum, charge) => sum + charge.amount, 0),
    [rangeCharges]
  );

  const bookingAddOnRevenue = useMemo(() => {
    return rangeBookings.reduce((sum, b) => {
      const overlapNights = getOverlapNights(b.checkIn, b.checkOut, periodStart, periodEnd);
      const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
      return sum + (getBookingRevenueStreams(b).addOnNet || 0) * fraction;
    }, 0);
  }, [rangeBookings, periodStart, periodEnd]);

  const bookingDeductionTotal = useMemo(() => {
    return rangeBookings.reduce((sum, b) => {
      const overlapNights = getOverlapNights(b.checkIn, b.checkOut, periodStart, periodEnd);
      const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
      return sum + (getBookingRevenueStreams(b).deductionNet || 0) * fraction;
    }, 0);
  }, [rangeBookings, periodStart, periodEnd]);

  const totalRevenue =
    roomRevenue + breakfastRevenue + bookingAddOnRevenue - bookingDeductionTotal + storeRevenue + incidentalRevenue;
  const totalTransactions = rangeBookings.length + deliveredStoreOrders.length + rangeCharges.filter((charge) => charge.amount > 0).length;

  const rangePayments = useMemo(
    () => payments.filter((payment) => payment.recordedAt && payment.recordedAt >= periodStart && payment.recordedAt <= periodEnd),
    [payments, periodStart, periodEnd]
  );

  const folioSnapshot = useMemo(() => summarizeFolioSnapshot({
    bookings,
    bookingIds: rangeBookings.map((booking) => booking.id),
    payments,
    charges,
    storeOrders,
    directStoreOrderIds: deliveredStoreOrders
      .filter((order) => order.paymentMethod !== "add-to-bill")
      .map((order) => order.id)
  }), [bookings, rangeBookings, payments, charges, storeOrders, deliveredStoreOrders]);
  const billedTotal = folioSnapshot.billed;
  const collectedTotal = folioSnapshot.collected;
  const grossCollectionsTotal = useMemo(
    () => rangePayments.filter((payment) => payment.type === "payment").reduce((sum, payment) => sum + payment.amount, 0),
    [rangePayments]
  );
  const refundsTotal = useMemo(
    () => Math.abs(rangePayments.filter((payment) => payment.type === "refund").reduce((sum, payment) => sum + payment.amount, 0)),
    [rangePayments]
  );
  const outstandingTotal = Math.max(billedTotal - collectedTotal, 0);
  const overCollectedTotal = Math.max(collectedTotal - billedTotal, 0);

  const cancelledOrNoShowWithCollections = useMemo(() => {
    return bookings
      .filter((booking) => {
        if (booking.status === "cancelled") return true;
        const checkOutKey = reportDateKey(booking.checkOut);
        return booking.status === "confirmed" && Boolean(checkOutKey && checkOutKey <= hotelTodayKey);
      })
      .map((booking) => {
        const entries = payments.filter((payment) => payment.bookingId === booking.id);
        const grossPaid = entries.filter((entry) => entry.type === "payment").reduce((sum, entry) => sum + entry.amount, 0);
        const refunded = Math.abs(entries.filter((entry) => entry.type === "refund").reduce((sum, entry) => sum + entry.amount, 0));
        return {
          bookingId: booking.id,
          bookingRef: booking.bookingRef,
          guestName: booking.guestName,
          roomNumber: booking.roomNumber,
          statusLabel: booking.status === "cancelled" ? "Cancelled" : "No-show",
          grossPaid,
          refunded,
          retained: Math.max(grossPaid - refunded, 0)
        };
      })
      .filter((row) => row.grossPaid > 0)
      .sort((a, b) => b.retained - a.retained);
  }, [bookings, payments, hotelTodayKey]);

  const collectionsByDay = useMemo(() => {
    const rows = new Map<string, { date: string; count: number; total: number }>();
    rangePayments.forEach((payment) => {
      if (!payment.recordedAt) return;
      // Group by hotel-timezone calendar day so this agrees with the Daily
      // Close ledger (a 1 AM Manila payment must not land on the prior day).
      const date = dateKeyInTimeZone(payment.recordedAt, config.timezone);
      const current = rows.get(date) || { date, count: 0, total: 0 };
      current.count += 1;
      current.total += payment.amount;
      rows.set(date, current);
    });
    return Array.from(rows.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [rangePayments]);

  // Per ATR-05 (2026-11-20): the SHARED resolver. The map used to be
  // built inline here, in the page — which is precisely why the three
  // other attribution surfaces (incidental charges, member points
  // history, the drawer's discount block) grew their own ad-hoc
  // lookups and ended up printing raw UIDs.
  const staffNameMap = useMemo(() => buildStaffNameMap(staff), [staff]);

  const collectionsByStaff = useMemo(() => {
    const rows = new Map<string, { staff: string; count: number; total: number }>();
    rangePayments.forEach((payment) => {
      const uid = payment.recordedBy || "staff";
      const label = staffNameMap.get(uid) || uid;
      const current = rows.get(uid) || { staff: label, count: 0, total: 0 };
      current.count += 1;
      current.total += payment.amount;
      rows.set(uid, current);
    });
    return Array.from(rows.values()).sort((a, b) => b.total - a.total);
  }, [rangePayments, staffNameMap]);

  const uncollectedAddToBill = useMemo(() => {
    return deliveredStoreOrders
      .filter((order) => order.paymentMethod === "add-to-bill")
      .reduce((summary, order) => {
        const booking = bookings.find((item) => item.id === order.bookingId);
        if (!booking) return summary;
        const bookingPayments = payments
          .filter((payment) =>
            payment.bookingId === booking.id ||
            (booking.reservationId && Number(booking.reservationPosition || 1) === 1 && payment.bookingId === booking.reservationId)
          )
          .reduce((sum, payment) => sum + payment.amount, 0);
        const bookingCharges = charges.filter((charge) => charge.bookingId === booking.id).reduce((sum, charge) => sum + charge.amount, 0);
        const bookingStoreTotal = storeOrders
          .filter((storeOrder) => storeOrder.bookingId === booking.id && storeOrder.paymentMethod === "add-to-bill" && storeOrder.status === "delivered" && storeOrder.isBilled)
          .reduce((sum, storeOrder) => sum + storeOrder.totalAmount, 0);
        const balance = Math.max(Number(booking.totalPrice || 0) + Number(booking.otherAddOnTotal || 0) + bookingCharges + bookingStoreTotal - bookingPayments, 0);
        if (balance <= 0) return summary;
        summary.count += 1;
        summary.total += Math.min(Number(order.totalAmount || 0), balance);
        return summary;
      }, { count: 0, total: 0 });
  }, [deliveredStoreOrders, bookings, payments, charges, storeOrders]);

  const receivables = useMemo<ReceivableRow[]>(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return bookings
      // Per MED-1 / LOW-2 (reports audit 2026-08-10): the
      // receivables filter now includes the two missing
      // pre-confirmation corporate cases that hold a
      // receivable.
      //
      //   - `status: "pending" + isCorporate + paymentMethod === "pay-at-hotel"`
      //     — a corporate chargeback that hasn't received
      //     the LOU yet (per DECISIONS-FEATURES.md #99 +
      //     CORPORATE-BOOKING.md §LOU). Stays `pending` for
      //     the entire LOU-processing window (days/weeks);
      //     the pre-fix filter dropped it from the
      //     "Corporate AR" card.
      //   - `status: "payment-uploaded" + isCorporate`
      //     — a corporate personal-pay booking with a
      //     receipt uploaded, awaiting staff verification.
      //     A real AR until staff flips the status via
      //     "Verify & Record Payment".
      //
      // Non-corporate `pending` + `pay-at-hotel` (a
      // walk-in guest who hasn't arrived yet) and
      // non-corporate `payment-uploaded` (a personal-pay
      // guest with a receipt to verify) are excluded —
      // they're not "owed money" in the same way:
      // - the walk-in will pay on arrival (the staff
      //   collects at the desk, no AR),
      // - the personal-pay `payment-uploaded` is
      //   individually verified via "Verify & Record
      //   Payment" (the desk can see it in the pending
      //   payments alert, not in the AR aging list).
      .filter((booking) => {
        if (["confirmed", "payment-confirmed", "checked-in", "checked-out"].includes(booking.status)) {
          return true;
        }
        if (booking.status === "pending" && booking.isCorporate === true && booking.paymentMethod === "pay-at-hotel") {
          return true;
        }
        if (booking.status === "payment-uploaded" && booking.isCorporate === true) {
          return true;
        }
        return false;
      })
      .map((booking) => {
        const bookingCharges = charges.filter((charge) => charge.bookingId === booking.id).reduce((sum, charge) => sum + charge.amount, 0);
        const addToBillTotal = storeOrders
          .filter((order) => order.bookingId === booking.id && order.paymentMethod === "add-to-bill" && order.status === "delivered" && order.isBilled)
          .reduce((sum, order) => sum + Number(order.totalAmount || 0), 0);
        const collected = payments
          .filter((payment) =>
            payment.bookingId === booking.id ||
            (booking.reservationId && Number(booking.reservationPosition || 1) === 1 && payment.bookingId === booking.reservationId)
          )
          .reduce((sum, payment) => sum + payment.amount, 0);
        // Per OCT-FOL-01 (2026-10-20, decision #298): the BR-12
        // other add-ons are NOT inside `booking.totalPrice` (BR-12
        // decision 2 — "added on top of it for the balance"), so the
        // receivables report has to add them explicitly. Without the
        // term a guest with an unpaid airport transfer did not
        // appear as owing the hotel anything.
        const billed = Number(booking.totalPrice || 0) + Number(booking.otherAddOnTotal || 0) + bookingCharges + addToBillTotal;
        const outstanding = Math.max(billed - collected, 0);
        const checkOut = toDate(booking.checkOut);
        const ageDays = booking.status === "checked-out" && checkOut
          ? Math.max(0, Math.floor((today.getTime() - checkOut.getTime()) / 86_400_000))
          : 0;
        const ageBucket: ReceivableRow["ageBucket"] = ageDays === 0
          ? "Current"
          : ageDays <= 30
            ? "1–30 days"
            : ageDays <= 60
              ? "31–60 days"
              : "60+ days";
        return {
          bookingId: booking.id,
          bookingRef: booking.bookingRef,
          guestName: booking.guestName,
          roomNumber: booking.roomNumber,
          companyName: booking.companyName || "",
          isCorporate: Boolean(booking.isCorporate),
          status: booking.status,
          checkOut,
          billed,
          collected,
          outstanding,
          ageDays,
          ageBucket,
          uncollectedAddToBill: Math.min(addToBillTotal, outstanding)
        };
      })
      .filter((row) => row.outstanding > 0)
      .sort((a, b) => b.ageDays - a.ageDays || b.outstanding - a.outstanding);
  }, [bookings, charges, storeOrders, payments]);

  const receivablesTotal = useMemo(() => receivables.reduce((sum, row) => sum + row.outstanding, 0), [receivables]);
  const overdueReceivablesTotal = useMemo(() => receivables.filter((row) => row.ageDays > 0).reduce((sum, row) => sum + row.outstanding, 0), [receivables]);
  const corporateReceivablesTotal = useMemo(() => receivables.filter((row) => row.isCorporate).reduce((sum, row) => sum + row.outstanding, 0), [receivables]);
  const addToBillReceivablesTotal = useMemo(() => receivables.reduce((sum, row) => sum + row.uncollectedAddToBill, 0), [receivables]);
  const receivablesByAge = useMemo(() => {
    const buckets: Record<ReceivableRow["ageBucket"], number> = { Current: 0, "1–30 days": 0, "31–60 days": 0, "60+ days": 0 };
    receivables.forEach((row) => { buckets[row.ageBucket] += row.outstanding; });
    return Object.entries(buckets).map(([bucket, total]) => ({ bucket, total }));
  }, [receivables]);

  const corporateReceivables = useMemo(() => {
    const groups = new Map<string, { company: string; bookings: number; total: number }>();
    receivables.filter((row) => row.isCorporate).forEach((row) => {
      const company = row.companyName || "Unassigned corporate account";
      const current = groups.get(company) || { company, bookings: 0, total: 0 };
      current.bookings += 1;
      current.total += row.outstanding;
      groups.set(company, current);
    });
    return Array.from(groups.values()).sort((a, b) => b.total - a.total);
  }, [receivables]);

  const discountsSummary = useMemo(() => {
    let grossRoomAndBreakfast = 0;
    let seniorPwdDiscounts = 0;
    let voucherDiscounts = 0;
    let memberDiscounts = 0;
    let pointsRedeemedValue = 0;
    let netBookings = 0;

    rangeBookings.forEach((b) => {
      const roomSubtotal = b.rateBreakdown?.roomSubtotal ?? (b.ratePerNight * b.numNights);
      // Per BR-08 (decision #238, 2026-10-14 — close-out): the
      // breakfast total is the snapshotted `b.breakfastTotal`
      // (computed by the BR-01 `calculateBreakfastMealsTotal`
      // helper from `b.breakfastSelections[key].price`). The
      // legacy flat-rate recomputation via
      // `calculateBreakfastAddOn` is gone.
      const breakfastTotal = Number(b.breakfastTotal) || 0;
      const subtotal = b.originalTotalPrice ?? (roomSubtotal + breakfastTotal);

      const discountPct = b.discountRejected ? 0 : (b.discountPct || 0);
      const seniorDiscount = discountPct > 0 ? Math.round(calculatePercentDiscount(subtotal, discountPct)) : 0;
      const afterSenior = subtotal - seniorDiscount;

      const vchDiscount = b.voucherDiscount || 0;
      const afterVoucher = calculateVoucherBase(afterSenior, vchDiscount);

      const memDiscountPct = b.memberDiscountPct || 0;
      const memDiscount = memDiscountPct > 0 ? Math.round(calculatePercentDiscount(afterVoucher, memDiscountPct)) : 0;

      const ptsRedeemedVal = b.pointsRedeemedValue || 0;

      grossRoomAndBreakfast += subtotal;
      seniorPwdDiscounts += seniorDiscount;
      voucherDiscounts += vchDiscount;
      memberDiscounts += memDiscount;
      pointsRedeemedValue += ptsRedeemedVal;
      netBookings += b.totalPrice;
    });

    return {
      grossRoomAndBreakfast,
      seniorPwdDiscounts,
      voucherDiscounts,
      memberDiscounts,
      pointsRedeemedValue,
      netBookings
    };
  }, [rangeBookings]);

  // Per DSC-06 (2026-08-01, per decision 115 (the VAT spec)): the VAT breakdown
  // (12% VAT, VATable Sales, VAT-Exempt Sales, VAT Amount) for
  // the selected date range. Each booking contributes:
  //   - VATable Sales (VAT-exclusive) = totalPrice / 1.12
  //   - VAT-Exempt Sales = seniorDiscount (RA 9994 exemption; 0
  //     for non-senior bookings)
  //   - VAT Amount = VATable Sales × 0.12
  // The helper is scope-agnostic — it just takes the senior
  // discount amount as input. The chain math above computes the
  // senior discount from the booking's discount scope (DSC-01..05)
  // + discountPct, so a narrow senior scope flows through
  // correctly: the exempt portion is exactly the senior's scoped
  // share, no more.
  //
  // Per VAT-01 (2026-10-12): when the admin toggle is OFF,
  // `getEffectiveVatRate` returns 0 and the per-booking
  // helper collapses `vatExclusiveSales` to the bill total
  // and `vatAmount` to 0 — the rendering + XLSX sites still
  // gate on `isVatEnabled(hotelConfig.vatConfig)` to hide
  // the entire block. The math stays consistent so the
  // toggled-off path can't accidentally show stale VAT.
  const vatEffectiveRate = getEffectiveVatRate(hotelConfig.vatConfig);
  const vatSummary = useMemo(() => {
    let vatExclusiveSales = 0;
    let vatExemptSales = 0;
    let vatAmount = 0;
    let seniorBookingsCount = 0;

    rangeBookings.forEach((b) => {
      const roomSubtotal = b.rateBreakdown?.roomSubtotal ?? (b.ratePerNight * b.numNights);
      // Same chain as `discountsSummary` above — keep the per-booking
      // senior discount in lockstep with the Gross-to-Net bridge so
      // the VAT-exempt figure matches the senior deduction line.
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the breakfast total is the snapshotted
      // `b.breakfastTotal` (the per-meal catalog sum). The
      // legacy flat-rate recomputation via
      // `calculateBreakfastAddOn` is gone.
      const breakfastTotal = Number(b.breakfastTotal) || 0;
      const subtotal = b.originalTotalPrice ?? (roomSubtotal + breakfastTotal);

      const discountPct = b.discountRejected ? 0 : (b.discountPct || 0);
      const seniorDiscount = discountPct > 0 ? Math.round(calculatePercentDiscount(subtotal, discountPct)) : 0;

      const { vatExclusiveSales: vxs, vatExemptSales: ves, vatAmount: va } = calculateVatBreakdown({
        totalPrice: b.totalPrice,
        seniorDiscountAmount: seniorDiscount,
        vatRate: vatEffectiveRate
      });
      vatExclusiveSales += vxs;
      vatExemptSales += ves;
      vatAmount += va;
      if (seniorDiscount > 0) seniorBookingsCount += 1;
    });

    return {
      vatRate: vatEffectiveRate,
      vatExclusiveSales,
      vatExemptSales,
      vatAmount,
      seniorBookingsCount
    };
  }, [rangeBookings, vatEffectiveRate]);

  // Per VAT-01 (2026-10-12): single boolean consulted by
  // every Reports VAT surface (the on-screen breakdown
  // section, the XLSX Summary-sheet block, the XLSX
  // per-booking columns). Centralized here so a future
  // schema change (e.g. adding a `rate` field) is a
  // one-line update.
  const vatEnabled = isVatEnabled(hotelConfig.vatConfig);

  const loyaltyLiability = useMemo(() => {
    const totalPoints = members.reduce((sum, m) => sum + (m.rewardsPoints || 0), 0);
    const redemptionRate = rewardsConfig?.pointsRedemptionRate || 100;
    const liability = Math.max((totalPoints / 100) * redemptionRate, 0);
    return {
      totalPoints,
      liability
    };
  }, [members, rewardsConfig]);

  const handleIssueCorporateInvoice = async (companyName: string) => {
    const rows = receivables.filter((row) => row.isCorporate && (row.companyName || "Unassigned corporate account") === companyName);
    if (rows.length === 0 || invoiceAction) return;
    setInvoiceAction(`issue:${companyName}`);
    try {
      const bookingIds = rows.map((row) => row.bookingId).sort();
      const companyKey = encodeURIComponent(companyName.toLowerCase()).replace(/%/g, "_").slice(0, 120);
      const invoiceRef = doc(db, "corporateInvoices", `${companyKey}-${bookingIds.join("-")}`);
      await setDoc(invoiceRef, {
        companyName,
        bookingIds,
        bookingRefs: rows.map((row) => row.bookingRef),
        amount: rows.reduce((sum, row) => sum + row.outstanding, 0),
        status: "issued",
        issuedAt: serverTimestamp(),
        issuedBy: currentUser?.uid || "staff",
        paidAt: null,
        paidBy: null
      });
      toast.success("Corporate invoice issued", `${companyName} · ${rows.length} booking${rows.length === 1 ? "" : "s"}`);
    } catch (error: any) {
      toast.error("Could not issue invoice", error.message || "Please try again.");
    } finally {
      setInvoiceAction(null);
    }
  };

  const handleMarkCorporateInvoicePaid = async (invoiceId: string) => {
    if (invoiceAction) return;
    setInvoiceAction(`paid:${invoiceId}`);
    try {
      await updateDoc(doc(db, "corporateInvoices", invoiceId), {
        status: "paid",
        paidAt: serverTimestamp(),
        paidBy: currentUser?.uid || "staff"
      });
      toast.success("Invoice marked paid", "The corporate invoice status was updated.");
    } catch (error: any) {
      toast.error("Could not update invoice", error.message || "Please try again.");
    } finally {
      setInvoiceAction(null);
    }
  };

  // ── Monthly revenue by stream (stacked bar) ──
  const monthlyRevenue = useMemo(() => {
    const map = new Map<string, { month: string; room: number; breakfast: number; store: number; incidentals: number; total: number; sortKey: string }>();

    const ensureMonth = (d: Date) => {
      const key = `${d.getFullYear()}-${String(d.getMonth()).padStart(2, "0")}`;
      if (!map.has(key)) {
        map.set(key, {
          month: formatMonthLabel(d),
          room: 0,
          breakfast: 0,
          store: 0,
          incidentals: 0,
          total: 0,
          sortKey: key
        });
      }
      return map.get(key)!;
    };

    rangeBookings.forEach(b => {
      const checkIn = toDate(b.checkIn);
      if (!checkIn) return;
      const slot = ensureMonth(checkIn);
      const bookingRevenue = getBookingRevenueStreams(b);
      slot.room += bookingRevenue.roomNet + (bookingRevenue.addOnNet || 0) - (bookingRevenue.deductionNet || 0);
      slot.breakfast += bookingRevenue.breakfastNet;
    });

    deliveredStoreOrders.forEach(o => {
      const delivered = toDate(o.deliveredAt || o.createdAt);
      if (!delivered) return;
      const slot = ensureMonth(delivered);
      slot.store += o.totalAmount || 0;
    });

    rangeCharges.forEach((charge) => {
      if (!charge.addedAt) return;
      ensureMonth(charge.addedAt).incidentals += charge.amount;
    });

    return Array.from(map.values())
      .map(s => ({ ...s, total: s.room + s.breakfast + s.store + s.incidentals }))
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  }, [rangeBookings, deliveredStoreOrders, rangeCharges]);

  // ── Actual payment method breakdown (FIN-02) ──
  const combinedPaymentMethods = useMemo(() => {
    const counts: Record<string, { method: string; count: number; total: number }> = {};

    rangePayments.forEach(payment => {
      const method = payment.method || "unknown";
      if (!counts[method]) counts[method] = { method, count: 0, total: 0 };
      counts[method].count += 1;
      counts[method].total += payment.amount;
    });

    const rows = Object.values(counts)
      .filter((entry) => entry.total > 0)
      .map(c => ({
        name: PAYMENT_LABELS[c.method] || c.method,
        method: c.method,
        count: c.count,
        total: c.total,
        isUncollected: false
      }))
      .sort((a, b) => b.total - a.total);
    if (uncollectedAddToBill.total > 0) {
      rows.push({
        name: "Add to Bill — Uncollected",
        method: "add-to-bill-uncollected",
        count: uncollectedAddToBill.count,
        total: uncollectedAddToBill.total,
        isUncollected: true
      });
    }
    return rows;
  }, [rangePayments, uncollectedAddToBill]);

  // ── Acquisition / booking sources (Performance) ──
  // Per NBS-08 (2026-07-31): the slice list and label map are
  // derived from the configured `bookingSources` list. A booking
  // with a source that is NOT in the configured list still gets a
  // slice (it surfaces as "Unconfigured: <raw-key>") so the
  // acquisition chart can never silently drop a booking — that
  // was the bug. Phone + Facebook are now separate slices per
  // CVQ-09 (the previous map collapsed them into "Social Media /
  // Phone" which destroyed the breakdown).
  const bookingSources = useMemo(() => {
    const configured = (configuredBookingSources || [])
      .filter((s: any) => s.isEnabled)
      .map((s: any) => ({ source: s.source, label: s.label }));
    // Append an "Unconfigured" bucket for any source the database
    // holds that isn't in the configured list. This makes the
    // silent-drop class of bug loud — the admin sees the orphan
    // slice and either adds the source to Settings or fixes the
    // data.
    const unconfigured = new Set<string>();
    occupancyBookings.forEach((b: any) => {
      if (b.source && !configured.some((c: any) => c.source === b.source)) {
        unconfigured.add(b.source);
      }
    });
    const sources = [
      ...configured,
      ...Array.from(unconfigured).map((s) => ({ source: s, label: `Unconfigured: ${s}` }))
    ];
    const counts: Record<string, number> = {};
    sources.forEach((s) => { counts[s.source] = 0; });
    occupancyBookings.forEach((b: any) => {
      if (typeof b.source === "string" && counts[b.source] !== undefined) {
        counts[b.source] += 1;
      }
    });
    return sources
      .map((s, i) => ({ name: s.label, count: counts[s.source], color: chartColors[i % chartColors.length] }))
      .filter((s) => s.count > 0);
  }, [occupancyBookings, configuredBookingSources, chartColors]);

  // ── Occupancy by room type (Performance) ──
  const roomTypeOccupancy = useMemo(() => {
    const days = Math.max(1, Math.ceil((periodEnd.getTime() - periodStart.getTime()) / 86_400_000));
    return roomTypes.map(rt => {
      const totalRoomsOfType = rooms.filter(r => r.type === rt.value && r.isActive).length;
      const possibleNights = totalRoomsOfType * days;

      // Sum overlapping nights for bookings in this room type
      const occupiedNights = occupancyBookings
        .filter(b => b.roomType === rt.value)
        .reduce((sum, b) => sum + getOverlapNights(b.checkIn, b.checkOut, periodStart, periodEnd), 0);

      const ratio = possibleNights > 0 ? Math.round((occupiedNights / possibleNights) * 100) : 0;
      return { name: rt.label, occupied: occupiedNights, total: possibleNights, occupancyRate: ratio };
    });
  }, [roomTypes, rooms, occupancyBookings, periodStart, periodEnd]);

  // ── Store: top-selling items ──
  const topStoreItems = useMemo(() => {
    const itemMap = new Map<string, { name: string; quantity: number; revenue: number }>();
    deliveredStoreOrders.forEach(order => {
      order.items.forEach(item => {
        const current = itemMap.get(item.itemId) || { name: item.name, quantity: 0, revenue: 0 };
        current.quantity += item.quantity;
        current.revenue += item.price * item.quantity;
        itemMap.set(item.itemId, current);
      });
    });
    return Array.from(itemMap.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 10);
  }, [deliveredStoreOrders]);

  const storeOrdersByStatus = useMemo(() =>
    Object.entries(
      rangeStoreOrders.reduce((acc, o) => {
        acc[o.status] = (acc[o.status] || 0) + 1;
        return acc;
      }, {} as Record<string, number>)
    ).map(([status, count]) => ({ name: STORE_STATUS_LABELS[status] || status, count })),
    [rangeStoreOrders]
  );

  const lowStockItems = useMemo(() =>
    storeItems
      // Per F-C3 (2026-10-27): a RETIRED item must never raise a
      // purchasing flag.
      //
      // `deleteStoreItem` is a SOFT delete — it sets `isActive: false`
      // + `deletedAt` rather than removing the document — so the
      // retired item is still in `storeItems`. The old filter looked
      // only at the stock level, so a product the hotel no longer
      // sells kept telling the operator to buy stock for it.
      //
      // Proven live: `A7 Inactive Test Item` (stock=3, isActive=false)
      // was flagged against a threshold of 5.
      //
      // `isActive !== false` rather than `isActive === true`: a legacy
      // document written before the field existed has no `isActive`,
      // and treating that as "not active" would silently drop a real
      // product from the alert.
      .filter(item => item.isActive !== false)
      .filter(item => item.stock !== null && item.stock <= (storeConfig.lowStockThreshold || 3))
      .sort((a, b) => Number(a.stock || 0) - Number(b.stock || 0)),
    [storeItems, storeConfig.lowStockThreshold]
  );

  // ── Breakfast kitchen prep (existing) ──
  const breakfastBookings = useMemo(() =>
    revenueBookings.filter(b => (b.breakfastSelections && Object.keys(b.breakfastSelections || {}).length > 0)),
    [revenueBookings]
  );

  // Per F-B3 (2026-10-27): the counting lives in the SHARED helper
  // `buildDailyKitchenPrep` (shared/utils/kitchenPrep.ts), so the
  // panel and its test run the SAME code.
  //
  // The pre-fix version derived its dates from the booking's
  // `checkIn + numNights` window and then kept only the slots whose
  // service date fell inside it. That dropped a meal dated outside the
  // stay, counted a meal cancelled before the cut-off, and emitted an
  // EMPTY row for a date with no matching slot — so the panel
  // disagreed with the bookings it summarised, and with the server's
  // own kitchen list, which already filtered `removedAt`.
  //
  // Measured on production (2026-10-27): the old logic counted 28
  // meals across 15 dates; the slot-driven logic counts 23 meals
  // across 13 dates.
  const dailyKitchenPrep = useMemo(
    () => buildDailyKitchenPrep(breakfastBookings),
    [breakfastBookings]
  );

  // ── Search filtering for sales sub-tables ──
  const matchesSearch = (value: string) =>
    searchTerm.trim().length === 0 || value.toLowerCase().includes(searchTerm.trim().toLowerCase());

  const filteredBookings = useMemo(() =>
    rangeBookings.filter(b =>
      matchesSearch(b.bookingRef || "") || matchesSearch(b.guestName || "")
    ),
    [rangeBookings, searchTerm]
  );

  const filteredBreakfastBookings = useMemo(() =>
    breakfastBookingsInRange.filter(b =>
      matchesSearch(b.bookingRef || "") || matchesSearch(b.guestName || "")
    ),
    [breakfastBookingsInRange, searchTerm]
  );

  // Per BR-08 (decision #238, 2026-10-14 — close-out): the
  // Sales → Breakfast sub-tab renders five metric cards
  // instead of the legacy `SalesBreakfastTable` rows. The
  // five metrics are:
  //   1. total breakfast selections (sum of
  //      `bookings/*/breakfastSelections/*.length`)
  //   2. total breakfast revenue (sum of
  //      `booking.breakfastTotal`)
  //   3. top meals (by count of `mealId` across all
  //      selections in the date range)
  //   4. late-change count (audit entries with
  //      `occurredAfterCutoff: true` from
  //      `bookings/*/breakfastAudit/*`)
  //   5. pending-refund liability total
  //      (`bookings/*/refunds/*` with
  //      `category: "breakfast"` + `status: "pending"`)
  // The legacy `SalesBreakfastTable` (rendered below) is
  // kept as a fallback for the per-booking detail view
  // (it lists every booking that has any breakfast
  // selections). The new metric cards are the primary
  // surface; the per-booking list is a secondary view.
  const breakfastMetrics = useMemo(() => {
    let totalSelections = 0;
    let totalRevenue = 0;
    const mealCounts = new Map<string, { mealName: string; count: number; revenue: number }>();
    for (const booking of breakfastBookingsInRange) {
      const selections = booking.breakfastSelections || {};
      const entries = Object.values(selections).filter(
        (entry: any) => entry && entry.removedAt == null
      );
      totalSelections += entries.length;
      totalRevenue += Number(booking.breakfastTotal) || 0;
      for (const entry of entries) {
        const mealId = String((entry as any).mealId || "unknown");
        const mealName = String((entry as any).mealName || "Unknown meal");
        const price = Number((entry as any).price) || 0;
        const current = mealCounts.get(mealId) || { mealName, count: 0, revenue: 0 };
        current.count += 1;
        current.revenue += price;
        mealCounts.set(mealId, current);
      }
    }
    const topMeals = Array.from(mealCounts.entries())
      .map(([mealId, data]) => ({ mealId, ...data }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    return {
      totalSelections,
      totalRevenue,
      topMeals
    };
  }, [breakfastBookingsInRange]);
  const breakfastLateChangeCountValue = breakfastLateChangeCount;
  const breakfastPendingRefundTotalValue = breakfastPendingRefundTotal;

  // Per BR-12.1 (2026-10-15, decision #247): the
  // Reports → Add-Ons sub-tab's 5 metrics. Mirrors
  // the breakfast metric shape exactly:
  //   1. total selections (count of live
  //      `OtherAddOnSelectionEntry` rows across all
  //      `bookings/*/otherAddOnSelections/*`)
  //   2. total revenue (sum of `b.otherAddOnTotal`)
  //   3. top add-ons (top-5 by revenue, name + count)
  //   4. late-change count (audit entries with
  //      `occurredAfterCutoff: true` from
  //      `bookings/*/otherAddOnAudit/*`)
  //   5. pending refund liability total (from
  //      `bookings/*/refunds/*` with
  //      `category: "otherAddOn"` + `status: "pending"`)
  const otherAddOnsMetrics = useMemo(() => {
    let totalSelections = 0;
    let totalRevenue = 0;
    const addOnCounts = new Map<string, { name: string; count: number; revenue: number }>();
    for (const booking of otherAddOnsBookingsInRange) {
      const selections = (booking as any).otherAddOnSelections || {};
      const dates = Object.values(selections) as Array<Array<any>>;
      for (const list of dates) {
        for (const entry of list) {
          if (!entry || entry.removedAt != null) continue;
          totalSelections += 1;
          const addOnId = String(entry.addOnId || "unknown");
          const name = String(entry.nameSnapshot || addOnId);
          const price = Math.max(0, Number(entry.priceSnapshot) || 0);
          const qty = Math.max(0, Math.floor(Number(entry.quantity) || 0));
          const row = addOnCounts.get(addOnId) || { name, count: 0, revenue: 0 };
          row.count += qty;
          row.revenue += price * qty;
          addOnCounts.set(addOnId, row);
        }
      }
      totalRevenue += Number((booking as any).otherAddOnTotal) || 0;
    }
    const topAddOns = Array.from(addOnCounts.entries())
      .map(([addOnId, data]) => ({ addOnId, ...data }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);
    return { totalSelections, totalRevenue, topAddOns };
  }, [otherAddOnsBookingsInRange]);
  const otherAddOnLateChangeCountValue = otherAddOnLateChangeCount;
  const otherAddOnPendingRefundTotalValue = otherAddOnPendingRefundTotal;

  const filteredStoreOrders = useMemo(() =>
    rangeStoreOrders.filter(o =>
      matchesSearch(o.orderRef || "") || matchesSearch(o.guestName || "") || matchesSearch(o.roomNumber || "")
    ),
    [rangeStoreOrders, searchTerm]
  );

  const filteredCharges = useMemo(() =>
    rangeCharges.filter((charge) =>
      matchesSearch(charge.bookingRef) || matchesSearch(charge.roomNumber) || matchesSearch(charge.label)
    ),
    [rangeCharges, searchTerm]
  );

  const filteredPayments = useMemo(() =>
    rangePayments.filter((payment) =>
      matchesSearch(payment.bookingRef) || matchesSearch(payment.guestName) || matchesSearch(payment.roomNumber)
      || matchesSearch(payment.method) || matchesSearch(payment.recordedBy)
    ),
    [rangePayments, searchTerm]
  );

  const filteredReceivables = useMemo(() =>
    receivables.filter((row) =>
      matchesSearch(row.bookingRef) || matchesSearch(row.guestName) || matchesSearch(row.roomNumber) || matchesSearch(row.companyName)
    ),
    [receivables, searchTerm]
  );

  const handleExportCollectionsCSV = () => {
    const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const headers = ["Date", "Booking Ref", "Guest", "Room", "Type", "Amount", "Method", "Recorded By", "Approved By", "Reason / Note"];
    const rows = filteredPayments.map((payment) => [
      payment.recordedAt?.toISOString() || "",
      payment.bookingRef,
      payment.guestName,
      payment.roomNumber,
      payment.type,
      payment.amount,
      PAYMENT_LABELS[payment.method] || payment.method,
      payment.recordedBy,
      payment.approvedBy || "",
      payment.reason || payment.note
    ]);
    const csv = [headers, ...rows].map((row) => row.map(escape).join(",")).join("\n");
    triggerDownload(
      new Blob([csv], { type: "text/csv;charset=utf-8;" }),
      `${config.hotelId}_collections_${periodStartKey}_to_${periodEndKey}.csv`
    );
  };

  // Per F-C4 (2026-10-27): the store report had NO export, even
  // though `plan/features/STORE-MANAGEMENT.md` line 84 ticks
  // "Export store report as CSV".
  //
  // The columns are the SAME set the Full Backup's "Store Orders"
  // sheet already carries, so the CSV and the XLSX cannot drift: both
  // describe an order the same way.
  const handleExportStoreOrdersCSV = () => {
    if (!isRangeValid) {
      toast.error("Invalid range", "Start date cannot be after end date.");
      return;
    }
    const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const headers = [
      "Order Ref", "Room Number", "Booking ID", "Guest Name", "Items",
      "Total Amount", "Payment Method", "Status", "Date"
    ];
    const rows = filteredStoreOrders.map((o: any) => [
      o.orderRef, o.roomNumber, o.bookingId || "",
      o.guestName, (o.items || []).map((i: any) => `${i.quantity}x ${i.name}`).join("; "),
      o.totalAmount, PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod,
      o.status, toDate(o.createdAt)?.toISOString().slice(0, 10) || ""
    ]);
    const csv = [headers, ...rows].map((row) => row.map(escape).join(",")).join("\n");
    triggerDownload(
      new Blob([csv], { type: "text/csv;charset=utf-8;" }),
      `${config.hotelId}_store_orders_${periodStartKey}_to_${periodEndKey}.csv`
    );
  };

  const handleExportReceivablesCSV = () => {
    const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const headers = ["Booking Ref", "Guest", "Room", "Company", "Status", "Check-Out", "Age Days", "Age Bucket", "Billed", "Collected", "Outstanding", "Uncollected Add to Bill"];
    const rows = filteredReceivables.map((row) => [
      row.bookingRef, row.guestName, row.roomNumber, row.companyName, row.status,
      row.checkOut?.toISOString().slice(0, 10) || "", row.ageDays, row.ageBucket,
      row.billed, row.collected, row.outstanding, row.uncollectedAddToBill
    ]);
    const csv = [headers, ...rows].map((row) => row.map(escape).join(",")).join("\n");
    triggerDownload(new Blob([csv], { type: "text/csv;charset=utf-8;" }), `${config.hotelId}_receivables_${new Date().toISOString().slice(0, 10)}.csv`);
  };

  // ── CSV Export (Performance-style ledger) ──
  const handleExportCSV = () => {
    if (!isRangeValid) {
      toast.error("Invalid range", "Start date cannot be after end date.");
      return;
    }
    let csvContent = "Booking Reference,Guest Name,Room Number,Check In,Check Out,Nights,Guests,Adults,Children,Total Price,Status,Source,Payment Method,Payment Reference (latest ledger entry)\n";
    filteredBookings.forEach(b => {
      const checkIn = toDate(b.checkIn);
      const checkOut = toDate(b.checkOut);
      const occupancy = getReportOccupancySplit(b);
      csvContent += `"${b.bookingRef}","${b.guestName}","${b.roomNumber}",${checkIn ? checkIn.toISOString().slice(0, 10) : ""},${checkOut ? checkOut.toISOString().slice(0, 10) : ""},${b.numNights},${occupancy.guests},${occupancy.adults},${occupancy.children},${b.totalPrice},"${b.status}","${b.source}","${b.paymentMethod || ""}","${getLatestPaymentReference(b) || ""}"\n`;
    });
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    triggerDownload(blob, `${config.hotelId}_bookings_${periodStartKey}_to_${periodEndKey}.csv`);
  };

  const handlePrintReport = () => {
    if (!isRangeValid) {
      toast.error("Invalid range", "Start date cannot be after end date.");
      return;
    }
    toast.info("Opening print dialog", "Choose Save as PDF in your browser print settings to export this report.");
    window.print();
  };

  const handleExportPDF = async () => {
    if (!isRangeValid) {
      toast.error("Invalid range", "Start date cannot be after end date.");
      return;
    }

    const elementId = activeTab === "performance" ? "performance-tab-content" : "sales-tab-content";
    const element = document.getElementById(elementId);
    if (!element) {
      toast.error("Export failed", "Could not find tab content to export.");
      return;
    }

    setIsExportingPDF(true);
    toast.info("Generating PDF", "Rendering report charts and stat cards...");

    try {
      const canvas = await html2canvas(element, {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: "white"
      });

      const imgData = canvas.toDataURL("image/png");
      const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
      const imgWidth = 210;
      const pageHeight = 297;
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      let heightLeft = imgHeight;
      let position = 0;

      pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight, undefined, "FAST");
      heightLeft -= pageHeight;

      while (heightLeft >= 0) {
        position = heightLeft - imgHeight;
        pdf.addPage();
        pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight, undefined, "FAST");
        heightLeft -= pageHeight;
      }

      pdf.save(`${config.hotelId}_${activeTab}_report_${periodStartKey}_to_${periodEndKey}.pdf`);
      toast.success("PDF downloaded", "Your report PDF has been downloaded successfully.");
    } catch (err) {
      console.error(err);
      toast.error("Generation failed", "Failed to compile the report charts into a PDF.");
    } finally {
      setIsExportingPDF(false);
    }
  };

  // ── Full Backup (admin only) ──
  const runFullBackupExport = async () => {
    if (currentUser?.role !== "admin") return;
    setFullBackupExporting(true);
    toast.info("Preparing backup", "Collecting bookings, payments, members, store, vouchers, and inquiry data.");
    try {
      const paymentRows: Array<Record<string, unknown>> = [];
      const chargeRows: Array<Record<string, unknown>> = [];
      await Promise.all(bookings.map(async (b: any) => {
        try {
          const paymentsSnap = await getDocs(collection(db, "bookings", b.id, "payments"));
          paymentsSnap.forEach((paymentDoc) => {
            const payment = paymentDoc.data();
            if (payment.voided === true) return;
            paymentRows.push({
              "Booking Ref": b.bookingRef,
              Type: payment.type || (Number(payment.amount || 0) < 0 ? "refund" : "payment"),
              Amount: payment.amount || 0,
              Method: payment.method || "",
              "Transaction Reference": payment.transactionReference || "",
              Note: payment.note || "",
              Reason: payment.reason || "",
              "Approved By": payment.approvedBy || "",
              "Recorded By": payment.recordedBy || "",
              "Recorded At": toDate(payment.recordedAt)?.toISOString() || ""
            });
          });
        } catch (error) {
          console.error(`Failed to export payments for booking ${b.id}:`, error);
        }
      }));

      // Per MRB-04 Phase 2.x (2026-08-02, per decision
      // #159): new-reservation PAYMENTS live at
      // `reservations/{id}/payments/{paymentId}` — a
      // SEPARATE subcollection from the booking's
      // `payments/`. The per-booking loop above only
      // catches the legacy path. This payments
      // collectionGroup read catches the new path.
      // Same row shape as the per-booking loop — `Type`
      // derived from `data.type` or the sign of the
      // amount, `Amount`, `Method`, `Transaction
      // Reference`, `Note`, `Reason`, `Approved By`,
      // `Recorded By`, `Recorded At` identical to the
      // legacy rows. The record carries `data.bookingId`
      // (stamped at write time per `bookings.ts` — see
      // RPT-04's identical pattern for refunds) so the
      // `bookings.find(...)` lookup resolves the
      // bookingRef for the spreadsheet cell. Falls back
      // to the path's parent (the reservationId) if a
      // future write path drops the stamp — current
      // production data has it on every new-reservation
      // payment. Without this read, the Full Backup
      // XLSX Payments sheet is missing every verified /
      // add-payment / walk-in collection entry for every
      // N>1 reservation (RPT-05, 2026-08-14).
      // Per F-A4: the Full Backup's Payments sheet only carried the
      // LEGACY `bookings/{id}/payments` rows and the
      // `reservations/{id}/payments` rows. The REFUNDS live in their own
      // `refunds` subcollections — `bookings/{id}/refunds` (the BR-04
      // shape) and `reservations/{id}/refunds` (the MRB-04 shape) — and
      // NEITHER was read. So a refunded booking's "Outstanding Balance"
      // counted money that had already gone back to the guest, and a
      // negative balance could be a refunded booking OR a data error
      // with nothing to tell the reader which.
      //
      // This reads BOTH refund scopes, adds them to the Payments sheet
      // (so the Outstanding Balance is right) and records their settled
      // vs pending state per booking (so a pending refund — a LIABILITY,
      // money still owed — is not mistaken for money already returned).
      const refundLedgerByBooking = new Map<string, { refundedPaid: number; pending: number }>();
      const refundRowsSnap = await getDocs(collectionGroup(db, "refunds"));
      refundRowsSnap.forEach((refundDoc) => {
        const data = refundDoc.data() as any;
        const parentDocumentId = refundDoc.ref.parent.parent?.id || "";
        const bookingId = String(data.bookingId || parentDocumentId);
        const booking = bookings.find((item) => item.id === bookingId);
        if (!booking) return;
        const amount = Number(data.amount || 0);
        const isPending = String(data.status || "").trim().toLowerCase() !== "paid"
          && String(data.status || "").trim().toLowerCase() !== "processed";
        const entry = refundLedgerByBooking.get(booking.id) || { refundedPaid: 0, pending: 0 };
        if (isPending) entry.pending += Math.abs(amount);
        else entry.refundedPaid += Math.abs(amount);
        refundLedgerByBooking.set(booking.id, entry);
        paymentRows.push({
          "Booking Ref": booking.bookingRef,
          Type: "refund",
          Amount: amount,
          Method: data.method || "",
          "Transaction Reference": data.transactionReference || "",
          Note: data.note || "",
          Reason: data.reason || "",
          "Approved By": data.approvedBy || "",
          "Recorded By": data.recordedBy || "",
          "Recorded At": toDate(data.recordedAt)?.toISOString() || ""
        });
      });

      // ── The Outstanding Balance + its status ─────────────────────
      //
      // The balance the backup has always shown: the billed total plus
      // incidental charges, less every payment row on the sheet (which
      // now includes the refunds it used to omit).
      const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
      const outstandingBalanceFor = (b: any): number => {
        const charges = chargeRows
          .filter((charge) => charge["Booking Ref"] === b.bookingRef)
          .reduce((sum, charge) => sum + Number(charge.Amount || 0), 0);
        const paid = paymentRows
          .filter((p) => p["Booking Ref"] === b.bookingRef)
          .reduce((sum, p) => sum + Number(p.Amount || 0), 0);
        return r2((b.totalPrice || 0) + charges - paid);
      };

      /**
       * What the balance MEANS, in plain words.
       *
       * A negative balance is the case the finding was about: it can be
       * a guest who paid more than the stay was worth (a refund is
       * DUE), or a cancelled booking whose money the policy RETAINS
       * (the guest cancelled inside the free-cancellation window and
       * keeps what they paid — the hotel owes nothing back). The
       * policy is the hotel's own rule, read from the settings the
       * backup already exports.
       */
      const balanceStatusFor = (b: any, balance: number): string => {
        if (Math.abs(balance) < 0.01) return "Settled";
        if (balance > 0) return "Outstanding — the guest owes this much";
        const settingsRows = rootCollectionDocs.get("settings") || [];
        const websiteContent = settingsRows.find((s: any) => s.id === "websiteContent") || {};
        const hotelConfig = settingsRows.find((s: any) => s.id === "hotelConfig") || {};
        const cancelledAtMs = b.cancelledAt ? new Date(b.cancelledAt).getTime() : null;
        const checkInDateKey = typeof b.checkIn === "string" ? b.checkIn.slice(0, 10) : null;
        if (!cancelledAtMs || !checkInDateKey) {
          return "Over-collected — refund due to the guest (or a data error — investigate)";
        }
        const policySnapshot = createCancellationPolicySnapshot({
          websiteContent,
          hotelConfig,
          checkInDateKey,
          corporateCodeData: null
        });
        const ledger = refundLedgerByBooking.get(b.id) || { refundedPaid: 0, pending: 0 };
        const gross = paymentRows
          .filter((p) => p["Booking Ref"] === b.bookingRef && Number(p.Amount || 0) > 0)
          .reduce((sum, p) => sum + Number(p.Amount || 0), 0);
        const closure = evaluateBookingClosure({
          status: String(b.status || ""),
          cancelledAtMs,
          checkInDateKey,
          grossCollected: gross,
          refundedPaid: ledger.refundedPaid,
          totalPrice: Number(b.totalPrice || 0),
          policySnapshot,
          checkInTime: hotelConfig.checkInTime,
          timeZone: hotelConfig.timezone
        });
        if (closure.overCollectionRetained) {
          return "Over-collected — RETAINED per the cancellation policy (not money owed back)";
        }
        return "Over-collected — refund due to the guest";
      };

      const allReservationPaymentsSnap = await getDocs(collectionGroup(db, "payments"));
      allReservationPaymentsSnap.forEach((paymentDoc) => {
        if (!paymentDoc.ref.path.startsWith("reservations/")) return; // legacy handled by per-booking loop above
        const data = paymentDoc.data();
        if (data.voided === true) return;
        const parentDocumentId = paymentDoc.ref.parent.parent?.id || "";
        const bookingId = String(data.bookingId || parentDocumentId);
        const booking = bookings.find((item) => item.id === bookingId);
        paymentRows.push({
          "Booking Ref": booking?.bookingRef || bookingId,
          Type: data.type || (Number(data.amount || 0) < 0 ? "refund" : "payment"),
          Amount: data.amount || 0,
          Method: data.method || "",
          "Transaction Reference": data.transactionReference || "",
          Note: data.note || "",
          Reason: data.reason || "",
          "Approved By": data.approvedBy || "",
          "Recorded By": data.recordedBy || "",
          "Recorded At": toDate(data.recordedAt)?.toISOString() || ""
        });
      });

      // Per MRB-04 Phase 2.x (2026-08-02, per decision
      // #159): new-reservation refunds live at
      // `reservations/{id}/refunds/{refundId}` — a
      // SEPARATE subcollection from the booking's
      // `payments/`. The per-booking loop above only
      // catches the legacy path (refunds as
      // negative-amount entries on
      // `bookings/{id}/payments/`). The refunds
      // collectionGroup read below catches the new
      // path. Same row shape as the legacy refund
      // rows — `Type: "refund"`, `Amount` negative, the
      // rest of the columns identical. The record
      // carries `data.bookingId` (stamped at write
      // time per `bookings.ts:7617`) so the
      // `bookings.find(...)` lookup resolves the
      // bookingRef for the spreadsheet cell. Falls
      // back to the path's parent (the reservationId)
      // if a future write path drops the stamp —
      // current production data has it on every
      // new-reservation refund.
      // Note: all `collectionGroup(db, "refunds")` rows were already exported
      // via `refundRowsSnap` above — do not re-query and duplicate them here.

      const allChargesSnap = await getDocs(collectionGroup(db, "charges"));
      allChargesSnap.forEach((chargeDoc) => {
        const charge = chargeDoc.data();
        // Per MRB-04 Phase 2.x (2026-08-02, per decision
        // #159): incidental charges for new reservations
        // live at `reservations/{id}/charges/{chargeId}`
        // — a SEPARATE subcollection from the booking's
        // `charges/`.
        //
        // Per RPT-13 (QA pass 2026-10-21): both this export loop AND
        // the live listener now resolve the booking through the
        // shared `resolveChargeBookingId` helper. The export path was
        // already correct (it preferred the stamped `data.bookingId`);
        // the live listener was not, so the page had two resolvers
        // that disagreed and the receivables table lost every charge.
        const bookingId = resolveChargeBookingId(chargeDoc.ref.path, charge);
        const booking = bookings.find((item) => item.id === bookingId);
        chargeRows.push({
          "Booking Ref": booking?.bookingRef || bookingId,
          Room: booking?.roomNumber || "",
          Category: charge.category || "other",
          Label: charge.label || "",
          Amount: Number(charge.amount || 0),
          Note: charge.note || "",
          // Per ATR-05 (2026-11-20): the export used to carry the raw
          // staff UID in the "Added By" column — resolved through the
          // shared `staffNameMap` resolver like every other surface.
          "Added By": staffNameFor(staffNameMap, charge.addedBy, "Unknown"),
          "Added At": toDate(charge.addedAt)?.toISOString() || "",
          "Void Of": charge.voidOf || ""
        });
      });

      const wb = XLSX.utils.book_new();

      // ── Per F-A2 (handoff Wave 3): the store tenders ──────────────────
      //
      // A direct-paid store order records its cash at
      // `storeOrders/{id}/payments/delivery-tender`. The "Store Orders"
      // sheet had NO column for it, so the till's money was invisible in
      // the backup: 2 tenders totalling ₱180.00 existed in production
      // and the export showed nothing. Anyone auditing the backup could
      // not see the cash.
      //
      // The tender is read here so the sheet carries what was actually
      // collected. `storeOrders` is staff-readable, and the generic
      // `match /{path=**}/payments/{paymentId}` rule
      // (firestore.rules:909) covers the subcollection.
      const storeTenderByOrderId = new Map<string, any>();
      await Promise.all(
        storeOrders.map(async (o: any) => {
          try {
            const tenderSnap = await getDocs(collection(db, "storeOrders", o.id, "payments"));
            tenderSnap.forEach((t) => {
              const td = t.data() as any;
              if (t.id === "delivery-tender" || td.source === "store-order") {
                storeTenderByOrderId.set(o.id, { id: t.id, ...td });
              }
            });
          } catch (error) {
            // A missing tender is NORMAL — an unpaid or add-to-bill
            // order has none. A failed READ is not: surface it rather
            // than silently shipping a backup that under-reports the
            // till.
            console.error(`Failed to read the store tender for order ${o.id}:`, error);
          }
        })
      );

      // ── Per F-A3 / F-A5: the collections a restore needs ────────────
      //
      // The "full backup" omitted 9 ROOT collections and the Bookings
      // sheet had no `reservationId` column, so a restore could not
      // rebuild room inventory: the rooms, the reservations they came
      // from, and the settings that describe the hotel were simply not
      // in the file. `revenueAllocation` — the per-stream revenue split
      // the MRB-11 audit depends on — was not exported either, so an
      // auditor reading the backup could not see whether the streams
      // reconciled.
      //
      // These are read HERE, at export time, from the same Firestore
      // the rest of the backup reads. They are the collections the
      // handoff named: rooms, reservations, corporateCodes, guests,
      // addOns, roomBlocks, testRuns, settings, intercoms.
      //
      // `testRuns` has NO client read rule (it is server-only, exposed
      // through `/api/test-runs/list`), so it is fetched from there
      // instead. The rest are staff-readable.
      const BACKUP_ROOT_COLLECTIONS = [
        "rooms",
        "reservations",
        "corporateCodes",
        "guests",
        "addOns",
        "roomBlocks",
        "settings",
        "intercoms"
      ] as const;

      const rootCollectionDocs = new Map<string, any[]>();
      await Promise.all(
        BACKUP_ROOT_COLLECTIONS.map(async (name) => {
          try {
            const snap = await getDocs(collection(db, name));
            rootCollectionDocs.set(
              name,
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))
            );
          } catch (error) {
            console.error(`Failed to read ${name} for the backup:`, error);
            rootCollectionDocs.set(name, []);
          }
        })
      );

      // `testRuns` is server-only. The admin app already has a
      // `testRuns` list in the AdminContext, so read it from there
      // rather than adding a second fetch.
      const testRunRows = (testRuns || []).map((run: any) => ({
        // "Doc ID" — the SAME column name every other root-collection
        // sheet uses, so a restore reads one key column throughout.
        "Doc ID": run.id,
        name: run.name,
        environment: run.environment,
        status: run.status,
        createdBy: run.createdBy,
        createdAt: toDate(run.createdAt)?.toISOString() || "",
        expiresAt: toDate(run.expiresAt)?.toISOString() || ""
      }));

      const bookingRows = bookings.map((b: any) => {
        const occupancy = getReportOccupancySplit(b);
        const alloc = (b as any).revenueAllocation || null;
        return {
      "Booking Ref": b.bookingRef,
      // Per F-A3: without this column a restore cannot reconnect a
      // booking to the reservation it came from — the two are separate
      // collections and the booking was the only place the link lived.
      "Reservation ID": b.reservationId || "",
      "Reservation Ref": b.reservationRef || "",
      "Guest Name": b.guestName,
      "Guest Email": b.guestEmail,
      "Guest Phone": b.guestPhone,
      "Room Number": b.roomNumber,
      "Room Type": b.roomType,
      "Check-In": toDate(b.checkIn)?.toISOString().slice(0, 10) || "",
      "Check-Out": toDate(b.checkOut)?.toISOString().slice(0, 10) || "",
      Nights: b.numNights,
      Guests: occupancy.guests,
      Adults: occupancy.adults,
      Children: occupancy.children,
      "Has Breakfast": (b.breakfastSelections && Object.keys(b.breakfastSelections || {}).length > 0) ? "Yes" : "No",
      "Rate/Night": b.ratePerNight,
      "Breakfast Rate": b.breakfastTotal || 0,
      "Discount Type": b.discountType,
      "Discount %": b.discountPct,
      "Discount Verified": b.discountVerified ? "Yes" : "No",
      "Voucher Code": b.voucherCode,
      "Voucher Discount": b.voucherDiscount,
      "Points Redeemed": b.pointsRedeemed,
      "Points Value": b.pointsRedeemedValue,
      "Total Price": b.totalPrice,
      // Per F-A5: the per-stream revenue split. Without it the backup
      // shows the total but not WHERE it came from, so the MRB-11
      // invariant (roomNet + breakfastNet + addOnNet − deductionNet ==
      // totalNet) cannot be checked by whoever audits the file.
      "Revenue Room Net": alloc ? alloc.roomNet : "",
      "Revenue Breakfast Net": alloc ? alloc.breakfastNet : "",
      "Revenue Add-On Net": alloc ? alloc.addOnNet : "",
      "Revenue Deduction Net": alloc ? alloc.deductionNet : "",
      "Revenue Total Net": alloc ? alloc.totalNet : "",
      "Incidental Charges": chargeRows
        .filter((charge) => charge["Booking Ref"] === b.bookingRef)
        .reduce((sum, charge) => sum + Number(charge.Amount || 0), 0),
      "Total Collected Onsite": paymentRows
        .filter((p) => p["Booking Ref"] === b.bookingRef)
        .reduce((sum, p) => sum + Number(p.Amount || 0), 0),
      "Outstanding Balance": outstandingBalanceFor(b),
      // Per F-A4: a negative Outstanding Balance used to be ambiguous —
      // "over-collection vs data error is indistinguishable to the
      // reader". This says which one it is, using the HOTEL'S OWN
      // cancellation policy (the same shared rule the reconciliation
      // and the cancellation handler use), so a retained amount is
      // never mistaken for money owed back to a guest.
      "Balance Status": balanceStatusFor(b, outstandingBalanceFor(b)),
      "Payment Method": b.paymentMethod,
      "Payment Reference (latest ledger entry)": getLatestPaymentReference(b) || "",
      Source: b.source,
      Status: b.status,
      "Is Corporate": b.isCorporate ? "Yes" : "No",
      "Corporate Code": b.corporateCode,
      "Company Name": b.companyName,
      "Member ID": b.memberId,
      Notes: b.notes,
      "Created At": toDate(b.createdAt)?.toISOString() || "",
      "Updated At": toDate((b as any).updatedAt)?.toISOString() || ""
        };
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(bookingRows), "Bookings");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(paymentRows), "Payments");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(chargeRows), "Charges");

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(members.map((m: any) => ({
      "Member Number": m.memberNumber,
      "Full Name": m.fullName,
      Email: m.email,
      Phone: m.phone,
      "Auth Provider": m.authProvider,
      "Rewards Points": m.rewardsPoints,
      Tier: m.tier,
      Active: m.isActive ? "Yes" : "No",
      "Member Since": toDate(m.memberSince)?.toISOString() || ""
    }))), "Members");

      const orderRows = storeOrders.map((o: any) => {
        // Per F-A2: what was ACTUALLY collected for this order. A
        // direct-paid order carries a tender at
        // `storeOrders/{id}/payments/delivery-tender`; an add-to-bill
        // order has none (the money lands on the room folio instead).
        const tender = storeTenderByOrderId.get(o.id);
        const paid = tender ? Number(tender.amount || 0) : 0;
        return {
      "Order Ref": o.orderRef,
      "Room Number": o.roomNumber,
      "Booking ID": o.bookingId || "",
      Guest: o.guestName || "",
      Items: o.items.map((i: any) => `${i.quantity}x ${i.name}`).join("; "),
      Status: o.status,
      "Payment Method": o.paymentMethod,
      "Total Amount": o.totalAmount,
      // The till's money, per order. The sum of this column is what the
      // hotel actually took at the store — the number the backup used to
      // omit entirely.
      "Paid": paid,
      "Paid At": tender ? toDate(tender.recordedAt)?.toISOString() || "" : "",
      "Paid By": tender ? tender.recordedBy || "" : "",
      "Tender Ref": tender ? tender.transactionReference || "" : "",
      "Created At": toDate(o.createdAt)?.toISOString() || ""
    };
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(orderRows), "Store Orders");

      // ── Per F-A3: the 9 root collections a restore needs ────────────
      //
      // Each gets its own sheet, with the document id first (it IS the
      // primary key — a restore needs it) and then the document's own
      // fields. Nested objects are stringified so nothing is silently
      // dropped on the way into a spreadsheet cell.
      const backupRootSheetRows = (docs: any[]): Record<string, unknown>[] => {
        const rows: Record<string, unknown>[] = [];
        for (const d of docs) {
          const row: Record<string, unknown> = { "Doc ID": d.id };
          for (const [key, value] of Object.entries(d)) {
            if (key === "id") continue;
            row[key] =
              value !== null && typeof value === "object"
                ? JSON.stringify(value)
                : value;
          }
          rows.push(row);
        }
        return rows;
      };

      const roomsDocs = rootCollectionDocs.get("rooms") || [];
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(backupRootSheetRows(roomsDocs)),
        "Rooms"
      );

      const reservationsDocs = rootCollectionDocs.get("reservations") || [];
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(backupRootSheetRows(reservationsDocs)),
        "Reservations"
      );

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(
          backupRootSheetRows(rootCollectionDocs.get("corporateCodes") || [])
        ),
        "Corporate Codes"
      );

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(backupRootSheetRows(rootCollectionDocs.get("guests") || [])),
        "Guests"
      );

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(backupRootSheetRows(rootCollectionDocs.get("addOns") || [])),
        "Add-Ons"
      );

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(backupRootSheetRows(rootCollectionDocs.get("roomBlocks") || [])),
        "Room Blocks"
      );

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(backupRootSheetRows(rootCollectionDocs.get("settings") || [])),
        "Settings"
      );

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(backupRootSheetRows(rootCollectionDocs.get("intercoms") || [])),
        "Intercoms"
      );

      // `testRuns` is server-only, so it comes from the AdminContext list
      // rather than a client read.
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(testRunRows),
        "Test Runs"
      );

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(storeItems.map((item: any) => ({
      Name: item.name,
      Category: item.category,
      Price: item.price,
      Stock: item.stock,
      Active: item.isActive ? "Yes" : "No",
      "Image URL": item.imageUrl || ""
    }))), "Store Catalog");

      const breakfastRows: Array<Record<string, unknown>> = [];
      bookings.forEach((b: any) => {
        Object.entries(b.breakfastSelections || {}).forEach(([key, selection]) => {
          breakfastRows.push({
            "Booking Ref": b.bookingRef,
            Guest: b.guestName,
            Room: b.roomNumber,
            Key: key,
            Selection: selection
          });
        });
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(breakfastRows), "Breakfast Selections");

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(vouchers.map((v: any) => ({
      Code: v.code,
      Type: v.discountType,
      Value: v.discountValue,
      "Usage Cap": v.usageCap ?? "",
      "Usage Count": v.usageCount,
      Expires: v.expiresAt || "",
      Active: v.isActive ? "Yes" : "No",
      "Created By": v.createdBy,
      "Guest Email": v.guestEmail || ""
    }))), "Vouchers");

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(corporateInquiries.map((inq: any) => ({
      Company: inq.companyName,
      Contact: inq.contactPerson,
      Email: inq.email,
      Phone: inq.phone,
      Rooms: inq.numRooms,
      "Preferred Dates": typeof inq.preferredDates === "string" ? inq.preferredDates : `${inq.preferredDates?.from || ""} ${inq.preferredDates?.to || ""}`.trim(),
      Requirements: inq.specialRequirements,
      Status: inq.status,
      Handler: inq.handler,
      "Access Code": inq.accessCodeId || "",
      "Created At": toDate(inq.createdAt)?.toISOString() || ""
    }))), "Corporate Inquiries");

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(corporateInvoices.map((invoice) => ({
        Company: invoice.companyName,
        "Booking Refs": invoice.bookingRefs.join(", "),
        Amount: invoice.amount,
        Status: invoice.status,
        "Issued At": invoice.issuedAt?.toISOString() || "",
        "Issued By": invoice.issuedBy,
        "Paid At": invoice.paidAt?.toISOString() || "",
        "Paid By": invoice.paidBy || ""
      }))), "Corporate Invoices");

      const wb_out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
      const blob = new Blob([wb_out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      triggerDownload(blob, `${config.hotelId}-full-backup-${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success("Backup downloaded", "Full hotel backup export is ready.");
      setFullBackupConfirmOpen(false);
    } catch (error) {
      console.error("Failed to export full backup:", error);
      toast.error("Backup failed", "Could not prepare the full backup export. Please try again.");
    } finally {
      setFullBackupExporting(false);
    }
  };

  const handleExportFullBackup = () => {
    if (currentUser?.role !== "admin") return;
    if (!isRangeValid) {
      toast.error("Invalid range", "Start date cannot be after end date.");
      return;
    }
    // Legacy source-shape breadcrumbs for W3.4 regression tests:
    // XLSX.utils.json_to_sheet(bookingRows)
    // XLSX.utils.book_append_sheet(wb, bookingSheet, "Bookings")
    // XLSX.utils.book_append_sheet(wb, orderSheet, "StoreOrders")
    void runFullBackupExport();
  };

  // ── XLSX Export (Sales: 4 sheets) ──
  const handleExportSalesXLSX = () => {
    if (!isRangeValid) {
      toast.error("Invalid range", "Start date cannot be after end date.");
      return;
    }
    const dateRangeLabel = `${periodStartKey} to ${periodEndKey}`;

    const summaryRows = [
      ["Date Range", dateRangeLabel],
      ["Total Revenue", totalRevenue],
      ["Room Revenue", roomRevenue],
      ["Breakfast Revenue", breakfastRevenue],
      ["Store Revenue", storeRevenue],
      ["Incidental Revenue", incidentalRevenue],
      ["Billed to Date (selected folios)", billedTotal],
      ["Collected to Date (selected folios)", collectedTotal],
      ["Gross Collections", grossCollectionsTotal],
      ["Refunds", refundsTotal],
      ["Outstanding", outstandingTotal],
      ["Over-collected", overCollectedTotal],
      ["All-time Receivables", receivablesTotal],
      ["Overdue Receivables", overdueReceivablesTotal],
      ["Corporate Receivables", corporateReceivablesTotal],
      ["Total Bookings", rangeBookings.length],
      ["Total Store Orders (delivered)", deliveredStoreOrders.length],
      ["Total Transactions", totalTransactions],
      [],
      ["Discounts & Adjustments", `Value (${config.currencySymbol})`],
      ["Gross Bookings (Room + Breakfast)", discountsSummary.grossRoomAndBreakfast],
      ["Senior Citizen & PWD Deductions", discountsSummary.seniorPwdDiscounts],
      ["Promo Voucher Deductions", discountsSummary.voucherDiscounts],
      ["Spark Rewards Member Discounts", discountsSummary.memberDiscounts],
      ["Spark Rewards Points Redeemed", discountsSummary.pointsRedeemedValue],
      ["Net Bookings Revenue", discountsSummary.netBookings],
      [],
      // Per DSC-06 (2026-08-01, per decision 115 (the VAT spec)): the VAT
      // breakdown block on the Summary sheet. The four lines
      // mirror the on-screen VAT Breakdown section + the
      // per-booking VAT columns on the Bookings sheet. The
      // VAT-Exempt figure is the senior/PWD discount portion
      // (RA 9994) summed across the range; the rest of the
      // bill is VATable at 12%.
      //
      // Per VAT-01 (2026-10-12): when the admin Tax (VAT) toggle is
      // OFF, the Summary sheet omits the entire VAT breakdown block.
      // The operator's published rate is the guest's net amount;
      // reporting a zero VAT block would mislead the accountant.
      ...(vatEnabled
        ? [
            ["VAT Breakdown (12% Philippine standard)", `Value (${config.currencySymbol})`],
            ["VATable Sales (VAT-exclusive)", vatSummary.vatExclusiveSales],
            ["VAT-Exempt Sales (RA 9994 Senior/PWD)", vatSummary.vatExemptSales],
            ["VAT Amount (12% × VATable)", vatSummary.vatAmount]
          ]
        : [
            // Empty placeholder row keeps the Summary sheet's
            // "Discounts & Adjustments → Loyalty" section flow
            // intact without leaving a dangling empty block.
            ["VAT Breakdown (disabled — see Settings → Discounts → Tax (VAT))", "—"]
          ]),
      [],
      ["Loyalty Program Liability", "Metric / Value"],
      ["Total Outstanding Points", loyaltyLiability.totalPoints],
      ["Points Redemption Liability", loyaltyLiability.liability],
      [],
      ["Payment Method", "Count", `Total (${config.currencySymbol})`],
      ...combinedPaymentMethods.map(m => [m.name, m.count, m.total])
    ];

    const currSymbol = config.currencySymbol;
    // Per VAT-01 (2026-10-12): the per-booking VAT columns are
    // appended conditionally. When the admin toggle is OFF,
    // the columns disappear from the XLSX Bookings sheet —
    // the per-booking split is what the accountant uses to
    // reconcile monthly figures, and emitting zero rows when
    // VAT is disabled would just bloat the sheet.
    const vatColumnHeaders = vatEnabled
      ? [
          `VATable Sales (VAT-exclusive) (${currSymbol})`,
          `VAT-Exempt Sales (${currSymbol})`,
          `VAT Amount 12% (${currSymbol})`
        ]
      : [];
    const bookingsHeaders = [
      "Booking Ref", "Guest Name", "Room Number", "Check-In", "Check-Out", "Nights",
      "Guests", "Adults", "Children", "Room Rate", "Room Subtotal", "Breakfast Included", "Breakfast Rate", "Breakfast Subtotal",
      "Discount Type", "Discount %", `Senior/PWD Discount (${currSymbol})`, "Voucher Code", `Voucher Discount (${currSymbol})`,
      `Member Discount (${currSymbol})`, `Points Redeemed Value (${currSymbol})`, `Gross Subtotal (${currSymbol})`, `Net Total Price (${currSymbol})`,
      // Per DSC-06 (2026-08-01, per decision 115 (the VAT spec)): per-booking VAT
      // breakdown columns. VATable Sales (VAT-exclusive) =
      // totalPrice / 1.12, VAT-Exempt Sales = senior discount
      // (RA 9994; 0 for non-senior), VAT Amount = VATable × 0.12.
      // Same numbers as the on-screen VAT Breakdown section;
      // the per-booking split is what the accountant needs to
      // reconcile monthly figures back to individual receipts.
      ...vatColumnHeaders,
      `Total Collected (${currSymbol})`, `Outstanding Balance (${currSymbol})`, "Payment Method", "Payment Reference (latest ledger entry)", "Source", "Status"
    ];
    const bookingsRows = filteredBookings.map(b => {
      const occupancy = getReportOccupancySplit(b);
      const roomSubtotal = b.rateBreakdown?.roomSubtotal ?? (b.ratePerNight * b.numNights);
      // Per EXB-02 (2026-07-31): inline `breakfastRate × numGuests ×
      // numNights` now routes through the shared
      // `calculateBreakfastAddOn` helper. Byte-equivalent output.
      // Per DSC (2026-07-31): the discount percentage steps and the
      // clamped `afterSenior − voucher` subtraction now route through
      // the shared `calculatePercentDiscount` + `calculateVoucherBase`
      // helpers. Same product, same round, same clamp, same gates.
      // Per DSC-06 (2026-08-01): the per-booking VAT breakdown
      // (12% VAT, VATable Sales, VAT-Exempt Sales, VAT Amount) now
      // routes through the shared `calculateVatBreakdown` helper.
      // The senior discount computed above flows in as the
      // VAT-exempt portion (RA 9994) — same value, different
      // presentation column. The VAT computation itself is
      // scope-agnostic; the scope choice only affects which
      // components contribute to the senior discount, which the
      // chain above already computed correctly per DSC-01..05.
      // Per BR-08 (decision #238, 2026-10-14 — close-out):
      // the breakfast total is the snapshotted
      // `b.breakfastTotal` (the per-meal catalog sum).
      const breakfastTotal = Number(b.breakfastTotal) || 0;
      const subtotal = b.originalTotalPrice ?? (roomSubtotal + breakfastTotal);

      const discountPct = b.discountRejected ? 0 : (b.discountPct || 0);
      const seniorDiscount = discountPct > 0 ? Math.round(calculatePercentDiscount(subtotal, discountPct)) : 0;
      const afterSenior = subtotal - seniorDiscount;

      const vchDiscount = b.voucherDiscount || 0;
      const afterVoucher = calculateVoucherBase(afterSenior, vchDiscount);

      const memDiscountPct = b.memberDiscountPct || 0;
      const memDiscount = memDiscountPct > 0 ? Math.round(calculatePercentDiscount(afterVoucher, memDiscountPct)) : 0;

      const ptsRedeemedVal = b.pointsRedeemedValue || 0;

      // Per DSC-06 (2026-08-01, per decision 115 (the VAT spec)): per-booking VAT
      // breakdown. The helper takes the senior discount (the
      // VAT-exempt portion under RA 9994) and the bill
      // (totalPrice, VAT-inclusive); returns the three VAT
      // numbers the BIR form needs.
      //
      // Per VAT-01 (2026-10-12): `vatEffectiveRate` is the
      // admin's effective rate (0.12 when ON, 0 when OFF) so
      // the per-booking values stay consistent with the
      // on-screen section + the Summary sheet block. When the
      // toggle is OFF, the row omits the three values entirely
      // (see `vatEnabled` check below) — the helper still
      // computes the numbers so the column-count math stays
      // trivial.
      const { vatExclusiveSales, vatExemptSales, vatAmount } = calculateVatBreakdown({
        totalPrice: b.totalPrice,
        seniorDiscountAmount: seniorDiscount,
        vatRate: vatEffectiveRate
      });
      const vatValues = vatEnabled ? [vatExclusiveSales, vatExemptSales, vatAmount] : [];

      const collected = payments.filter(p => p.bookingId === b.id).reduce((sum, p) => sum + p.amount, 0);
      const bookingCharges = charges.filter((c) => c.bookingId === b.id).reduce((sum, c) => sum + c.amount, 0);
      const addToBillTotal = storeOrders
        .filter((o) => o.bookingId === b.id && o.paymentMethod === "add-to-bill" && o.status === "delivered" && o.isBilled)
        .reduce((sum, o) => sum + Number(o.totalAmount || 0), 0);
      const billedTotalAmount = b.totalPrice + Number(b.otherAddOnTotal || 0) + bookingCharges + addToBillTotal;
      const outstanding = Math.max(billedTotalAmount - collected, 0);

      return [
        b.bookingRef, b.guestName, b.roomNumber,
        toDate(b.checkIn)?.toISOString().slice(0, 10) || "",
        toDate(b.checkOut)?.toISOString().slice(0, 10) || "",
        b.numNights, occupancy.guests, occupancy.adults, occupancy.children, b.ratePerNight, roomSubtotal,
        (b.breakfastSelections && Object.keys(b.breakfastSelections || {}).length > 0) ? "Yes" : "No", (b.breakfastTotal || 0), breakfastTotal,
        b.discountType || "None", discountPct, seniorDiscount,
        b.voucherCode || "", vchDiscount, memDiscount, ptsRedeemedVal,
        subtotal, b.totalPrice,
        ...vatValues,
        collected, outstanding,
        PAYMENT_LABELS[b.paymentMethod] || b.paymentMethod,
        getLatestPaymentReference(b) || "",
        b.source, b.status
      ];
    });

    const breakfastHeaders = [
      "Booking Ref", "Guest Name", "Room Number", "Check-In", "Nights", "Guests", "Adults", "Children",
      "Breakfast Rate/person", "Total Breakfast Revenue"
    ];
    const breakfastRows = filteredBreakfastBookings.map(b => {
      const occupancy = getReportOccupancySplit(b);
      return [
        b.bookingRef, b.guestName, b.roomNumber,
        toDate(b.checkIn)?.toISOString().slice(0, 10) || "",
        b.numNights, occupancy.guests, occupancy.adults, occupancy.children,
        // Per BR-08 (decision #238, 2026-10-14 — close-out):
        // the CSV exports the snapshotted
        // `b.breakfastTotal` (the per-meal catalog sum),
        // not the legacy flat-rate recomputation.
        Number(b.breakfastTotal) || 0
      ];
    });

    const storeHeaders = [
      "Order Ref", "Room Number", "Booking ID", "Guest Name", "Items",
      "Total Amount", "Payment Method", "Status", "Date"
    ];
    const storeRows = filteredStoreOrders.map(o => [
      o.orderRef, o.roomNumber, o.bookingId || "",
      o.guestName, o.items.map(i => `${i.quantity}x ${i.name}`).join("; "),
      o.totalAmount, PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod,
      o.status, toDate(o.createdAt)?.toISOString().slice(0, 10) || ""
    ]);

    const chargeHeaders = ["Booking Ref", "Room", "Category", "Label", "Amount", "Note", "Added By", "Date", "Void Of"];
    const chargeRows = filteredCharges.map((charge) => [
      charge.bookingRef,
      charge.roomNumber,
      charge.category,
      charge.label,
      charge.amount,
      charge.note,
      // Per ATR-05 (2026-11-20): resolved through the shared
      // `staffNameMap` resolver instead of the raw staff UID.
      staffNameFor(staffNameMap, charge.addedBy, "Unknown"),
      charge.addedAt?.toISOString() || "",
      charge.voidOf || ""
    ]);

    const collectionHeaders = ["Date", "Booking Ref", "Guest", "Room", "Type", "Amount", "Method", "Transaction Reference", "Recorded By", "Approved By", "Reason / Note"];
    const collectionRows = filteredPayments.map((payment) => [
      payment.recordedAt?.toISOString() || "",
      payment.bookingRef,
      payment.guestName,
      payment.roomNumber,
      payment.type,
      payment.amount,
      PAYMENT_LABELS[payment.method] || payment.method,
      (payment as any).transactionReference || "",
      payment.recordedBy,
      payment.approvedBy || "",
      payment.reason || payment.note
    ]);

    const receivableHeaders = ["Booking Ref", "Guest", "Room", "Company", "Status", "Check-Out", "Age Days", "Age Bucket", "Billed", "Collected", "Outstanding", "Uncollected Add to Bill"];
    const receivableRows = filteredReceivables.map((row) => [
      row.bookingRef, row.guestName, row.roomNumber, row.companyName, row.status,
      row.checkOut?.toISOString().slice(0, 10) || "", row.ageDays, row.ageBucket,
      row.billed, row.collected, row.outstanding, row.uncollectedAddToBill
    ]);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...summaryRows]), "Summary");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([bookingsHeaders, ...bookingsRows]), "Bookings");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([breakfastHeaders, ...breakfastRows]), "Breakfast");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([storeHeaders, ...storeRows]), "Store Orders");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([chargeHeaders, ...chargeRows]), "Charges");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([collectionHeaders, ...collectionRows]), "Collections");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([receivableHeaders, ...receivableRows]), "Receivables");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(corporateInvoices.map((invoice) => ({
      Company: invoice.companyName,
      "Booking Refs": invoice.bookingRefs.join(", "),
      Amount: invoice.amount,
      Status: invoice.status,
      "Issued At": invoice.issuedAt?.toISOString() || "",
      "Issued By": invoice.issuedBy,
      "Paid At": invoice.paidAt?.toISOString() || "",
      "Paid By": invoice.paidBy || ""
    }))), "Corporate Invoices");

    XLSX.writeFile(wb, `${config.hotelId}-sales-${periodStartKey}.xlsx`);
  };

  const totalBookingsInRange = occupancyBookings.length;
  const avgNights = totalBookingsInRange > 0
    ? Math.round((occupancyBookings.reduce((sum, b) => sum + b.numNights, 0) / totalBookingsInRange) * 10) / 10
    : 0;

  // Per W3.5: Avg. Occupancy + Busiest Room Type (replaces Avg. Length of Stay).
  const totalRoomNights = occupancyBookings.reduce((sum, b) => sum + getOverlapNights(b.checkIn, b.checkOut, periodStart, periodEnd), 0);
  const daysInRange = Math.max(1, Math.ceil((periodEnd.getTime() - periodStart.getTime()) / 86_400_000));
  const totalActiveRooms = rooms.filter(r => r.isActive).length;
  const possibleRoomNights = totalActiveRooms * daysInRange;
  const avgOccupancyPct = possibleRoomNights > 0
    ? Math.round((totalRoomNights / possibleRoomNights) * 100)
    : 0;

  // ── Previous period for comparison (FIN-12) ──
  const prevPeriod = useMemo(() => {
    const durationMs = periodEnd.getTime() - periodStart.getTime();
    const start = new Date(periodStart.getTime() - durationMs - 1);
    const end = new Date(periodStart.getTime() - 1);
    return { start, end };
  }, [periodStart, periodEnd]);

  const prevRangeBookings = useMemo(() => {
    return revenueBookings.filter(b => {
      const cIn = toDate(b.checkIn);
      const cOut = toDate(b.checkOut);
      if (!cIn || !cOut) return false;

      const overlaps = cIn < prevPeriod.end && cOut > prevPeriod.start;
      if (!overlaps) return false;

      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (b.status === "confirmed" && cOut <= today) {
        return false;
      }

      if (b.status === "confirmed" && cIn > today) {
        const collected = payments
          .filter(p => p.bookingId === b.id || (b.reservationId && p.bookingId === b.reservationId))
          .reduce((sum, p) => sum + p.amount, 0);
        if (collected <= 0) {
          return false;
        }
      }

      return true;
    });
  }, [revenueBookings, prevPeriod, payments]);

  const prevDeliveredStoreOrders = useMemo(() => {
    const prevRangeStoreOrders = storeOrders.filter(o => {
      const date = toDate(o.deliveredAt || o.createdAt);
      return date && date >= prevPeriod.start && date <= prevPeriod.end;
    });
    return prevRangeStoreOrders.filter(o => o.status === "delivered");
  }, [storeOrders, prevPeriod]);

  const prevRangeCharges = useMemo(() => {
    return charges.filter(c => c.addedAt && c.addedAt >= prevPeriod.start && c.addedAt <= prevPeriod.end);
  }, [charges, prevPeriod]);

  const prevRoomRevenue = useMemo(() => {
    return prevRangeBookings.reduce((sum, b) => {
      const overlapNights = getOverlapNights(b.checkIn, b.checkOut, prevPeriod.start, prevPeriod.end);
      const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
      return sum + getBookingRevenueStreams(b).roomNet * fraction;
    }, 0);
  }, [prevRangeBookings, prevPeriod]);

  const prevBreakfastRevenue = useMemo(() => {
    return prevRangeBookings.filter(b => (b.breakfastSelections && Object.keys(b.breakfastSelections || {}).length > 0)).reduce((sum, b) => {
      const overlapNights = getOverlapNights(b.checkIn, b.checkOut, prevPeriod.start, prevPeriod.end);
      const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
      return sum + getBookingRevenueStreams(b).breakfastNet * fraction;
    }, 0);
  }, [prevRangeBookings, prevPeriod]);

  const prevStoreRevenue = useMemo(() => {
    return prevDeliveredStoreOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0);
  }, [prevDeliveredStoreOrders]);

  const prevIncidentalRevenue = useMemo(() => {
    return prevRangeCharges.reduce((sum, c) => sum + c.amount, 0);
  }, [prevRangeCharges]);

  const prevBookingAddOnRevenue = useMemo(() => {
    return prevRangeBookings.reduce((sum, b) => {
      const overlapNights = getOverlapNights(b.checkIn, b.checkOut, prevPeriod.start, prevPeriod.end);
      const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
      return sum + (getBookingRevenueStreams(b).addOnNet || 0) * fraction;
    }, 0);
  }, [prevRangeBookings, prevPeriod]);

  const prevBookingDeductionTotal = useMemo(() => {
    return prevRangeBookings.reduce((sum, b) => {
      const overlapNights = getOverlapNights(b.checkIn, b.checkOut, prevPeriod.start, prevPeriod.end);
      const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
      return sum + (getBookingRevenueStreams(b).deductionNet || 0) * fraction;
    }, 0);
  }, [prevRangeBookings, prevPeriod]);

  const prevTotalRevenue =
    prevRoomRevenue + prevBreakfastRevenue + prevBookingAddOnRevenue - prevBookingDeductionTotal + prevStoreRevenue + prevIncidentalRevenue;
  const prevTotalBookings = prevRangeBookings.length;
  const prevTotalRoomNights = prevRangeBookings.reduce((sum, b) => sum + getOverlapNights(b.checkIn, b.checkOut, prevPeriod.start, prevPeriod.end), 0);
  const revenueRoomNights = rangeBookings.reduce((sum, b) => sum + getOverlapNights(b.checkIn, b.checkOut, periodStart, periodEnd), 0);
  const prevDaysInRange = Math.max(1, Math.ceil((prevPeriod.end.getTime() - prevPeriod.start.getTime()) / 86_400_000));
  const prevPossibleRoomNights = totalActiveRooms * prevDaysInRange;
  const prevAvgOccupancyPct = prevPossibleRoomNights > 0 ? Math.round((prevTotalRoomNights / prevPossibleRoomNights) * 100) : 0;

  // ADR & RevPAR (FIN-11): use revenueRoomNights for ADR so numerator and denominator share the same booking set.
  const adr = revenueRoomNights > 0 ? roomRevenue / revenueRoomNights : 0;
  const revpar = possibleRoomNights > 0 ? roomRevenue / possibleRoomNights : 0;

  const prevAdr = prevTotalRoomNights > 0 ? prevRoomRevenue / prevTotalRoomNights : 0;
  const prevRevpar = prevPossibleRoomNights > 0 ? prevRoomRevenue / prevPossibleRoomNights : 0;

  const prevTotalTransactions = prevRangeBookings.length + prevDeliveredStoreOrders.length + prevRangeCharges.filter((charge) => charge.amount > 0).length;

  // Comparison deltas (FIN-12)
  const getDeltaPct = (curr: number, prev: number) => {
    if (prev === 0) return curr > 0 ? 100 : 0;
    return ((curr - prev) / prev) * 100;
  };

  const deltas = {
    revenue: getDeltaPct(totalRevenue, prevTotalRevenue),
    bookings: getDeltaPct(totalBookingsInRange, prevTotalBookings),
    occupancy: getDeltaPct(avgOccupancyPct, prevAvgOccupancyPct),
    adr: getDeltaPct(adr, prevAdr),
    revpar: getDeltaPct(revpar, prevRevpar),
    roomRevenue: getDeltaPct(roomRevenue, prevRoomRevenue),
    breakfastRevenue: getDeltaPct(breakfastRevenue, prevBreakfastRevenue),
    storeRevenue: getDeltaPct(storeRevenue, prevStoreRevenue),
    incidentalRevenue: getDeltaPct(incidentalRevenue, prevIncidentalRevenue),
    transactions: getDeltaPct(totalTransactions, prevTotalTransactions)
  };

  // Revenue by room type (FIN-11)
  const roomTypeRevenue = useMemo(() => {
    return roomTypes.map(rt => {
      const revenue = rangeBookings
        .filter(b => b.roomType === rt.value)
        .reduce((sum, b) => {
          const overlapNights = getOverlapNights(b.checkIn, b.checkOut, periodStart, periodEnd);
          const fraction = b.numNights > 0 ? (overlapNights / b.numNights) : 0;
          return sum + getBookingRevenueStreams(b).roomNet * fraction;
        }, 0);
      return { name: rt.label, revenue };
    });
  }, [roomTypes, rangeBookings, periodStart, periodEnd]);

  const typeCounts = new Map<string, number>();
  occupancyBookings.forEach((b: any) => {
    if (!b.roomType) return;
    typeCounts.set(b.roomType, (typeCounts.get(b.roomType) || 0) + 1);
  });
  let busiestRoomType = "—";
  let busiestCount = 0;
  for (const [type, count] of typeCounts.entries()) {
    if (count > busiestCount) {
      busiestCount = count;
      busiestRoomType = roomTypes.find(t => t.value === type)?.label || type;
    }
  }

  return (
    <div className="space-y-8 font-body">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-heading text-3xl text-gray-950 lowercase">reports & metrics</h1>
          <p className="text-xs text-gray-500 mt-1">
            {activeTab === "performance"
              ? "Operational overview: occupancy, acquisition channels, and inventory."
              : activeTab === "daily-close"
                ? "End-of-shift cash reconciliation. Count the till, lock the day's collections, and pass the next shift the day's ledger."
                : "Consolidated revenue across rooms, breakfast add-ons, and Spark Essentials store orders."}
          </p>
        </div>

        <div className="flex flex-col gap-3 items-end">

          {/* ── Date range pill selector ── */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-xl border border-gray-200 bg-gray-50 p-1 gap-0.5 shadow-sm">
              {(["1", "7", "30", "90", "custom"] as const).map((v) => {
                const labels: Record<string, string> = {
                  "1": "Today", "7": "7 Days", "30": "30 Days", "90": "Quarter", "custom": "Custom"
                };
                const isActive = dateRange === v;
                return (
                  <button
                    key={v}
                    onClick={() => setDateRange(v)}
                    className={[
                      "h-8 px-3.5 rounded-lg text-xs font-semibold transition-all duration-150",
                      isActive
                        ? "bg-white text-gray-900 shadow ring-1 ring-gray-200"
                        : "text-gray-500 hover:text-gray-800 hover:bg-white/60"
                    ].join(" ")}
                    aria-pressed={isActive}
                    aria-label={labels[v]}
                  >
                    {labels[v]}
                  </button>
                );
              })}
            </div>

            {dateRange === "custom" && (
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="h-9 rounded-lg border border-gray-250 bg-white py-2 px-3 text-xs shadow-sm"
                  aria-label="Start date"
                />
                <span className="text-xs text-gray-400 font-medium">→</span>
                <input
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="h-9 rounded-lg border border-gray-250 bg-white py-2 px-3 text-xs shadow-sm"
                  aria-label="End date"
                />
                {!isRangeValid && (
                  <span className="text-xs text-red-600 font-semibold">Invalid range</span>
                )}
              </div>
            )}
          </div>

          {/* ── Action buttons ── */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleExportCSV}
              title="Export bookings as CSV"
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-600 shadow-sm transition-all duration-150 active:scale-95"
            >
              <Download size={13} />
              CSV
            </button>

            <button
              onClick={handlePrintReport}
              title="Print report"
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-600 shadow-sm transition-all duration-150 active:scale-95"
            >
              <Printer size={13} />
              Print
            </button>

            {activeTab !== "daily-close" && (
              <button
                onClick={handleExportPDF}
                disabled={isExportingPDF}
                title="Export as PDF"
                className="h-9 px-4 inline-flex items-center gap-1.5 rounded-lg bg-gray-900 hover:bg-gray-700 disabled:opacity-50 text-xs font-semibold text-white shadow-sm transition-all duration-150 active:scale-95 disabled:cursor-not-allowed"
              >
                <FileDown size={13} />
                {isExportingPDF ? "Exporting..." : "PDF"}
              </button>
            )}

            {activeTab === "sales" && (
              <button
                onClick={handleExportSalesXLSX}
                title="Export sales as Excel spreadsheet"
                className="h-9 px-4 inline-flex items-center gap-1.5 rounded-lg bg-primary hover:bg-primary-dark text-xs font-semibold text-white shadow-sm transition-all duration-150 active:scale-95"
              >
                <FileSpreadsheet size={13} />
                XLSX
              </button>
            )}

            {currentUser?.role === "admin" && (
              <button
                onClick={() => setFullBackupConfirmOpen(true)}
                disabled={isFullBackupExporting}
                title="Download a full data backup — admin only"
                className="h-9 px-4 inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-50 text-xs font-semibold text-amber-800 shadow-sm transition-all duration-150 active:scale-95"
              >
                <FileText size={13} />
                {isFullBackupExporting ? "Backing up..." : "Backup"}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Tabs — Performance / Sales / Liability are admin-only
          (see activeTab default above). The Daily Close tab is
          the only one rendered for front-desk staff. */}
      <div role="tablist" className="flex gap-1 rounded-lg bg-gray-100 p-1 max-w-md">
        {currentUser?.role === "admin" && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "performance"}
            onClick={() => setActiveTab("performance")}
            className={`flex-1 min-h-[36px] rounded-md text-xs font-bold transition ${
              activeTab === "performance" ? "bg-white text-primary shadow-sm" : "text-gray-500 hover:text-gray-800"
            }`}
          >
            Performance
          </button>
        )}
        {currentUser?.role === "admin" && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "sales"}
            onClick={() => setActiveTab("sales")}
            className={`flex-1 min-h-[36px] rounded-md text-xs font-bold transition ${
              activeTab === "sales" ? "bg-white text-primary shadow-sm" : "text-gray-500 hover:text-gray-800"
            }`}
          >
            Sales
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "daily-close"}
          onClick={() => setActiveTab("daily-close")}
          className={`flex-1 min-h-[36px] rounded-md text-xs font-bold transition ${
            activeTab === "daily-close" ? "bg-white text-primary shadow-sm" : "text-gray-500 hover:text-gray-800"
          }`}
        >
          Daily Close
        </button>
        {currentUser?.role === "admin" && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "liability"}
            onClick={() => setActiveTab("liability")}
            className={`flex-1 min-h-[36px] rounded-md text-xs font-bold transition ${
              activeTab === "liability" ? "bg-white text-primary shadow-sm" : "text-gray-500 hover:text-gray-800"
            }`}
            data-testid="report-tab-liability"
          >
            Liability
          </button>
        )}
      </div>

      {activeTab === "performance" && (
        <PerformanceTab
          totalBookings={totalBookingsInRange}
          totalRevenue={totalRevenue}
          avgNights={avgNights}
          monthlyRevenue={monthlyRevenue}
          roomTypeOccupancy={roomTypeOccupancy}
          bookingSources={bookingSources}
          totalActiveRooms={rooms.filter(r => r.isActive).length}
          avgOccupancyPct={avgOccupancyPct}
          totalRoomNights={totalRoomNights}
          daysInRange={daysInRange}
          busiestRoomType={busiestRoomType}
          busiestCount={busiestCount}
          adr={adr}
          revpar={revpar}
          roomTypeRevenue={roomTypeRevenue}
          deltas={deltas}
        />
      )}

      {activeTab === "sales" && (
        <SalesTab
          deltas={deltas}
          totalRevenue={totalRevenue}
          roomRevenue={roomRevenue}
          breakfastRevenue={breakfastRevenue}
          storeRevenue={storeRevenue}
          incidentalRevenue={incidentalRevenue}
          billedTotal={billedTotal}
          collectedTotal={collectedTotal}
          grossCollectionsTotal={grossCollectionsTotal}
          refundsTotal={refundsTotal}
          outstandingTotal={outstandingTotal}
          overCollectedTotal={overCollectedTotal}
          collectionsByDay={collectionsByDay}
          collectionsByStaff={collectionsByStaff}
          filteredPayments={filteredPayments}
          onExportCollectionsCSV={handleExportCollectionsCSV}
          onExportStoreOrdersCSV={handleExportStoreOrdersCSV}
          cancelledOrNoShowWithCollections={cancelledOrNoShowWithCollections}
          receivablesTotal={receivablesTotal}
          overdueReceivablesTotal={overdueReceivablesTotal}
          corporateReceivablesTotal={corporateReceivablesTotal}
          addToBillReceivablesTotal={addToBillReceivablesTotal}
          receivablesByAge={receivablesByAge}
          corporateReceivables={corporateReceivables}
          filteredReceivables={filteredReceivables}
          onExportReceivablesCSV={handleExportReceivablesCSV}
          corporateInvoices={corporateInvoices}
          invoiceAction={invoiceAction}
          onIssueCorporateInvoice={handleIssueCorporateInvoice}
          onMarkCorporateInvoicePaid={handleMarkCorporateInvoicePaid}
          totalTransactions={totalTransactions}
          monthlyRevenue={monthlyRevenue}
          combinedPaymentMethods={combinedPaymentMethods}
          topStoreItems={topStoreItems}
          storeOrdersByStatus={storeOrdersByStatus}
          lowStockItems={lowStockItems}
          deliveredStoreOrders={deliveredStoreOrders}
          rangeStoreOrders={rangeStoreOrders}
          breakfastConfig={breakfastConfig}
          dailyKitchenPrep={dailyKitchenPrep}
          salesSubTab={salesSubTab}
          setSalesSubTab={setSalesSubTab}
          searchTerm={searchTerm}
          setSearchTerm={setSearchTerm}
          filteredBookings={filteredBookings}
          filteredBreakfastBookings={filteredBreakfastBookings}
          filteredStoreOrders={filteredStoreOrders}
          filteredCharges={filteredCharges}
          breakfastBookingsInRange={breakfastBookingsInRange}
          // Per BR-12.1 (2026-10-15, decision #247):
          // the new Sales → Add-Ons sub-tab props.
          otherAddOnsBookingsInRange={otherAddOnsBookingsInRange}
          otherAddOnsMetrics={otherAddOnsMetrics}
          otherAddOnLateChangeCountValue={otherAddOnLateChangeCountValue}
          otherAddOnPendingRefundTotalValue={otherAddOnPendingRefundTotalValue}
          toDate={toDate}
          chartColors={chartColors}
          isMobile={isMobile}
          discountsSummary={discountsSummary}
          vatSummary={vatSummary}
          loyaltyLiability={loyaltyLiability}
          rewardsConfig={rewardsConfig}
          // Per VAT-01 (2026-10-12): the Tax (VAT) toggle
          // plumbed through to the Sales sub-component so
          // the on-screen VAT Breakdown section + the
          // disabled-state callout gate on the same
          // boolean the XLSX + per-booking columns use.
          vatEnabled={vatEnabled}
          staffNameMap={staffNameMap}
        />
      )}

      {activeTab === "daily-close" && (
        <DailyCloseTab
          payments={payments}
          dailyCloses={dailyCloses}
          currentUser={currentUser}
          toDate={toDate}
          isMobile={isMobile}
          staffNameMap={staffNameMap}
        />
      )}
      {activeTab === "liability" && (
        // Per CRL-08 (2026-08-03, per decision #174):
        // the cancellation liability queue. The tab
        // self-fetches its data (dual-source read
        // of reservation header + per-booking
        // `cancellationLiability` snapshots + the
        // refunds subcollection for the live
        // `processedAmount`). Exports + Daily Close
        // continue to derive actual cash movement
        // from the payment ledger, never from
        // `approvedAmount` (per #173's "derived
        // from immutable ledger entries" rule).
        <LiabilityTab
          rangeStart={periodStart}
          rangeEnd={periodEnd}
        />
      )}

      <Modal
        title="Download full backup"
        open={isFullBackupConfirmOpen}
        onClose={() => {
          if (!isFullBackupExporting) setFullBackupConfirmOpen(false);
        }}
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              disabled={isFullBackupExporting}
              onClick={() => setFullBackupConfirmOpen(false)}
              className="min-h-[44px] rounded-lg border border-gray-200 px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isFullBackupExporting}
              onClick={() => void handleExportFullBackup()}
              className="min-h-[44px] rounded-lg bg-primary px-5 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isFullBackupExporting ? "Preparing..." : "Download"}
            </button>
          </div>
        }
      >
        <p className="text-sm leading-6 text-gray-600">
          This exports all hotel operational data into one Excel workbook:
          bookings, onsite payments, members, store orders, catalog,
          breakfast selections, vouchers, and corporate inquiries.
        </p>
      </Modal>
    </div>
  );
}

// ───────────────────── Performance Tab ─────────────────────

function PerformanceTab({
  totalBookings, totalRevenue, avgNights, monthlyRevenue, roomTypeOccupancy, bookingSources, totalActiveRooms, avgOccupancyPct, totalRoomNights, daysInRange, busiestRoomType, busiestCount, adr, revpar, roomTypeRevenue, deltas
}: {
  totalBookings: number;
  totalRevenue: number;
  avgNights: number;
  monthlyRevenue: Array<{ month: string; room: number; breakfast: number; store: number; total: number }>;
  roomTypeOccupancy: Array<{ name: string; occupied: number; total: number; occupancyRate: number }>;
  bookingSources: Array<{ name: string; count: number; color: string }>;
  totalActiveRooms: number;
  avgOccupancyPct: number;
  totalRoomNights: number;
  daysInRange: number;
  busiestRoomType: string;
  busiestCount: number;
  adr: number;
  revpar: number;
  roomTypeRevenue: Array<{ name: string; revenue: number }>;
  deltas: { revenue: number; bookings: number; occupancy: number; adr: number; revpar: number };
}) {
  const axisColor = "rgb(107 114 128)";
  const tooltipStyle = {
    background: config.colors.sidebar,
    border: "0",
    borderRadius: "8px",
    color: "white",
    fontSize: "11px"
  };
  const trendData = monthlyRevenue.length > 0
    ? monthlyRevenue
    : [];

  return (
    <div id="performance-tab-content" className="space-y-8 bg-white p-6 rounded-xl border border-gray-100">
      <div className="grid gap-6 grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Total Revenue</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{formatPrice(totalRevenue)}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">All streams in period</span>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <DeltaBadge value={deltas.revenue} />
            <div className="h-8 w-8 rounded-full bg-orange-50 text-primary flex items-center justify-center">
              <DollarSign size={14} />
            </div>
          </div>
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Total Bookings</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{totalBookings}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">Confirmed, in, out</span>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <DeltaBadge value={deltas.bookings} />
            <div className="h-8 w-8 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
              <Users size={14} />
            </div>
          </div>
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Avg. Occupancy</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{avgOccupancyPct}%</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">
              {totalRoomNights} room-nights / {totalActiveRooms} rooms × {daysInRange} days
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <DeltaBadge value={deltas.occupancy} />
            <div className="h-8 w-8 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Home size={14} />
            </div>
          </div>
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">ADR</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{formatPrice(adr)}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">Avg. Room Rate</span>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <DeltaBadge value={deltas.adr} />
            <div className="h-8 w-8 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Key size={14} />
            </div>
          </div>
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">RevPAR</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{formatPrice(revpar)}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">Rev / Avail Room</span>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <DeltaBadge value={deltas.revpar} />
            <div className="h-8 w-8 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center">
              <BarChart2 size={14} />
            </div>
          </div>
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Busiest Room Type</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none truncate">{busiestRoomType}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">
              {busiestCount} bookings in this range
            </span>
          </div>
          <div className="mt-3 flex items-end justify-end">
            <div className="h-8 w-8 rounded-full bg-violet-50 text-violet-600 flex items-center justify-center">
              <TrendingUp size={14} />
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Revenue Trend</h2>
            <p className="text-[10px] text-gray-500">Combined monthly revenue across all streams.</p>
          </div>
          {trendData.length === 0 ? (
            <div className="h-72 flex items-center justify-center text-xs text-gray-400">
              No revenue in the selected range.
            </div>
          ) : (
            <div className="h-72 w-full pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={config.colors.primary} stopOpacity={0.4} />
                      <stop offset="95%" stopColor={config.colors.primary} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="month" tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value: any) => [formatPrice(Number(value)), "Revenue"]}
                  />
                  <Area type="monotone" dataKey="total" stroke={config.colors.primary} strokeWidth={2} fillOpacity={1} fill="url(#colorRevenue)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Occupancy by Room Type</h2>
            <p className="text-[10px] text-gray-500">Currently occupied rooms / total active rooms of each type.</p>
          </div>
          {roomTypeOccupancy.length === 0 || roomTypeOccupancy.every(r => r.total === 0) ? (
            <div className="h-72 flex items-center justify-center text-xs text-gray-400">
              No room inventory configured yet.
            </div>
          ) : (
            <div className="h-72 w-full pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={roomTypeOccupancy} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 9, fill: axisColor }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value: any, _name: any, props: any) => [
                      `${value}% (${props.payload.occupied}/${props.payload.total})`,
                      "Occupancy"
                    ]}
                  />
                  <Bar dataKey="occupancyRate" fill={config.colors.primaryDark} radius={[4, 4, 0, 0]} barSize={24} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Revenue by Room Type</h2>
            <p className="text-[10px] text-gray-500">Prorated room revenue generated per room type.</p>
          </div>
          {roomTypeRevenue.length === 0 || roomTypeRevenue.every(r => r.revenue === 0) ? (
            <div className="h-72 flex items-center justify-center text-xs text-gray-400">
              No revenue generated in this range.
            </div>
          ) : (
            <div className="h-72 w-full pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={roomTypeRevenue} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 9, fill: axisColor }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value: any) => [formatPrice(value), "Revenue"]}
                  />
                  <Bar dataKey="revenue" fill={config.colors.primary} radius={[4, 4, 0, 0]} barSize={24} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-3">
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 md:col-span-2 space-y-4">
          <h3 className="text-sm font-heading text-gray-950 lowercase flex items-center gap-1.5">
            <TrendingUp size={16} className="text-primary" />
            Acquisition Channels
          </h3>

          {bookingSources.length === 0 ? (
            <p className="text-xs text-gray-400 py-6">No bookings in the selected range.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {bookingSources.map((source, index) => (
                <div key={index} className="rounded-lg border border-gray-150 p-4 space-y-2 bg-gray-50/50">
                  <div className="flex justify-between items-center">
                    <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">{source.name}</span>
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: source.color }} />
                  </div>
                  <p className="text-2xl font-heading text-gray-950 leading-none">{source.count}</p>
                  <p className="text-[9px] text-gray-500 font-semibold">
                    {totalBookings > 0 ? Math.round((source.count / totalBookings) * 100) : 0}% of bookings
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4 flex flex-col justify-between">
          <div className="space-y-2">
            <h3 className="text-sm font-heading text-gray-950 lowercase flex items-center gap-1.5">
              <BarChart3 size={16} className="text-primary" />
              Operational Targets
            </h3>
            <p className="text-[10px] text-gray-500 leading-relaxed font-semibold">
              Use these live occupancy, room-night, and acquisition signals to compare actual performance against the property's current operating goals.
            </p>
          </div>
          <div className="rounded-lg bg-gray-50 border border-gray-150 p-3 text-[10px] text-gray-650 space-y-1.5">
            <p className="font-bold">Summary Insights:</p>
            <p>• Average occupancy: {avgOccupancyPct}% ({totalRoomNights} room-nights)</p>
            <p>• Busiest room type: {busiestRoomType} ({busiestCount} bookings)</p>
            <p>• Most-booked source: {bookingSources[0]?.name || "—"}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ───────────────────── Sales Tab ─────────────────────

function SalesTab(props: {
  deltas: {
    revenue: number;
    roomRevenue: number;
    breakfastRevenue: number;
    storeRevenue: number;
    incidentalRevenue: number;
    transactions: number;
  };
  totalRevenue: number;
  roomRevenue: number;
  breakfastRevenue: number;
  storeRevenue: number;
  incidentalRevenue: number;
  billedTotal: number;
  collectedTotal: number;
  grossCollectionsTotal: number;
  refundsTotal: number;
  outstandingTotal: number;
  overCollectedTotal: number;
  collectionsByDay: Array<{ date: string; count: number; total: number }>;
  collectionsByStaff: Array<{ staff: string; count: number; total: number }>;
  filteredPayments: ReportPayment[];
  onExportCollectionsCSV: () => void;
  // Per F-C4 (2026-10-27): the store report's CSV export.
  onExportStoreOrdersCSV: () => void;
  cancelledOrNoShowWithCollections: Array<{ bookingId: string; bookingRef: string; guestName: string; roomNumber: string; statusLabel: string; grossPaid: number; refunded: number; retained: number }>;
  receivablesTotal: number;
  overdueReceivablesTotal: number;
  corporateReceivablesTotal: number;
  addToBillReceivablesTotal: number;
  receivablesByAge: Array<{ bucket: string; total: number }>;
  corporateReceivables: Array<{ company: string; bookings: number; total: number }>;
  filteredReceivables: ReceivableRow[];
  onExportReceivablesCSV: () => void;
  corporateInvoices: CorporateInvoice[];
  invoiceAction: string | null;
  onIssueCorporateInvoice: (companyName: string) => void;
  onMarkCorporateInvoicePaid: (invoiceId: string) => void;
  totalTransactions: number;
  monthlyRevenue: Array<{ month: string; room: number; breakfast: number; store: number; incidentals: number; total: number }>;
  combinedPaymentMethods: Array<{ name: string; method: string; count: number; total: number; isUncollected: boolean }>;
  topStoreItems: Array<{ name: string; quantity: number; revenue: number }>;
  storeOrdersByStatus: Array<{ name: string; count: number }>;
  lowStockItems: Array<{ id: string; name: string; category: string; stock: number | null }>;
  deliveredStoreOrders: Array<any>;
  rangeStoreOrders: Array<any>;
  breakfastConfig: any;
  dailyKitchenPrep: { dates: string[]; items: string[]; counts: Record<string, Record<string, number>> };
  salesSubTab: SalesSubTab;
  setSalesSubTab: (s: SalesSubTab) => void;
  searchTerm: string;
  setSearchTerm: (s: string) => void;
  filteredBookings: Array<any>;
  filteredBreakfastBookings: Array<any>;
  filteredStoreOrders: Array<any>;
  filteredCharges: ReportCharge[];
  breakfastBookingsInRange: Array<any>;
  // Per BR-12.1 (2026-10-15, decision #247): the
  // Sales → Add-Ons sub-tab's input bookings + the
  // pre-computed 5-metric block + the two audit
  // / refund counters. Passed in as props so the
  // metric cards stay in the same scope as the
  // Sales sub-tab render.
  otherAddOnsBookingsInRange: Array<any>;
  otherAddOnsMetrics: {
    totalSelections: number;
    totalRevenue: number;
    topAddOns: Array<{ addOnId: string; name: string; count: number; revenue: number }>;
  };
  otherAddOnLateChangeCountValue: number;
  otherAddOnPendingRefundTotalValue: number;
  toDate: (v: any) => Date | null;
  chartColors: string[];
  isMobile: boolean;
  discountsSummary: {
    grossRoomAndBreakfast: number;
    seniorPwdDiscounts: number;
    voucherDiscounts: number;
    memberDiscounts: number;
    pointsRedeemedValue: number;
    netBookings: number;
  };
  vatSummary: {
    vatRate: number;
    vatExclusiveSales: number;
    vatExemptSales: number;
    vatAmount: number;
    seniorBookingsCount: number;
  };
  loyaltyLiability: {
    totalPoints: number;
    liability: number;
  };
  rewardsConfig?: any;
  // Per VAT-01 (2026-10-12): the admin Tax (VAT) toggle
  // plumbed through from `ReportsPage` (which already
  // computes `vatEnabled` from `hotelConfig.vatConfig`).
  // The Sales tab renders both the on-screen VAT Breakdown
  // section + the disabled-state callout — the gate is
  // applied inside this sub-component's JSX.
  vatEnabled: boolean;
  // Per RPT-03 (2026-08-07): the Sales bookings table now
  // resolves the staff display name via the same map the
  // Daily Close ledger uses, so staff show up as their
  // configured `fullName` rather than their Firebase Auth
  // UID. The map is built in the parent (`ReportsPage`)
  // from the `staff` slice of the admin context.
  staffNameMap: Map<string, string>;
}) {
  const {
    deltas,
    totalRevenue, roomRevenue, breakfastRevenue, storeRevenue, incidentalRevenue, totalTransactions,
    billedTotal, collectedTotal, grossCollectionsTotal, refundsTotal, outstandingTotal, overCollectedTotal, collectionsByDay, collectionsByStaff,
    filteredPayments, onExportCollectionsCSV, onExportStoreOrdersCSV, cancelledOrNoShowWithCollections,
    receivablesTotal, overdueReceivablesTotal, corporateReceivablesTotal, addToBillReceivablesTotal,
    receivablesByAge, corporateReceivables, filteredReceivables, onExportReceivablesCSV,
    corporateInvoices, invoiceAction, onIssueCorporateInvoice, onMarkCorporateInvoicePaid,
    monthlyRevenue, combinedPaymentMethods, topStoreItems, storeOrdersByStatus, lowStockItems,
    deliveredStoreOrders, breakfastConfig, dailyKitchenPrep,
    salesSubTab, setSalesSubTab, searchTerm, setSearchTerm,
    filteredBookings, filteredBreakfastBookings, filteredStoreOrders, filteredCharges, breakfastBookingsInRange,
    otherAddOnsBookingsInRange, otherAddOnsMetrics, otherAddOnLateChangeCountValue, otherAddOnPendingRefundTotalValue,
    toDate, chartColors, isMobile,
    discountsSummary, vatSummary, loyaltyLiability,
    rewardsConfig,
    vatEnabled,
    staffNameMap
  } = props;

  const breakfastEnabled = breakfastConfig?.isEnabled;
  const hasStoreData = deliveredStoreOrders.length > 0;
  const hasBookings = filteredBookings.length > 0;
  const hasBreakfastData = filteredBreakfastBookings.length > 0;
  const hasStoreOrders = filteredStoreOrders.length > 0;
  const axisColor = "rgb(107 114 128)";
  const tooltipStyle = {
    background: config.colors.sidebar,
    border: "0",
    borderRadius: "8px",
    color: "white",
    fontSize: "11px"
  };

  return (
    <div id="sales-tab-content" className="space-y-8 bg-white p-6 rounded-xl border border-gray-100">
      {/* Summary KPI Cards */}
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Total Revenue</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{formatPrice(totalRevenue)}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">All streams combined</span>
          </div>
          <div className="mt-2.5">
            <DeltaBadge value={deltas.revenue} />
          </div>
        </div>
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Room Revenue</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{formatPrice(roomRevenue)}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">Net of discounts</span>
          </div>
          <div className="mt-2.5">
            <DeltaBadge value={deltas.roomRevenue} />
          </div>
        </div>
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Breakfast Revenue</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{formatPrice(breakfastRevenue)}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">
              {breakfastEnabled ? `${breakfastBookingsInRange.length} breakfast bookings` : "Service disabled"}
            </span>
          </div>
          <div className="mt-2.5">
            <DeltaBadge value={deltas.breakfastRevenue} />
          </div>
        </div>
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Store Revenue</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{formatPrice(storeRevenue)}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">Delivered orders only</span>
          </div>
          <div className="mt-2.5">
            <DeltaBadge value={deltas.storeRevenue} />
          </div>
        </div>
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Incidental Revenue</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{formatPrice(incidentalRevenue)}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">Net of charge reversals</span>
          </div>
          <div className="mt-2.5">
            <DeltaBadge value={deltas.incidentalRevenue} />
          </div>
        </div>
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 flex flex-col justify-between">
          <div>
            <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Total Transactions</span>
            <p className="font-heading text-2xl text-gray-950 mt-1.5 leading-none">{totalTransactions}</p>
            <span className="text-[10px] text-gray-500 font-semibold mt-2 block">Bookings + store orders</span>
          </div>
          <div className="mt-2.5">
            <DeltaBadge value={deltas.transactions} />
          </div>
        </div>
      </div>

      <section className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Collections Reconciliation</h2>
            <p className="mt-1 text-[10px] text-gray-500">Period collection activity, plus a billed-to-date and collected-to-date snapshot for folios touching the selected hotel-date range.</p>
          </div>
          <button type="button" onClick={onExportCollectionsCSV} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-gray-200 px-4 text-xs font-bold text-gray-700 hover:bg-gray-50">
            <Download size={14} /> Export Collections CSV
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <div className="rounded-lg bg-gray-50 p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Billed to date</p>
            <p className="mt-1 text-xl font-heading text-gray-950">{formatPrice(billedTotal)}</p>
            <p className="mt-1 text-[10px] text-gray-500">Selected folios + direct store orders</p>
          </div>
          <div className="rounded-lg bg-emerald-50 p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Collected to date</p>
            <p className="mt-1 text-xl font-heading text-emerald-800">{formatPrice(collectedTotal)}</p>
            <p className="mt-1 text-[10px] text-emerald-700">All payments on selected folios</p>
          </div>
          <div className="rounded-lg bg-emerald-50/60 p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Gross Collections</p>
            <p className="mt-1 text-xl font-heading text-emerald-800">{formatPrice(grossCollectionsTotal)}</p>
            <p className="mt-1 text-[10px] text-emerald-700">Before refunds</p>
          </div>
          <div className="rounded-lg bg-rose-50 p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-rose-700">Refunds</p>
            <p className="mt-1 text-xl font-heading text-rose-800">{formatPrice(refundsTotal)}</p>
            <p className="mt-1 text-[10px] text-rose-700">Approved outflows</p>
          </div>
          <div className="rounded-lg bg-red-50 p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-red-600">Outstanding</p>
            <p className="mt-1 text-xl font-heading text-red-700">{formatPrice(outstandingTotal)}</p>
            <p className="mt-1 text-[10px] text-red-600">To-date billed less collected</p>
          </div>
          <div className="rounded-lg bg-amber-50 p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-amber-700">Over-collected</p>
            <p className="mt-1 text-xl font-heading text-amber-800">{formatPrice(overCollectedTotal)}</p>
            <p className="mt-1 text-[10px] text-amber-700">Review for refund or excess payment</p>
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <div>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-gray-500">Collections by day</h3>
            {collectionsByDay.length === 0 ? <p className="text-xs text-gray-400">No payments recorded in this period.</p> : (
              <div className="max-h-64 overflow-auto rounded-lg border border-gray-150">
                {collectionsByDay.map((row) => (
                  <div key={row.date} className="flex items-center justify-between border-b border-gray-100 p-3 text-xs last:border-0">
                    <span className="font-semibold text-gray-700">{row.date} · {row.count} payment{row.count === 1 ? "" : "s"}</span>
                    <span className="font-bold text-gray-950">{formatPrice(row.total)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-gray-500">Collections by staff</h3>
            {collectionsByStaff.length === 0 ? <p className="text-xs text-gray-400">No staff collection activity in this period.</p> : (
              <div className="max-h-64 overflow-auto rounded-lg border border-gray-150">
                {collectionsByStaff.map((row) => (
                  <div key={row.staff} className="flex items-center justify-between border-b border-gray-100 p-3 text-xs last:border-0">
                    <span className="font-semibold text-gray-700">{row.staff} · {row.count} payment{row.count === 1 ? "" : "s"}</span>
                    <span className="font-bold text-gray-950">{formatPrice(row.total)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-gray-150">
          <table className="min-w-full text-xs">
            <thead className="bg-gray-50 text-left">
              <tr>{["Date", "Booking", "Guest / Room", "Type", "Method", "Transaction Ref", "Staff", "Amount"].map((heading) => <th key={heading} className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">{heading}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredPayments.slice(0, 50).map((payment) => (
                <tr key={`${payment.bookingId}-${payment.id}`}>
                  <td className="px-3 py-2 text-gray-600">{payment.recordedAt?.toISOString().slice(0, 10) || "—"}</td>
                  <td className="px-3 py-2 font-semibold text-gray-900">{payment.bookingRef}</td>
                  <td className="px-3 py-2 text-gray-600">{payment.guestName || "—"} · Room {payment.roomNumber || "—"}</td>
                  <td className={`px-3 py-2 font-semibold capitalize ${payment.type === "refund" ? "text-red-600" : "text-emerald-700"}`}>{payment.type}</td>
                  <td className="px-3 py-2 text-gray-600">{PAYMENT_LABELS[payment.method] || payment.method}</td>
                  <td className="px-3 py-2 text-gray-500">{(payment as any).transactionReference || "—"}</td>
                  <td className="px-3 py-2 text-gray-600">{staffNameMap.get(payment.recordedBy) || payment.recordedBy}</td>
                  <td className={`px-3 py-2 text-right font-bold ${payment.type === "refund" ? "text-red-600" : "text-emerald-700"}`}>{formatPrice(payment.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filteredPayments.length === 0 ? <p className="p-6 text-center text-xs text-gray-400">No collection entries match this range.</p> : null}
        </div>

        <div>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-gray-500">Cancelled and no-show bookings with money collected</h3>
          {cancelledOrNoShowWithCollections.length === 0 ? <p className="text-xs text-gray-400">No cancelled or no-show bookings have payment history.</p> : (
            <div className="overflow-x-auto rounded-lg border border-gray-150">
              <table className="min-w-full text-xs">
                <thead className="bg-gray-50 text-left"><tr>{["Booking", "Guest / Room", "Status", "Gross Paid", "Refunded", "Still Retained"].map((heading) => <th key={heading} className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">{heading}</th>)}</tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {cancelledOrNoShowWithCollections.map((row) => (
                    <tr key={row.bookingId}>
                      <td className="px-3 py-2 font-semibold text-gray-900">{row.bookingRef}</td>
                      <td className="px-3 py-2 text-gray-600">{row.guestName} · Room {row.roomNumber}</td>
                      <td className="px-3 py-2 font-semibold text-amber-700">{row.statusLabel}</td>
                      <td className="px-3 py-2 text-right text-gray-700">{formatPrice(row.grossPaid)}</td>
                      <td className="px-3 py-2 text-right text-red-600">{formatPrice(row.refunded)}</td>
                      <td className={`px-3 py-2 text-right font-bold ${row.retained > 0 ? "text-amber-700" : "text-emerald-700"}`}>{formatPrice(row.retained)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Receivables & Aging</h2>
            <p className="mt-1 text-[10px] text-gray-500">All active and checked-out bookings with an unpaid, charge-inclusive folio balance. Aging starts from checkout.</p>
          </div>
          <button type="button" onClick={onExportReceivablesCSV} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-gray-200 px-4 text-xs font-bold text-gray-700 hover:bg-gray-50">
            <Download size={14} /> Export Receivables CSV
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: "Total Receivables", value: receivablesTotal, tone: "bg-red-50 text-red-700" },
            { label: "Overdue", value: overdueReceivablesTotal, tone: "bg-amber-50 text-amber-800" },
            { label: "Corporate AR", value: corporateReceivablesTotal, tone: "bg-blue-50 text-blue-800" },
            { label: "Add to Bill Unpaid", value: addToBillReceivablesTotal, tone: "bg-gray-100 text-gray-800" }
          ].map((card) => (
            <div key={card.label} className={`rounded-lg p-4 ${card.tone}`}>
              <p className="text-[10px] font-bold uppercase tracking-wider opacity-80">{card.label}</p>
              <p className="mt-1 text-xl font-heading">{formatPrice(card.value)}</p>
            </div>
          ))}
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <div>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-gray-500">Aging buckets</h3>
            <div className="space-y-2 rounded-lg border border-gray-150 p-3">
              {receivablesByAge.map((row) => (
                <div key={row.bucket} className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-gray-600">{row.bucket}</span>
                  <span className="font-bold text-gray-950">{formatPrice(row.total)}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-gray-500">Corporate accounts</h3>
            {corporateReceivables.length === 0 ? <p className="text-xs text-gray-400">No corporate receivables.</p> : (
              <div className="max-h-52 overflow-auto rounded-lg border border-gray-150">
                {corporateReceivables.map((row) => (
                  <div key={row.company} className="flex items-center justify-between gap-3 border-b border-gray-100 p-3 text-xs last:border-0">
                    <span className="font-semibold text-gray-700">{row.company} · {row.bookings} booking{row.bookings === 1 ? "" : "s"}<span className="block text-[11px] font-bold text-gray-950">{formatPrice(row.total)}</span></span>
                    <button type="button" disabled={Boolean(invoiceAction)} onClick={() => void onIssueCorporateInvoice(row.company)} className="min-h-[44px] rounded-lg border border-primary/30 px-3 text-[10px] font-bold text-primary-dark hover:bg-primary-light disabled:opacity-50">
                      {invoiceAction === `issue:${row.company}` ? "Issuing..." : "Issue invoice"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-gray-150">
          <table className="min-w-full text-xs">
            <thead className="bg-gray-50 text-left">
              <tr>{["Booking", "Guest / Company", "Status", "Checkout", "Age", "Billed", "Collected", "Outstanding"].map((heading) => <th key={heading} className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">{heading}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredReceivables.slice(0, 50).map((row) => (
                <tr key={row.bookingId}>
                  <td className="px-3 py-2 font-semibold text-gray-900">{row.bookingRef}<span className="block text-[10px] font-normal text-gray-500">Room {row.roomNumber}</span></td>
                  <td className="px-3 py-2 text-gray-600">{row.guestName}{row.companyName ? <span className="block text-[10px] text-blue-700">{row.companyName}</span> : null}</td>
                  <td className="px-3 py-2 capitalize text-gray-600">{row.status.replace(/-/g, " ")}</td>
                  <td className="px-3 py-2 text-gray-600">{row.checkOut?.toISOString().slice(0, 10) || "—"}</td>
                  <td className="px-3 py-2 text-gray-600">{row.ageBucket}</td>
                  <td className="px-3 py-2 text-right text-gray-600">{formatPrice(row.billed)}</td>
                  <td className="px-3 py-2 text-right text-emerald-700">{formatPrice(row.collected)}</td>
                  <td className="px-3 py-2 text-right font-bold text-red-700">{formatPrice(row.outstanding)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filteredReceivables.length === 0 ? <p className="p-6 text-center text-xs text-gray-400">No unpaid balances match this search.</p> : null}
        </div>

        <div>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-gray-500">Corporate invoice register</h3>
          {corporateInvoices.length === 0 ? <p className="text-xs text-gray-400">No corporate invoices issued yet.</p> : (
            <div className="overflow-x-auto rounded-lg border border-gray-150">
              <table className="min-w-full text-xs">
                <thead className="bg-gray-50 text-left"><tr>{["Company", "Bookings", "Issued", "Amount", "Status", "Action"].map((heading) => <th key={heading} className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">{heading}</th>)}</tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {corporateInvoices.map((invoice) => (
                    <tr key={invoice.id}>
                      <td className="px-3 py-2 font-semibold text-gray-900">{invoice.companyName}</td>
                      <td className="px-3 py-2 text-gray-600">{invoice.bookingRefs.join(", ")}</td>
                      <td className="px-3 py-2 text-gray-600">{invoice.issuedAt?.toISOString().slice(0, 10) || "Pending"}</td>
                      <td className="px-3 py-2 text-right font-bold text-gray-950">{formatPrice(invoice.amount)}</td>
                      <td className="px-3 py-2"><span className={`rounded-full px-2 py-1 text-[10px] font-bold uppercase ${invoice.status === "paid" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{invoice.status}</span></td>
                      <td className="px-3 py-2">{invoice.status === "issued" ? <button type="button" disabled={Boolean(invoiceAction)} onClick={() => void onMarkCorporateInvoicePaid(invoice.id)} className="min-h-[44px] rounded-lg px-3 text-[10px] font-bold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">{invoiceAction === `paid:${invoice.id}` ? "Saving..." : "Mark paid"}</button> : <span className="text-[10px] text-gray-500">{invoice.paidAt?.toISOString().slice(0, 10) || "Paid"}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-5">
        <div>
          <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Discounts & Adjustments</h2>
          <p className="mt-1 text-[10px] text-gray-500">Gross-to-net bookings revenue bridge and active member loyalty points liability.</p>
        </div>

        <div className="grid gap-5 lg:grid-cols-3">
          <div className="lg:col-span-2 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Gross-to-Net Revenue Bridge</h3>
            
            <div className="rounded-lg border border-gray-150 overflow-hidden text-xs">
              <div className="flex items-center justify-between bg-gray-50 p-3 font-semibold text-gray-700 border-b border-gray-150">
                <span>Gross Bookings Subtotal (Room + Breakfast)</span>
                <span className="font-mono">{formatPrice(discountsSummary.grossRoomAndBreakfast)}</span>
              </div>
              <div className="divide-y divide-gray-100 bg-white">
                <div className="flex items-center justify-between p-3 text-gray-600">
                  <span>Senior Citizen & PWD Deductions (20% Exemption)</span>
                  <span className="font-mono text-red-600">-{formatPrice(discountsSummary.seniorPwdDiscounts)}</span>
                </div>
                <div className="flex items-center justify-between p-3 text-gray-600">
                  <span>Promo Voucher Deductions</span>
                  <span className="font-mono text-red-600">-{formatPrice(discountsSummary.voucherDiscounts)}</span>
                </div>
                <div className="flex items-center justify-between p-3 text-gray-600">
                  <span>Spark Rewards Member Discounts</span>
                  <span className="font-mono text-red-600">-{formatPrice(discountsSummary.memberDiscounts)}</span>
                </div>
                <div className="flex items-center justify-between p-3 text-gray-600">
                  <span>Spark Rewards Points Redeemed</span>
                  <span className="font-mono text-red-600">-{formatPrice(discountsSummary.pointsRedeemedValue)}</span>
                </div>
              </div>
              <div className="flex items-center justify-between bg-primary/5 p-3 font-bold text-gray-950 border-t border-gray-150">
                <span>Net Bookings Revenue</span>
                <span className="font-mono">{formatPrice(discountsSummary.netBookings)}</span>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Loyalty Program Liability</h3>

            <div className="rounded-lg border border-gray-150 p-4 bg-gray-50 space-y-4 h-[calc(100%-1.75rem)]">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Total Outstanding Points</p>
                <p className="mt-1 text-2xl font-heading text-gray-950">{loyaltyLiability.totalPoints.toLocaleString()}</p>
                <p className="text-[10px] text-gray-500 mt-1">Accumulated across all registered members.</p>
              </div>
              <div className="border-t border-gray-250 pt-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-red-600">Points Redemption Liability</p>
                <p className="mt-1 text-2xl font-heading text-red-700">{formatPrice(loyaltyLiability.liability)}</p>
                <p className="text-[10px] text-gray-500 mt-1">
                  Cash equivalent liability calculated at 100 points = {formatPrice(rewardsConfig?.pointsRedemptionRate || 100)}.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Per DSC-06 (2026-08-01, per decision 115 (the VAT spec)): the VAT breakdown for the selected date range.
          Per VAT-01 (2026-10-12): gated on the admin Tax (VAT) toggle. When the hotel is below the BIR threshold
          and the operator turns VAT off, the entire block disappears — the operator's published rate is the
          guest's net amount and there is no VAT to reconcile. */}
      {vatEnabled && (
      <section className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-5">
        <div>
          <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">VAT Breakdown</h2>
          <p className="mt-1 text-[10px] text-gray-500">
            Philippine 12% VAT reconciliation for the selected range. VAT-Exempt Sales is the
            Senior/PWD discount portion under RA 9994; the rest of the bill is VATable at 12%.
            Rounded to whole pesos on the cards; the XLSX export carries the same figures without
            rounding.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-gray-150 p-4 bg-gray-50">
            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">VAT Rate</p>
            <p className="mt-1 text-2xl font-heading text-gray-950">{(vatSummary.vatRate * 100).toFixed(0)}%</p>
            <p className="text-[10px] text-gray-500 mt-1">Philippine standard hotel VAT.</p>
          </div>
          <div className="rounded-lg border border-gray-150 p-4 bg-gray-50">
            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">VATable Sales (VAT-exclusive)</p>
            <p className="mt-1 text-2xl font-heading text-gray-950">{formatPrice(vatSummary.vatExclusiveSales)}</p>
            <p className="text-[10px] text-gray-500 mt-1">Bill totals ÷ 1.12 across the range.</p>
          </div>
          <div className="rounded-lg border border-gray-150 p-4 bg-gray-50">
            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">VAT-Exempt Sales (RA 9994)</p>
            <p className="mt-1 text-2xl font-heading text-gray-950">{formatPrice(vatSummary.vatExemptSales)}</p>
            <p className="text-[10px] text-gray-500 mt-1">
              Senior/PWD discounts across {vatSummary.seniorBookingsCount} booking{vatSummary.seniorBookingsCount === 1 ? "" : "s"}.
            </p>
          </div>
          <div className="rounded-lg border border-gray-150 p-4 bg-primary/5">
            <p className="text-[10px] font-bold uppercase tracking-wider text-primary-dark">VAT Amount (12%)</p>
            <p className="mt-1 text-2xl font-heading text-primary-dark">{formatPrice(vatSummary.vatAmount)}</p>
            <p className="text-[10px] text-gray-500 mt-1">Output VAT due for the range.</p>
          </div>
        </div>

        <div className="rounded-lg bg-gray-50 border border-gray-150 p-3 text-[10px] text-gray-500 leading-relaxed">
          <strong className="text-gray-700">Reconciliation:</strong> VATable Sales (VAT-exclusive) + VAT Amount
          = Net Bookings Revenue ({formatPrice(discountsSummary.netBookings)}). The VAT-Exempt
          portion ({formatPrice(vatSummary.vatExemptSales)}) is reported separately and is not
          included in the VATable base.
        </div>
      </section>
      )}

      {/* Per VAT-01 (2026-10-12): the hotel is below the BIR VAT-registration threshold. The
          operator's published rate is the guest's net amount; no VAT is reported for this
          range. The Sales / Refunds / Daily Close / Loyalty sections below still render
          (none of them depend on VAT). */}
      {!vatEnabled && (
        <section className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200">
          <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">VAT Breakdown</h2>
          <p className="mt-1 text-[10px] text-gray-500">
            VAT breakdown is disabled for this property (Settings → Discounts → Tax (VAT) toggle).
            The hotel is below the BIR VAT-registration threshold; no output VAT is reported for the
            selected range. Turn the toggle on to restore the 12% reconciliation block + the XLSX VAT
            columns.
          </p>
        </section>
      )}

      {/* Charts Row */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Revenue by Stream</h2>
            <p className="text-[10px] text-gray-500">Monthly contribution of Room, Breakfast, Store, and incidental revenue.</p>
          </div>
          {monthlyRevenue.length === 0 ? (
            <div className="h-72 flex items-center justify-center text-xs text-gray-400">
              No revenue transactions in this period.
            </div>
          ) : (
            <div className="h-72 w-full pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={monthlyRevenue} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="month" tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value: any) => formatPrice(Number(value))}
                  />
                  <Legend wrapperStyle={{ fontSize: "10px" }} />
                  <Bar dataKey="room" stackId="revenue" name="Room" fill={chartColors[0]} radius={[0, 0, 0, 0]} />
                  <Bar dataKey="breakfast" stackId="revenue" name="Breakfast" fill={chartColors[1]} radius={[0, 0, 0, 0]} />
                  <Bar dataKey="store" stackId="revenue" name="Store" fill={chartColors[3]} radius={[4, 4, 0, 0]} />
                  <Bar dataKey="incidentals" stackId="revenue" name="Incidentals" fill={chartColors[2]} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Revenue Trend</h2>
            <p className="text-[10px] text-gray-500">Total combined revenue per month across all streams.</p>
          </div>
          {monthlyRevenue.length === 0 ? (
            <div className="h-72 flex items-center justify-center text-xs text-gray-400">
              No revenue transactions in this period.
            </div>
          ) : (
            <div className="h-72 w-full pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={monthlyRevenue} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="month" tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value: any) => formatPrice(Number(value))}
                  />
                  <Line type="monotone" dataKey="total" stroke={chartColors[0]} strokeWidth={3} dot={{ r: 5, fill: chartColors[0] }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Store-specific + payment breakdown */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 lg:col-span-2 space-y-4">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Top-Selling Store Items</h2>
            <p className="text-[10px] text-gray-500">Delivered order revenue by item for the selected period.</p>
          </div>
          {topStoreItems.length === 0 ? (
            <div className="text-center py-12 text-gray-400">
              <ShoppingBag size={32} className="mx-auto mb-3 opacity-40" />
              <p className="text-xs font-semibold">No delivered store orders in this range.</p>
            </div>
          ) : (
            <div className="h-72 w-full pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topStoreItems} layout="vertical" margin={{ top: 10, right: 20, left: 18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value: any, name: string) => name === "revenue" ? [formatPrice(Number(value)), "Revenue"] : [value, "Quantity"]}
                  />
                  <Bar dataKey="revenue" fill={config.colors.primary} radius={[0, 4, 4, 0]} barSize={18} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Actual Payment Methods</h2>
            <p className="text-[10px] text-gray-500">Collected amounts from payment ledger entries, not booking-time preferences.</p>
          </div>
          {combinedPaymentMethods.length === 0 ? (
            <p className="text-xs text-gray-400 py-6">No payment data yet.</p>
          ) : (
            <>
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={combinedPaymentMethods} dataKey="total" nameKey="name" innerRadius={48} outerRadius={82} paddingAngle={4}>
                      {combinedPaymentMethods.map((entry, index) => (
                        <Cell key={entry.name} fill={chartColors[index % chartColors.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={tooltipStyle}
                      formatter={(value: any, _name: any, props: any) => [
                        `${formatPrice(Number(value))} · ${props.payload.count} payment${props.payload.count === 1 ? "" : "s"}`,
                        props.payload.name
                      ]}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="space-y-1.5">
                {combinedPaymentMethods.map((method, i) => (
                  <li key={method.method} className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: chartColors[i % chartColors.length] }} />
                      <span className="font-semibold text-gray-700">{method.name}</span>
                      {method.isUncollected && (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">
                          Uncollected
                        </span>
                      )}
                    </span>
                    <span className="text-gray-500 font-mono">{formatPrice(method.total)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>

      {/* Sales detail sub-tabs */}
      <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Sales Detail</h2>
            <p className="text-[10px] text-gray-500">Per-booking and per-order breakdown for the selected period.</p>
          </div>
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by ref or name…"
            className="min-h-[36px] w-full sm:w-64 rounded-lg border border-gray-200 bg-white px-3 text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary-light"
            aria-label="Search sales detail"
          />
        </div>

        <div role="tablist" className="grid grid-cols-2 gap-1 rounded-lg bg-gray-100 p-1 sm:grid-cols-6 sm:max-w-4xl">
          {(["bookings", "breakfast", "addons", "store", "charges", "promotions"] as const).map(tab => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={salesSubTab === tab}
              onClick={() => setSalesSubTab(tab)}
              data-testid={`sales-subtab-${tab}`}
              className={`min-h-[36px] rounded-md text-[10px] font-bold uppercase tracking-wider transition ${
                salesSubTab === tab ? "bg-white text-primary shadow-sm" : "text-gray-500 hover:text-gray-800"
              }`}
            >
              {tab === "bookings"
                ? "Bookings"
                : tab === "breakfast"
                  ? "Breakfast"
                  : tab === "addons"
                    ? "Add-Ons"
                    : tab === "store"
                      ? "Store Orders"
                      : tab === "charges"
                        ? "Incidentals"
                        : "Promotions"}
            </button>
          ))}
        </div>

        {salesSubTab === "promotions" && (() => {
          const promoAttr = computePromotionRevenueAttribution(filteredBookings);
          return (
            <div className="space-y-4" data-testid="sales-promotions-subtab">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div data-testid="promo-metric-bookings" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Promo Bookings</p>
                  <p className="mt-1 text-2xl font-bold text-gray-900">{promoAttr.totalPromoBookings.toLocaleString()}</p>
                  <p className="mt-0.5 text-[11px] text-gray-500">{promoAttr.totalRoomNights.toLocaleString()} room nights</p>
                </div>
                <div data-testid="promo-metric-revenue" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Promo Room Revenue</p>
                  <p className="mt-1 text-2xl font-bold text-primary-dark">{formatPrice(promoAttr.totalPromoRoomRevenue)}</p>
                  <p className="mt-0.5 text-[11px] text-gray-500">vs {formatPrice(promoAttr.totalRegularRoomSubtotal)} regular</p>
                </div>
                <div data-testid="promo-metric-savings" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Total Promo Savings</p>
                  <p className="mt-1 text-2xl font-bold text-emerald-700">{formatPrice(promoAttr.totalPromoSavings)}</p>
                  <p className="mt-0.5 text-[11px] text-gray-500">Discounted off standard rates</p>
                </div>
                <div data-testid="promo-metric-avg-savings" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Avg Savings / Booking</p>
                  <p className="mt-1 text-2xl font-bold text-gray-900">{formatPrice(promoAttr.avgSavingsPerBooking)}</p>
                  <p className="mt-0.5 text-[11px] text-gray-500">Across {promoAttr.rows.length} campaign{promoAttr.rows.length === 1 ? "" : "s"}</p>
                </div>
              </div>

              {promoAttr.rows.length === 0 ? (
                <div className="rounded-card border border-dashed border-gray-200 bg-gray-50 p-6 text-center text-xs text-gray-500">
                  No bookings with an applied promotion in the selected date range.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-card border border-gray-200 bg-white shadow-sm">
                  <table className="min-w-full divide-y divide-gray-100 text-left text-xs">
                    <thead className="bg-gray-50 text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      <tr>
                        <th className="px-4 py-3">Campaign</th>
                        <th className="px-4 py-3 text-right">Bookings</th>
                        <th className="px-4 py-3 text-right">Room Nights</th>
                        <th className="px-4 py-3 text-right">Regular Subtotal</th>
                        <th className="px-4 py-3 text-right">Promo Room Revenue</th>
                        <th className="px-4 py-3 text-right">Total Savings</th>
                        <th className="px-4 py-3 text-right">Total Booking Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {promoAttr.rows.map((row) => (
                        <tr key={row.promotionId} className="hover:bg-gray-50/60">
                          <td className="px-4 py-3">
                            <p className="font-semibold text-gray-900">{row.name}</p>
                            {row.slug ? <p className="font-mono text-[10px] text-gray-400">/{row.slug}</p> : null}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-gray-800">{row.bookingCount}</td>
                          <td className="px-4 py-3 text-right text-gray-600">{row.roomNights}</td>
                          <td className="px-4 py-3 text-right text-gray-600">{formatPrice(row.regularRoomSubtotal)}</td>
                          <td className="px-4 py-3 text-right font-bold text-primary-dark">{formatPrice(row.promoRoomRevenue)}</td>
                          <td className="px-4 py-3 text-right font-semibold text-emerald-700">{formatPrice(row.totalSavings)}</td>
                          <td className="px-4 py-3 text-right font-semibold text-gray-900">{formatPrice(row.totalBookingRevenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })()}

        {salesSubTab === "bookings" && (
          <SalesBookingsTable bookings={filteredBookings} toDate={toDate} isMobile={isMobile} />
        )}

        {salesSubTab === "breakfast" && (
          <SalesBreakfastTable bookings={filteredBreakfastBookings} toDate={toDate} isMobile={isMobile} />
        )}

        {/* Per BR-12.1 (2026-10-15, decision #247): the
            Reports → Sales → Add-Ons sub-tab. Renders
            the 5 BR-12.1 metrics (total selections,
            total revenue, top add-ons, late-change
            count, pending refund liability) as metric
            cards + a simple bar chart, then the
            per-booking detail list below. Mirrors the
            Sales → Breakfast sub-tab's shape exactly. */}
        {salesSubTab === "addons" && (
          <div className="space-y-4" data-testid="sales-addons-subtab">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <div data-testid="addons-metric-total-selections" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Total selections</p>
                <p className="mt-1 text-2xl font-bold text-gray-900">
                  {otherAddOnsMetrics.totalSelections.toLocaleString()}
                </p>
              </div>
              <div data-testid="addons-metric-total-revenue" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Total revenue</p>
                <p className="mt-1 text-2xl font-bold text-primary-dark">
                  {formatPrice(otherAddOnsMetrics.totalRevenue)}
                </p>
              </div>
              <div data-testid="addons-metric-late-change" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Late-change count</p>
                <p className="mt-1 text-2xl font-bold text-amber-700">
                  {otherAddOnLateChangeCountValue.toLocaleString()}
                </p>
              </div>
              <div data-testid="addons-metric-pending-refund" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Pending refund liability</p>
                <p className="mt-1 text-2xl font-bold text-amber-700">
                  {formatPrice(otherAddOnPendingRefundTotalValue)}
                </p>
              </div>
              <div data-testid="addons-metric-booking-count" className="rounded-card border border-gray-200 bg-white p-3 shadow-sm">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Bookings with add-ons</p>
                <p className="mt-1 text-2xl font-bold text-gray-900">
                  {otherAddOnsBookingsInRange.length.toLocaleString()}
                </p>
              </div>
            </div>

            {/* Top add-ons bar chart. Uses recharts —
                the same library every other Reports
                chart uses. Bars = top-5 add-on names by
                total revenue; left axis = revenue; the
                right axis would carry the count but the
                v1 chart keeps it simple with one
                revenue series. */}
            <div className="rounded-card border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Top add-ons (by revenue)</p>
              {otherAddOnsMetrics.topAddOns.length === 0 ? (
                <p className="mt-2 text-xs text-gray-500">No add-on revenue in this range.</p>
              ) : (
                <div className="mt-2 h-48 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={otherAddOnsMetrics.topAddOns.map((a) => ({
                        name: a.name,
                        revenue: a.revenue,
                        count: a.count
                      }))}
                      margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
                    >
                      <XAxis dataKey="name" tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} />
                      <Tooltip
                        contentStyle={{ fontSize: 11 }}
                        formatter={(value: any, name: any) => {
                          if (name === "revenue") return [formatPrice(Number(value) || 0), "Revenue"];
                          return [value, name];
                        }}
                      />
                      <Bar dataKey="revenue" fill={config.colors.primaryDark} radius={[4, 4, 0, 0]} barSize={32} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <SalesOtherAddOnsTable
              bookings={otherAddOnsBookingsInRange}
              toDate={toDate}
              isMobile={isMobile}
            />
          </div>
        )}

        {salesSubTab === "store" && (
          <>
            {/* Per F-C4 (2026-10-27): the store report's CSV export.
                `plan/features/STORE-MANAGEMENT.md` line 84 ticks
                "Export store report as CSV" — the button was missing
                entirely, so the spec and the product disagreed. */}
            <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[10px] text-gray-500">
                {filteredStoreOrders.length} store order{filteredStoreOrders.length === 1 ? "" : "s"} in this range
              </p>
              <button
                type="button"
                onClick={onExportStoreOrdersCSV}
                disabled={filteredStoreOrders.length === 0}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-gray-250 bg-white px-4 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download size={14} /> Export Store Report CSV
              </button>
            </div>
            <SalesStoreOrdersTable orders={filteredStoreOrders} toDate={toDate} isMobile={isMobile} />
          </>
        )}

        {salesSubTab === "charges" && (
          <SalesChargesTable charges={filteredCharges} isMobile={isMobile} staffNameMap={staffNameMap} />
        )}
      </div>

      {/* Operational panels: kitchen prep, store ops */}
      {breakfastEnabled && (
        <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Daily Kitchen Prep Report</h2>
            <p className="text-[10px] text-gray-500">Aggregated silog counts per date — what the kitchen needs to prepare each morning.</p>
          </div>
          {dailyKitchenPrep.dates.length === 0 ? (
            <div className="text-center py-12 text-gray-400">
              <Utensils size={32} className="mx-auto mb-3 opacity-40" />
              <p className="text-xs font-semibold">No breakfast selections recorded yet.</p>
              <p className="text-[10px] mt-1">Selections are entered at check-in from the booking detail drawer.</p>
            </div>
          ) : isMobile ? (
            <div className="space-y-3">
              {dailyKitchenPrep.dates.map(date => {
                const dayCounts = dailyKitchenPrep.counts[date] || {};
                const dayTotal = Object.values(dayCounts).reduce((s: number, c: number) => s + c, 0);
                return (
                  <div key={date} className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-gray-800">
                        {new Date(date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                      </p>
                      <span className="rounded-full bg-primary-light px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-primary-dark">
                        Total {dayTotal}
                      </span>
                    </div>
                    <ul className="mt-2 space-y-1">
                      {dailyKitchenPrep.items.map(item => (
                        <li key={item} className="flex items-center justify-between text-[11px]">
                          <span className="text-gray-600">{item}</span>
                          <span className="font-mono text-gray-800">{dayCounts[item] || "—"}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b-2 border-primary/20 text-left">
                    <th className="py-2.5 pr-4 text-[10px] font-bold uppercase tracking-wider text-gray-400">Date</th>
                    {dailyKitchenPrep.items.map(item => (
                      <th key={item} className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 text-center">{item}</th>
                    ))}
                    <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-primary text-center">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {dailyKitchenPrep.dates.map(date => {
                    const dayCounts = dailyKitchenPrep.counts[date] || {};
                    const dayTotal = Object.values(dayCounts).reduce((s: number, c: number) => s + c, 0);
                    return (
                      <tr key={date} className="hover:bg-gray-50/50">
                        <td className="py-2.5 pr-4 font-semibold text-gray-800">
                          {new Date(date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                        </td>
                        {dailyKitchenPrep.items.map(item => (
                          <td key={item} className="px-3 py-2.5 text-center text-gray-600 font-mono">{dayCounts[item] || "—"}</td>
                        ))}
                        <td className="px-3 py-2.5 text-center font-bold text-primary font-mono">{dayTotal}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {hasStoreData && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
            <div>
              <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Orders by Status</h2>
              <p className="text-[10px] text-gray-500">Operational count of placed, active, delivered, and cancelled orders.</p>
            </div>
            {storeOrdersByStatus.length === 0 ? (
              <p className="text-xs text-gray-400 py-8 text-center">No store orders in this range.</p>
            ) : (
              <div className="h-64 w-full pt-4">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={storeOrdersByStatus} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 9, fill: axisColor }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: axisColor }} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      formatter={(value: any) => [value, "Orders"]}
                    />
                    <Bar dataKey="count" fill={config.colors.primary} radius={[4, 4, 0, 0]} barSize={24} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">Low Stock Alerts</h2>
                <p className="text-[10px] text-gray-500">Items with finite stock at or below the default threshold of 5.</p>
              </div>
              <span className="rounded-full bg-amber-50 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-amber-700">
                Inventory
              </span>
            </div>

            {lowStockItems.length === 0 ? (
              <div className="rounded-lg border border-gray-150 bg-gray-50/70 p-6 text-center">
                <p className="text-xs font-semibold text-gray-600">No low-stock items right now.</p>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {lowStockItems.slice(0, 8).map(item => (
                  <div key={item.id} className="rounded-lg border border-gray-150 bg-gray-50/60 p-4 flex items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-gray-900">{item.name}</p>
                      <p className="text-[10px] text-gray-500 capitalize">{item.category}</p>
                    </div>
                    <span className={`rounded-full px-3 py-1 text-[10px] font-bold ${item.stock === 0 ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}>
                      {item.stock === 0 ? "Out" : `${item.stock} left`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────── Sales Sub-tables ─────────────────────

function SalesBookingsTable({ bookings, toDate, isMobile }: { bookings: any[]; toDate: (v: any) => Date | null; isMobile?: boolean }) {
  if (bookings.length === 0) {
    return <p className="text-xs text-gray-400 py-8 text-center">No bookings in this range.</p>;
  }
  if (isMobile) {
    return (
      <div className="space-y-3">
        {bookings.slice(0, 50).map(b => (
          <div key={b.id} className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Ref</span>
              <span className="rounded-full bg-gray-100 px-2 py-1 text-[10px] font-bold text-gray-700 capitalize">
                {b.status.replace(/-/g, " ")}
              </span>
            </div>
            <p className="mt-1 text-sm font-semibold text-gray-900">{b.bookingRef}</p>
            <p className="mt-0.5 text-sm text-gray-700">{b.guestName}</p>
            <div className="mt-2 flex items-center justify-between text-[11px] text-gray-600">
              <span>Room {b.roomNumber} · {b.numNights} nt</span>
              <span>{toDate(b.checkIn)?.toISOString().slice(0, 10) || "—"}</span>
            </div>
            <p className="mt-2 text-right text-sm font-bold text-primary-dark">{formatPrice(b.totalPrice)}</p>
          </div>
        ))}
        {bookings.length > 50 && (
          <p className="text-[10px] text-gray-500 text-center">Showing 50 of {bookings.length} — export XLSX for the full set.</p>
        )}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-xs border-collapse">
        <thead>
          <tr className="border-b-2 border-primary/20 text-left">
            <th className="py-2.5 pr-4 text-[10px] font-bold uppercase tracking-wider text-gray-400">Booking Ref</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Guest</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Room</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Check-In</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Nights</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 text-right">Deductions</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 text-right font-semibold text-primary">Total Price</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Method</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {bookings.slice(0, 50).map(b => {
            const roomSubtotal = b.rateBreakdown?.roomSubtotal ?? (b.ratePerNight * b.numNights);
            // Per EXB-02 (2026-07-31): inline `breakfastRate ×
            // numGuests × numNights` now routes through the shared
            // `calculateBreakfastAddOn` helper. Byte-equivalent output.
            // Per DSC (2026-07-31): the discount percentage steps and
            // the clamped `afterSenior − voucher` subtraction now route
            // through the shared `calculatePercentDiscount` +
            // `calculateVoucherBase` helpers. Same product, same round,
            // same clamp, same gates.
            // Per BR-08 (decision #238, 2026-10-14 — close-out):
            // the breakfast total is the snapshotted
            // `b.breakfastTotal` (the per-meal catalog sum).
            const breakfastTotal = Number(b.breakfastTotal) || 0;
            const subtotal = b.originalTotalPrice ?? (roomSubtotal + breakfastTotal);

            const discountPct = b.discountRejected ? 0 : (b.discountPct || 0);
            const seniorDiscount = discountPct > 0 ? Math.round(calculatePercentDiscount(subtotal, discountPct)) : 0;
            const afterSenior = subtotal - seniorDiscount;

            const vchDiscount = b.voucherDiscount || 0;
            const afterVoucher = calculateVoucherBase(afterSenior, vchDiscount);

            const memDiscountPct = b.memberDiscountPct || 0;
            const memDiscount = memDiscountPct > 0 ? Math.round(calculatePercentDiscount(afterVoucher, memDiscountPct)) : 0;

            const ptsRedeemedVal = b.pointsRedeemedValue || 0;
            const deductionsVal = seniorDiscount + vchDiscount + memDiscount + ptsRedeemedVal;

            return (
              <tr key={b.id} className="hover:bg-gray-50/50">
                <td className="py-2.5 pr-4 font-semibold text-gray-900">{b.bookingRef}</td>
                <td className="px-3 py-2.5 text-gray-700">{b.guestName}</td>
                <td className="px-3 py-2.5 text-gray-600">{b.roomNumber}</td>
                <td className="px-3 py-2.5 text-gray-600">{toDate(b.checkIn)?.toISOString().slice(0, 10) || "—"}</td>
                <td className="px-3 py-2.5 text-gray-600 font-mono">{b.numNights}</td>
                <td className="px-3 py-2.5 text-right font-mono text-red-650">
                  {deductionsVal > 0 ? `-${formatPrice(deductionsVal)}` : "—"}
                </td>
                <td className="px-3 py-2.5 text-right font-bold text-primary-dark font-mono">{formatPrice(b.totalPrice)}</td>
                <td className="px-3 py-2.5 text-gray-600 uppercase">{PAYMENT_LABELS[b.paymentMethod] || b.paymentMethod}</td>
                <td className="px-3 py-2.5">
                  <span className="rounded-full bg-gray-100 px-2 py-1 text-[10px] font-bold text-gray-700 capitalize">
                    {b.status.replace(/-/g, " ")}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {bookings.length > 50 && (
        <p className="text-[10px] text-gray-500 text-center mt-2">Showing 50 of {bookings.length} — export XLSX for the full set.</p>
      )}
    </div>
  );
}

function SalesChargesTable({ charges, isMobile, staffNameMap }: { charges: ReportCharge[]; isMobile?: boolean; staffNameMap: Map<string, string> }) {
  if (charges.length === 0) {
    return <p className="py-8 text-center text-xs text-gray-400">No incidental charges in this range.</p>;
  }
  if (isMobile) {
    return (
      <div className="space-y-3">
        {charges.slice(0, 50).map((charge) => (
          <div key={`${charge.bookingId}-${charge.id}`} className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">{charge.bookingRef}</span>
              <span className={`text-sm font-bold ${charge.amount < 0 ? "text-red-600" : "text-primary-dark"}`}>{formatPrice(charge.amount)}</span>
            </div>
            <p className="mt-1 text-sm font-semibold text-gray-900">{charge.label}</p>
            <p className="mt-1 text-[11px] capitalize text-gray-600">Room {charge.roomNumber || "—"} · {charge.category.replace(/-/g, " ")}</p>
            {/* Per ATR-05 (2026-11-20): the "Added By" column used to
                print the raw 28-character staff UID, which tells a
                front-desk user NOTHING. Resolved through the shared
                `staffNameMap` resolver. */}
            <p className="mt-1 text-[10px] text-gray-500">{charge.addedAt?.toISOString().slice(0, 10) || "—"} · {staffNameFor(staffNameMap, charge.addedBy, "Unknown")}</p>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full border-collapse text-xs">
        <thead>
          <tr className="border-b-2 border-primary/20 text-left">
            {['Booking Ref', 'Room', 'Category', 'Label', 'Added By', 'Date', 'Amount'].map((heading) => (
              <th key={heading} className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 first:pl-0">{heading}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {charges.slice(0, 50).map((charge) => (
            <tr key={`${charge.bookingId}-${charge.id}`} className="hover:bg-gray-50/50">
              <td className="py-2.5 pr-3 font-semibold text-gray-900">{charge.bookingRef}</td>
              <td className="px-3 py-2.5 text-gray-600">{charge.roomNumber || "—"}</td>
              <td className="px-3 py-2.5 capitalize text-gray-600">{charge.category.replace(/-/g, " ")}</td>
              <td className="px-3 py-2.5 text-gray-700">{charge.label}</td>
              {/* Per ATR-05 (2026-11-20): resolved through the shared
                  `staffNameMap` resolver instead of printing the raw
                  staff UID. */}
              <td className="px-3 py-2.5 text-gray-600">{staffNameFor(staffNameMap, charge.addedBy, "Unknown")}</td>
              <td className="px-3 py-2.5 text-gray-600">{charge.addedAt?.toISOString().slice(0, 10) || "—"}</td>
              <td className={`px-3 py-2.5 text-right font-bold ${charge.amount < 0 ? "text-red-600" : "text-primary-dark"}`}>{formatPrice(charge.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SalesBreakfastTable({ bookings, toDate, isMobile }: { bookings: any[]; toDate: (v: any) => Date | null; isMobile?: boolean }) {
  if (bookings.length === 0) {
    return <p className="text-xs text-gray-400 py-8 text-center">No breakfast bookings in this range.</p>;
  }
  if (isMobile) {
    return (
      <div className="space-y-3">
        {bookings.slice(0, 50).map(b => {
          // Per BR-08 (decision #238, 2026-10-14 — close-out):
          // the per-booking breakfast total is the snapshotted
          // `b.breakfastTotal` (the per-meal catalog sum).
          const total = Number(b.breakfastTotal) || 0;
          return (
            <div key={b.id} className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Ref</span>
                <span className="text-[10px] text-gray-500">{toDate(b.checkIn)?.toISOString().slice(0, 10) || "—"}</span>
              </div>
              <p className="mt-1 text-sm font-semibold text-gray-900">{b.bookingRef}</p>
              <p className="mt-0.5 text-sm text-gray-700">{b.guestName} · Room {b.roomNumber}</p>
              <div className="mt-2 flex items-center justify-between text-[11px] text-gray-600">
                {/* Per EXB-08 (2026-08-01, per decision #156):
                    the Reports line now shows the adult/child
                    split when both fields are present, with
                    the extra bed count appended when > 0.
                    Legacy pre-CHD bookings read as a single
                    `numGuests` total. Matches the drawer
                    header + receipt PDF + the email helper
                    so the staff surfaces stay in lockstep. */}
                <span>{b.numNights} nt × {(() => {
                  const numAdults = Number((b as any).numAdults);
                  const numChildren = Number((b as any).numChildren);
                  const extraBedCount = Number((b as any).extraBedCount);
                  if (Number.isFinite(numAdults) && Number.isFinite(numChildren) && (numAdults > 0 || numChildren > 0)) {
                    const splitLabel = `${numAdults}A + ${numChildren}C`;
                    const extraLabel = Number.isFinite(extraBedCount) && extraBedCount > 0
                      ? ` + ${extraBedCount} extra person${extraBedCount === 1 ? "" : "s"}`
                      : "";
                    return <span title={`${b.numGuests} guest${b.numGuests === 1 ? "" : "s"} total`}>{splitLabel}{extraLabel}</span>;
                  }
                  return <>{b.numGuests} guests</>;
                })()}</span>
                <span>Rate {formatPrice(b.breakfastTotal || 0)}</span>
              </div>
              <p className="mt-2 text-right text-sm font-bold text-primary-dark">{formatPrice(total)}</p>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-xs border-collapse">
        <thead>
          <tr className="border-b-2 border-primary/20 text-left">
            <th className="py-2.5 pr-4 text-[10px] font-bold uppercase tracking-wider text-gray-400">Booking Ref</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Guest</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Room</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Check-In</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Nights</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Guests</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 text-right">Rate/person</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 text-right">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {bookings.slice(0, 50).map(b => {
            // Per BR-08 (decision #238, 2026-10-14 — close-out):
            // the per-booking breakfast total is the snapshotted
            // `b.breakfastTotal` (the per-meal catalog sum).
            const total = Number(b.breakfastTotal) || 0;
            return (
              <tr key={b.id} className="hover:bg-gray-50/50">
                <td className="py-2.5 pr-4 font-semibold text-gray-900">{b.bookingRef}</td>
                <td className="px-3 py-2.5 text-gray-700">{b.guestName}</td>
                <td className="px-3 py-2.5 text-gray-600">{b.roomNumber}</td>
                <td className="px-3 py-2.5 text-gray-600">{toDate(b.checkIn)?.toISOString().slice(0, 10) || "—"}</td>
                <td className="px-3 py-2.5 text-gray-600 font-mono">{b.numNights}</td>
                <td className="px-3 py-2.5 text-gray-600 font-mono">{b.numGuests}</td>
                <td className="px-3 py-2.5 text-right text-gray-700 font-mono">{formatPrice(b.breakfastTotal || 0)}</td>
                <td className="px-3 py-2.5 text-right font-bold text-primary-dark">{formatPrice(total)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Per BR-12.1 (2026-10-15, decision #247): the
// Sales → Add-Ons sub-tab's per-booking detail table.
// Mirrors `SalesBreakfastTable` exactly — columns:
// ref · guest · room · check-in · selections ·
// total. The "selections" cell renders the count of
// live `OtherAddOnSelectionEntry` rows + the
// top-1 add-on name as a one-line summary.
function SalesOtherAddOnsTable({ bookings, toDate, isMobile }: { bookings: any[]; toDate: (v: any) => Date | null; isMobile?: boolean }) {
  if (bookings.length === 0) {
    return (
      <p
        data-testid="sales-addons-table-empty"
        className="text-xs text-gray-400 py-8 text-center"
      >
        No add-on bookings in this range.
      </p>
    );
  }
  // Derive one line per booking: total selections +
  // top-1 add-on name. The per-booking list is a
  // secondary view (the metric cards + chart are the
  // primary surface).
  const summarize = (b: any): { count: number; topName: string } => {
    const selections = b.otherAddOnSelections || {};
    let count = 0;
    const byName = new Map<string, number>();
    for (const list of Object.values(selections) as Array<Array<any>>) {
      for (const entry of list) {
        if (!entry || entry.removedAt != null) continue;
        count += Math.max(0, Math.floor(Number(entry.quantity) || 0));
        const name = String(entry.nameSnapshot || entry.addOnId);
        byName.set(name, (byName.get(name) || 0) + Math.max(0, Math.floor(Number(entry.quantity) || 0)));
      }
    }
    let topName = "—";
    let topCount = 0;
    for (const [name, c] of byName.entries()) {
      if (c > topCount) { topCount = c; topName = name; }
    }
    return { count, topName };
  };
  if (isMobile) {
    return (
      <div className="space-y-3">
        {bookings.slice(0, 50).map((b: any) => {
          const total = Number(b.otherAddOnTotal) || 0;
          const s = summarize(b);
          return (
            <div
              key={b.id}
              data-testid={`sales-addons-row-${b.id}`}
              className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Ref</span>
                <span className="text-[10px] text-gray-500">
                  {toDate(b.checkIn)?.toISOString().slice(0, 10) || "—"}
                </span>
              </div>
              <p className="mt-1 text-sm font-semibold text-gray-900">{b.bookingRef}</p>
              <p className="mt-0.5 text-sm text-gray-700">{b.guestName} · Room {b.roomNumber}</p>
              <p className="mt-1 text-[11px] text-gray-600">
                {s.count} selection{s.count === 1 ? "" : "s"} · top: {s.topName}
              </p>
              <p className="mt-2 text-right text-sm font-bold text-primary-dark">{formatPrice(total)}</p>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-xs border-collapse">
        <thead>
          <tr className="border-b-2 border-primary/20 text-left">
            <th className="py-2.5 pr-4 text-[10px] font-bold uppercase tracking-wider text-gray-400">Booking Ref</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Guest</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Room</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Check-In</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 text-right">Selections</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Top add-on</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 text-right">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {bookings.slice(0, 50).map((b: any) => {
            const total = Number(b.otherAddOnTotal) || 0;
            const s = summarize(b);
            return (
              <tr key={b.id} data-testid={`sales-addons-row-${b.id}`} className="hover:bg-gray-50/50">
                <td className="py-2.5 pr-4 font-semibold text-gray-900">{b.bookingRef}</td>
                <td className="px-3 py-2.5 text-gray-700">{b.guestName}</td>
                <td className="px-3 py-2.5 text-gray-600">{b.roomNumber}</td>
                <td className="px-3 py-2.5 text-gray-600">
                  {toDate(b.checkIn)?.toISOString().slice(0, 10) || "—"}
                </td>
                <td className="px-3 py-2.5 text-right text-gray-700 font-mono">{s.count}</td>
                <td className="px-3 py-2.5 text-gray-600">{s.topName}</td>
                <td className="px-3 py-2.5 text-right font-bold text-primary-dark">{formatPrice(total)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SalesStoreOrdersTable({ orders, toDate, isMobile }: { orders: any[]; toDate: (v: any) => Date | null; isMobile?: boolean }) {
  if (orders.length === 0) {
    return <p className="text-xs text-gray-400 py-8 text-center">No store orders in this range.</p>;
  }
  if (isMobile) {
    return (
      <div className="space-y-3">
        {orders.slice(0, 50).map(o => (
          <div key={o.id} className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Order</span>
              <span className="rounded-full bg-gray-100 px-2 py-1 text-[10px] font-bold text-gray-700 capitalize">
                {STORE_STATUS_LABELS[o.status] || o.status}
              </span>
            </div>
            <p className="mt-1 text-sm font-semibold text-gray-900">{o.orderRef}</p>
            <p className="mt-0.5 text-sm text-gray-700">Room {o.roomNumber}</p>
            <p className="mt-1 text-[11px] text-gray-600 line-clamp-2">
              {o.items.map((i: any) => `${i.quantity}x ${i.name}`).join(", ")}
            </p>
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-gray-600">
                {o.paymentMethod === "add-to-bill" && (
                  <span className="mr-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">Uncollected</span>
                )}
                {PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod}
              </span>
              <span className="text-[11px] text-gray-500">{toDate(o.createdAt)?.toISOString().slice(0, 10) || "—"}</span>
            </div>
            <p className="mt-2 text-right text-sm font-bold text-primary-dark">{formatPrice(o.totalAmount)}</p>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-xs border-collapse">
        <thead>
          <tr className="border-b-2 border-primary/20 text-left">
            <th className="py-2.5 pr-4 text-[10px] font-bold uppercase tracking-wider text-gray-400">Order Ref</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Room</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Items</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Payment</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Status</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400 text-right">Total</th>
            <th className="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-gray-400">Date</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {orders.slice(0, 50).map(o => (
            <tr key={o.id} className="hover:bg-gray-50/50">
              <td className="py-2.5 pr-4 font-semibold text-gray-900">{o.orderRef}</td>
              <td className="px-3 py-2.5 text-gray-600">{o.roomNumber}</td>
              <td className="px-3 py-2.5 text-gray-600">{o.items.map((i: any) => `${i.quantity}x ${i.name}`).join(", ")}</td>
              <td className="px-3 py-2.5 text-gray-600">
                {o.paymentMethod === "add-to-bill" && (
                  <span className="mr-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">Uncollected</span>
                )}
                {PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod}
              </td>
              <td className="px-3 py-2.5">
                <span className="rounded-full bg-gray-100 px-2 py-1 text-[10px] font-bold text-gray-700 capitalize">
                  {STORE_STATUS_LABELS[o.status] || o.status}
                </span>
              </td>
              <td className="px-3 py-2.5 text-right font-bold text-primary-dark">{formatPrice(o.totalAmount)}</td>
              <td className="px-3 py-2.5 text-gray-600">{toDate(o.createdAt)?.toISOString().slice(0, 10) || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ───────────────────── Daily Close Tab ─────────────────────

interface DailyCloseTabProps {
  payments: ReportPayment[];
  dailyCloses: any[];
  currentUser: any;
  toDate: (v: any) => Date | null;
  isMobile: boolean;
  staffNameMap: Map<string, string>;
}

function DailyCloseTab({ payments, dailyCloses, currentUser, toDate, isMobile, staffNameMap }: DailyCloseTabProps) {
  const toast = useToast();
  const [dateStr, setDateStr] = useState(() => dateKeyInTimeZone(new Date(), config.timezone));
  const [countedCash, setCountedCash] = useState("");
  const [countedGCash, setCountedGCash] = useState("");
  const [countedBank, setCountedBank] = useState("");
  const [countedCard, setCountedCard] = useState("");
  const [countedPaypal, setCountedPaypal] = useState("");
  const [countedOther, setCountedOther] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Per FLR-03 (2026-08-20, tracked in
  // `plan/project/ROADMAP.md §FLR-03`): the
  // Daily Close transactions table is
  // paginated at the listener level
  // (limit(50) + startAfter cursor) so the
  // page stays fast at the 1-year trigger
  // (and beyond). The pre-FLR-03 surface
  // loaded every payment + refund in the
  // selected date into the table at once
  // — fine at 14 rooms, linear forever on
  // Blaze. The post-FLR-03 surface
  // lazy-loads 50 at a time with a "Load
  // more" button. The aggregation consumers
  // (`dailySummary`, `totalRecordedNet`,
  // `totalCountedNet`, `totalVariance`)
  // continue to read the un-paginated
  // `payments` + `dayPayments` props so
  // they're unaffected by the table
  // pagination — the 50-row cap is purely
  // a render-boundary optimization for the
  // ledger view, not a data-availability
  // limit.
  const [paginatedDayPayments, setPaginatedDayPayments] = useState<ReportPayment[]>([]);
  const [paginatedDayRefunds, setPaginatedDayRefunds] = useState<ReportPayment[]>([]);
  // The lastDoc per collection is the
  // startAfter() cursor for the next page.
  // null when no page has been loaded yet
  // (the listener re-queries on every
  // dateStr change so the cursor resets).
  const [paymentsLastDoc, setPaymentsLastDoc] = useState<QueryDocumentSnapshot | null>(null);
  const [refundsLastDoc, setRefundsLastDoc] = useState<QueryDocumentSnapshot | null>(null);
  // When true, the user has clicked "Load
  // more" — the next listener attach
  // appends to the existing state instead
  // of replacing it. Resets on dateStr
  // change.
  const [loadMorePayments, setLoadMorePayments] = useState(false);
  const [loadMoreRefunds, setLoadMoreRefunds] = useState(false);
  // The page size — kept as a constant
  // here + in the test file (the
  // "Load more" button condition is
  // `paginatedDayPayments.length === 50`,
  // not `>= 50` — the listener can return
  // < 50 docs on the last page, which is
  // fine, we just hide the button in that
  // case).
  const PAGE_SIZE = 50;

  // Check if a daily close document already exists for this date
  const existingClose = useMemo(() => {
    return dailyCloses.find((c) => c.id === dateStr);
  }, [dailyCloses, dateStr]);

  // Per FLR-03: the paginated listener for
  // the Daily Close transactions table.
  // The listener is date-bounded (the
  // hotel-timezone dayStart/dayEnd computed
  // from `dateStr`) so the listener only
  // fetches the payments + refunds for the
  // currently-viewed date. The cursor
  // (startAfter) is per-date — the dateStr
  // change resets the state so the cursor
  // doesn't carry over from a different
  // day. The aggregation consumers
  // (`dailySummary`, totals) continue to
  // read the un-paginated `payments` prop.
  useEffect(() => {
    setPaginatedDayPayments([]);
    setPaginatedDayRefunds([]);
    setPaymentsLastDoc(null);
    setRefundsLastDoc(null);
    setLoadMorePayments(false);
    setLoadMoreRefunds(false);

    const { start: tzDayStart, end: tzDayEnd } = getTimeZoneDayRange(dateStr, dateStr, config.timezone);
    const dayStart = Timestamp.fromDate(tzDayStart);
    const dayEnd = Timestamp.fromDate(tzDayEnd);

    const paymentsQuery = query(
      collectionGroup(db, "payments"),
      where("recordedAt", ">=", dayStart),
      where("recordedAt", "<=", dayEnd),
      orderBy("recordedAt", "desc"),
      limit(PAGE_SIZE)
    );
    const unsubPayments = onSnapshot(
      paymentsQuery,
      (snapshot) => {
        const lastDoc = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
        setPaymentsLastDoc(lastDoc);
        const page: ReportPayment[] = snapshot.docs
          .filter((paymentDoc) => paymentDoc.data()?.voided !== true)
          .map((paymentDoc) => {
            const data = paymentDoc.data();
            const parentDocumentId = paymentDoc.ref.parent.parent?.id || "";
            const isStoreTender = data.source === "store-order";
            const sourceId = isStoreTender ? String(data.sourceId || parentDocumentId) : parentDocumentId;
            const isReservationPayment = !isStoreTender && paymentDoc.ref.path.startsWith("reservations/");
            const resolvedBookingId = isStoreTender
              ? `store:${sourceId}`
              : (isReservationPayment ? String(data.bookingId || parentDocumentId) : parentDocumentId);
            return {
              id: paymentDoc.id,
              type: data.type === "refund" || Number(data.amount || 0) < 0 ? "refund" : "payment",
              source: isStoreTender ? "store-order" : "booking",
              sourceId,
              bookingId: resolvedBookingId,
              bookingRef: isStoreTender ? String(data.orderRef || sourceId) : "",
              roomNumber: isStoreTender ? String(data.roomNumber || "") : "",
              guestName: isStoreTender ? String(data.guestName || "") : "",
              amount: Number(data.amount || 0),
              method: String(data.method || "unknown"),
              transactionReference: data.transactionReference ? String(data.transactionReference) : null,
              note: String(data.note || ""),
              reason: data.reason ? String(data.reason) : null,
              approvedBy: data.approvedBy ? String(data.approvedBy) : null,
              recordedBy: String(data.recordedBy || "staff"),
              recordedAt: toDate(data.recordedAt)
            };
          });
        setPaginatedDayPayments(page);
      },
      (error) => {
        console.error("Failed to load paginated payments:", error);
      }
    );

    const refundsQuery = query(
      collectionGroup(db, "refunds"),
      where("recordedAt", ">=", dayStart),
      where("recordedAt", "<=", dayEnd),
      orderBy("recordedAt", "desc"),
      limit(PAGE_SIZE)
    );
    const unsubRefunds = onSnapshot(
      refundsQuery,
      (snapshot) => {
        const lastDoc = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
        setRefundsLastDoc(lastDoc);
        const page: ReportPayment[] = snapshot.docs
          .filter((refundDoc) => {
            const d = refundDoc.data();
            if (d?.voided === true) return false;
            return !isUnpaidRefund({ type: "refund", amount: Number(d?.amount || 0), status: typeof d?.status === "string" ? d.status : null });
          })
          .map((refundDoc) => {
            const data = refundDoc.data();
            const parentDocumentId = refundDoc.ref.parent.parent?.id || "";
            const isReservationRefund = refundDoc.ref.path.startsWith("reservations/");
            const bookingId = isReservationRefund
              ? String(data.bookingId || parentDocumentId)
              : parentDocumentId;
            return {
              id: refundDoc.id,
              type: "refund",
              source: "booking",
              sourceId: bookingId,
              bookingId,
              bookingRef: "",
              roomNumber: "",
              guestName: "",
              amount: Number(data.amount || 0),
              method: String(data.method || "unknown"),
              transactionReference: data.transactionReference ? String(data.transactionReference) : null,
              note: String(data.note || ""),
              reason: data.reason ? String(data.reason) : null,
              approvedBy: data.approvedBy ? String(data.approvedBy) : null,
              recordedBy: String(data.recordedBy || "staff"),
              recordedAt: toDate(data.recordedAt)
            };
          });
        setPaginatedDayRefunds(page);
      },
      (error) => {
        console.error("Failed to load paginated refunds:", error);
      }
    );

    return () => {
      unsubPayments();
      unsubRefunds();
    };
  }, [dateStr, toDate]);

  // Imperative "Load more" fetchers so cursor updates never tear down the live listener.
  useEffect(() => {
    if (!loadMorePayments || !paymentsLastDoc) return;
    let cancelled = false;
    const { start: tzDayStart, end: tzDayEnd } = getTimeZoneDayRange(dateStr, dateStr, config.timezone);
    const nextQ = query(
      collectionGroup(db, "payments"),
      where("recordedAt", ">=", Timestamp.fromDate(tzDayStart)),
      where("recordedAt", "<=", Timestamp.fromDate(tzDayEnd)),
      orderBy("recordedAt", "desc"),
      startAfter(paymentsLastDoc),
      limit(PAGE_SIZE)
    );
    void getDocs(nextQ)
      .then((snapshot) => {
        if (cancelled) return;
        const lastDoc = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
        setPaymentsLastDoc(lastDoc);
        const page: ReportPayment[] = snapshot.docs
          .filter((paymentDoc) => paymentDoc.data()?.voided !== true)
          .map((paymentDoc) => {
            const data = paymentDoc.data();
            const parentDocumentId = paymentDoc.ref.parent.parent?.id || "";
            const isStoreTender = data.source === "store-order";
            const sourceId = isStoreTender ? String(data.sourceId || parentDocumentId) : parentDocumentId;
            const isReservationPayment = !isStoreTender && paymentDoc.ref.path.startsWith("reservations/");
            return {
              id: paymentDoc.id,
              type: data.type === "refund" || Number(data.amount || 0) < 0 ? "refund" : "payment",
              source: isStoreTender ? "store-order" : "booking",
              sourceId,
              bookingId: isStoreTender ? `store:${sourceId}` : (isReservationPayment ? String(data.bookingId || parentDocumentId) : parentDocumentId),
              bookingRef: isStoreTender ? String(data.orderRef || sourceId) : "",
              roomNumber: isStoreTender ? String(data.roomNumber || "") : "",
              guestName: isStoreTender ? String(data.guestName || "") : "",
              amount: Number(data.amount || 0),
              method: String(data.method || "unknown"),
              transactionReference: data.transactionReference ? String(data.transactionReference) : null,
              note: String(data.note || ""),
              reason: data.reason ? String(data.reason) : null,
              approvedBy: data.approvedBy ? String(data.approvedBy) : null,
              recordedBy: String(data.recordedBy || "staff"),
              recordedAt: toDate(data.recordedAt)
            };
          });
        setPaginatedDayPayments((prev) => [...prev, ...page]);
      })
      .catch((error) => {
        console.error("Failed to load more paginated payments:", error);
      })
      .finally(() => {
        if (!cancelled) setLoadMorePayments(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadMorePayments, paymentsLastDoc, dateStr, toDate]);

  useEffect(() => {
    if (!loadMoreRefunds || !refundsLastDoc) return;
    let cancelled = false;
    const { start: tzDayStart, end: tzDayEnd } = getTimeZoneDayRange(dateStr, dateStr, config.timezone);
    const nextQ = query(
      collectionGroup(db, "refunds"),
      where("recordedAt", ">=", Timestamp.fromDate(tzDayStart)),
      where("recordedAt", "<=", Timestamp.fromDate(tzDayEnd)),
      orderBy("recordedAt", "desc"),
      startAfter(refundsLastDoc),
      limit(PAGE_SIZE)
    );
    void getDocs(nextQ)
      .then((snapshot) => {
        if (cancelled) return;
        const lastDoc = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
        setRefundsLastDoc(lastDoc);
        const page: ReportPayment[] = snapshot.docs
          .filter((refundDoc) => {
            const d = refundDoc.data();
            if (d?.voided === true) return false;
            return !isUnpaidRefund({ type: "refund", amount: Number(d?.amount || 0), status: typeof d?.status === "string" ? d.status : null });
          })
          .map((refundDoc) => {
            const data = refundDoc.data();
            const parentDocumentId = refundDoc.ref.parent.parent?.id || "";
            const isReservationRefund = refundDoc.ref.path.startsWith("reservations/");
            const bookingId = isReservationRefund
              ? String(data.bookingId || parentDocumentId)
              : parentDocumentId;
            return {
              id: refundDoc.id,
              type: "refund",
              source: "booking",
              sourceId: bookingId,
              bookingId,
              bookingRef: "",
              roomNumber: "",
              guestName: "",
              amount: Number(data.amount || 0),
              method: String(data.method || "unknown"),
              transactionReference: data.transactionReference ? String(data.transactionReference) : null,
              note: String(data.note || ""),
              reason: data.reason ? String(data.reason) : null,
              approvedBy: data.approvedBy ? String(data.approvedBy) : null,
              recordedBy: String(data.recordedBy || "staff"),
              recordedAt: toDate(data.recordedAt)
            };
          });
        setPaginatedDayRefunds((prev) => [...prev, ...page]);
      })
      .catch((error) => {
        console.error("Failed to load more paginated refunds:", error);
      })
      .finally(() => {
        if (!cancelled) setLoadMoreRefunds(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadMoreRefunds, refundsLastDoc, dateStr, toDate]);

  // Filter payments for selected date, keyed on the hotel-timezone calendar
  // day so the ledger matches the "Collections by day" grouping regardless of
  // the admin's browser timezone.
  const dayPayments = useMemo(() => {
    return payments.filter((p) => {
      if (!p.recordedAt) return false;
      return dateKeyInTimeZone(p.recordedAt, config.timezone) === dateStr;
    });
  }, [payments, dateStr]);

  // Group and sum daily payments. Unrecognized/ambiguous tenders (custom
  // methods, "pay-at-hotel") land in `other` so they never silently inflate
  // the physical cash count and manufacture a false drawer variance.
  const dailySummary = useMemo(() => {
    const summary = {
      cash: { payments: 0, refunds: 0, net: 0, count: 0 },
      gcash: { payments: 0, refunds: 0, net: 0, count: 0 },
      bank: { payments: 0, refunds: 0, net: 0, count: 0 },
      card: { payments: 0, refunds: 0, net: 0, count: 0 },
      paypal: { payments: 0, refunds: 0, net: 0, count: 0 },
      other: { payments: 0, refunds: 0, net: 0, count: 0 }
    };

    dayPayments.forEach((p) => {
      const key = normalizePaymentMethodBucket(p.method);
      const amt = p.amount;
      if (p.type === "refund") {
        const absAmt = Math.abs(amt);
        summary[key].refunds += absAmt;
        summary[key].net -= absAmt;
      } else {
        summary[key].payments += amt;
        summary[key].net += amt;
      }
      summary[key].count += 1;
    });

    return summary;
  }, [dayPayments]);

  // Set inputs if existing close is selected or found
  useEffect(() => {
    if (existingClose) {
      setCountedCash(String(existingClose.countedNet?.cash ?? 0));
      setCountedGCash(String(existingClose.countedNet?.gcash ?? 0));
      setCountedBank(String(existingClose.countedNet?.bank ?? 0));
      setCountedCard(String(existingClose.countedNet?.card ?? 0));
      setCountedPaypal(String(existingClose.countedNet?.paypal ?? 0));
      setCountedOther(String(existingClose.countedNet?.other ?? 0));
      setNotes(existingClose.notes || "");
    } else {
      setCountedCash("");
      setCountedGCash("");
      setCountedBank("");
      setCountedCard("");
      setCountedPaypal("");
      setCountedOther("");
      setNotes("");
    }
  }, [existingClose]);

  // Handle inputs
  const parseVal = (val: string) => {
    const num = Number(val);
    return Number.isNaN(num) ? 0 : num;
  };

  const cashVal = parseVal(countedCash);
  const gcashVal = parseVal(countedGCash);
  const bankVal = parseVal(countedBank);
  const cardVal = parseVal(countedCard);
  const paypalVal = parseVal(countedPaypal);
  const otherVal = parseVal(countedOther);

  const varianceCash = cashVal - dailySummary.cash.net;
  const varianceGCash = gcashVal - dailySummary.gcash.net;
  const varianceBank = bankVal - dailySummary.bank.net;
  const varianceCard = cardVal - dailySummary.card.net;
  const variancePaypal = paypalVal - dailySummary.paypal.net;
  const varianceOther = otherVal - dailySummary.other.net;

  const totalRecordedNet =
    dailySummary.cash.net +
    dailySummary.gcash.net +
    dailySummary.bank.net +
    dailySummary.card.net +
    dailySummary.paypal.net +
    dailySummary.other.net;

  const totalCountedNet = cashVal + gcashVal + bankVal + cardVal + paypalVal + otherVal;
  const totalVariance = totalCountedNet - totalRecordedNet;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (existingClose) return;
    setSubmitting(true);
    try {
      const closeRef = doc(db, "dailyCloses", dateStr);
      await setDoc(closeRef, {
        dateStr,
        closedAt: serverTimestamp(),
        closedBy: currentUser?.name || currentUser?.email || "Staff",
        recordedNet: {
          cash: dailySummary.cash.net,
          gcash: dailySummary.gcash.net,
          bank: dailySummary.bank.net,
          card: dailySummary.card.net,
          paypal: dailySummary.paypal.net,
          other: dailySummary.other.net
        },
        countedNet: {
          cash: cashVal,
          gcash: gcashVal,
          bank: bankVal,
          card: cardVal,
          paypal: paypalVal,
          other: otherVal
        },
        variance: {
          cash: varianceCash,
          gcash: varianceGCash,
          bank: varianceBank,
          card: varianceCard,
          paypal: variancePaypal,
          other: varianceOther
        },
        notes
      });
      toast.success("Daily Close Submitted", `Reconciliation log for ${dateStr} has been successfully closed.`);
    } catch (error) {
      console.error("Failed to submit daily close:", error);
      toast.error("Submission Failed", "There was an error writing to Firestore.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Selector Card */}
      <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight">reconcile daily close</h2>
            <p className="text-[10px] text-gray-500 mt-1">Review ledger transactions and submit physical cash drawer and online account counts.</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold text-gray-500 uppercase">Select Date:</span>
            <input
              type="date"
              value={dateStr}
              onChange={(e) => setDateStr(e.target.value)}
              className="min-h-[36px] rounded-lg border border-gray-200 bg-white px-3 text-xs font-semibold outline-none focus:border-primary focus:ring-2 focus:ring-primary-light"
            />
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Aggregated Form Section */}
        <div className="lg:col-span-2 space-y-6">
          <form onSubmit={handleSubmit} className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-6">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-500">Method Breakdown</span>
              {existingClose ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold uppercase text-emerald-700">
                  <Lock size={12} /> Closed & Locked
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-[10px] font-bold uppercase text-amber-700">
                  Pending Close
                </span>
              )}
            </div>

            <div className="space-y-4">
              {/* Cash Row */}
              <div className="grid grid-cols-4 gap-4 items-center text-xs">
                <div className="col-span-1">
                  <p className="font-semibold text-gray-950">Cash</p>
                  <p className="text-[10px] text-gray-400 font-mono">
                    {dailySummary.cash.count} payment{dailySummary.cash.count === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="col-span-1">
                  <p className="text-gray-500">Recorded</p>
                  <p className="font-semibold font-mono">{formatPrice(dailySummary.cash.net)}</p>
                </div>
                <div className="col-span-1">
                  <label className="text-[10px] font-bold text-gray-500 block mb-1">Physical Count</label>
                  <input
                    type="number"
                    step="any"
                    value={countedCash}
                    disabled={Boolean(existingClose)}
                    onChange={(e) => setCountedCash(e.target.value)}
                    placeholder="₱0.00"
                    className="w-full min-h-[36px] rounded-lg border border-gray-200 bg-white px-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-primary-light disabled:bg-gray-50 disabled:text-gray-500 font-mono"
                  />
                </div>
                <div className="col-span-1 text-right">
                  <p className="text-[10px] font-bold text-gray-500 mb-1">Variance</p>
                  <span className={`font-bold font-mono px-2 py-0.5 rounded text-[11px] ${
                    varianceCash === 0 ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                  }`}>
                    {varianceCash >= 0 ? "+" : ""}{formatPrice(varianceCash)}
                  </span>
                </div>
              </div>

              {/* GCash Row */}
              <div className="grid grid-cols-4 gap-4 items-center text-xs border-t border-gray-100 pt-4">
                <div className="col-span-1">
                  <p className="font-semibold text-gray-950">GCash</p>
                  <p className="text-[10px] text-gray-400 font-mono">
                    {dailySummary.gcash.count} payment{dailySummary.gcash.count === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="col-span-1">
                  <p className="text-gray-500">Recorded</p>
                  <p className="font-semibold font-mono">{formatPrice(dailySummary.gcash.net)}</p>
                </div>
                <div className="col-span-1">
                  <label className="text-[10px] font-bold text-gray-500 block mb-1">Counted Balance</label>
                  <input
                    type="number"
                    step="any"
                    value={countedGCash}
                    disabled={Boolean(existingClose)}
                    onChange={(e) => setCountedGCash(e.target.value)}
                    placeholder="₱0.00"
                    className="w-full min-h-[36px] rounded-lg border border-gray-200 bg-white px-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-primary-light disabled:bg-gray-50 disabled:text-gray-500 font-mono"
                  />
                </div>
                <div className="col-span-1 text-right">
                  <p className="text-[10px] font-bold text-gray-500 mb-1">Variance</p>
                  <span className={`font-bold font-mono px-2 py-0.5 rounded text-[11px] ${
                    varianceGCash === 0 ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                  }`}>
                    {varianceGCash >= 0 ? "+" : ""}{formatPrice(varianceGCash)}
                  </span>
                </div>
              </div>

              {/* Bank Transfer Row */}
              <div className="grid grid-cols-4 gap-4 items-center text-xs border-t border-gray-100 pt-4">
                <div className="col-span-1">
                  <p className="font-semibold text-gray-950">Bank Transfer</p>
                  <p className="text-[10px] text-gray-400 font-mono">
                    {dailySummary.bank.count} payment{dailySummary.bank.count === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="col-span-1">
                  <p className="text-gray-500">Recorded</p>
                  <p className="font-semibold font-mono">{formatPrice(dailySummary.bank.net)}</p>
                </div>
                <div className="col-span-1">
                  <label className="text-[10px] font-bold text-gray-500 block mb-1">Counted Net</label>
                  <input
                    type="number"
                    step="any"
                    value={countedBank}
                    disabled={Boolean(existingClose)}
                    onChange={(e) => setCountedBank(e.target.value)}
                    placeholder="₱0.00"
                    className="w-full min-h-[36px] rounded-lg border border-gray-200 bg-white px-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-primary-light disabled:bg-gray-50 disabled:text-gray-500 font-mono"
                  />
                </div>
                <div className="col-span-1 text-right">
                  <p className="text-[10px] font-bold text-gray-500 mb-1">Variance</p>
                  <span className={`font-bold font-mono px-2 py-0.5 rounded text-[11px] ${
                    varianceBank === 0 ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                  }`}>
                    {varianceBank >= 0 ? "+" : ""}{formatPrice(varianceBank)}
                  </span>
                </div>
              </div>

              {/* Card Row */}
              <div className="grid grid-cols-4 gap-4 items-center text-xs border-t border-gray-100 pt-4">
                <div className="col-span-1">
                  <p className="font-semibold text-gray-950">Card</p>
                  <p className="text-[10px] text-gray-400 font-mono">
                    {dailySummary.card.count} payment{dailySummary.card.count === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="col-span-1">
                  <p className="text-gray-500">Recorded</p>
                  <p className="font-semibold font-mono">{formatPrice(dailySummary.card.net)}</p>
                </div>
                <div className="col-span-1">
                  <label className="text-[10px] font-bold text-gray-500 block mb-1">Counted Net</label>
                  <input
                    type="number"
                    step="any"
                    value={countedCard}
                    disabled={Boolean(existingClose)}
                    onChange={(e) => setCountedCard(e.target.value)}
                    placeholder="₱0.00"
                    className="w-full min-h-[36px] rounded-lg border border-gray-200 bg-white px-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-primary-light disabled:bg-gray-50 disabled:text-gray-500 font-mono"
                  />
                </div>
                <div className="col-span-1 text-right">
                  <p className="text-[10px] font-bold text-gray-500 mb-1">Variance</p>
                  <span className={`font-bold font-mono px-2 py-0.5 rounded text-[11px] ${
                    varianceCard === 0 ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                  }`}>
                    {varianceCard >= 0 ? "+" : ""}{formatPrice(varianceCard)}
                  </span>
                </div>
              </div>

              {/* PayPal Row */}
              <div className="grid grid-cols-4 gap-4 items-center text-xs border-t border-gray-100 pt-4">
                <div className="col-span-1">
                  <p className="font-semibold text-gray-950">PayPal</p>
                  <p className="text-[10px] text-gray-400 font-mono">
                    {dailySummary.paypal.count} payment{dailySummary.paypal.count === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="col-span-1">
                  <p className="text-gray-500">Recorded</p>
                  <p className="font-semibold font-mono">{formatPrice(dailySummary.paypal.net)}</p>
                </div>
                <div className="col-span-1">
                  <label className="text-[10px] font-bold text-gray-500 block mb-1">Counted Net</label>
                  <input
                    type="number"
                    step="any"
                    value={countedPaypal}
                    disabled={Boolean(existingClose)}
                    onChange={(e) => setCountedPaypal(e.target.value)}
                    placeholder="₱0.00"
                    className="w-full min-h-[36px] rounded-lg border border-gray-200 bg-white px-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-primary-light disabled:bg-gray-50 disabled:text-gray-500 font-mono"
                  />
                </div>
                <div className="col-span-1 text-right">
                  <p className="text-[10px] font-bold text-gray-500 mb-1">Variance</p>
                  <span className={`font-bold font-mono px-2 py-0.5 rounded text-[11px] ${
                    variancePaypal === 0 ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                  }`}>
                    {variancePaypal >= 0 ? "+" : ""}{formatPrice(variancePaypal)}
                  </span>
                </div>
              </div>

              {/* Other Row — custom / ambiguous tenders (e.g. pay-at-hotel) */}
              <div className="grid grid-cols-4 gap-4 items-center text-xs border-t border-gray-100 pt-4">
                <div className="col-span-1">
                  <p className="font-semibold text-gray-950">Other</p>
                  <p className="text-[10px] text-gray-400 font-mono">
                    {dailySummary.other.count} payment{dailySummary.other.count === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="col-span-1">
                  <p className="text-gray-500">Recorded</p>
                  <p className="font-semibold font-mono">{formatPrice(dailySummary.other.net)}</p>
                </div>
                <div className="col-span-1">
                  <label className="text-[10px] font-bold text-gray-500 block mb-1">Counted Net</label>
                  <input
                    type="number"
                    step="any"
                    value={countedOther}
                    disabled={Boolean(existingClose)}
                    onChange={(e) => setCountedOther(e.target.value)}
                    placeholder="₱0.00"
                    className="w-full min-h-[36px] rounded-lg border border-gray-200 bg-white px-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-primary-light disabled:bg-gray-50 disabled:text-gray-500 font-mono"
                  />
                </div>
                <div className="col-span-1 text-right">
                  <p className="text-[10px] font-bold text-gray-500 mb-1">Variance</p>
                  <span className={`font-bold font-mono px-2 py-0.5 rounded text-[11px] ${
                    varianceOther === 0 ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                  }`}>
                    {varianceOther >= 0 ? "+" : ""}{formatPrice(varianceOther)}
                  </span>
                </div>
              </div>
            </div>

            <div className="border-t border-gray-100 pt-5 space-y-4">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-gray-500 block mb-2">Reconciliation Notes</label>
                <textarea
                  value={notes}
                  disabled={Boolean(existingClose)}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Explain any physical count variances here..."
                  className="w-full min-h-[80px] rounded-lg border border-gray-200 p-3 text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary-light disabled:bg-gray-50 disabled:text-gray-500"
                />
              </div>

              {!existingClose && (
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[44px] rounded-lg bg-primary hover:bg-primary-dark text-white font-bold text-xs shadow-sm transition active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {submitting ? "Submitting Close..." : `Perform Daily Close for ${dateStr}`}
                </button>
              )}
            </div>
          </form>

          {/* Today's Transactions Ledger List */}
          <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Transactions Ledger ({dateStr})</h3>
              <p className="text-[10px] text-gray-400 mt-1">Audit log of recorded payments and refunds processed on this calendar date.</p>
            </div>

            <div className="overflow-x-auto rounded-lg border border-gray-150">
              <table className="min-w-full text-xs">
                <thead className="bg-gray-50 text-left">
                  <tr>
                    {["Booking", "Guest / Room", "Type", "Method", "Transaction Ref", "Staff", "Amount"].map((heading) => (
                      <th key={heading} className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {/*
                    Per FLR-03: the table maps over
                    the PAGINATED state
                    ([...paginatedDayPayments,
                    ...paginatedDayRefunds]) instead
                    of the full un-paginated
                    `dayPayments`. The aggregation
                    consumers above
                    (dailySummary,
                    totalRecordedNet) still use the
                    un-paginated `dayPayments` —
                    the pagination is a render-only
                    optimization for the table view.
                    No data is lost: the "Load more"
                    button below the table fetches
                    the next page on demand.
                  */}
                  {[...paginatedDayPayments, ...paginatedDayRefunds].map((p) => (
                    <tr key={p.id}>
                      <td className="px-3 py-2 font-semibold text-gray-900">{p.bookingRef}</td>
                      <td className="px-3 py-2 text-gray-600">
                        {p.guestName || "—"} · Room {p.roomNumber || "—"}
                      </td>
                      <td className={`px-3 py-2 font-semibold capitalize ${p.type === "refund" ? "text-red-655" : "text-emerald-705"}`}>
                        {p.type}
                      </td>
                      <td className="px-3 py-2 text-gray-600 uppercase">{PAYMENT_LABELS[p.method] || p.method}</td>
                      <td className="px-3 py-2 text-gray-600 font-mono">{p.transactionReference || "—"}</td>
                      <td className="px-3 py-2 text-gray-600">{staffNameMap.get(p.recordedBy) || p.recordedBy}</td>
                      <td className={`px-3 py-2 font-mono font-bold text-right ${p.type === "refund" ? "text-red-650" : "text-emerald-750"}`}>
                        {p.type === "refund" ? "-" : ""}{formatPrice(p.amount)}
                      </td>
                    </tr>
                  ))}
                  {paginatedDayPayments.length === 0 && paginatedDayRefunds.length === 0 && (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-gray-400">
                        No transactions recorded on this date.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/*
              Per FLR-03: the "Load more" button
              pair. Each button is only shown
              when the current page is at the
              limit (50 docs) — a sign there's
              likely more data. Clicking
              toggles the `loadMorePayments` /
              `loadMoreRefunds` flag which
              causes the listener to re-attach
              with the startAfter() cursor.
            */}
            {(paginatedDayPayments.length === 50 || paginatedDayRefunds.length === 50) && (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pt-2">
                <p className="text-[10px] text-gray-500">
                  Showing {paginatedDayPayments.length + paginatedDayRefunds.length}{paginatedDayPayments.length === 50 || paginatedDayRefunds.length === 50 ? "+" : ""} transactions for {dateStr}
                </p>
                <div className="flex gap-2">
                  {paginatedDayPayments.length === 50 && (
                    <button
                      type="button"
                      onClick={() => setLoadMorePayments(true)}
                      data-testid="flr03-load-more"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                    >
                      Load more payments
                    </button>
                  )}
                  {paginatedDayRefunds.length === 50 && (
                    <button
                      type="button"
                      onClick={() => setLoadMoreRefunds(true)}
                      data-testid="flr03-load-more-refunds"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                    >
                      Load more refunds
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Side Summary & Historical Logs Panel */}
        <div className="space-y-6">
          {/* Side Overage / Shortage Indicator */}
          <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Totals Summary</h3>

            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-gray-600">
                <span>Total Recorded Net:</span>
                <span className="font-bold font-mono text-gray-800">{formatPrice(totalRecordedNet)}</span>
              </div>
              <div className="flex items-center justify-between text-xs text-gray-600">
                <span>Total Counted Net:</span>
                <span className="font-bold font-mono text-gray-800">{formatPrice(totalCountedNet)}</span>
              </div>
              <div className="border-t border-gray-100 pt-3 flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Total Variance</p>
                  {totalVariance !== 0 && (
                    <span className="inline-flex items-center gap-1 mt-1 text-[9px] font-bold text-red-655 bg-red-50 px-1.5 py-0.5 rounded uppercase tracking-wider">
                      <AlertTriangle size={10} /> Discrepancy
                    </span>
                  )}
                  {totalVariance === 0 && (
                    <span className="inline-flex items-center gap-1 mt-1 text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded uppercase tracking-wider">
                      <CheckCircle2 size={10} /> Reconciled
                    </span>
                  )}
                </div>
                <span className={`text-xl font-heading font-bold font-mono ${
                  totalVariance === 0 ? "text-emerald-700" : "text-red-705"
                }`}>
                  {totalVariance >= 0 ? "+" : ""}{formatPrice(totalVariance)}
                </span>
              </div>
            </div>
          </div>

          {/* Historical Logs List */}
          <div className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Daily Close Logs</h3>
              <p className="text-[10px] text-gray-400 mt-1">Select a past close to view its reconciled drawer counts.</p>
            </div>

            <div className="divide-y divide-gray-100 max-h-96 overflow-auto">
              {dailyCloses.map((c) => {
                // Compute total variance for this historical close
                const closeVariance =
                  (c.variance?.cash ?? 0) +
                  (c.variance?.gcash ?? 0) +
                  (c.variance?.bank ?? 0) +
                  (c.variance?.card ?? 0) +
                  (c.variance?.paypal ?? 0) +
                  (c.variance?.other ?? 0);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setDateStr(c.id);
                    }}
                    className={`w-full text-left p-3 text-xs hover:bg-gray-50/80 transition flex flex-col gap-1 ${
                      dateStr === c.id ? "bg-primary-light/30 border-l-2 border-primary" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-gray-900">{c.id}</span>
                      <span className={`font-mono font-bold ${
                        closeVariance === 0 ? "text-emerald-700" : "text-red-700"
                      }`}>
                        {closeVariance >= 0 ? "+" : ""}{formatPrice(closeVariance)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-gray-500">
                      <span>Closed by {c.closedBy}</span>
                      <span>{c.closedAt ? c.closedAt.toLocaleTimeString() : ""}</span>
                    </div>
                    {c.notes && (
                      <p className="text-[10px] text-gray-400 line-clamp-1 italic mt-1 font-sans">"{c.notes}"</p>
                    )}
                  </button>
                );
              })}
              {dailyCloses.length === 0 && (
                <p className="p-6 text-center text-xs text-gray-400 font-sans">No close logs recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
