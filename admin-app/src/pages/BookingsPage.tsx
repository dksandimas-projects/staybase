import { useState, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useAdmin, Booking, OnsitePayment, IncidentalCharge, IncidentalChargeCategory, type StoreOrder } from "../context/AdminContext";
// Per NBS-2026-08-08 (F1, booking-flow audit 2026-08-08): the New
// Booking modal preallocates the `reservationId` so a
// retry-after-uncertain-response inside the same modal
// session reuses the same id. Same pattern as the public
// `/book` flow (MRB-02, decision #164).
import {
  calculateSeasonalAwareRoomTotal,
  compressImageFile,
  CHECK_IN_ELIGIBLE_STATUSES,
  // Per FSO-13 (2026-11-23): the shared lifecycle constant that backs
  // the bookings status filter, so the dropdown can never fall behind
  // the data model.
  BOOKING_STATUSES,
  getCheckInReadiness,
  getEffectiveStorePaymentMethods,
  getIdVerificationState,
  getLatestPaymentReference,
  getManilaDateInfo,
  getLockedManualNightlyRate,
  type BookingRateBreakdown,
  type BookingSourceConfig,
  type CancellationPreview,
  type PaymentMethodConfig,
  type Reservation,
  calculateSeasonalAwareRoomBreakdown,
  getDateKeyInTimezone,
  isPromotionActiveForBookingDate,
  calculateVoucherDiscount,
  calculatePercentDiscount,
  calculateVoucherBase,
  calculateVatBreakdown,
  computeBookingFolio,
  computeReservationAggregatePaymentStatus,
  getBookingVatBreakdown,
  isPaymentVerified,
  requiredExtraBedsFor,
  checkRoomTotalOccupancy,
  normalizeMaxTotalGuests,
  generateReservationId,
  // Per VAT-01 (2026-10-12): the admin Tax (VAT) toggle gates
  // the booking drawer's `AdminPriceBreakdown` VAT sub-block
  // + the print-to-PDF receipt's VAT section. Both surfaces
  // read `isVatEnabled(hotelConfig.vatConfig)` so the toggle
  // is enforced consistently with the Reports page + the
  // guest live preview.
  isVatEnabled,
  getEffectiveVatRate,
  // Per BR-07-P1 (2026-10-22): the CANONICAL breakfast
  // slot-key contract (0-based guest index) + the normaliser
  // that folds the legacy bare and legacy 1-based key forms
  // into it.
  buildBreakfastSlotKey,
  normalizeBreakfastSelections,
  // Per VPM-01 (2026-11-19, decision #322): the shared money
  // verdict resolver. The drawer used to compute the
  // "is this payment complete?" answer from the folio grand
  // total while the dashboard computed it from the scope's
  // `totalPrice` — the two surfaces reported different verdicts
  // for the same payment. Both now call this.
  resolveVerifyPaymentOutcome,
  // Per ETR-23 (2026-11-19): the "this walk-in is live, do not
  // auto-tag it" sentinel. The walk-in modal sends it when the
  // operator picks "Live data (not a test)" while a test run is
  // active — the one deliberate escape hatch from the auto-tag.
  TEST_RUN_LIVE_OPT_OUT,
  // Per HC-01 (decision #328): the hotel's CONTACT details are
  // resolved through the SHARED resolver, so the admin PDF footer
  // shows the same values the guest site and the guest emails show.
  resolveHotelContact,
  // Per HC-02 (decision #329): the house-rules times.
  resolveHotelTimes,
  interpolateHotelTimes,
  // Per ATR-05 (2026-11-20, `plan/features/AUDIT-TRAIL.md`): the ONE
  // shared staff-UID → display-name resolver. The drawer's discount
  // block used to print the raw UID (or the literal "Staff").
  buildStaffNameMap,
  staffNameFor,
  doesStorePaymentMethodRequireReference,
  BOOKING_EDIT_ALLOWED_STATUSES,
  type DiscountType,
  type HotelContact
} from "@spark-inn/shared";
import { DataTable, DataTableColumn } from "../components/DataTable";
import { Drawer } from "../components/Drawer";
import { Modal } from "../components/Modal";
// Per FSO-13 (2026-11-23): the ONE list of filter URL parameters — the
// "Clear all" buttons reset every key in one `writeParams` call, and
// the test asserts that every parameter the page reads is clearable.
import {
  BOOKING_ADVANCED_FILTER_PARAM_KEYS,
  BOOKING_FILTER_PARAM_KEYS,
  STORE_ADVANCED_FILTER_PARAM_KEYS,
  STORE_FILTER_PARAM_KEYS,
  clearFilterParams,
} from "../utils/listFilterParams";
// Per BR-09 (2026-10-14): the admin walk-in modal +
// calendar-create modal now render the same 5-step
// stepper as the public booking flow. The shared
// admin-app `StepIndicator` mirrors the guest-app
// shape (number badge + label, current step is
// bold) so the desk doesn't see a different visual
// language from the public flow.
import { StepIndicator } from "../components/StepIndicator";
import { PaymentSuccessModal } from "../components/PaymentSuccessModal";
import { RoomAssignmentSection } from "../components/RoomAssignmentSection";
import type { RoomAssignment } from "../components/PaymentSuccessModal";
import { ConfirmWithBalanceForm } from "../components/ConfirmWithBalanceForm";
// Per VPM-01 (2026-11-19, decision #322): the IDG discount gate's
// room-level primitives. The drawer now enforces the same
// senior/PWD ID pre-check the dashboard's pending-payments card
// enforces — before this, the drawer was a one-click bypass of it.
import {
  getDueAmountPreDiscountInRooms,
  hasUnverifiedDiscountInRooms
} from "../utils/pendingPaymentDiscountGate";
import { StatusBadge } from "../components/StatusBadge";
// Per BR-05 (2026-10-13): the shared
// `WalkinBreakfastGrid` powers both the walk-in modal
// + the calendar-create modal's breakfast section —
// identical per-date × per-guest grid in both spots.
import { WalkinBreakfastGrid, type WalkinBreakfastSelections } from "../components/breakfast/WalkinBreakfastGrid";
// Per BR-12.1 (2026-10-15, decision #247): the
// per-day × per-add-on grid for other add-ons (airport
// transfer + future seaport transfer). Mirrors
// `WalkinBreakfastGrid` for breakfast — see Surface 3
// in the BR-12.1 ticket.
import { WalkinOtherAddOnGrid, type WalkinOtherAddOnSelections } from "../components/otherAddOns/WalkinOtherAddOnGrid";
// Per BR-05: the new Breakfast tab inside the booking
// drawer. Imported here so the booking drawer can
// render the tab alongside the existing overview /
// check-in / folio panels.
import { BookingDrawerBreakfastTab, BookingDrawerOtherAddOnsTab } from "../components/BookingDrawerWorkspace";
import { PrimaryButton } from "../components/PrimaryButton";
import { ConfirmForm } from "../components/ConfirmForm";
import { ConfirmStatusModal } from "../components/ConfirmStatusModal";
import { CancellationPreviewPanel } from "../components/CancellationPreviewPanel";
import { CancellationLiabilityPanel, CancellationExceptionModal } from "../components/CancellationLiabilityPanel";
import {
  BookingCheckInReadiness,
  BookingDrawerActionFooter,
  BookingDrawerSectionPanel,
  BookingDrawerWorkspaceHeader,
  BookingSpecialRequestsEditor,
  StayHistory,
  type BookingDrawerSection
} from "../components/BookingDrawerWorkspace";
import { BookingRegistrationForm } from "../components/BookingRegistrationForm";
import { BookingEmailActions } from "../components/BookingEmailActions";
import { IncidentalChargeList } from "../components/IncidentalChargeList";
import { BookingStoreOrdersCard } from "../components/BookingStoreOrdersCard";
import { MrbReservationHeader } from "../components/MrbReservationHeader";
import { MrbReservationFolioBlock, type MrbReservationTab } from "../components/MrbReservationFolioBlock";
import { MrbFolioRoomBreakdown } from "../components/MrbFolioRoomBreakdown";
import { MrbRoomsSection, type MrbRoomTab } from "../components/MrbRoomsSection";
import { CreateStoreOrderModal } from "../components/CreateStoreOrderModal";
import {
  StoreOrderPaymentConfirmModal,
  type StoreOrderPaymentConfirmationPayload,
  type StoreOrderPaymentModalMode
} from "../components/StoreOrderPaymentConfirmModal";
// Per ATR-08 follow-up (2026-11-21): the booking drawer's HISTORY
// tab — the per-booking timeline of who changed what, and when.
import { BookingHistoryTab } from "../components/BookingHistoryTab";
import { BookingEditModal } from "../components/BookingEditModal";
import { PaymentCorrectionModal } from "../components/PaymentCorrectionModal";
import { PendingBookingEditCard } from "../components/PendingBookingEditCard";
// Per SR-01..05 (2026-10-12): the read-only "Guest
// special requests" block in the booking drawer. The
// staff `BookingSpecialRequestsEditor` stays for
// post-booking follow-ups from email / phone.
import { GuestSpecialRequestsBlock } from "../components/GuestSpecialRequestsBlock";
import { useToast } from "../components/Toast";
import { useTwoClickConfirm } from "../utils/useTwoClickConfirm";
import { cn } from "../utils/cn";
import { formatPrice } from "../utils/format";
import { installPdfTextSanitizer } from "../utils/pdfText";
import { renderQrPngDataUrl } from "../utils/renderQrPngDataUrl";
import { getApiBaseUrl } from "../utils/apiBaseUrl";
import {
  buildBookingsCsv,
  buildStoreOrdersCsv,
  getNextStoreOrderAction,
  triggerCsvDownload
} from "../utils/bookingsExport";
import {
  Calendar,
  Mail,
  Plus,
  Minus,
  Eye,
  ShoppingBag,
  Package,
  CreditCard,
  ClipboardCheck,
  FileText,
  ImageIcon,
  Utensils,
  Save,
  ShieldCheck,
  BedDouble,
  MoreVertical,
  Clock,
  CheckCircle2,
  XCircle,
  Loader2,
  Move,
  Info,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Printer,
  Search,
  FlaskConical,
  LogIn,
  LogOut,
  MessageSquareText,
  Copy,
  Check,
  Pencil
} from "lucide-react";

const RESCHEDULABLE_STATUSES = ["pending", "payment-uploaded", "payment-confirmed", "confirmed", "checked-in"];

// Per MRB-07 (2026-08-02, per decision #159): one room inside the New
// Booking modal's reservation. The desk picks a type and a specific
// room per stay and distributes the party's guests across them; the
// lead guest, dates, payment, discount and voucher stay
// reservation-level. `key` is a stable React key so removing a middle
// row doesn't reshuffle the inputs of the rows after it.
type WalkinRoomStay = {
  key: string;
  roomType: string;
  roomNumber: string;
  numAdults: number;
  numChildren: number;
  extraBedCount: number;
};

// Per MRB-07 (2026-08-02, per decision #159): a row in the main
// Bookings list. `booking` is an ungrouped room row (the historical
// shape); `reservation` is the synthetic parent row for a reservation
// covering several rooms; `roomStay` is one of that reservation's rooms
// rendered nested beneath it. Grouping is derived from the
// `reservation*` fields already denormalized onto each booking, so the
// list needs no extra reads to render a group.
type BookingListRow = Booking & {
  listRowKind: "booking" | "reservation" | "roomStay";
  listReservationId?: string;
  listRoomCount?: number;
  listChildBookings?: Booking[];
  listReservationBalance?: number;
  // Per MRB-12 (2026-08-03, per decision #179 — proposed):
  // the `Reservation` header is attached to the row so the
  // Status column can render the aggregate `paymentStatus`
  // + the cancellation-count chip (MRB-12-02) without a
  // second lookup. Absent for N=1 / legacy null-
  // `reservationId` rows (the existing byte-equivalent path).
  listReservationHeader?: Reservation;
  // Per MRB-12 (2026-08-03, per decision #179 — proposed):
  // the reservation-scope paid amount (sum of positive
  // payment entries + negative refund entries on
  // `reservations/{id}/payments/`). Used by the row's
  // Total + Balance rendering and the drawer reservation
  // strip's Paid + Balance pills (MRB-12-03). Absent
  // for N=1 / legacy.
  listReservationPaidAmount?: number;
  listParentGuestName?: string;
  listParentCheckIn?: string;
  listParentCheckOut?: string;
};

let walkinRoomStayKeySeq = 0;
const createWalkinRoomStay = (roomType: string): WalkinRoomStay => ({
  key: `stay_${++walkinRoomStayKeySeq}`,
  roomType,
  roomNumber: "",
  numAdults: 1,
  numChildren: 0,
  extraBedCount: 0
});

function toDate(value: any): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (value.toDate && typeof value.toDate === "function") return value.toDate();
  if (typeof value === "string") return new Date(value);
  if (value.seconds) return new Date(value.seconds * 1000);
  return null;
}

// Per MRB-14 (2026-08-03, per decision #180 — proposed):
// the per-child dates UI uses a short date string
// ("MMM D" → "Jan 1") for the actual-range display. The
// admin `checkIn` / `checkOut` row already renders the
// longer ISO string from the booking; the new
// divergent-dates pill reads the `Reservation`
// header's `actualDateRange` (Date objects) and the
// children's per-child `checkIn` / `checkOut` (ISO
// strings from the booking listener). The helper
// normalises both shapes.
function formatShortDate(value: any): string {
  const date = toDate(value);
  if (!date) return "—";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function formatBookingStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    pending: "Pending",
    "payment-uploaded": "Payment uploaded",
    "payment-confirmed": "Payment confirmed",
    confirmed: "Confirmed",
    "checked-in": "Checked in",
    "checked-out": "Checked out",
    cancelled: "Cancelled"
  };
  if (labels[status]) return labels[status];
  const spaced = status.replace(/-/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatStayDateRange(checkIn: string, checkOut: string, numNights: number): string {
  const start = toDate(checkIn);
  const end = toDate(checkOut);
  const nightsLabel = `${numNights} ${numNights === 1 ? "night" : "nights"}`;
  if (!start || !end) {
    return `${checkIn} to ${checkOut} (${nightsLabel})`;
  }
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const sameMonth = sameYear && start.getUTCMonth() === end.getUTCMonth();
  const startStr = start.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const endStr = sameMonth
    ? String(end.getUTCDate())
    : end.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `${startStr} – ${endStr} · ${nightsLabel}`;
}

function getReservationStatusProgress(children: Booking[]): string | null {
  const active = children.filter((child) => child.status !== "cancelled");
  if (active.length < 2) return null;
  const distinct = new Set(active.map((child) => child.status));
  if (distinct.size <= 1) return null;
  const checkedInCount = active.filter((child) => child.status === "checked-in").length;
  if (checkedInCount > 0) return `${checkedInCount}/${active.length} in-house`;
  const checkedOutCount = active.filter((child) => child.status === "checked-out").length;
  if (checkedOutCount > 0) return `${checkedOutCount}/${active.length} checked out`;
  const confirmedCount = active.filter((child) => child.status === "confirmed").length;
  if (confirmedCount > 0) return `${confirmedCount}/${active.length} confirmed`;
  return null;
}

// Per 2026-07-24 (refactor/unify-payment-reference-fields):
// `getLatestPaymentReference` is now imported from
// `@spark-inn/shared` so the bookings table, dashboard, drawer
// header, and reports exports all read the same helper.

function estimateNewTotalPrice(
  booking: Booking,
  targetRoomType: string,
  checkInStr: string,
  checkOutStr: string,
  roomTypes: any[],
  seasonalRateOverrides: any[],
  corporateCodes: any[],
  rewardsConfig: any,
  breakfastConfig: any,
  vouchers: any[]
): number {
  const typeEntry = roomTypes.find(t => t.value === targetRoomType);
  if (!typeEntry) return 0;
  
  let baseRate = typeEntry.pricePerNight || 0;
  let weekendRate = typeEntry.weekendRate || 0;

  if (booking.isCorporate) {
    let typeCorporateRate = typeEntry.corporateRate || 0;
    baseRate = typeCorporateRate > 0 ? typeCorporateRate : baseRate;

    if (booking.corporateCode) {
      const corpData = corporateCodes.find(c => c.code === booking.corporateCode);
      if (corpData && corpData.ratePerRoomType?.[targetRoomType]) {
        baseRate = corpData.ratePerRoomType[targetRoomType];
      }
    }
  }

  const checkInDate = new Date(`${checkInStr}T00:00:00Z`);
  const checkOutDate = new Date(`${checkOutStr}T00:00:00Z`);
  const numNights = Math.max(Math.round((checkOutDate.getTime() - checkInDate.getTime()) / 86400000), 0);
  const manualNightlyRate = getLockedManualNightlyRate(booking.rateBreakdown);

  const roomBreakdown = manualNightlyRate !== null
    ? { roomSubtotal: Math.round(manualNightlyRate * numNights) }
    : booking.isCorporate
    ? {
        roomSubtotal: baseRate * numNights,
      }
    : calculateSeasonalAwareRoomBreakdown({
        checkIn: checkInDate,
        checkOut: checkOutDate,
        roomType: targetRoomType,
        baseRate,
        weekendRate: weekendRate || baseRate,
        seasonalRateOverrides
      });

  const roomTotal = roomBreakdown.roomSubtotal;

  // Per BR-08 (decision #238, 2026-10-14): the per-meal
  // `booking.breakfastTotal` (computed from
  // `booking.breakfastSelections` via the BR-01
  // `calculateBreakfastMealsTotal` helper) replaces the
  // legacy flat-rate `booking.breakfastRate × numGuests ×
  // numNights` toggle. The `manualNightlyRate === null`
  // guard stays (it's an existing manual-rate edge case
  // unrelated to breakfast).
  const breakfastTotal = manualNightlyRate === null
    ? Number(booking.breakfastTotal || 0)
    : 0;
  const subtotal = roomTotal + breakfastTotal;

  let discountPct = booking.discountPct || 0;
  // Per DSC (2026-07-31): the inline `subtotal × (pct/100)` and
  // `Math.max(subtotal − deduction, 0)` patterns now route through the
  // shared `calculatePercentDiscount` + `calculateVoucherBase` helpers.
  // Byte-equivalent output: the helper returns the same raw product, and
  // the caller's `Math.round` wrap is preserved.
  const seniorPwdDiscount = Math.round(calculatePercentDiscount(subtotal, discountPct));
  const afterSeniorPwd = subtotal - seniorPwdDiscount;

  let voucherDiscount = 0;
  if (booking.voucherCode) {
    const voucherData = vouchers.find(v => v.code === booking.voucherCode);
    if (voucherData) {
      const vBase = calculateVoucherBase(subtotal, seniorPwdDiscount);
      voucherDiscount = Math.round(calculateVoucherDiscount({
        discountType: voucherData.discountType === "percent" ? "percent" : "flat",
        discountValue: Number(voucherData.discountValue) || 0
      }, vBase));
    } else {
      voucherDiscount = booking.voucherDiscount || 0;
    }
  }

  const afterVoucher = afterSeniorPwd - voucherDiscount;

  let memberDiscountPct = booking.memberDiscountPct || 0;
  if (booking.memberId && rewardsConfig?.memberDiscountEnabled !== false) {
    memberDiscountPct = Number(rewardsConfig?.memberDiscountPct) || 0;
  }
  const memberDiscount = Math.round(calculatePercentDiscount(afterVoucher, memberDiscountPct));
  const totalPrice = Math.max(afterVoucher - memberDiscount, 0);
  const finalTotalPrice = Math.max(totalPrice - (booking.pointsRedeemedValue || 0), 0);

  return finalTotalPrice;
}
import config from "@config";
import { jsPDF } from "jspdf";
import { addDoc, collection, doc, getDoc, onSnapshot, setDoc, updateDoc, serverTimestamp } from "firebase/firestore";
import { getBlob, getDownloadURL, ref as storageRef, uploadBytes } from "firebase/storage";
import { db, storage } from "../firebase/config";
import { auth } from "../firebase/auth";

function formatDateInput(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = hex.replace("#", "");
  const expanded = normalized.length === 3
    ? normalized.split("").map((char) => char + char).join("")
    : normalized;
  const value = Number.parseInt(expanded, 16);
  if (Number.isNaN(value)) return [0, 0, 0];
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

// Mirrors the guest picker in RewardsPage and the server-side
// confirmedTime whitelist in handleResolveEarlyCheckin — the approve
// form must only ever submit one of these values.
const EARLY_CHECKIN_TIME_OPTIONS = ["08:00 AM", "09:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "01:00 PM"];
const EARLY_CHECKIN_DEFAULT_TIME = "11:00 AM";
// Methods that are not a real settlement tender for an onsite payment/refund:
// store-only rails (cod, add-to-bill) and "pay-at-hotel", which is a
// booking-time *intent*, not how the guest actually paid. Excluding
// pay-at-hotel forces staff to record the true tender (Cash, GCash, …) so the
// Daily Close reconciliation isn't polluted by ambiguous entries.
const NON_TENDER_ONSITE_PAYMENT_METHODS = new Set(["cod", "add-to-bill", "pay-at-hotel"]);
// Cash must always be recordable at the desk even if the hotel never added a
// Cash method under Settings → Payment Methods (it is intentionally kept out
// of the guest-facing paymentMethods config so it can't be offered online).
const CASH_ONSITE_PAYMENT_METHOD: PaymentMethodConfig = { method: "cash", label: "Cash", accountName: "", accountNumber: "", qrUrl: "", isEnabled: true };
const LEGACY_ONSITE_PAYMENT_METHOD_OPTIONS: PaymentMethodConfig[] = [
  CASH_ONSITE_PAYMENT_METHOD,
  { method: "card", label: "Credit Card", accountName: "", accountNumber: "", qrUrl: "", isEnabled: true },
  { method: "gcash", label: "GCash Transfer", accountName: "", accountNumber: "", qrUrl: "", isEnabled: true }
];
const LEGACY_ONSITE_PAYMENT_METHOD_LABELS = LEGACY_ONSITE_PAYMENT_METHOD_OPTIONS.reduce<Record<string, string>>((acc, option) => {
  acc[option.method] = option.label;
  return acc;
}, {});

async function registerBrandPdfFonts(pdf: jsPDF) {
  pdf.setFont("helvetica", "normal");
  // Helvetica is a WinAnsi standard font, so the peso sign has no glyph in
  // it — drawn raw it came out as "± 2 , 3 9 0". Sanitizing here, before a
  // single string is drawn, covers both builders and the shared header /
  // footer helpers they pass `pdf` to. See `utils/pdfText.ts`.
  installPdfTextSanitizer(pdf);
  await Promise.resolve();
}

function setPdfFont(pdf: jsPDF, family: "Apollo" | "Inter" | "helvetica") {
  pdf.setFont(family === "helvetica" ? "helvetica" : "helvetica", "normal");
}

function getJsPdfImageFormat(dataUrl: string, blobType = "") {
  const mimeType = dataUrl.match(/^data:([^;]+);/)?.[1] || blobType;
  if (mimeType.includes("png")) return "PNG";
  if (mimeType.includes("webp")) return "WEBP";
  return "JPEG";
}

async function normalizePdfImageToJpeg(blob: Blob) {
  const sourceDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Unable to read image."));
    reader.readAsDataURL(blob);
  });
  // Browser image decoders don't reliably fire `onerror` for formats
  // they don't recognize (HEIC, HEIF, AVIF on older builds, etc.) — in
  // those cases the `<img>` element just sits there and the Promise
  // never settles, which hangs the entire registration PDF generator
  // (the "Preparing registration PDF..." tab is left open forever).
  // A bounded decode keeps the error path reachable so the caller can
  // surface a friendly toast and close the placeholder tab.
  const DECODE_TIMEOUT_MS = 5000;
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Image decode timed out — the file may be an unsupported format. Please re-upload as JPEG, PNG, or WebP.")),
      DECODE_TIMEOUT_MS
    );
    image.onload = () => {
      clearTimeout(timer);
      resolve();
    };
    image.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Unable to decode image."));
    };
    image.src = sourceDataUrl;
  });

  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const context = canvas.getContext("2d");
  if (!context || canvas.width === 0 || canvas.height === 0) {
    throw new Error("Unable to prepare image for PDF.");
  }
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);

  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.9),
    width: canvas.width,
    height: canvas.height
  };
}

async function imageUrlToDataUrl(url: string) {
  const response = await fetch(url);
  const blob = await response.blob();
  return await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
}

async function getPdfBrandLogoDataUrl() {
  try {
    return await imageUrlToDataUrl(`/brand/${config.logos.navbar}`);
  } catch {
    return "";
  }
}

function drawPdfBrandHeader(
  pdf: jsPDF,
  options: {
    logoDataUrl: string;
    title: string;
    subtitle?: string;
    meta?: string;
    brandRgb: [number, number, number];
    printLight?: boolean;
    compact?: boolean;
  }
) {
  const pageW = 210;
  const marginL = 15;
  const marginR = pageW - 15;
  const headerY = options.compact ? 8 : 12;
  const headerH = options.compact ? 25 : 32;
  const sidebarRgb = hexToRgb(config.colors.sidebar);

  pdf.setFillColor(...(options.printLight ? [255, 255, 255] as [number, number, number] : sidebarRgb));
  pdf.rect(0, 0, pageW, headerH, "F");
  pdf.setFillColor(...options.brandRgb);
  pdf.rect(0, headerH - 2, pageW, 2, "F");

  if (options.logoDataUrl) {
    pdf.addImage(
      options.logoDataUrl,
      getJsPdfImageFormat(options.logoDataUrl, "image/png"),
      marginL,
      headerY,
      options.compact ? 40 : 48,
      options.compact ? 10.5 : 12.5
    );
  } else {
    setPdfFont(pdf, "Inter");
    pdf.setFontSize(options.compact ? 11 : 13);
    pdf.setTextColor(...(options.printLight ? [30, 30, 30] as [number, number, number] : [255, 255, 255] as [number, number, number]));
    pdf.text(config.brandName, marginL, headerY + 8);
  }

  setPdfFont(pdf, "Inter");
  pdf.setFontSize(options.compact ? 13 : 16);
  pdf.setTextColor(...(options.printLight ? [30, 30, 30] as [number, number, number] : [255, 255, 255] as [number, number, number]));
  pdf.text(options.title, marginR, headerY + (options.compact ? 1 : 3), { align: "right" });

  pdf.setFontSize(options.compact ? 6.8 : 8);
  pdf.setTextColor(...(options.printLight ? [70, 70, 70] as [number, number, number] : [220, 226, 235] as [number, number, number]));
  if (options.subtitle) {
    pdf.text(options.subtitle, marginR, headerY + (options.compact ? 7 : 9), { align: "right" });
  }
  if (options.meta) {
    pdf.text(options.meta, marginR, headerY + (options.compact ? 12 : 14), { align: "right" });
  }

  return headerH + (options.compact ? 7 : 10);
}

function drawPdfSectionTitle(pdf: jsPDF, title: string, x: number, y: number, brandRgb: [number, number, number]) {
  pdf.setFillColor(254, 243, 226);
  pdf.roundedRect(x, y - 5, 3, 5, 1, 1, "F");
  pdf.setFontSize(12);
  pdf.setTextColor(30, 30, 30);
  pdf.text(title, x + 6, y, { charSpace: 0 });
  pdf.setDrawColor(230, 230, 230);
  pdf.setLineWidth(0.15);
  pdf.line(x + 6 + pdf.getTextWidth(title) + 4, y - 1.5, 195, y - 1.5);
  pdf.setDrawColor(...brandRgb);
}

function drawPdfFooter(
  pdf: jsPDF,
  bookingRef: string,
  footerNote: string,
  brandRgb: [number, number, number],
  footerY = 278,
  referenceLabel = "Booking Ref",
  // Per HC-01 (decision #328): the footer's contact line comes from
  // the RUNTIME hotel config (the address / front-desk phone / support
  // email the admin set in Settings → Hotel Info), not the deploy-time
  // `hotel.config.ts` placeholders.
  contact?: HotelContact,
  // The receipt's note is a disclaimer — the line that says this is NOT
  // the official BIR receipt — and was the smallest, palest text on the
  // page. The registration PDF's note is only a provenance stamp, so it
  // keeps the quiet default.
  emphasizeNote = false
) {
  const pageW = 210;
  pdf.setDrawColor(...brandRgb);
  pdf.setLineWidth(0.35);
  pdf.line(15, footerY, 195, footerY);
  pdf.setFontSize(emphasizeNote ? 8.2 : 7.5);
  pdf.setTextColor(emphasizeNote ? 70 : 100, emphasizeNote ? 70 : 100, emphasizeNote ? 70 : 100);
  if (emphasizeNote) pdf.setFont("helvetica", "bold");
  pdf.text(footerNote, pageW / 2, footerY + 5, { align: "center", charSpace: 0 });
  if (emphasizeNote) setPdfFont(pdf, "Inter");
  pdf.setFontSize(7);
  pdf.setTextColor(150, 150, 150);
  pdf.text(
    `${config.brandName} | ${contact?.address ?? ""} | ${contact?.frontDeskPhone ?? ""} | ${contact?.supportEmail ?? ""}`,
    pageW / 2,
    footerY + 9,
    { align: "center", charSpace: 0 }
  );
  pdf.text(`${referenceLabel}: ${bookingRef}`, pageW / 2, footerY + 13, { align: "center", charSpace: 0 });
}

function openPdfOrDownload(pdf: jsPDF, fileName: string, pdfWindow: Window | null) {
  const blob = pdf.output("blob");
  const url = URL.createObjectURL(blob);
  if (pdfWindow) {
    pdfWindow.location.href = url;
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return "opened";
  }
  pdf.save(fileName);
  URL.revokeObjectURL(url);
  return "downloaded";
}

function AdminPriceBreakdown({ breakdown, total, originalTotalPrice, discountType, discountPct, discountRejected, vatEnabled = true }: { breakdown?: BookingRateBreakdown | null; total: number; originalTotalPrice?: number | null; discountType?: string | null; discountPct?: number | null; discountRejected?: boolean | null; vatEnabled?: boolean }) {
  if (!breakdown?.roomLines?.length) return null;
  // Per DSC-07 (2026-08-01, per #115): the admin booking
  // drawer now shows the 12% VAT reconciliation the same
  // way the receipt PDF + XLSX export do. The helper
  // composes the senior discount from the booking's stored
  // `originalTotalPrice` (broad-scope approximation;
  // documented narrow-scope edge case in the helper header).
  //
  // Per VAT-01 (2026-10-12): the drawer sub-block is gated
  // on the admin Tax (VAT) toggle. When the hotel is below
  // the BIR threshold, the entire sub-block disappears (the
  // bill is the operator's net amount — there's no VAT to
  // reconcile on the drawer).
  const vat = getBookingVatBreakdown({
    totalPrice: breakdown.finalTotal || total,
    originalTotalPrice,
    discountType,
    discountPct,
    discountRejected
  });
  return (
    <div className="space-y-2">
      {breakdown.roomLines.map((line, index) => (
        <div key={`${line.source}-${line.startDate}-${index}`} className="flex justify-between text-gray-600">
          <span>{line.label} ({line.nights} x {formatPrice(line.nightlyRate)})</span>
          <span>{formatPrice(line.subtotal)}</span>
        </div>
      ))}
      {breakdown.addOns.map((line, index) => (
        <div key={`add-on-${index}`} className="flex justify-between text-gray-500">
          <span>{line.label}</span>
          <span>{formatPrice(line.amount)}</span>
        </div>
      ))}
      {breakdown.deductions.map((line, index) => (
        <div key={`deduction-${index}`} className="flex justify-between text-status-red-text">
          <span>{line.label}</span>
          <span>-{formatPrice(line.amount)}</span>
        </div>
      ))}
      <div className="flex justify-between border-t border-gray-150 pt-2.5 text-sm font-bold text-gray-950">
        <span>Total Bill Amount:</span>
        <span className="text-primary-dark">{formatPrice(breakdown.finalTotal || total)}</span>
      </div>
      {/* Per DSC-07 (2026-08-01, per #115): the 12% VAT
          breakdown sub-block. Three muted lines for the
          BIR-reconcilable figures; the senior discount
          (RA 9994) is the VAT-exempt portion when the
          booking carried one.
          Per VAT-01 (2026-10-12): gated on the admin toggle
          (default ON — BIR-compliant state). When OFF, the
          block is omitted entirely (no zero lines). */}
      {vatEnabled && (
      <div className="mt-2 space-y-1 border-t border-dashed border-gray-200 pt-2 text-[11px] text-gray-500">
        <div className="flex justify-between">
          <span>VATable Sales (VAT-exclusive)</span>
          <span className="font-mono">{formatPrice(vat.vatExclusiveSales)}</span>
        </div>
        <div className="flex justify-between">
          <span>VAT-Exempt Sales (RA 9994 Senior/PWD)</span>
          <span className="font-mono">{formatPrice(vat.vatExemptSales)}</span>
        </div>
        <div className="flex justify-between font-semibold text-gray-700">
          <span>VAT Amount (12% × VATable)</span>
          <span className="font-mono">{formatPrice(vat.vatAmount)}</span>
        </div>
      </div>
      )}
    </div>
  );
}

// Per FSO-13 (2026-11-23): the LIFECYCLE status filter.
//
// The `bs` URL parameter and its predicate shipped with the FSO
// contract (`plan/features/BOOKINGS-MANAGEMENT.md §Table Filtering
// & Search`), but NO control ever wrote it — the desk could deep-link
// `?bs=checked-in` and nothing else. The labels below match the
// Status column's wording so the dropdown and the table read the
// same. The list is derived from the shared `BOOKING_STATUSES`
// constant, so a status added there can never be missing here.
const BOOKING_STATUS_FILTER_LABELS: Record<string, string> = {
  pending: "Pending",
  "payment-uploaded": "Payment uploaded",
  "payment-confirmed": "Payment confirmed",
  confirmed: "Confirmed",
  "checked-in": "Checked in",
  "checked-out": "Checked out",
  cancelled: "Cancelled",
};

const BOOKING_STATUS_FILTER_OPTIONS = BOOKING_STATUSES.map((status) => ({
  value: status,
  label: BOOKING_STATUS_FILTER_LABELS[status] || status,
}));

// The store-order lifecycle (per `AdminContext`'s store-order type):
// placed → confirmed → out-for-delivery → delivered, plus cancelled.
const STORE_ORDER_STATUS_FILTER_OPTIONS = [
  { value: "placed", label: "Placed" },
  { value: "confirmed", label: "Confirmed" },
  { value: "out-for-delivery", label: "Out for delivery" },
  { value: "delivered", label: "Delivered" },
  { value: "cancelled", label: "Cancelled" },
];

export function BookingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { 
    bookings, 
    // Per MRB-12 (2026-08-03, per decision #179 — proposed):
    // reservation headers + the reservation-scope paid-amount
    // aggregate. The Bookings table row reads these so the
    // row's `totalPrice` and `listReservationBalance` are
    // independent of the active filter (the old code summed
    // the filtered in-memory children and silently dropped
    // any child hidden by the filter).
    reservations,
    reservationPaidAmount,
    rooms, 
    updateBookingStatus, 
    resolveEarlyCheckin,
    grantEarlyCheckin,
    addOnsitePayment,
    addWalkinBooking,
    extendStaffInventoryHold,
    releaseStaffInventoryHold,
    resendBookingEmail,
    emailTriggers,
    storeOrders,
    storeItems,
    createStoreOrder,
    updateStoreOrderStatus,
    billStoreOrder,
    roomTypes,
    seasonalRateOverrides,
    // Per VAT-01 (2026-10-12): the booking drawer's
    // `AdminPriceBreakdown` VAT sub-block + the print-to-PDF
    // receipt's VAT section both gate on
    // `isVatEnabled(hotelConfig.vatConfig)`. When the hotel
    // is below the BIR threshold, both sub-blocks disappear.
    hotelConfig,
    breakfastConfig,
    websiteContent,
    rewardsConfig,
    members,
    // Per ATR-05 (2026-11-20): the staff list, for the shared
    // staff-UID → display-name resolver. The drawer's discount block
    // used to print the raw UID (or the literal "Staff").
    staff,
    rescheduleBooking,
    extendStayBooking,
    // Per RAR-01 (decision #323): the pre-assigned room override.
    assignBookingRoom,
    bookingEditRequests,
    createBookingEditRequest,
    withdrawBookingEditRequest,
    approveBookingEditRequest,
    rejectBookingEditRequest,
    vouchers,
    promotions,
    corporateCodes,
    paymentMethods,
    bookingSources,
    currentUser,
    verifyAndRecordPayment,
    testRuns,
    // Per SR-01..05 (2026-10-12): the read-only "Guest
    // special requests" drawer block consumes the
    // admin-configurable catalogs (for label lookup).
    bedSetupsCatalog,
    bookingPreferencesCatalog
  } = useAdmin();
  // Per HC-01 (decision #328): the hotel's CONTACT details, resolved
  // from the LIVE `settings/hotelConfig` document (the admin edits it
  // in Settings → Hotel Info) with the deploy-time config as the
  // fallback.
  const hotelContact = useMemo(
    () => resolveHotelContact(hotelConfig, config),
    [hotelConfig]
  );
  // Per ATR-05 (2026-11-20): the shared staff-UID → display-name
  // resolver, fed by the admin context's own `guests` subscription.
  const staffNameMap = useMemo(() => buildStaffNameMap(staff), [staff]);
  const toast = useToast();
  const discountApproveConfirm = useTwoClickConfirm<"approve">();

  // UCO-02/03 + CLS-01 (2026-08-09, decision #208): the
  // lifecycle transition confirmation modals. Each lifecycle
  // transition in the drawer's primary action footer (Confirm
  // booking / Verify & check in / Review folio & check out)
  // now opens a `ConfirmStatusModal` shell instead of firing
  // `handleStatusTransition` directly. The shell is generic;
  // each call site composes the right context (children) +
  // confirm handler. The check-out modal doubles as the
  // UCO-02/03 reason form when the balance is > 0 — the
  // reason form is rendered inline as children, so the desk
  // sees a single "check out" flow regardless of balance.
  const [showConfirmBooking, setShowConfirmBooking] = useState(false);
  const [confirmBookingPending, setConfirmBookingPending] = useState(false);
  // Per RAR-02 (decision #325): TRUE while a room override is being
  // applied from the confirm-booking modal. The confirm button is
  // disabled for the duration — the room change and the status
  // transition are two separate server calls, and letting the desk
  // fire both at once would race them.
  const [roomAssignBusy, setRoomAssignBusy] = useState(false);
  const [showConfirmCheckIn, setShowConfirmCheckIn] = useState(false);
  const [confirmCheckInPending, setConfirmCheckInPending] = useState(false);
  // Unified check-out modal: shows the folio summary + an
  // inline reason field when balance > 0 (UCO-02/03 audit
  // requirement) + the existing admin-only blocked UI when
  // the server returns "Front Desk cannot complete".
  const [showConfirmCheckOut, setShowConfirmCheckOut] = useState(false);
  const [confirmCheckOutPending, setConfirmCheckOutPending] = useState(false);
  const [unpaidCheckoutReason, setUnpaidCheckoutReason] = useState("");
  const [unpaidCheckoutError, setUnpaidCheckoutError] = useState<string | null>(null);
  // `unpaidCheckoutBlocked` flips to true when the server
  // returns the "Front Desk cannot complete" error
  // (balance > `unpaidCheckoutApprovalThreshold` + non-admin
  // staff); the modal then swaps the form for a red callout
  // + a Close button, matching the legacy UnpaidCheckoutForm
  // shape.
  const [unpaidCheckoutBlocked, setUnpaidCheckoutBlocked] = useState(false);
  const [unpaidCheckoutBlockMessage, setUnpaidCheckoutBlockMessage] = useState("");
  const UNPAID_REASON_SHORTCUTS = [
    { label: "Company billing", value: "approved company billing" },
    { label: "Bank transfer pending", value: "bank transfer pending" },
    { label: "Payment failure", value: "payment failure" },
    { label: "Disputed charge", value: "disputed charge" },
    { label: "Other", value: "other" }
  ];
  const brandRgb = hexToRgb(config.colors.primary);
  const [showDiscountRejectForm, setShowDiscountRejectForm] = useState(false);
  // Per DSC-05 (2026-08-20, decision #228): the folio "Discount or
  // voucher" card surfaces a `Re-verify ID` button when the ID has
  // been rejected + the booking is in a reschedulable status. The
  // button opens a `ConfirmForm` that cites the prior rejection
  // audit cluster + runs the SAME updateDoc payload as the
  // existing check-in `Approve Discount` flow (no new server
  // route). See plan/features/BOOKINGS-MANAGEMENT.md §Discount
  // Verification (Senior/PWD) + plan/docs/DECISIONS-FEATURES.md #228.
  const [showReverifyDiscountConfirm, setShowReverifyDiscountConfirm] = useState(false);
  const [showDiscountForm, setShowDiscountForm] = useState(false);
  const [discountError, setDiscountError] = useState<string | null>(null);
  const [refundError, setRefundError] = useState<string | null>(null);
  const [chargeError, setChargeError] = useState<string | null>(null);
  const [showBookingCancelForm, setShowBookingCancelForm] = useState(false);
  // Per MRB-13 (2026-08-02, per decision #166): the
  // cancel scope selector. The admin BookingsPage
  // cancel modal exposes a `This room` / `All N
  // rooms` selector when the selected booking is part
  // of a multi-room reservation. The default `"room"`
  // is the safer choice — staff must opt into the
  // reservation-scope path explicitly. The state
  // resets to `"room"` when the cancel form closes so
  // a previous session's choice never bleeds into a
  // new session.
  const [bookingCancelScope, setBookingCancelScope] = useState<"room" | "reservation">("room");
  // Per CRL-06 (2026-08-02): the cancellation preview
  // state. The admin cancel modal calls the new
  // `POST /api/bookings/cancel-preview` endpoint on
  // open (and on scope flip) and renders the
  // financial breakdown BEFORE the user taps confirm.
  // The destructive cancel never auto-refunds (CRL-04);
  // the panel makes the financial effect explicit.
  // The state resets to `null` on close so a previous
  // session's preview never bleeds into a new one.
  const [cancelPreview, setCancelPreview] = useState<CancellationPreview | null>(null);
  const [cancelPreviewLoading, setCancelPreviewLoading] = useState(false);
  const [cancelPreviewError, setCancelPreviewError] = useState<string | null>(null);
  const cancelPreviewRequestIdRef = useRef(0);
  const [showOrderCancelForm, setShowOrderCancelForm] = useState(false);
  const [chargeToVoid, setChargeToVoid] = useState<IncidentalCharge | null>(null);

  const [earlyCheckInAction, setEarlyCheckInAction] = useState<"grant" | "approve" | "decline" | null>(null);
  const [earlyCheckInTimeOverride, setEarlyCheckInTimeOverride] = useState<string>("");
  const [earlyCheckInStaffNote, setEarlyCheckInStaffNote] = useState<string>("");
  const [isResolvingEarlyCheckIn, setIsResolvingEarlyCheckIn] = useState(false);

  const [resendingEmailAction, setResendingEmailAction] = useState<string | null>(null);

  const handleResendEmail = async (action: string) => {
    if (!selectedBooking) return;
    setResendingEmailAction(action);
    try {
      const res = await resendBookingEmail(selectedBooking.id, action);
      if (res.success) {
        toast.success("Email sent successfully", `Resent ${action} email template to ${selectedBooking.guestEmail}`);
      } else {
        toast.error("Failed to send email", res.error || "Please try again.");
      }
    } catch (err: any) {
      toast.error("Failed to send email", err.message || "Please try again.");
    } finally {
      setResendingEmailAction(null);
    }
  };

  // FSO-03: Canonical URL state for all filter/search/tab params
  const readParam = (key: string, fallback: string) => searchParams.get(key) || fallback;
  const writeParams = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, val] of Object.entries(updates)) {
      if (val === null || val === "") next.delete(key); else next.set(key, val);
    }
    const q = next.toString();
    setSearchParams(q ? `?${q}` : "", { replace: true });
  };

  // Main navigation tab
  const activeMainTab = (readParam("tab", "bookings") === "store" ? "store" : "bookings") as "bookings" | "store";
  const setActiveMainTab = (tab: "bookings" | "store") => writeParams({ tab: tab === "store" ? "store" : null });

  // FSO-06: Booking quick views + filter state (synced to URL)
  type BookingQuickView = "all" | "needs-attention" | "pending-edits" | "arrivals-today" | "departures-today" | "in-house" | "upcoming" | "balance-due" | "cancelled";
  const bookingQuickView = readParam("bqv", "all") as BookingQuickView;
  const setBookingQuickView = (v: BookingQuickView) => writeParams({ bqv: v === "all" ? null : v, bs: null });
  const bookingSearch = readParam("bq", "");
  const setBookingSearch = (v: string) => writeParams({ bq: v || null });
  const bookingStatusFilter = readParam("bs", "all");
  // Per FSO-13 (2026-11-23): picking a lifecycle status REPLACES the
  // quick view (the two are mutually exclusive), but putting the
  // dropdown back to "All statuses" is a no-op that must NOT silently
  // drop the quick view the desk was actually working with.
  const setBookingStatusFilter = (v: string) =>
    writeParams(v === "all" ? { bs: null } : { bs: v, bqv: null });

  // FSO-10: Store quick views + filter state (synced to URL)
  type StoreQuickView = "all" | "needs-action" | "placed" | "preparing" | "out-for-delivery" | "delivered-today" | "add-to-bill" | "payment-pending" | "cancelled";
  const storeQuickView = readParam("sqv", "all") as StoreQuickView;
  const setStoreQuickView = (v: StoreQuickView) => writeParams({ sqv: v === "all" ? null : v, ss: null });
  const storeSearch = readParam("sq", "");
  const setStoreSearch = (v: string) => writeParams({ sq: v || null });
  const storeStatusFilter = readParam("ss", "all");
  const setStoreStatusFilter = (v: string) =>
    writeParams(v === "all" ? { ss: null } : { ss: v, sqv: null });

  // FSO-08: Booking advanced filter state (synced to URL)
  const bDateBasis = readParam("bdb", "stay") as "stay" | "arrival" | "departure" | "created";
  const setBDateBasis = (v: string) => writeParams({ bdb: v === "stay" ? null : v });
  const bDateFrom = readParam("bdf", "");
  const setBDateFrom = (v: string) => writeParams({ bdf: v || null });
  const bDateTo = readParam("bdt", "");
  const setBDateTo = (v: string) => writeParams({ bdt: v || null });
  const bPayState = readParam("bps", "");
  const setBPayState = (v: string) => writeParams({ bps: v || null });
  const bPaymentMethod = readParam("bpm", "");
  const setBPaymentMethod = (v: string) => writeParams({ bpm: v || null });
  const bRoom = readParam("br", "");
  const setBRoom = (v: string) => writeParams({ br: v || null });
  const bRoomType = readParam("brt", "");
  const setBRoomType = (v: string) => writeParams({ brt: v || null });
  const bSource = readParam("bsrc", "");
  const setBSource = (v: string) => writeParams({ bsrc: v || null });
  const bCorp = readParam("bc", "");
  const setBCorp = (v: string) => writeParams({ bc: v || null });
  const bDiscount = readParam("bd", "");
  const setBDiscount = (v: string) => writeParams({ bd: v || null });
  const [showBookingFilters, setShowBookingFilters] = useState(false);

  // FSO-12: Store advanced filter state (synced to URL)
  const sDateFrom = readParam("sdf", "");
  const setSDateFrom = (v: string) => writeParams({ sdf: v || null });
  const sDateTo = readParam("sdt", "");
  const setSDateTo = (v: string) => writeParams({ sdt: v || null });
  const sRoom = readParam("sr", "");
  const setSRoom = (v: string) => writeParams({ sr: v || null });
  const sPaymentMethod = readParam("spm", "");
  const setSPaymentMethod = (v: string) => writeParams({ spm: v || null });
  const sBilling = readParam("sbl", "");
  const setSBilling = (v: string) => writeParams({ sbl: v || null });
  const sBilled = readParam("sbd", "");
  const setSBilled = (v: string) => writeParams({ sbd: v || null });
  const sPayProof = readParam("spp", "");
  const setSPayProof = (v: string) => writeParams({ spp: v || null });
  const [showStoreFilters, setShowStoreFilters] = useState(false);
  const [pageSize, setPageSize] = useState<number>(25);
  const [bookingPage, setBookingPage] = useState<number>(1);
  const [storePage, setStorePage] = useState<number>(1);
  const [quickAdvancingOrderId, setQuickAdvancingOrderId] = useState<string | null>(null);
  const [earlyCheckInToggle, setEarlyCheckInToggle] = useState<{ bookingId: string; open: boolean } | null>(null);
  const [discountToggle, setDiscountToggle] = useState<{ bookingId: string; open: boolean } | null>(null);
  const [showCreateStoreOrderModal, setShowCreateStoreOrderModal] = useState(false);
  const [createStoreOrderBooking, setCreateStoreOrderBooking] = useState<Booking | null>(null);
  const [storePaymentModal, setStorePaymentModal] = useState<{
    order: StoreOrder;
    mode: StoreOrderPaymentModalMode;
    targetStatus: "confirmed" | "delivered";
  } | null>(null);
  const [isConfirmingStorePayment, setIsConfirmingStorePayment] = useState(false);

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

  const handleConfirmStorePaymentModal = async (payload: StoreOrderPaymentConfirmationPayload) => {
    if (!storePaymentModal) return;
    const { order, mode, targetStatus } = storePaymentModal;
    setIsConfirmingStorePayment(true);
    try {
      await updateStoreOrderStatus(order.id, targetStatus, "", payload);

      const nowIso = new Date().toISOString();
      const cashChange = mode === "cod-deliver" && typeof payload.amountReceived === "number"
        ? Math.max(0, Math.round((payload.amountReceived - Number(order.totalAmount || 0)) * 100) / 100)
        : null;

      setSelectedOrder((prev: any) => {
        if (!prev || prev.id !== order.id) return prev;
        return {
          ...prev,
          status: targetStatus,
          ...(targetStatus === "delivered" ? { deliveredAt: nowIso } : {}),
          ...(mode === "cod-deliver"
            ? {
                cashAmountReceived: payload.amountReceived ?? null,
                cashChangeAmount: cashChange,
                paymentConfirmedAt: nowIso
              }
            : {}),
          ...(payload.paymentReferenceNumber
            ? {
                paymentReferenceNumber: payload.paymentReferenceNumber,
                paymentConfirmedAt: nowIso
              }
            : {})
        };
      });

      if (mode === "cod-deliver") {
        const changeNote = cashChange && cashChange > 0
          ? ` Received ${formatPrice(payload.amountReceived || 0)} · Change: ${formatPrice(cashChange)}.`
          : " Exact cash received.";
        toast.success("Cash payment confirmed & delivered", `${order.orderRef} marked delivered.${changeNote}`);
      } else if (targetStatus === "delivered") {
        toast.success("Payment verified & delivered", `${order.orderRef} delivered with ref ${payload.paymentReferenceNumber}.`);
      } else {
        toast.success("Order confirmed", `${order.orderRef} confirmed with payment ref ${payload.paymentReferenceNumber}.`);
      }

      setStorePaymentModal(null);
    } finally {
      setIsConfirmingStorePayment(false);
    }
  };

  // Per FSO-13 (2026-11-23): a filter RESET must go through ONE
  // `writeParams` call.
  //
  // `writeParams` builds its next query string from the `searchParams`
  // captured in the CURRENT render, and `setSearchParams` REPLACES the
  // whole query string. So N calls inside ONE handler each start from
  // the SAME stale snapshot — the last `setSearchParams` wins and every
  // earlier clear is silently undone. That is why the toolbar's
  // "Clear all" left every filter in place except the single key it
  // happened to touch last, and why removing the date chip cleared
  // only one of the two dates. One call, every key.
  //
  // The key lists live in `admin-app/src/utils/listFilterParams.ts` so
  // the page and the test agree on what "every filter" means.
  const clearBookingFilters = () =>
    writeParams(clearFilterParams(BOOKING_FILTER_PARAM_KEYS));

  // The advanced panel's own "Clear all" — every control the panel
  // owns (the status filter lives in the panel too, so mobile can
  // reach it), without touching the quick view or the search box.
  const clearBookingAdvancedFilters = () =>
    writeParams(clearFilterParams(BOOKING_ADVANCED_FILTER_PARAM_KEYS));

  const clearStoreFilters = () =>
    writeParams(clearFilterParams(STORE_FILTER_PARAM_KEYS));

  const clearStoreAdvancedFilters = () =>
    writeParams(clearFilterParams(STORE_ADVANCED_FILTER_PARAM_KEYS));

  // Booking Drawer States
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);
  useEffect(() => {
    setEarlyCheckInAction(null);
    setEarlyCheckInTimeOverride("");
    setEarlyCheckInStaffNote("");
    setCopiedDrawerRef(false);
  }, [selectedBooking?.id]);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [copiedDrawerRef, setCopiedDrawerRef] = useState(false);
  const [activeBookingSection, setActiveBookingSection] = useState<BookingDrawerSection>("overview");
  // Per MRB-16 (2026-12-11): stacked Reservation -> Rooms drawer states (active only when selectedReservationContext !== null).
  const [isMrbFolioExpanded, setIsMrbFolioExpanded] = useState(false);
  const [mrbReservationTab, setMrbReservationTab] = useState<MrbReservationTab>("folio");
  const [mrbRoomTab, setMrbRoomTab] = useState<MrbRoomTab>("overview");
  const [showEditRegistration, setShowEditRegistration] = useState(false);

  const openBookingDrawer = (
    booking: Booking,
    opts?: { expandFolio?: boolean; roomTab?: MrbRoomTab }
  ) => {
    setSelectedBooking(booking);
    setIsDrawerOpen(true);
    if (booking.reservationId) {
      const siblings = bookings.filter((b) => b.reservationId === booking.reservationId);
      if (siblings.length >= 2) {
        const anyProofPending = siblings.some((b) => b.status === "payment-uploaded");
        setIsMrbFolioExpanded(Boolean(opts?.expandFolio || anyProofPending));
        setMrbReservationTab("folio");
        setMrbRoomTab(opts?.roomTab ?? "overview");
      }
    }
  };

  // Per BR-07-P1 (2026-10-22): the selected booking's breakfast
  // selections resolved into the CANONICAL 0-based slot space
  // (`${date}-guest-${index}`). The shared normaliser also folds
  // the two legacy key forms (the bare `<date>-N` form and the
  // legacy 1-based `<date>-guest-N` form) into it, so the
  // registration-form pre-fill reads the right guest's meal.
  const selectedBookingBreakfastSlots = useMemo(
    () =>
      normalizeBreakfastSelections(
        (selectedBooking?.breakfastSelections || {}) as Record<string, any>,
        selectedBooking?.numGuests
      ),
    [selectedBooking?.breakfastSelections, selectedBooking?.numGuests]
  );

  useEffect(() => {
    setActiveBookingSection("overview");
    setShowEditRegistration(false);
  }, [selectedBooking?.id]);


  const processedLegacyRef = useRef<string>("");
  useEffect(() => {
    const serialized = Array.from(searchParams.entries()).sort().join("&");
    if (serialized === processedLegacyRef.current) return;
    processedLegacyRef.current = serialized;

    // Migrate legacy `filter` param to canonical `bqv` param
    const filter = searchParams.get("filter");
    const filterToQv: Record<string, string> = { arrivals: "arrivals-today", departures: "departures-today", "in-house": "in-house" };
    if (filter && filterToQv[filter] && !searchParams.get("bqv")) {
      return void writeParams({ bqv: filterToQv[filter], filter: null });
    }
    // Migrate legacy `orderRef` param to canonical `sq` param
    const orderRef = searchParams.get("orderRef");
    if (orderRef && !searchParams.get("sq")) {
      return void writeParams({ sq: orderRef, orderRef: null });
    }
    // Open store order drawer from deep-link
    const orderId = searchParams.get("orderId");
    if (orderId) {
      const match = storeOrders.find((order) => order.id === orderId);
      if (match) {
        setSelectedOrder(match);
        setIsOrderDrawerOpen(true);
      }
    }
  }, [searchParams, storeOrders]);

  const processedDeepLinkRef = useRef<string | null>(null);
  useEffect(() => {
    // Per MRB-07 (2026-08-02, per decision #159): deep links resolve
    // both a child booking id (`?bookingId=`) and a reservation
    // (`?reservationId=` or `?reservationRef=`). Emails, receipts and
    // notifications reference whichever level they were written about,
    // and every one of them must land somewhere useful. A reservation
    // link expands that reservation in the list and opens its lead room
    // — the room the desk almost always wants — rather than dead-ending
    // because the id isn't a booking id.
    const bookingId = searchParams.get("bookingId");
    const reservationId = searchParams.get("reservationId");
    const reservationRef = searchParams.get("reservationRef");
    const deepLinkKey = bookingId || reservationId || reservationRef;
    if (!deepLinkKey || deepLinkKey === processedDeepLinkRef.current) return;

    if (bookingId) {
      const match = bookings.find((booking) => booking.id === bookingId);
      if (!match) return;
      processedDeepLinkRef.current = deepLinkKey;
      openBookingDrawer(match);
      return;
    }

    const reservationRooms = bookings
      .filter((booking) =>
        reservationId
          ? booking.reservationId === reservationId
          : booking.reservationRef === reservationRef
      )
      .sort((a, b) => (a.reservationPosition || 0) - (b.reservationPosition || 0));
    if (reservationRooms.length === 0) return;
    processedDeepLinkRef.current = deepLinkKey;
    const resolvedReservationId = reservationRooms[0].reservationId;
    if (resolvedReservationId) {
      setExpandedReservationIds((current) => new Set(current).add(resolvedReservationId));
    }
    openBookingDrawer(reservationRooms[0], { expandFolio: true });
  }, [searchParams, bookings]);

  // Per fix/bookings-drawer-stale-state: the booking drawer
  // holds a local copy of one row in `selectedBooking`. The
  // `bookings` array is the live source of truth (admin context
  // owns the onSnapshot listener and converts Firestore docs into
  // `Booking` objects with the right field types), but the local
  // copy is never re-synced. That means a status-changing action
  // like Verify & Record Payment (which transitions the booking
  // to `payment-confirmed` server-side and writes a payments
  // ledger entry) would update `bookings` on the next onSnapshot
  // tick — yet the drawer would still show the pre-action copy,
  // so the "Verify & Record Payment" / "Review proof in Folio"
  // buttons would keep rendering as if nothing happened.
  //
  // The dashboard doesn't hit this because its "pending payments"
  // list renders directly from `bookings`. The BookingsPage
  // drawer does not — it has a single `selectedBooking` state
  // that needs to be re-synced. Whenever `bookings` updates, look
  // up the matching row and adopt the live version. The early
  // bail when the id is missing or no match is found keeps the
  // effect safe (a deleted booking, a pre-load state, etc.).
  useEffect(() => {
    if (!selectedBooking?.id) return;
    const fresh = bookings.find((b) => b.id === selectedBooking.id);
    if (fresh && fresh !== selectedBooking) {
      setSelectedBooking(fresh);
    }
  }, [bookings, selectedBooking?.id]);

  // Store Order Drawer States
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
  const [isOrderDrawerOpen, setIsOrderDrawerOpen] = useState(false);

  // Payment Form States
  const [showRecordPaymentModal, setShowRecordPaymentModal] = useState(false);
  const paymentSubmissionIdRef = useRef<string | null>(null);
  // Per CRL-01 (2026-08-01): preallocated refundId is the canonical
  // idempotency key for /api/bookings/add-refund. A retry after an
  // uncertain response (network blip, closed tab) replays the original
  // commit instead of appending a second refund entry. Mirrors the
  // paymentSubmissionIdRef pattern above.
  const refundSubmissionIdRef = useRef<string | null>(null);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [paymentNote, setPaymentNote] = useState("");
  const [paymentTransactionReference, setPaymentTransactionReference] = useState("");
  const [isRecordingPayment, setIsRecordingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundMethod, setRefundMethod] = useState("cash");
  const [refundReason, setRefundReason] = useState("");

  const [showVerifyPaymentModal, setShowVerifyPaymentModal] = useState(false);
  const verifySubmissionIdRef = useRef<string | null>(null);
  const [showRefundModal, setShowRefundModal] = useState(false);
  // Per CRL-07 (2026-08-03, per decision #173): the
  // exception modal state. Mounted when the admin
  // taps "Apply exception" on the liability panel.
  // The form lives in `CancellationExceptionModal`;
  // this state just controls the open/close + the
  // refresh trigger after a successful submit.
  const [showExceptionModal, setShowExceptionModal] = useState(false);
  // The `liabilitySnapshotKey` is bumped on every
  // mutation that changes the stored liability
  // (a fresh exception submit, a fresh refund
  // submit). The panel watches this key (via
  // the `liability` prop's identity change) and
  // re-projects. Same pattern as the existing
  // `cancelPreviewRequestIdRef` — a counter that
  // forces a refetch when a dependent query
  // changes its inputs.
  const [liabilitySnapshotKey, setLiabilitySnapshotKey] = useState(0);
  // The `openLiabilityRefundModal` function
  // opens the existing refund modal pre-filled
  // with the suggested amount. The panel calls
  // this when the admin taps "Record processed
  // refund". Same shape as
  // `openRecordPaymentForBalance` — the parent
  // owns the refund modal state, the panel
  // just hands the amount.
  const openLiabilityRefundModal = (suggestedAmount: number) => {
    setRefundAmount(String(Math.max(0, Number(suggestedAmount) || 0)));
    setRefundMethod("cash");
    setRefundReason("");
    setShowRefundModal(true);
  };
  const [verifyAmount, setVerifyAmount] = useState("");
  const [verifyMethod, setVerifyMethod] = useState("gcash");
  const [verifyReference, setVerifyReference] = useState("");
  const [verifyNote, setVerifyNote] = useState("");
  const [verifyPending, setVerifyPending] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  // Per feat/payment-success-modal: after a successful
  // verify-and-record, surface a closing-the-loop modal that
  // confirms the payment, notes the email that was sent, and
  // nudges the front desk toward the natural next step
  // (Confirm Booking). `null` while the modal is closed.
  const [verifySuccess, setVerifySuccess] = useState<null | {
    booking: Booking;
    amount: number;
    method: string;
    methodLabel: string;
    isFullPayment: boolean;
    remainingBalance: number;
    // Per VPM-01 (decision #322): the scope's booking total (so the
    // modal can reconcile the amount against what was charged) +
    // the FOL-05 sibling-flip count (how many other rooms this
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
     * (rather than read from `selectedVerifyScopeRooms` at render
     * time) so the desk can still see and change the assignment
     * after the drawer moves on.
     */
    roomAssignments: RoomAssignment[];
  }>(null);
  const [confirmingBookingFromSuccess, setConfirmingBookingFromSuccess] = useState(false);
  // Per VPM-01 (decision #322): the success modal's inline error
  // state. A failed confirmation keeps the modal open so the desk
  // can read the reason against the money state and retry.
  const [verifySuccessError, setVerifySuccessError] = useState<string | null>(null);
  // Per CWB-04 / decision #122 (2026-07-23): when the post-verify
  // success modal renders the partial-payment variant, the
  // "Confirm with Balance" CTA opens this form. The form is also
  // reachable from the drawer's More actions menu for any
  // `payment-uploaded` row. `null` while the form is closed.
  const [confirmWithBalanceContext, setConfirmWithBalanceContext] = useState<null | {
    booking: Booking;
    currentBalance: number;
  }>(null);
  const [isRefunding, setIsRefunding] = useState(false);
  const [guestIdUploadStatus, setGuestIdUploadStatus] = useState("");
  const [imagePreview, setImagePreview] = useState<{ title: string; url: string } | null>(null);
  const [redeemPointsInput, setRedeemPointsInput] = useState("");
  const [isRedeemingPoints, setIsRedeemingPoints] = useState(false);

  // Move Form States
  const [showMoveForm, setShowMoveForm] = useState(false);
  // Per MRB-14 (2026-08-03, per decision #180 —
  // proposed): the add-room modal state. The new
  // child's dates are NEVER in the form (the server
  // reads them from the header). The form captures
  // just the target room + occupancy.
  const [showAddRoomForm, setShowAddRoomForm] = useState(false);
  const [addRoomRoomId, setAddRoomRoomId] = useState("");
  const [addRoomNumAdults, setAddRoomNumAdults] = useState(1);
  const [addRoomNumChildren, setAddRoomNumChildren] = useState(0);
  const [addRoomExtraBedCount, setAddRoomExtraBedCount] = useState(0);
  const [isAddingRoom, setIsAddingRoom] = useState(false);
  const [addRoomError, setAddRoomError] = useState<string | null>(null);
  const [moveRoomId, setMoveRoomId] = useState("");
  const [moveCheckIn, setMoveCheckIn] = useState("");
  const [moveCheckOut, setMoveCheckOut] = useState("");
  const [moveReason, setMoveReason] = useState("");
  const [moveIsSubmitting, setMoveIsSubmitting] = useState(false);

  // Extend Stay Form States (EXT-01)
  const [showExtendForm, setShowExtendForm] = useState(false);
  const [extendCheckOut, setExtendCheckOut] = useState("");
  const [extendReason, setExtendReason] = useState("");
  const [extendIsSubmitting, setExtendIsSubmitting] = useState(false);

  // Sync Move states when selectedBooking changes
  useEffect(() => {
    if (selectedBooking) {
      setMoveRoomId(selectedBooking.roomId || "");
      const checkInDate = toDate(selectedBooking.checkIn);
      const checkOutDate = toDate(selectedBooking.checkOut);
      setMoveCheckIn(checkInDate ? checkInDate.toISOString().slice(0, 10) : "");
      setMoveCheckOut(checkOutDate ? checkOutDate.toISOString().slice(0, 10) : "");
      setMoveReason("");
      setShowMoveForm(false);
    }
  }, [selectedBooking]);

  // Modal States
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeStaffHoldId, setActiveStaffHoldId] = useState("");
  const [activeStaffHoldExpiresAt, setActiveStaffHoldExpiresAt] = useState("");
  const [staffHoldNow, setStaffHoldNow] = useState(() => Date.now());
  const [isStaffHoldUpdating, setIsStaffHoldUpdating] = useState(false);

  // Per NBS-2026-08-08 (F1, booking-flow audit 2026-08-08):
  // the modal-session preallocations of the `bookingId`
  // and `reservationId` for the New Booking walk-in create.
  // The pair is recomputed via `useMemo` when
  // `walkinPreallocKey` changes — the lazy `useState`
  // init would only run once on mount, so a rotation key
  // is the React-idiomatic way to re-derive on demand
  // (modal open + post-success rotation). The pair is
  // stable across other re-renders so a retry-after-
  // uncertain-response inside the same modal session
  // reuses the same ids — the server's transaction reads
  // the reservation header first and either replays the
  // original commit (same `reservationId` + same
  // `requestFingerprint`) or returns a 409 (different
  // `requestFingerprint`). Without preallocation, each
  // retry races the server's auto-mint and produces a
  // duplicate booking.
  const [walkinPreallocKey, setWalkinPreallocKey] = useState(0);
  const walkinPreallocatedIds = useMemo(() => ({
    bookingId: doc(collection(db, "bookings")).id,
    reservationId: generateReservationId()
  }), [walkinPreallocKey]);
  const walkinPreallocatedBookingId = walkinPreallocatedIds.bookingId;
  const walkinPreallocatedReservationId = walkinPreallocatedIds.reservationId;
  // The preallocations rotate when the modal opens so a
  // second booking inside the same page session doesn't
  // collide with a previous one's id. The rotation is
  // idempotent: opening the modal twice in a row still
  // produces exactly one new pair (the second open sees
  // `isModalOpen` already true and the effect bails via
  // the `key` no-op check below).
  const wasModalOpenRef = useRef(false);
  useEffect(() => {
    if (isModalOpen && !wasModalOpenRef.current) {
      wasModalOpenRef.current = true;
      setWalkinPreallocKey((key) => key + 1);
    } else if (!isModalOpen) {
      wasModalOpenRef.current = false;
    }
  }, [isModalOpen]);

  // Walk-in Form States
  // Per fix/walkin-split-name (2026-07-25): the walk-in modal
  // now mirrors the guest `/book` page — firstName + lastName
  // are collected separately (two-column grid below) instead
  // of being shoehorned into a single `guestName` field. The
  // server combines them into `Booking.guestName` for storage.
  const [walkinFirstName, setWalkinFirstName] = useState("");
  const [walkinLastName, setWalkinLastName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  // Per MRB-07 (2026-08-02, per decision #159): the New Booking modal
  // creates a reservation covering one OR MORE room stays — walk-in
  // groups, phone bookings and OTA entry all book blocks of rooms. The
  // room stay list is the single source of truth for the room, guest
  // and extra-bed selections; the whole reservation shares one lead
  // guest, one set of dates and one payment. A brand new modal starts
  // with exactly one stay, so the common single-room case is unchanged
  // for the desk.
  const [walkinRoomStays, setWalkinRoomStays] = useState<WalkinRoomStay[]>(
    () => [createWalkinRoomStay(roomTypes[0]?.value || "")]
  );

  // Sync the default room type onto the first stay when the room type
  // catalog finishes loading.
  useEffect(() => {
    if (roomTypes.length > 0) {
      setWalkinRoomStays((stays) =>
        stays.some((stay) => stay.roomType)
          ? stays
          : stays.map((stay) => ({ ...stay, roomType: roomTypes[0].value }))
      );
    }
  }, [roomTypes]);

  // Per BR-09 (2026-10-14): the walk-in modal now uses
  // the same 5-step model as the public booking flow.
  // The state machine mirrors the spec:
  //   1 (Rooms) → 2 (Add-ons) → 3 (Guest details)
  //              → 4 (Review) → 5 (Confirmation)
  // The Confirmation step is the post-submit close
  // (the existing `handleWalkinSubmit` + toast), so
  // we only need to model steps 1-4 here. The
  // stepper + Continue/Back CTAs split the
  // previously-single-form modal into discrete
  // sections — the breakfast add-on (Step 2) is the
  // new "Add-ons" surface, and the payment +
  // discount + voucher + special-request + test-data
  // fields collapse into Step 4 (Review).
  const [walkinStep, setWalkinStep] = useState<1 | 2 | 3 | 4>(1);

  // Compatibility aliases for the primary room stay. The submit
  // handler, the price preview and the booking payload all describe the
  // reservation as a whole; these two keep the "primary room" reads
  // that predate multi-room support reading the first stay.
  const roomType = walkinRoomStays[0]?.roomType || "";
  const roomNumber = walkinRoomStays[0]?.roomNumber || "";

  const updateWalkinRoomStay = (index: number, patch: Partial<WalkinRoomStay>) => {
    setWalkinRoomStays((stays) =>
      stays.map((stay, idx) => (idx === index ? { ...stay, ...patch } : stay))
    );
  };
  const [checkInDate, setCheckInDate] = useState(() => getManilaDateInfo(config.timezone).todayStr);
  const [checkOutDate, setCheckOutDate] = useState(() => {
    const tomorrow = getManilaDateInfo(config.timezone).manilaDate;
    tomorrow.setDate(tomorrow.getDate() + 1);
    return formatDateInput(tomorrow);
  });

  const processedStaffHoldRef = useRef("");
  useEffect(() => {
    if (searchParams.get("newBooking") !== "1") return;
    const holdId = searchParams.get("staffHoldId") || "";
    const roomIds = (searchParams.get("roomIds") || "").split(",").filter(Boolean);
    const requestedCheckIn = searchParams.get("checkIn") || "";
    const requestedCheckOut = searchParams.get("checkOut") || "";

    // Plain shortcut from Dashboard (`?newBooking=1` without a staff hold):
    // open the standard New Booking modal with the first available room pre-selected
    // and strip the query param so reloading doesn't re-open it.
    if (!holdId && roomIds.length === 0) {
      if (rooms.length === 0) return;
      const defaultType = roomTypes[0]?.value || "";
      const firstFree = rooms.find(
        (r) => r.type === defaultType && r.status === "available"
      );
      setWalkinRoomStays([
        { ...createWalkinRoomStay(defaultType), roomNumber: firstFree?.roomNumber || "" }
      ]);
      setIsModalOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete("newBooking");
      setSearchParams(next, { replace: true });
      return;
    }

    if (!holdId || roomIds.length === 0) return;
    if (processedStaffHoldRef.current === holdId || rooms.length === 0) return;
    const selectedRooms = roomIds.map((id) => rooms.find((room) => room.id === id)).filter(Boolean) as typeof rooms;
    if (selectedRooms.length !== roomIds.length) return;
    processedStaffHoldRef.current = holdId;
    setWalkinRoomStays(selectedRooms.map((room) => ({
      ...createWalkinRoomStay(room.type),
      roomNumber: room.roomNumber
    })));
    setCheckInDate(requestedCheckIn);
    setCheckOutDate(requestedCheckOut);
    setActiveStaffHoldId(holdId);
    setActiveStaffHoldExpiresAt(searchParams.get("holdExpiresAt") || "");
    setStaffHoldNow(Date.now());
    setIsModalOpen(true);
  }, [searchParams, rooms, roomTypes, setSearchParams]);

  useEffect(() => {
    if (!activeStaffHoldId) return;
    const timer = window.setInterval(() => setStaffHoldNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeStaffHoldId]);

  const staffHoldSecondsRemaining = activeStaffHoldExpiresAt
    ? Math.max(0, Math.ceil((new Date(activeStaffHoldExpiresAt).getTime() - staffHoldNow) / 1000))
    : 0;
  const staffHoldCountdown = `${String(Math.floor(staffHoldSecondsRemaining / 60)).padStart(2, "0")}:${String(staffHoldSecondsRemaining % 60).padStart(2, "0")}`;

  const clearStaffHoldParams = () => {
    const next = new URLSearchParams(searchParams);
    for (const key of ["newBooking", "staffHoldId", "holdExpiresAt", "roomIds", "checkIn", "checkOut"]) next.delete(key);
    setSearchParams(next, { replace: true });
  };

  const handleCloseWalkinModal = async () => {
    if (isWalkinSubmitting || isStaffHoldUpdating) return;
    if (activeStaffHoldId) {
      setIsStaffHoldUpdating(true);
      const result = await releaseStaffInventoryHold(activeStaffHoldId);
      if (!result.success) toast.error("Hold not released", result.error || "The hold will expire automatically.");
      setIsStaffHoldUpdating(false);
      setActiveStaffHoldId("");
      setActiveStaffHoldExpiresAt("");
      clearStaffHoldParams();
    }
    // Per BR-09 (2026-10-14): reset the walk-in
    // step state when the modal closes so a fresh
    // open starts at Step 1 (Rooms). Without the
    // reset the desk would re-enter at whatever
    // step they left at, which corrupts the
    // first-impression flow for new reservations.
    setWalkinStep(1);
    setIsModalOpen(false);
  };

  const handleExtendStaffHold = async () => {
    if (!activeStaffHoldId) return;
    setIsStaffHoldUpdating(true);
    const result = await extendStaffInventoryHold(activeStaffHoldId);
    if (result.success && result.hold) {
      setActiveStaffHoldExpiresAt(result.hold.expiresAt);
      setStaffHoldNow(Date.now());
      toast.success("Hold extended", "The rooms are protected from online booking for another 15 minutes.");
    } else {
      toast.error("Hold not extended", result.error || "Return to the calendar and hold the rooms again.");
    }
    setIsStaffHoldUpdating(false);
  };
  // Per EXB-07 (2026-08-01, per decision #155): the walk-in
  // modal gains the same adult/child split + extra bed steppers
  // the guest `/book` page already has. The split is
  // staff-edited (the desk can decide a 3-guest booking is
  // 2 adults + 1 child or 3 adults depending on what the
  // guest said at the counter); the server derives
  // `numGuests = numAdults + numChildren` (per CHD-04) so the
  // booking doc stays consistent. The extra-bed stepper
  // renders only when the selected room type has
  // `maxExtraBeds > 0` (per EXB-01's "no separate
  // `allowsExtraBed` boolean" rule). The legacy single
  // `numGuests` input is replaced by the 3 steppers; the
  // total is auto-derived from the adult + child sum.
  //
  // Per MRB-07 (2026-08-02, per decision #159): the steppers live on
  // each room stay, so a reservation distributes its guests across its
  // rooms instead of repeating one occupancy on every room. These
  // aliases read the primary stay.
  const walkinNumAdults = walkinRoomStays[0]?.numAdults ?? 1;
  const walkinNumChildren = walkinRoomStays[0]?.numChildren ?? 0;
  const walkinExtraBedCount = walkinRoomStays[0]?.extraBedCount ?? 0;
  // Derived from the split (per CHD-04): the price preview
  // and the booking doc's `numGuests` field both use this
  // sum. The walkin form has no independent `numGuests`
  // input — the steppers are the only source of truth. Per
  // MRB-07 the total is summed across every room stay.
  const numGuests = walkinRoomStays.reduce(
    (sum, stay) => sum + stay.numAdults + stay.numChildren,
    0
  );
  // Per NBS-07 (2026-07-31): the New Booking modal now records the
  // source (walk-in / phone / facebook / agoda / etc.) and writes it
  // to `Booking.source`. Default is still "walk-in" so the common
  // case is one click. The selector maps the configured, front-desk-
  // selectable, enabled entries — never the system-assigned ones
  // (online / walk-in / corporate per NBS-06).
  const [walkinSource, setWalkinSource] = useState("walk-in");
  const [walkinPayment, setWalkinPayment] = useState("pay-at-hotel");
  // Per BR-05 (2026-10-13, decision #234): the walk-in
  // modal's "Include Daily Breakfast" toggle is gone.
  // The new grid (`<WalkinBreakfastGrid>`) captures the
  // per-date × per-guest meal selections + computes the
  // `breakfastTotal`. We track the locked-date override
  // reason in a separate `useState` so the toggle is
  // always paired with a justification when the staff
  // bypasses the cutoff window.
  const [walkinBreakfast, setWalkinBreakfast] = useState<WalkinBreakfastSelections | null>(null);
  const [walkinBreakfastOverrideReason, setWalkinBreakfastOverrideReason] = useState("");
  // Per BR-12.1 (2026-10-15, decision #247): the
  // walk-in modal Step 2's other-add-ons grid state.
  // The grid (`<WalkinOtherAddOnGrid>`) feeds back the
  // rich `otherAddOnSelections` map + denormalized
  // `otherAddOnTotal` + `hasAnyOtherAddOns` flag — the
  // create call writes them straight onto the booking
  // doc. No override flow: write-time modals allow any
  // edit (the front desk can always pick a locked date).
  const [walkinOtherAddOns, setWalkinOtherAddOns] = useState<WalkinOtherAddOnSelections | null>(null);
  const [immediateCheckIn, setImmediateCheckIn] = useState(false);
  const [priceOverride, setPriceOverride] = useState("");
  const [walkinDiscountType, setWalkinDiscountType] = useState<"" | "senior" | "pwd">("");
  const [walkinVoucherCode, setWalkinVoucherCode] = useState("");
  const [walkinPromotionId, setWalkinPromotionId] = useState("");
  // Per feat/staff-special-requests-capture (2026-08-21):
  // the walk-in modal captures requests received at the
  // counter (front desk types on the guest's behalf). The
  // state flows into the addWalkinBooking call which posts
  // to /api/bookings/create-walkin with `requests` inside
  // guestDetails; the server writes it to
  // `Booking.specialRequests` on the doc.
  const [walkinSpecialRequests, setWalkinSpecialRequests] = useState("");
  const [walkinTestRunId, setWalkinTestRunId] = useState("");
  const [staffDiscountType, setStaffDiscountType] = useState<"" | "senior" | "pwd">("");
  const [staffVoucherCode, setStaffVoucherCode] = useState("");
  const [isApplyingStaffDiscount, setIsApplyingStaffDiscount] = useState(false);
  // Per MRB-12 (2026-08-03, per decision #179 — proposed): the
  // discount-form scope selector (MRB-12-05). Mirrors the
  // MRB-13 cancel-modal `bookingCancelScope` pattern. Default
  // `"room"` is the safer choice — staff must opt into the
  // whole-reservation path explicitly. Resets to `"room"` on
  // close so a previous session's choice never bleeds into a
  // new one. Absent (null) is the uninitialised state; the
  // `useEffect` on `showDiscountForm` flips it to `"room"`
  // when the modal opens.
  const [staffDiscountScope, setStaffDiscountScope] = useState<"room" | "reservation" | null>(null);
  // Per the per-individual discount guard: PWD and
  // senior are per-individual legal entitlements (RA
  // 7277 / RA 9442) — they must be applied to the
  // specific guest's booking, not the whole
  // reservation. The "All N rooms" scope in the
  // discount modal is therefore disabled for these
  // types. The derived value is consumed by the
  // segmented-control button + the auto-revert
  // useEffect below + the submit-time guard.
  const isPerIndividualDiscount = staffDiscountType === "senior" || staffDiscountType === "pwd";
  // Defense in depth: if the staff already picked
  // "All N rooms" and then switches the type to
  // senior / PWD, the scope auto-clears so the
  // submit handler applies to the lead only (the
  // segmented-control button is also disabled, but
  // this catches the case where the staff has the
  // modal open and toggles the type without
  // re-clicking the segmented control).
  useEffect(() => {
    if (isPerIndividualDiscount && staffDiscountScope === "reservation") {
      setStaffDiscountScope(null);
    }
  }, [isPerIndividualDiscount, staffDiscountScope]);

  // Per NBS-07 (2026-07-31): memo for the New Booking modal's source
  // selector. Filters the configured list to entries that are
  // (a) enabled, (b) selectable at the front desk, and (c) not the
  // currently-selected source (so the user can re-pick the same one
  // after toggling — the system-assigned sources never appear here
  // regardless). Default selection in the state (`walkinSource`) is
  // still "walk-in" for the common case.
  const selectableBookingSources = useMemo<BookingSourceConfig[]>(() => {
    return (bookingSources || []).filter(
      (s) => s.isEnabled && s.selectableAtFrontDesk
    );
  }, [bookingSources]);

  const onsitePaymentMethodOptions = useMemo(() => {
    const configured = paymentMethods.filter((method) => {
      const key = method.method.trim();
      return key && !NON_TENDER_ONSITE_PAYMENT_METHODS.has(key);
    });
    const base = configured.length > 0 ? configured : LEGACY_ONSITE_PAYMENT_METHOD_OPTIONS;
    // Guarantee Cash is always selectable as an onsite tender.
    const hasCash = base.some((method) => method.method.trim().toLowerCase() === "cash");
    return hasCash ? base : [CASH_ONSITE_PAYMENT_METHOD, ...base];
  }, [paymentMethods]);

  const onsitePaymentMethodLabels = useMemo(() => {
    return onsitePaymentMethodOptions.reduce<Record<string, string>>((acc, method) => {
      acc[method.method] = method.label || method.method;
      return acc;
    }, { ...LEGACY_ONSITE_PAYMENT_METHOD_LABELS });
  }, [onsitePaymentMethodOptions]);

  const getOnsitePaymentMethodLabel = (method: string) => {
    return onsitePaymentMethodLabels[method] || method;
  };

  useEffect(() => {
    if (onsitePaymentMethodOptions.length === 0) return;
    if (onsitePaymentMethodOptions.some((method) => method.method === paymentMethod)) return;
    setPaymentMethod(onsitePaymentMethodOptions[0].method);
  }, [onsitePaymentMethodOptions, paymentMethod]);

  const [selectedBookingPayments, setSelectedBookingPayments] = useState<OnsitePayment[]>([]);
  const [selectedBookingCharges, setSelectedBookingCharges] = useState<IncidentalCharge[]>([]);
  const [selectedReservationTotal, setSelectedReservationTotal] = useState<number | null>(null);
  const [chargeCategory, setChargeCategory] = useState<IncidentalChargeCategory>("other");
  const [chargeLabel, setChargeLabel] = useState("");
  const [chargeAmount, setChargeAmount] = useState("");
  const [chargeNote, setChargeNote] = useState("");
  const [isSavingCharge, setIsSavingCharge] = useState(false);
  const [showChargeModal, setShowChargeModal] = useState(false);
  const [showEditBookingModal, setShowEditBookingModal] = useState(false);
  const [paymentCorrectionTarget, setPaymentCorrectionTarget] = useState<OnsitePayment | null>(null);

  const pendingEditRequests = useMemo(
    () => bookingEditRequests.filter((r) => r.status === "pending"),
    [bookingEditRequests]
  );
  const pendingEditBookingIds = useMemo(
    () => new Set(pendingEditRequests.map((r) => r.bookingId)),
    [pendingEditRequests]
  );
  const pendingEditReservationIds = useMemo(
    () =>
      new Set(
        pendingEditRequests
          .map((r) => r.reservationId)
          .filter((id): id is string => Boolean(id))
      ),
    [pendingEditRequests]
  );

  const selectedFolioBookingIds = useMemo(() => {
    if (!selectedBooking?.id) return [];
    if (!selectedBooking.reservationId) return [selectedBooking.id];
    const childIds = bookings
      .filter((booking) => booking.reservationId === selectedBooking.reservationId)
      .map((booking) => booking.id);
    return childIds.length > 0 ? childIds : [selectedBooking.id];
  }, [bookings, selectedBooking?.id, selectedBooking?.reservationId]);

  const selectedFolioBaseTotal = useMemo(() => {
    if (!selectedBooking) return 0;
    if (!selectedBooking.reservationId) return selectedBooking.totalPrice;
    if (selectedReservationTotal !== null) return selectedReservationTotal;
    const childTotal = bookings
      .filter((booking) => booking.reservationId === selectedBooking.reservationId)
      .reduce((sum, booking) => sum + (Number(booking.totalPrice) || 0), 0);
    return childTotal || selectedBooking.totalPrice;
  }, [bookings, selectedBooking, selectedReservationTotal]);

  // Per OCT-FOL-01 (2026-10-20, decision #298): the reservation's
  // other-add-ons total is the SUM of its child bookings' — the same
  // shape as `selectedFolioBaseTotal` above (the reservation header's
  // `totalPrice` IS the sum of the children's `totalPrice`).
  //
  // The other add-ons are NOT inside `totalPrice` (BR-12 decision 2:
  // "added on top of it for the balance"), so the folio needs the
  // term separately. Without it a reservation with an unpaid airport
  // transfer showed a ₱0 balance in the drawer.
  const selectedFolioOtherAddOnTotal = useMemo(() => {
    if (!selectedBooking) return 0;
    if (!selectedBooking.reservationId) {
      return Math.max(0, Number(selectedBooking.otherAddOnTotal) || 0);
    }
    const childTotal = bookings
      .filter((booking) => booking.reservationId === selectedBooking.reservationId)
      .reduce((sum, booking) => sum + Math.max(0, Number(booking.otherAddOnTotal) || 0), 0);
    // Fall back to the selected booking's own value when the child
    // list is empty (e.g. the children have not hydrated yet) so the
    // number never disappears mid-load.
    return childTotal || Math.max(0, Number(selectedBooking.otherAddOnTotal) || 0);
  }, [bookings, selectedBooking]);

  // Per VPM-01 (2026-11-19, decision #322): the drawer's VERIFY
  // SCOPE — the rooms a single verification acts on. For a
  // multi-room reservation this is every child (the same scope the
  // dashboard's pending-payments card groups), because the
  // server's sibling-flip pass clears every covered room in the
  // SAME transaction. The dashboard has always shown a per-room
  // coverage preview for that scope; the drawer did not, so a desk
  // verifying from the drawer could not tell which rooms the
  // amount they typed would cover.
  //
  // The scope also carries the IDG discount fields, because the
  // senior/PWD ID pre-check applies to the SCOPE (any room with
  // an unverified discount blocks the verification).
  const selectedVerifyScopeRooms = useMemo(() => {
    if (!selectedBooking) return [] as {
      bookingId: string;
      roomId: string;
      roomNumber: string;
      roomType: string;
      totalPrice: number;
      otherAddOnTotal: number;
      status: string;
      discountType: DiscountType | null;
      discountVerified: boolean | null;
      discountRejected: boolean | null;
      originalTotalPrice: number | null;
    }[];
    const ids = selectedFolioBookingIds.length > 0 ? selectedFolioBookingIds : [selectedBooking.id];
    const scopeBookings = ids
      .map((id) => bookings.find((b) => b.id === id) || (id === selectedBooking.id ? selectedBooking : null))
      .filter((b): b is Booking => !!b);
    return scopeBookings.map((b) => ({
      bookingId: b.id,
      // Per RAR-01 (decision #323): the assigned room's doc id —
      // the success modal's room-override picker excludes the
      // current room from the candidate list using it.
      roomId: b.roomId || "",
      roomNumber: b.roomNumber || "TBD",
      roomType: b.roomType,
      totalPrice: Number(b.totalPrice || 0),
      otherAddOnTotal: Math.max(0, Number(b.otherAddOnTotal) || 0),
      status: b.status,
      // Per IDG (decision #227): the same defensive coercions the
      // dashboard's `PendingPaymentRoom` uses.
      discountType: (b.discountType || null) as DiscountType | null,
      discountVerified: typeof b.discountVerified === "boolean" ? b.discountVerified : null,
      discountRejected: typeof b.discountRejected === "boolean" ? b.discountRejected : null,
      originalTotalPrice:
        b.originalTotalPrice !== undefined && b.originalTotalPrice !== null
          ? Number(b.originalTotalPrice)
          : null
    }));
  }, [bookings, selectedBooking, selectedFolioBookingIds]);

  // Per VPM-01 (decision #322): the IDG gate on the DRAWER's
  // "Verify & Record Payment" button. The dashboard's alert card
  // has blocked this action on an unverified Senior / PWD ID since
  // decision #227 — the drawer never did, so it was a one-click
  // bypass of the very gap the gate was written to close ("verify
  // money, reject ID later").
  const selectedVerifyScopeIdgBlocked = hasUnverifiedDiscountInRooms(selectedVerifyScopeRooms);

  // The honest verify amount while the ID gate is active: the
  // PRE-discount total (so the staff sees what the booking would
  // be worth if the ID is rejected). Mirrors the dashboard's
  // `getDueAmountPreDiscount`.
  const selectedVerifyScopePreDiscountDue = getDueAmountPreDiscountInRooms(selectedVerifyScopeRooms);

  useEffect(() => {
    if (!selectedBooking?.reservationId) {
      setSelectedReservationTotal(null);
      return;
    }

    setSelectedReservationTotal(null);
    const unsubscribe = onSnapshot(
      doc(db, "reservations", selectedBooking.reservationId),
      (snapshot) => {
        const total = Number(snapshot.data()?.totalPrice);
        setSelectedReservationTotal(snapshot.exists() && Number.isFinite(total) ? total : null);
      },
      (error) => {
        console.error("Error listening to reservation total:", error);
        setSelectedReservationTotal(null);
      }
    );
    return unsubscribe;
  }, [selectedBooking?.reservationId]);

  useEffect(() => {
    if (!selectedBooking?.id) {
      setSelectedBookingPayments([]);
      return;
    }

    setSelectedBookingPayments([]);
    const snapshots = new Map<string, OnsitePayment[]>();
    const sources = selectedBooking.reservationId
      ? [
          { key: `reservation:${selectedBooking.reservationId}:payments`, ref: collection(db, "reservations", selectedBooking.reservationId, "payments") },
          { key: `reservation:${selectedBooking.reservationId}:refunds`, ref: collection(db, "reservations", selectedBooking.reservationId, "refunds") },
          ...selectedFolioBookingIds.map((bookingId) => ({
            key: `booking:${bookingId}:payments`,
            ref: collection(db, "bookings", bookingId, "payments")
          }))
        ]
      : [{
          key: `booking:${selectedBooking.id}:payments`,
          ref: collection(db, "bookings", selectedBooking.id, "payments")
        }];

    const emitPayments = () => {
      setSelectedBookingPayments(
        Array.from(snapshots.values())
          .flat()
          .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
      );
    };

    const unsubscribes = sources.map((source) => onSnapshot(
      source.ref,
      (snapshot) => {
        snapshots.set(source.key, snapshot.docs.map((paymentDoc) => {
          const data = paymentDoc.data();
          return {
            id: `${source.key}:${paymentDoc.id}`,
            path: paymentDoc.ref.path,
            type: data.type === "refund" || Number(data.amount || 0) < 0 ? "refund" : "payment",
            amount: Number(data.amount || 0),
            method: String(data.method || ""),
            note: String(data.note || ""),
            transactionReference: data.transactionReference ? String(data.transactionReference) : null,
            reason: data.reason ? String(data.reason) : null,
            approvedBy: data.approvedBy ? String(data.approvedBy) : null,
            recordedBy: String(data.recordedBy || "staff"),
            recordedAt: data.recordedAt instanceof Date
              ? data.recordedAt.toISOString()
              : data.recordedAt?.toDate
                ? data.recordedAt.toDate().toISOString()
                : String(data.recordedAt || ""),
            voided: data.voided === true,
            voidedAt: data.voidedAt?.toDate ? data.voidedAt.toDate().toISOString() : typeof data.voidedAt === "string" ? data.voidedAt : null,
            voidedBy: data.voidedBy ? String(data.voidedBy) : null,
            voidReason: data.voidReason ? String(data.voidReason) : null,
            replacedByPaymentId: data.replacedByPaymentId ? String(data.replacedByPaymentId) : null,
            replacesPaymentId: data.replacesPaymentId ? String(data.replacesPaymentId) : null,
          };
        }));
        emitPayments();
      },
      (error) => {
        console.error("Error listening to folio payments:", error);
      }
    ));

    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  }, [selectedBooking?.id, selectedBooking?.reservationId, selectedFolioBookingIds]);

  useEffect(() => {
    if (!selectedBooking?.id) {
      setSelectedBookingCharges([]);
      return;
    }

    setSelectedBookingCharges([]);
    const snapshots = new Map<string, IncidentalCharge[]>();
    const sources = selectedBooking.reservationId
      ? [
          {
            key: `reservation:${selectedBooking.reservationId}`,
            owner: "reservation" as const,
            ownerId: selectedBooking.reservationId,
            ref: collection(db, "reservations", selectedBooking.reservationId, "charges")
          },
          ...selectedFolioBookingIds.map((bookingId) => ({
            key: `booking:${bookingId}`,
            owner: "booking" as const,
            ownerId: bookingId,
            ref: collection(db, "bookings", bookingId, "charges")
          }))
        ]
      : [{
          key: `booking:${selectedBooking.id}`,
          owner: "booking" as const,
          ownerId: selectedBooking.id,
          ref: collection(db, "bookings", selectedBooking.id, "charges")
        }];

    const emitCharges = () => {
      setSelectedBookingCharges(
        Array.from(snapshots.values())
          .flat()
          .sort((a, b) => a.addedAt.localeCompare(b.addedAt))
      );
    };

    const unsubscribes = sources.map((source) => onSnapshot(
      source.ref,
      (snapshot) => {
        snapshots.set(source.key, snapshot.docs.map((chargeDoc) => {
          const data = chargeDoc.data();
          return {
            id: chargeDoc.id,
            label: String(data.label || "Incidental charge"),
            amount: Number(data.amount || 0),
            category: (data.category || "other") as IncidentalChargeCategory,
            note: String(data.note || ""),
            addedBy: String(data.addedBy || "staff"),
            addedAt: data.addedAt?.toDate ? data.addedAt.toDate().toISOString() : String(data.addedAt || ""),
            voidOf: data.voidOf ? String(data.voidOf) : null,
            bookingId: data.bookingId ? String(data.bookingId) : source.owner === "booking" ? source.ownerId : null,
            ledgerOwner: source.owner,
            ledgerOwnerId: source.ownerId
          };
        }));
        emitCharges();
      },
      (error) => {
        console.error("Error listening to folio charges:", error);
        toast.error("Could not load incidental charges", "Refresh the booking drawer and try again.");
      }
    ));
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  }, [selectedBooking?.id, selectedBooking?.reservationId, selectedFolioBookingIds, toast]);

  // Per EXB-07 (2026-08-01, per decision #155) + MRB-07 (2026-08-02,
  // per decision #159): the per-type caps (`maxCapacity` +
  // `maxChildren` + `maxExtraBeds` + `extraBedRate`) that drive the
  // occupancy steppers and the contextual overflow message are read
  // per room stay, inside the room list below, rather than once from a
  // single selected type. Each stay looks up its own type entry from
  // its selected room TYPE (not its room number) so the overflow
  // message can render before the desk has picked a specific room —
  // that's the case where the message is most actionable. The overflow
  // itself uses the same `requiredExtraBedsFor` helper the server uses
  // (per decision #153) so the preview matches the server's check.

  // Calculate rate per night for the selected room number — per W3.6
  // the rate lives on the room's type, not the room itself.
  const selectedRoomDetails = rooms.find(r => r.roomNumber === roomNumber);
  const selectedRoomType = roomTypes.find(t => t.value === selectedRoomDetails?.type);
  const ratePerNight = selectedRoomType?.pricePerNight || 0;

  // Per MRB-07 (2026-08-02, per decision #159): the room charge is the
  // sum across every room stay, each priced against its own type — the
  // same shape the server computes, so the preview the desk sees before
  // confirming matches what gets written.
  const walkinTodayIso = getDateKeyInTimezone(String(hotelConfig?.timezone || "Asia/Manila"));
  const eligibleWalkinPromotions = useMemo(
    () =>
      (promotions || []).filter(
        (p) =>
          p.status === "active" &&
          p.allowWalkIn &&
          isPromotionActiveForBookingDate(p, walkinTodayIso)
      ),
    [promotions, walkinTodayIso]
  );
  const selectedWalkinPromo = useMemo(
    () => eligibleWalkinPromotions.find((p) => p.id === walkinPromotionId) ?? null,
    [eligibleWalkinPromotions, walkinPromotionId]
  );

  const walkinRoomChargeTotals = walkinRoomStays.map((stay) => {
    const stayRoom = rooms.find((r) => r.roomNumber === stay.roomNumber);
    const stayType = roomTypes.find((t) => t.value === (stayRoom?.type || stay.roomType));
    if (!stayType || !stay.roomNumber) return 0;
    return calculateSeasonalAwareRoomTotal({
      checkIn: `${checkInDate}T00:00:00Z`,
      checkOut: `${checkOutDate}T00:00:00Z`,
      roomType: stayType.value,
      baseRate: stayType.pricePerNight,
      weekendRate: stayType.weekendRate,
      seasonalRateOverrides,
      ...(selectedWalkinPromo
        ? {
            promotions: [selectedWalkinPromo],
            todayIso: walkinTodayIso,
            selectedPromotionId: selectedWalkinPromo.id,
            includeLinkOnly: true
          }
        : {})
    });
  });
  const roomChargeTotal = walkinRoomChargeTotals.reduce((sum, amount) => sum + amount, 0);

  // Rooms already claimed by another stay must not be offered again —
  // the server rejects a duplicate room, so the picker never lets the
  // desk build one.
  const availableRoomsForStay = (stayIndex: number) => {
    const claimed = new Set(
      walkinRoomStays
        .filter((_, idx) => idx !== stayIndex)
        .map((stay) => stay.roomNumber)
        .filter(Boolean)
    );
    return rooms.filter(
      (r) =>
        r.type === walkinRoomStays[stayIndex].roomType &&
        r.status === "available" &&
        !claimed.has(r.roomNumber)
    );
  };

  const addWalkinRoomStay = () => {
    setWalkinRoomStays((stays) => {
      const nextType = stays[stays.length - 1]?.roomType || roomTypes[0]?.value || "";
      const claimed = new Set(stays.map((stay) => stay.roomNumber).filter(Boolean));
      const nextStay = createWalkinRoomStay(nextType);
      const firstFree = rooms.find(
        (r) => r.type === nextType && r.status === "available" && !claimed.has(r.roomNumber)
      );
      return [...stays, { ...nextStay, roomNumber: firstFree?.roomNumber || "" }];
    });
  };

  const removeWalkinRoomStay = (index: number) => {
    setWalkinRoomStays((stays) =>
      stays.length <= 1 ? stays : stays.filter((_, idx) => idx !== index)
    );
  };

  // Every stay must name a room, and no stay may exceed its type's caps
  // without enough extra beds — both are server rejects, so the submit
  // button stays disabled until the reservation is actually creatable.
  const walkinRoomStayIssues = walkinRoomStays.map((stay) => {
    if (!stay.roomNumber) return "room";
    const stayType = roomTypes.find((t) => t.value === stay.roomType);
    if (!stayType) return "type";
    const totalCapCheck = checkRoomTotalOccupancy({
      numAdults: stay.numAdults,
      numChildren: stay.numChildren,
      maxTotalGuests: stayType.maxTotalGuests
    });
    if (totalCapCheck.exceedsTotalCap) return "max-total";
    const overflow = requiredExtraBedsFor({
      numAdults: stay.numAdults,
      numChildren: stay.numChildren,
      maxCapacity: Number(stayType.maxCapacity) || 0,
      maxChildren: Number(stayType.maxChildren) || 0
    });
    if (overflow.requiredExtraBeds > stay.extraBedCount) return "capacity";
    if (stay.numAdults + stay.numChildren < 1) return "empty";
    return null;
  });
  const walkinReservationIsValid = walkinRoomStayIssues.every((issue) => issue === null);

  // Calculate nights
  const getNumNights = () => {
    if (!checkInDate || !checkOutDate) return 1;
    const start = new Date(checkInDate);
    const end = new Date(checkOutDate);
    const diffTime = Math.abs(end.getTime() - start.getTime());
    return Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
  };
  const numNights = getNumNights();
  // Per BR-08 (decision #238, 2026-10-14): the walk-in
  // breakfast add-on is the new rich-shape `breakfastTotal`
  // (computed by `WalkinBreakfastGrid`) which replaces the
  // legacy `ratePerPersonPerNight × numGuests * numNights`
  // flat-rate + the `breakfastRate` / `hasBreakfast`
  // fields written onto the booking doc. The legacy
  // fields are removed by BR-08; the walk-in grid is the
  // single source of truth for the add-on.
  const breakfastAddOn = walkinBreakfast?.breakfastTotal || 0;
  const walkinIncludedBreakfastQuota = useMemo(() => {
    const hotelDefault = Number((breakfastConfig as any)?.defaultIncludedBreakfastGuestsPerRoom || 0);
    if (walkinRoomStays.length === 0) {
      return hotelDefault;
    }
    return walkinRoomStays.reduce((sum, stay) => {
      const stayRoom = rooms.find((r) => r.roomNumber === stay.roomNumber);
      const rt = roomTypes.find((t) => t.value === (stayRoom?.type || stay.roomType));
      if (selectedWalkinPromo && rt && checkInDate && checkOutDate) {
        const bd = calculateSeasonalAwareRoomBreakdown({
          checkIn: `${checkInDate}T00:00:00Z`,
          checkOut: `${checkOutDate}T00:00:00Z`,
          roomType: rt.value,
          baseRate: rt.pricePerNight,
          weekendRate: rt.weekendRate,
          seasonalRateOverrides,
          promotions: [selectedWalkinPromo],
          todayIso: walkinTodayIso,
          selectedPromotionId: selectedWalkinPromo.id,
          includeLinkOnly: true
        });
        if (bd.winningPromotion) {
          return sum + Math.max(0, Number(bd.winningPromotion.includedBreakfastGuestsPerRoom) || 0);
        }
      }
      const override = rt?.includedBreakfastGuestsPerRoom;
      const quota = typeof override === "number" && Number.isFinite(override) && override >= 0
        ? Math.floor(override)
        : hotelDefault;
      return sum + quota;
    }, 0);
  }, [breakfastConfig, walkinRoomStays, rooms, roomTypes, selectedWalkinPromo, checkInDate, checkOutDate, seasonalRateOverrides, walkinTodayIso]);
  const totalPrice = roomChargeTotal + breakfastAddOn;

  // Table Columns Setup
  // Per MRB-07 (2026-08-02, per decision #159): the columns render three
  // row kinds. A `reservation` row is the group header — it shows the
  // public reservation reference, the room count, and the reservation's
  // aggregate money, and it expands rather than opening a workspace. A
  // `roomStay` row is one room inside an expanded reservation. A
  // `booking` row is an ungrouped room, exactly as before.
  const columns: Array<DataTableColumn<BookingListRow>> = [
    {
      key: "bookingRef",
      header: "Reference",
      render: (row) => (
        <span className="inline-flex items-center gap-1.5">
          {row.listRowKind === "reservation" ? (
            <>
              {expandedReservationIds.has(row.listReservationId!) ? (
                <ChevronDown size={13} className="text-gray-500" aria-hidden="true" />
              ) : (
                <ChevronRight size={13} className="text-gray-500" aria-hidden="true" />
              )}
              <strong className="font-bold text-gray-900">{row.reservationRef || row.bookingRef}</strong>
            </>
          ) : row.listRowKind === "roomStay" ? (
            <>
              <span className="select-none text-gray-300" aria-hidden="true">└</span>
              <span className="text-gray-600">{row.bookingRef}</span>
            </>
          ) : (
            <span className="font-medium text-gray-800">{row.bookingRef}</span>
          )}
          {row.isTestData && (
            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">TEST</span>
          )}
        </span>
      )
    },
    {
      key: "guestName",
      header: "Guest",
      render: (row) => {
        const isRepeatedChildGuest =
          row.listRowKind === "roomStay" &&
          Boolean(row.listParentGuestName) &&
          row.guestName === row.listParentGuestName;
        const specialRequestText =
          row.listRowKind === "reservation"
            ? (row.listChildBookings || [])
                .filter((child) => (child.specialRequests || "").trim().length > 0)
                .map((child) => `Room ${child.roomNumber}: ${(child.specialRequests || "").trim()}`)
                .join("\n")
            : (row.specialRequests || "").trim();
        return (
          <span className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                row.listRowKind === "reservation" && "font-medium text-gray-900",
                isRepeatedChildGuest && "text-xs text-gray-400"
              )}
            >
              {row.guestName}
            </span>
            {specialRequestText && (
              <span
                title={`Special request:\n${specialRequestText.slice(0, 160)}`}
                aria-label="Has special request"
                className="inline-flex items-center text-amber-600"
              >
                <MessageSquareText size={13} aria-hidden="true" />
              </span>
            )}
          </span>
        );
      }
    },
    {
      key: "roomNumber",
      header: "Room",
      render: (row) =>
        row.listRowKind === "reservation" ? (
          <div className="flex flex-col items-start gap-1">
            <span className="font-semibold text-gray-800">
              {row.listRoomCount} rooms
            </span>
            {row.listChildBookings && row.listChildBookings.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {row.listChildBookings.map((child) => (
                  <span
                    key={child.id}
                    className={cn(
                      "inline-flex items-center rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600",
                      child.status === "cancelled" && "bg-red-50 text-red-500 line-through"
                    )}
                    title={`Room ${child.roomNumber} (${child.roomType.replace(/-/g, " ")}) · ${formatBookingStatusLabel(child.status)}`}
                  >
                    {child.roomNumber}
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <span>
            <span className="font-medium text-gray-800">Room {row.roomNumber}</span>{" "}
            <span className="text-xs text-gray-500">({row.roomType.replace(/-/g, " ")})</span>
          </span>
        )
    },
    {
      key: "checkIn",
      header: "Dates",
      render: (row) => {
        // Per MRB-14 (2026-08-03, per decision #180 —
        // proposed): for reservation rows where the
        // children have diverged from the header's
        // original shared dates, the Dates column
        // shows the actual range (MIN(children.checkIn)
        // / MAX(children.checkOut)) + a "varies by
        // room" badge. N=1 + legacy null-`reservationId`
        // rows keep the existing per-booking render
        // (no children to diverge, no header to read).
        // Pre-MRB-14 reservations have no
        // `actualDateRange` (the field is `null`);
        // they fall through to the per-child render.
        if (row.listRowKind === "reservation" && row.listReservationHeader?.actualDateRange?.isDivergent) {
          const range = row.listReservationHeader.actualDateRange;
          const earliestStr = formatShortDate(range.earliestCheckIn);
          const latestStr = formatShortDate(range.latestCheckOut);
          return (
            <span
              className="inline-flex flex-col items-start gap-0.5 text-xs"
              data-testid="reservation-dates-divergent"
              title={
                (row.listChildBookings || [])
                  .map((child: any) => `Room ${child.roomNumber}: ${formatShortDate(child.checkIn)} – ${formatShortDate(child.checkOut)}`)
                  .join("\n") || "Per-room dates available"
              }
            >
              <span>{earliestStr} to {latestStr}</span>
              <span className="inline-flex items-center rounded-full bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-800 ring-1 ring-inset ring-amber-200">
                varies by room
              </span>
            </span>
          );
        }
        const isRepeatedChildDates =
          row.listRowKind === "roomStay" &&
          row.listParentCheckIn === row.checkIn &&
          row.listParentCheckOut === row.checkOut;
        return (
          <span
            className={cn("text-xs", isRepeatedChildDates ? "text-gray-400" : "text-gray-700")}
            title={`${row.checkIn} to ${row.checkOut}`}
          >
            {formatStayDateRange(row.checkIn, row.checkOut, row.numNights)}
          </span>
        );
      }
    },
    {
      key: "totalPrice",
      header: "Total",
      align: "end",
      render: (row) => {
        if (row.listRowKind === "reservation") {
          const balance = row.listReservationBalance || 0;
          const allCancelled =
            (row.listChildBookings || []).length > 0 &&
            (row.listChildBookings || []).every((child) => child.status === "cancelled");
          return (
            <span className="inline-flex flex-col items-end">
              <strong className="font-bold text-gray-900">{formatPrice(row.totalPrice)}</strong>
              {/* Per MRB-07: the reservation row states the group balance
                  so the desk can triage a group without expanding it. */}
              {!allCancelled && balance > 0 ? (
                <span className="text-[10px] font-semibold text-amber-700">
                  {formatPrice(balance)} due
                </span>
              ) : !allCancelled && row.totalPrice > 0 ? (
                <span className="text-[10px] font-semibold text-emerald-700">Paid</span>
              ) : null}
            </span>
          );
        }
        if (row.listRowKind === "roomStay") {
          return (
            <span className="inline-flex flex-col items-end">
              <span className="font-semibold text-gray-700">{formatPrice(row.totalPrice)}</span>
            </span>
          );
        }
        const balance = row.status === "cancelled" ? 0 : getBookingFolio(row).balance;
        return (
          <span className="inline-flex flex-col items-end">
            <strong className="font-bold text-gray-900">{formatPrice(row.totalPrice)}</strong>
            {row.status !== "cancelled" && balance > 0 ? (
              <span className="text-[10px] font-semibold text-amber-700">
                {formatPrice(balance)} due
              </span>
            ) : row.status !== "cancelled" && row.totalPrice > 0 ? (
              <span className="text-[10px] font-semibold text-emerald-700">Paid</span>
            ) : null}
          </span>
        );
      }
    },
    {
      key: "status",
      header: "Status",
      render: (row) => {
        const eckRequestedRooms =
          row.listRowKind === "reservation"
            ? (row.listChildBookings || []).filter((child) => child.earlyCheckIn?.status === "requested")
            : row.earlyCheckIn?.status === "requested"
              ? [row]
              : [];
        const eckApprovedRooms =
          row.listRowKind === "reservation"
            ? (row.listChildBookings || []).filter((child) => child.earlyCheckIn?.status === "approved")
            : row.earlyCheckIn?.status === "approved"
              ? [row]
              : [];
        const reservationProgress =
          row.listRowKind === "reservation"
            ? getReservationStatusProgress(row.listChildBookings || [])
            : null;
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Per MRB-12 (2026-08-03, per decision #179 — proposed):
                the reservation row's Status column reads the
                `Reservation.paymentStatus` from the header
                (populated by MRB-12-01's listener). The aggregate
                pill is the desk's at-a-glance read of the group
                state — it replaces the previous "Mixed" fallback
                (which collapsed to a generic chip when the
                children's per-booking statuses disagreed) with a
                concrete payment state. The legacy "Mixed" wording
                is kept as the cold-start fallback for the
                first paint (when the listener hasn't hydrated yet);
                the next snapshot replaces it with the aggregate
                pill. N=1 + legacy null-`reservationId` rows keep
                the per-booking `StatusBadge` byte-equivalent to
                pre-MRB-12. */}
            {row.listRowKind === "reservation" && row.listReservationHeader ? (
              // Per BAR-02 (2026-08-08, per decision #203):
              // the `paymentStatus` aggregate is no longer
              // read from the reservation header. We derive
              // it from `row.listChildBookings` (which is
              // already in memory from the row builder) —
              // the helper returns the same value the
              // pre-BAR-02 mirror wrote, for both pre- and
              // post-BAR-02 reservations.
              renderReservationPaymentStatusPill(
                computeReservationAggregatePaymentStatus(
                  (row.listChildBookings || []).map((child) => child.status)
                ),
                row.listReservationHeader.totalPrice,
                row.listReservationPaidAmount || 0
              )
            ) : row.listRowKind === "reservation" && new Set((row.listChildBookings || []).map((child) => child.status)).size > 1 ? (
              <span className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-600 ring-1 ring-inset ring-gray-200">
                Mixed
              </span>
            ) : (
              <StatusBadge label={formatBookingStatusLabel(row.status)} status={row.status} />
            )}
            {reservationProgress && (
              <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-semibold text-gray-600 ring-1 ring-inset ring-gray-200">
                {reservationProgress}
              </span>
            )}
            {/* Per MRB-12 (2026-08-03, per decision #179 — proposed)
                + per BAR-02 (2026-08-08, per decision #203):
                the cancellation-count chip. Renders only on
                reservation rows (N>1) when the derived
                `cancelledRoomCount` is > 0 — the desk never
                has to expand a row to know a group has
                cancellations in it. Pre-BAR-02 the value
                came from the header mirror; BAR-02 derives
                it from `row.listChildBookings` (which is
                already in memory from the row builder).
                Legacy N=1 single-row path keeps the
                per-booking `StatusBadge` (the `cancelled`
                tone is already on the badge). The chip's
                tooltip lists the cancelled room numbers
                for quick triage. */}
            {(() => {
              if (row.listRowKind !== "reservation") return null;
              const cancelledChildren = (row.listChildBookings || []).filter(
                (child) => child.status === "cancelled"
              );
              if (cancelledChildren.length === 0) return null;
              return (
                <span
                  title={
                    "Cancelled rooms in this reservation: " +
                    cancelledChildren
                      .map((child) => `Room ${child.roomNumber}`)
                      .join(", ")
                  }
                  className="inline-flex items-center rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-700 ring-1 ring-inset ring-red-200"
                >
                  {cancelledChildren.length} cancelled
                </span>
              );
            })()}
            {(() => {
              const hasPendingEdit =
                row.listRowKind === "reservation"
                  ? (row.reservationId && pendingEditReservationIds.has(row.reservationId)) ||
                    (row.listChildBookings || []).some((child) => pendingEditBookingIds.has(child.id))
                  : pendingEditBookingIds.has(row.id);
              if (!hasPendingEdit) return null;
              return (
                <span
                  data-testid="row-pending-edit-badge"
                  className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-inset ring-amber-300"
                >
                  Pending edit
                </span>
              );
            })()}
            {eckRequestedRooms.length > 0 && (
              <span
                title={
                  row.listRowKind === "reservation"
                    ? `Early check-in pending review: ${eckRequestedRooms.map((c) => `Room ${c.roomNumber}`).join(", ")}`
                    : "Early check-in pending review"
                }
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-700 ring-1 ring-amber-200"
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-amber-500" />
                </span>
                ECK
              </span>
            )}
            {eckRequestedRooms.length === 0 && eckApprovedRooms.length > 0 && (
              <span
                title={
                  row.listRowKind === "reservation"
                    ? `Early check-in approved: ${eckApprovedRooms.map((c) => `Room ${c.roomNumber}`).join(", ")}`
                    : "Early check-in approved"
                }
                className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700 ring-1 ring-emerald-200"
              >
                <CheckCircle2 size={9} />
                ECK
              </span>
            )}
          </div>
        );
      }
    },
    {
      key: "action",
      header: "Actions",
      align: "end",
      render: (row) =>
        row.listRowKind === "reservation" ? (
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openBookingDrawer(row.listChildBookings?.[0] || row, { expandFolio: true });
              }}
              className="min-h-[36px] px-3 inline-flex items-center gap-1 rounded-lg bg-primary-light hover:bg-primary/20 text-xs font-semibold text-primary-dark transition"
              title="Open group workspace & folio"
            >
              <Eye size={12} />
              Manage
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleReservationExpanded(row.listReservationId!);
              }}
              className="min-h-[36px] px-2.5 inline-flex items-center gap-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 transition"
            >
              {expandedReservationIds.has(row.listReservationId!) ? "Hide rooms" : "Show rooms"}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openBookingDrawer(row);
            }}
            className="min-h-[36px] px-3.5 inline-flex items-center gap-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 transition"
          >
            <Eye size={12} />
            Details
          </button>
        )
    }
  ];

  // FSO-04/06/07: Quick-view predicates — reusable, server-aligned, consistent with drawer alerts
  const today = getManilaDateInfo(config.timezone).todayStr;
  const bookingQuickViewPredicate = (booking: Booking, qv: BookingQuickView): boolean => {
    const folio = getBookingFolio(booking);
    switch (qv) {
      case "needs-attention":
        return (
          booking.status === "payment-uploaded" ||
          (booking.status === "confirmed" && booking.checkIn < today) ||
          (booking.status === "pending" && booking.checkIn <= today) ||
          (booking.earlyCheckIn?.status === "requested") ||
          (booking.status === "checked-in" && booking.checkOut < today) ||
          (booking.status === "checked-out" && folio.balance > 0) ||
          pendingEditBookingIds.has(booking.id)
        );
      case "pending-edits":
        return pendingEditBookingIds.has(booking.id);
      case "arrivals-today":
        return booking.checkIn === today && ["confirmed", "checked-in"].includes(booking.status);
      case "departures-today":
        return booking.checkOut === today && booking.status === "checked-in";
      case "in-house":
        return booking.status === "checked-in";
      case "upcoming":
        return booking.status === "confirmed" && booking.checkIn > today;
      case "balance-due":
        return folio.balance > 0;
      case "cancelled":
        return booking.status === "cancelled";
      default:
        return true;
    }
  };

  // FSO-10/11: Store quick-view predicates
  const storeQuickViewPredicate = (order: any, qv: StoreQuickView): boolean => {
    switch (qv) {
      case "needs-action":
        return order.status === "placed" || (order.paymentProofUrl && order.status === "payment-uploaded");
      case "placed":
        return order.status === "placed";
      case "preparing":
        return order.status === "confirmed";
      case "out-for-delivery":
        return order.status === "out-for-delivery";
      case "delivered-today":
        return order.status === "delivered" && (order.deliveredAt || "").startsWith(today);
      case "add-to-bill":
        return order.status === "delivered" && !order.billedToRoom;
      case "payment-pending":
        return order.paymentProofUrl && order.status === "payment-uploaded";
      case "cancelled":
        return order.status === "cancelled";
      default:
        return true;
    }
  };

  // FSO-05: Sort — actionable/attention first, then by nearest stay/order time
  const bookingSortScore = (booking: Booking): number => {
    if (bookingQuickViewPredicate(booking, "needs-attention")) return 0;
    if (booking.status === "checked-in" && booking.checkOut === today) return 1;
    if (booking.status === "checked-in") return 2;
    if (booking.status === "confirmed" && booking.checkIn === today) return 3;
    if (booking.status === "checked-out") return 4;
    return 5;
  };

  // Folio helpers must be initialized before the filteredRows useMemo below.
  // Advanced payment-state filters calculate each booking's live folio during
  // render, so leaving these const declarations below that memo triggers the
  // temporal dead zone in production builds.
  // Per PMH-02 (2026-07-31): folio math is now sourced from the
  // shared `computeBookingFolio` helper. The wrapper below is a
  // thin adapter that feeds the React state (selectedBooking,
  // selectedBookingPayments, selectedBookingCharges, storeOrders)
  // into the shared function. Eight call sites in this file now
  // go through this wrapper; the math lives in `shared/` so MRB-04
  // and any future group-folio change can edit one place.
  const getBookingFolio = (booking: Booking) => {
    const isSelected = selectedBooking?.id === booking.id;
    const folioBookingIds = isSelected ? selectedFolioBookingIds : [booking.id];
    return computeBookingFolio({
      booking: isSelected
        ? {
            ...booking,
            totalPrice: selectedFolioBaseTotal,
            // Per OCT-FOL-01 (decision #298): the reservation's
            // other-add-ons total replaces the child's, exactly like
            // `totalPrice` above.
            otherAddOnTotal: selectedFolioOtherAddOnTotal
          }
        : booking,
      // Prefer the live (selected) payments when this is the
      // selected booking (optimistic-update path). Otherwise
      // use the booking's persisted payments.
      selectedBookingPayments: isSelected ? selectedBookingPayments : undefined,
      persistedPayments: isSelected ? undefined : (booking.onsitePayments || []),
      selectedBookingCharges: isSelected ? selectedBookingCharges : undefined,
      folioBookingIds,
      storeOrders: storeOrders as any
    });
  };

  // FSO-08/09: Advanced filter predicates
  const matchesBookingAdvanced = (booking: Booking): boolean => {
    const folio = getBookingFolio(booking);
    // Payment state
    if (bPayState) {
      const totalPayments = folio.paymentsTotal;
      // Per OCT-FOL-01 (2026-10-20, decision #298): the
      // denominator is the FOLIO's grand total, not
      // `booking.totalPrice`. The two disagreed even before this
      // change (the folio includes store charges + incidental
      // charges, `totalPrice` does not), and the other add-ons
      // widened the gap: a booking with a ₱5,000 room + a ₱2,000
      // airport transfer that the guest had not paid for was
      // classified "paid" here while the drawer showed a ₱2,000
      // balance. The filter must describe the same money state the
      // drawer shows.
      const folioBase = folio.grandTotal;
      if (bPayState === "unpaid" && totalPayments > 0) return false;
      if (bPayState === "partial" && (totalPayments <= 0 || totalPayments >= folioBase)) return false;
      if (bPayState === "paid" && totalPayments < folioBase) return false;
      if (bPayState === "overpaid" && totalPayments <= folioBase) return false;
    }
    // Payment method
    if (bPaymentMethod && booking.paymentMethod !== bPaymentMethod) return false;
    // Room
    if (bRoom && booking.roomNumber !== bRoom) return false;
    // Room type
    if (bRoomType && booking.roomType !== bRoomType) return false;
    // Source
    if (bSource && booking.source !== bSource) return false;
    // Corporate
    if (bCorp === "yes" && !booking.isCorporate) return false;
    if (bCorp === "no" && booking.isCorporate) return false;
    // Discount/voucher
    if (bDiscount === "yes" && !booking.discountType && !booking.voucherCode) return false;
    if (bDiscount === "no" && (booking.discountType || booking.voucherCode)) return false;
    // Date basis/range
    const dateField: Record<string, string> = { stay: booking.checkIn, arrival: booking.checkIn, departure: booking.checkOut, created: booking.createdAt };
    const bookingDate = dateField[bDateBasis] || booking.checkIn;
    if (bDateFrom && bookingDate < bDateFrom) return false;
    if (bDateTo && bookingDate > bDateTo) return false;
    return true;
  };

  // FSO-04: Combined filtered + sorted booking rows
  const filteredRows = useMemo(() => {
    let rows = bookings.filter((booking) => {
      const s = bookingSearch.toLowerCase().trim();
      const matchesSearch = !s || (
        booking.guestName.toLowerCase().includes(s) ||
        booking.bookingRef.toLowerCase().includes(s) ||
        booking.roomNumber.includes(s) ||
        booking.guestEmail.toLowerCase().includes(s) ||
        booking.guestPhone.includes(s) ||
        // Per 2026-07-24 (refactor/unify-payment-reference-fields):
        // the canonical payment reference lives on each entry in
        // the booking's onsitePayments[] ledger. The previous
        // top-level `paymentReferenceNumber` is retired.
        (booking.onsitePayments || []).some((p) => (p.transactionReference || "").toLowerCase().includes(s))
      );
      const matchesStatus = bookingStatusFilter === "all" || booking.status === bookingStatusFilter;
      const matchesQV = bookingQuickView === "all" || bookingQuickViewPredicate(booking, bookingQuickView);
      const matchesAdvanced = matchesBookingAdvanced(booking);
      return matchesSearch && matchesStatus && matchesQV && matchesAdvanced;
    });
    rows.sort((a, b) => {
      const sa = bookingSortScore(a);
      const sb = bookingSortScore(b);
      if (sa !== sb) return sa - sb;
      return (a.checkIn || "").localeCompare(b.checkIn || "");
    });
    return rows;
  }, [bookings, bookingSearch, bookingStatusFilter, bookingQuickView, bDateBasis, bDateFrom, bDateTo, bPayState, bPaymentMethod, bRoom, bRoomType, bSource, bCorp, bDiscount]);

  // Per MRB-07 (2026-08-02, per decision #159): the main Bookings list
  // shows one row per RESERVATION, with its room stays nested beneath
  // it. Operational quick views stay room rows — when the desk is
  // working arrivals, departures, in-house or needs-attention, the unit
  // of work is a room, not a reservation, and collapsing rooms into a
  // group would hide the very rows being worked.
  const OPERATIONAL_QUICK_VIEWS = new Set([
    "needs-attention",
    "arrivals-today",
    "departures-today",
    "in-house"
  ]);
  const bookingListIsGrouped = !OPERATIONAL_QUICK_VIEWS.has(bookingQuickView);

  // Per MRB-12 (2026-08-03, per decision #179 — proposed):
  // a `Map<reservationId, Reservation>` lookup so the row builder
  // can read the header in O(1). Rebuilt only when the
  // `reservations` array reference changes (i.e. on snapshot
  // updates, not on every render).
  const reservationsMap = useMemo(
    () => new Map(reservations.map((reservation) => [reservation.id, reservation])),
    [reservations]
  );

  // Which reservations the desk has expanded. Collapsed by default so
  // a group booking reads as one line until the desk asks for the
  // rooms.
  const [expandedReservationIds, setExpandedReservationIds] = useState<Set<string>>(new Set());
  const toggleReservationExpanded = (reservationId: string) => {
    setExpandedReservationIds((current) => {
      const next = new Set(current);
      if (next.has(reservationId)) next.delete(reservationId);
      else next.add(reservationId);
      return next;
    });
  };

  // The flattened row list the table renders: a synthetic reservation
  // row followed by its room stays when expanded. A reservation is only
  // grouped when it actually holds more than one of the rows currently
  // in view — a single-room reservation, a legacy booking with no
  // reservation link, or a group whose other rooms were filtered out
  // all render as plain room rows, so filters never lie about what is
  // in the result set.
  const groupedRows = useMemo<BookingListRow[]>(() => {
    if (!bookingListIsGrouped) {
      return filteredRows.map((booking) => ({ ...booking, listRowKind: "booking" as const }));
    }

    const byReservation = new Map<string, Booking[]>();
    for (const booking of filteredRows) {
      const reservationId = booking.reservationId;
      if (!reservationId) continue;
      const group = byReservation.get(reservationId);
      if (group) group.push(booking);
      else byReservation.set(reservationId, [booking]);
    }

    const emitted = new Set<string>();
    const rows: BookingListRow[] = [];
    for (const booking of filteredRows) {
      if (emitted.has(booking.id)) continue;
      const reservationId = booking.reservationId;
      const group = reservationId ? byReservation.get(reservationId) : undefined;

      if (!reservationId || !group || group.length < 2) {
        rows.push({ ...booking, listRowKind: "booking" });
        emitted.add(booking.id);
        continue;
      }

      const sorted = [...group].sort(
        (a, b) => (a.reservationPosition || 0) - (b.reservationPosition || 0)
      );
      // Per MRB-12 (2026-08-03, per decision #179 — proposed):
      // the row's `totalPrice` and `listReservationBalance` are
      // read from the `Reservation` header + the reservation-scope
      // paid-amount aggregate (`reservations` + `reservationPaidAmount`
      // from the AdminContext listener). The header doesn't filter,
      // so the previously-existing bug — where the row's
      // `listReservationBalance` summed the FILTERED children and
      // silently dropped any child hidden by an active filter —
      // is fixed by construction. When the header is not yet in
      // memory (cold-start race; the listener hydrates on the
      // first snapshot), fall back to the child sum so the first
      // paint byte-matches the pre-MRB-12 surface; the listener's
      // next tick replaces the row with the header-sourced values.
      const reservationHeader = reservationsMap.get(reservationId);
      const paidAmount = reservationPaidAmount[reservationId] || 0;
      const reservationTotal = reservationHeader
        ? reservationHeader.totalPrice
        : sorted.reduce((sum, child) => sum + (child.totalPrice || 0), 0);
      const reservationBalance = reservationHeader
        ? Math.max(0, reservationHeader.totalPrice - paidAmount)
        : sorted.reduce((sum, child) => sum + getBookingFolio(child).balance, 0);
      // The reservation row borrows the lead room's identity for the
      // fields every column already knows how to read, and overrides
      // the ones that are reservation-scoped (money, room label,
      // occupancy). The columns special-case `listRowKind` where the
      // reservation needs to read differently from a room.
      rows.push({
        ...sorted[0],
        id: `reservation_${reservationId}`,
        listRowKind: "reservation",
        listReservationId: reservationId,
        listRoomCount: sorted.length,
        listChildBookings: sorted,
        listReservationBalance: reservationBalance,
        totalPrice: reservationTotal,
        numGuests: sorted.reduce((sum, child) => sum + (child.numGuests || 0), 0),
        // Per MRB-12 (2026-08-03, per decision #179 — proposed):
        // attach the header + paid-amount aggregate so the
        // Status column (MRB-12-02) can render the aggregate
        // `paymentStatus` + cancellation-count chip without a
        // second lookup.
        listReservationHeader: reservationHeader,
        listReservationPaidAmount: paidAmount
      });
      emitted.add(booking.id);

      if (expandedReservationIds.has(reservationId)) {
        for (const child of sorted) {
          rows.push({
            ...child,
            listRowKind: "roomStay",
            listReservationId: reservationId,
            listParentGuestName: sorted[0].guestName,
            listParentCheckIn: sorted[0].checkIn,
            listParentCheckOut: sorted[0].checkOut
          });
          emitted.add(child.id);
        }
      } else {
        for (const child of sorted) emitted.add(child.id);
      }
    }
    return rows;
  }, [filteredRows, bookingListIsGrouped, expandedReservationIds, reservationsMap, reservationPaidAmount]);

  // Per MRB-07 (2026-08-02, per decision #159): the reservation context
  // for whatever booking the drawer currently has open. `null` for a
  // legacy booking with no reservation link, and for a reservation that
  // only ever held one room — in both cases there is no "other rooms"
  // to disambiguate against, so the drawer stays exactly as it was.
  const selectedReservationContext = useMemo(() => {
    if (!selectedBooking?.reservationId) return null;
    const siblings = bookings
      .filter((booking) => booking.reservationId === selectedBooking.reservationId)
      .sort((a, b) => (a.reservationPosition || 0) - (b.reservationPosition || 0));
    if (siblings.length < 2) return null;
    return {
      reservationId: selectedBooking.reservationId,
      reservationRef: selectedBooking.reservationRef || "",
      rooms: siblings,
      roomCount: siblings.length,
      position: siblings.findIndex((booking) => booking.id === selectedBooking.id) + 1
    };
  }, [selectedBooking, bookings]);

  // Every action inside a multi-room reservation states what it touches.
  // Without this the desk cannot tell whether "Cancel Booking" drops one
  // room or the whole group — the single most expensive ambiguity in a
  // group booking. Rendered only when there IS more than one room, so
  // ordinary single-room work is not cluttered with a label that would
  // always read the same.
  const renderActionScope = (scope: "room" | "reservation") => {
    if (!selectedReservationContext) return null;
    return (
      <span
        className={cn(
          "ml-2 inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider",
          scope === "room"
            ? "bg-white/20 text-current"
            : "bg-amber-100 text-amber-800"
        )}
      >
        {scope === "room" ? "This room" : "All rooms"}
      </span>
    );
  };

  // Per MRB-12 (2026-08-03, per decision #179 — proposed): the
  // reservation-scope payment-state pill rendered in the
  // Bookings table's Status column for reservation rows
  // (MRB-12-02). The pill is the aggregate read: it states the
  // group's payment state from the `Reservation.paymentStatus`
  // header field (populated by MRB-12-01's listener) and
  // surfaces the due amount when the group is not yet settled.
  // The legacy "Mixed" wording is gone — the desk sees a
  // concrete state instead of a generic chip when the children
  // disagree. N=1 + legacy null-`reservationId` paths do not
  // render this pill (the per-booking `StatusBadge` byte-
  // equivalent is preserved).
  const renderReservationPaymentStatusPill = (
    status: string,
    totalPrice: number,
    paidAmount: number
  ) => {
    // Map the reservation's `paymentStatus` to the same tone
    // set `StatusBadge` uses for booking statuses (the
    // reservation enum mirrors the booking status flow but
    // uses kebab-cased labels). The `Awaiting` variant
    // surfaces the outstanding amount — the desk sees the
    // group's due total in one glance without expanding the
    // row.
    const tone: Record<string, { label: string; className: string }> = {
      "awaiting-payment": { label: "Awaiting", className: "bg-blue-50 text-blue-700 ring-blue-200" },
      "payment-uploaded": { label: "Proof pending", className: "bg-violet-50 text-violet-700 ring-violet-200" },
      "payment-confirmed": { label: "Verified", className: "bg-blue-50 text-blue-700 ring-blue-200" },
      confirmed: { label: "Confirmed", className: "bg-green-50 text-green-700 ring-green-200" },
      "in-house": { label: "In-house", className: "bg-primary-light text-primary-dark ring-primary" },
      completed: { label: "Completed", className: "bg-gray-100 text-gray-600 ring-gray-200" },
      cancelled: { label: "Cancelled", className: "bg-red-50 text-red-700 ring-red-200" }
    };
    const entry = tone[status] || tone["awaiting-payment"];
    const balance = Math.max(0, totalPrice - paidAmount);
    const balanceHint =
      balance > 0 && status !== "cancelled"
        ? `₱${Math.round(balance).toLocaleString()} balance due`
        : status !== "cancelled" && totalPrice > 0
          ? "Fully paid"
          : undefined;
    return (
      <span
        title={balanceHint}
        className={cn(
          "inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset",
          entry.className
        )}
      >
        <span>{entry.label}</span>
      </span>
    );
  };

  const handleRowClick = (row: BookingListRow) => {
    if (row.listRowKind === "reservation") {
      toggleReservationExpanded(row.listReservationId!);
      return;
    }
    openBookingDrawer(row);
  };

  // Store Columns
  const storeColumns: Array<DataTableColumn<any>> = [
    {
      key: "orderRef",
      header: "Order Ref",
      render: (row) => (
        <span className="inline-flex items-center gap-1.5">
          {row.orderRef}
          {row.isTestData && (
            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">TEST</span>
          )}
        </span>
      )
    },
    {
      key: "roomNumber",
      header: "Room",
      render: (row) => {
        if (row.roomNumber === "WALK-IN" || row.roomId === "walk-in") {
          return (
            <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold text-gray-700">
              Walk-in
            </span>
          );
        }
        const linkedBooking = bookings.find(
          (b) => (row.bookingId && b.id === row.bookingId)
            || (b.roomNumber === row.roomNumber && ["checked-in", "confirmed", "payment-confirmed"].includes(b.status))
        );
        if (!linkedBooking) {
          return <span>{row.roomNumber}</span>;
        }
        return (
          <button
            type="button"
            data-testid={`store-jump-booking-${row.orderRef}`}
            onClick={(e) => {
              e.stopPropagation();
              setActiveMainTab("bookings");
              openBookingDrawer(linkedBooking);
            }}
            title={`Open booking ${linkedBooking.bookingRef}`}
            className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-primary hover:underline"
          >
            Room {row.roomNumber}
          </button>
        );
      }
    },
    { key: "guestName", header: "Guest" },
    {
      key: "itemsSummary",
      header: "Items Ordered",
      render: (row) => (
        <span className="text-xs text-gray-500">
          {row.items.map((i: any) => `${i.name} x${i.quantity}`).join(", ")}
        </span>
      )
    },
    {
      key: "totalAmount",
      header: "Total",
      align: "end",
      render: (row) => <strong className="font-bold">{formatPrice(row.totalAmount)}</strong>
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusBadge 
          label={row.status.replace("-", " ")} 
          status={row.status === "delivered" ? "confirmed" : row.status === "cancelled" ? "dirty" : "pending"} 
        />
      )
    },
    {
      key: "action",
      header: "Actions",
      align: "end",
      render: (row) => {
        const nextAction = getNextStoreOrderAction(row.status);
        const isAdvancing = quickAdvancingOrderId === row.id;
        return (
          <div className="inline-flex items-center gap-1.5">
            {nextAction && (
              <button
                type="button"
                data-testid={`store-quick-advance-${row.orderRef}`}
                disabled={isAdvancing}
                onClick={async (e) => {
                  e.stopPropagation();
                  const modalSpec = getStoreOrderRequiredModal(row, nextAction.nextStatus);
                  if (modalSpec) {
                    setStorePaymentModal({ order: row, ...modalSpec });
                    return;
                  }
                  setQuickAdvancingOrderId(row.id);
                  try {
                    await updateStoreOrderStatus(row.id, nextAction.nextStatus);
                    if (nextAction.nextStatus === "delivered" && row.paymentMethod === "add-to-bill" && row.bookingId) {
                      toast.success(
                        "Order delivered & billed to folio",
                        `${row.orderRef} (${formatPrice(row.totalAmount)}) was automatically added to Room ${row.roomNumber}'s folio.`
                      );
                    } else {
                      toast.success("Order updated", `${row.orderRef} marked ${nextAction.nextStatus.replace(/-/g, " ")}.`);
                    }
                  } catch (error) {
                    toast.error("Could not update order", error instanceof Error ? error.message : String(error));
                  } finally {
                    setQuickAdvancingOrderId(null);
                  }
                }}
                className="min-h-[36px] px-3 inline-flex items-center gap-1 rounded-lg bg-primary hover:bg-primary-dark text-xs font-semibold text-white transition disabled:opacity-50"
              >
                {isAdvancing ? <Loader2 size={12} className="animate-spin" /> : null}
                {nextAction.label}
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSelectedOrder(row);
                setIsOrderDrawerOpen(true);
              }}
              className="min-h-[36px] px-3.5 inline-flex items-center gap-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 transition"
            >
              <Eye size={12} />
              Details
            </button>
          </div>
        );
      }
    }
  ];

  const isBookingPaid = (row: Booking) => {
    const paid = (row.onsitePayments ?? []).reduce((sum, p) => sum + (p.amount || 0), 0);
    return paid >= row.totalPrice && row.totalPrice > 0;
  };

  const renderBookingCard = (row: BookingListRow) => {
    // Per MRB-07 (2026-08-02, per decision #159): on a phone a
    // reservation renders as a compact summary card that expands to its
    // room cards, rather than repeating the full room detail of its
    // lead room.
    if (row.listRowKind === "reservation") {
      const children = row.listChildBookings || [];
      const mixedStatus = new Set(children.map((child) => child.status)).size > 1;
      const progressLabel = getReservationStatusProgress(children);
      return (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5">
              {expandedReservationIds.has(row.listReservationId!) ? (
                <ChevronDown size={13} className="text-gray-500" aria-hidden="true" />
              ) : (
                <ChevronRight size={13} className="text-gray-500" aria-hidden="true" />
              )}
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-gray-700">
                REF: {row.reservationRef || row.bookingRef}
              </span>
              {row.isTestData && (
                <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">TEST</span>
              )}
            </span>
            <span className="inline-flex items-center gap-1">
              {row.listReservationHeader ? (
                renderReservationPaymentStatusPill(
                  computeReservationAggregatePaymentStatus(children.map((child) => child.status)),
                  row.listReservationHeader.totalPrice,
                  row.listReservationPaidAmount || 0
                )
              ) : mixedStatus ? (
                <span className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-600 ring-1 ring-gray-200">
                  Mixed
                </span>
              ) : (
                <StatusBadge label={formatBookingStatusLabel(row.status)} status={row.status} />
              )}
              {progressLabel && (
                <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-semibold text-gray-600 ring-1 ring-inset ring-gray-200">
                  {progressLabel}
                </span>
              )}
            </span>
          </div>
          <p className="text-base font-bold text-gray-900">{row.guestName}</p>
          <div className="flex flex-wrap items-center gap-3 text-xs text-gray-600">
            <span className="flex items-center gap-1">
              <Calendar size={12} className="text-gray-400" aria-hidden="true" />
              {row.checkIn} – {row.checkOut}
            </span>
            <span className="flex items-center gap-1">
              <BedDouble size={12} className="text-gray-400" aria-hidden="true" />
              {row.listRoomCount} rooms
              {children.length > 0 && (
                <span className="text-gray-400">
                  ({children.map((c) => c.roomNumber).join(", ")})
                </span>
              )}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <strong className="text-sm font-bold text-gray-900">{formatPrice(row.totalPrice)}</strong>
            {(row.listReservationBalance || 0) > 0 ? (
              <span className="text-[11px] font-semibold text-amber-700">
                {formatPrice(row.listReservationBalance!)} due
              </span>
            ) : row.totalPrice > 0 ? (
              <span className="text-[11px] font-semibold text-emerald-700">Paid</span>
            ) : null}
          </div>
          <div className="flex items-center justify-between pt-0.5">
            <p className="text-[11px] font-semibold text-gray-500">
              Tap to {expandedReservationIds.has(row.listReservationId!) ? "hide" : "show"} rooms
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openBookingDrawer(children[0] || row, { expandFolio: true });
              }}
              className="min-h-[32px] rounded-lg bg-primary-light px-2.5 text-xs font-semibold text-primary-dark"
            >
              Manage
            </button>
          </div>
        </div>
      );
    }

    return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-gray-700">
            REF: {row.bookingRef}
          </span>
          {row.isTestData && (
            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">TEST</span>
          )}
        </span>
        <StatusBadge label={formatBookingStatusLabel(row.status)} status={row.status} />
      </div>
      <p className="text-base font-bold text-gray-900">{row.guestName}</p>
      <div className="flex items-center gap-3 text-xs text-gray-600">
        <span className="flex items-center gap-1">
          <Calendar size={12} className="text-gray-400" aria-hidden="true" />
          {row.checkIn} – {row.checkOut}
        </span>
        <span className="flex items-center gap-1">
          <BedDouble size={12} className="text-gray-400" aria-hidden="true" />
          Room {row.roomNumber}
        </span>
      </div>
      <p className="text-xs text-gray-500">
        {row.numNights} {row.numNights === 1 ? "night" : "nights"} · {(() => {
          // Per EXB-08 (2026-08-01, per decision #156):
          // the Bookings table row now shows the
          // adult/child split when both fields are
          // present, with the extra bed count appended
          // when > 0. Legacy pre-CHD bookings read as
          // a single `numGuests` total. Matches the
          // drawer header + receipt PDF + the email
          // helper so the staff surfaces stay in
          // lockstep.
          const numAdults = Number((row as any).numAdults);
          const numChildren = Number((row as any).numChildren);
          const extraBedCount = Number((row as any).extraBedCount);
          if (Number.isFinite(numAdults) && Number.isFinite(numChildren) && (numAdults > 0 || numChildren > 0)) {
            const splitLabel = `${numAdults}A + ${numChildren}C`;
            const extraLabel = Number.isFinite(extraBedCount) && extraBedCount > 0
              ? ` + ${extraBedCount} extra person${extraBedCount === 1 ? "" : "s"}`
              : "";
            return <span title={`${row.numGuests} guest${row.numGuests === 1 ? "" : "s"} total`}>{splitLabel}{extraLabel}</span>;
          }
          return <>{row.numGuests} {row.numGuests === 1 ? "guest" : "guests"}</>;
        })()}
      </p>
      <div className="flex items-center justify-between gap-2">
        <p className="text-lg font-bold text-primary-dark">{formatPrice(row.totalPrice)}</p>
        {isBookingPaid(row) ? (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700"
            aria-label="Fully paid"
          >
            <span aria-hidden="true">●</span> Paid
          </span>
        ) : null}
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          aria-label={`Open actions for booking ${row.bookingRef}`}
          onClick={(e) => {
            e.stopPropagation();
            openBookingDrawer(row);
          }}
          className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 active:bg-gray-200"
        >
          <MoreVertical size={18} aria-hidden="true" />
        </button>
      </div>
    </div>
    );
  };

  const renderOrderCard = (row: any) => (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-gray-700">
            REF: {row.orderRef}
          </span>
          {row.isTestData && (
            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">TEST</span>
          )}
        </span>
        <StatusBadge
          label={row.status.replace("-", " ")}
          status={row.status === "delivered" ? "confirmed" : row.status === "cancelled" ? "dirty" : "pending"}
        />
      </div>
      <p className="text-base font-bold text-gray-900">{row.guestName}</p>
      <p className="flex items-center gap-1 text-xs text-gray-600">
        <BedDouble size={12} className="text-gray-400" aria-hidden="true" />
        Room {row.roomNumber}
      </p>
      <p className="line-clamp-2 text-xs text-gray-500">
        {row.items.map((i: any) => `${i.quantity}x ${i.name}`).join(", ")}
      </p>
      <p className="text-lg font-bold text-primary-dark">{formatPrice(row.totalAmount)}</p>
    </div>
  );

  // FSO-12/13: Store advanced filter predicates
  const matchesStoreAdvanced = (order: any): boolean => {
    if (sRoom && order.roomNumber !== sRoom) return false;
    if (sPaymentMethod && order.paymentMethod !== sPaymentMethod) return false;
    if (sBilling === "direct" && order.paymentMethod === "add-to-bill") return false;
    if (sBilling === "add-to-bill" && order.paymentMethod !== "add-to-bill") return false;
    if (sBilled === "billed" && !order.isBilled) return false;
    if (sBilled === "unbilled" && order.isBilled) return false;
    if (sPayProof === "uploaded" && !order.paymentProofUrl) return false;
    if (sPayProof === "verified" && order.status !== "payment-confirmed") return false;
    if (sDateFrom && (order.createdAt || "") < sDateFrom) return false;
    if (sDateTo && (order.createdAt || "") > sDateTo) return false;
    return true;
  };

  // FSO-04/10: Combined filtered + sorted store orders
  const filteredOrders = useMemo(() => {
    let rows = storeOrders.filter((order) => {
      const s = storeSearch.toLowerCase().trim();
      const matchesSearch = !s || (
        order.guestName?.toLowerCase().includes(s) ||
        order.orderRef?.toLowerCase().includes(s) ||
        order.roomNumber?.includes(s) ||
        (order.bookingId || "").toLowerCase().includes(s) ||
        (order.notes || "").toLowerCase().includes(s) ||
        (order.items || []).some((i: any) => (i.name || "").toLowerCase().includes(s))
      );
      const matchesStatus = storeStatusFilter === "all" || order.status === storeStatusFilter;
      const matchesQV = storeQuickView === "all" || storeQuickViewPredicate(order, storeQuickView);
      const matchesAdvanced = matchesStoreAdvanced(order);
      return matchesSearch && matchesStatus && matchesQV && matchesAdvanced;
    });
    rows.sort((a: any, b: any) => {
      const aAction = storeQuickViewPredicate(a, "needs-action") ? 0 : 1;
      const bAction = storeQuickViewPredicate(b, "needs-action") ? 0 : 1;
      if (aAction !== bAction) return aAction - bAction;
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });
    return rows;
  }, [storeOrders, storeSearch, storeStatusFilter, storeQuickView, sRoom, sPaymentMethod, sBilling, sBilled, sPayProof, sDateFrom, sDateTo]);

  const handleOrderRowClick = (row: any) => {
    setSelectedOrder(row);
    setIsOrderDrawerOpen(true);
  };

  const handleStatusTransition = (status: Booking["status"]) => {
    if (selectedBooking) {
      updateBookingStatus(selectedBooking.id, status);
      setSelectedBooking(prev => prev ? { ...prev, status } : null);
    }
  };

  // Per CLS-01 (2026-08-09, decision #208): the three
  // lifecycle transition confirmation handlers. Each one
  // is the `onConfirm` for a `ConfirmStatusModal` mounted
  // in the JSX; they own the pending state + the inline
  // error display + the optimistic `setSelectedBooking`
  // (status flip on the in-memory selected booking so the
  // drawer renders the new state immediately, before the
  // onSnapshot listener catches up — same shape as
  // `handleStatusTransition`).
  const handleConfirmBooking = async () => {
    if (!selectedBooking) return;
    // Per VPM-01 (decision #322): the balance gate. The server's
    // plain `handleConfirmBooking` has NO balance check — it flips
    // `payment-confirmed` → `confirmed` on any status in the
    // allowed list. The four-eyes threshold + the required reason
    // live only in the confirm-with-balance path. The modal
    // disables its confirm button while money is outstanding; this
    // guard is the second line, so a stale render or a
    // programmatic call cannot bank an unaudited balance.
    const outstanding = Math.max(0, selectedBookingFolio?.balance ?? 0);
    if (outstanding > 0) {
      toast.warning(
        "Balance still outstanding",
        `${formatPrice(outstanding)} is still owing — confirm with a balance so the reason is recorded.`
      );
      return;
    }
    setConfirmBookingPending(true);
    try {
      // Per #11 (operator-reported 2026-08-20, tracked in
      // `plan/project/ROADMAP.md §Open Operator-Reported Bugs →
      // #11 row`): the `updateBookingStatus` return value
      // now carries the `emailQueued: boolean` flag from
      // the server's `handleConfirmBooking` response.
      // The toast branches on the flag — true → "Booking
      // confirmed, email queued" (the pre-#11 happy path);
      // false → "Booking confirmed, email FAILED — see
      // banner" (the post-#11 desk-facing surface for the
      // silent-swallow fix). The `failed_emails` Firestore
      // collection has the durable audit trail; the
      // AdminContext `failed_emails/` listener (deferred
      // follow-up) is what will render the banner.
      const result = await updateBookingStatus(selectedBooking.id, "confirmed");
      setSelectedBooking(prev => prev ? { ...prev, status: "confirmed" } : null);
      setShowConfirmBooking(false);
      // The toast is gated on `result` being non-null AND
      // `emailQueued === false` — other branches (older
      // server builds, or the future pre-flight refresh
      // path) return `null` and the toast stays silent.
      if (result && result.emailQueued === false) {
        toast.warning(
          "Email delivery failed",
          "Booking confirmed, but confirmation email failed to send. The desk banner lists the failure."
        );
      } else {
        toast.success("Booking confirmed", "Email queued");
      }
    } catch (err: any) {
      toast.error("Failed to confirm booking", err?.message || "Please try again.");
    } finally {
      setConfirmBookingPending(false);
    }
  };

  const handleConfirmCheckIn = async () => {
    if (!selectedBooking) return;
    setConfirmCheckInPending(true);
    try {
      // Per Decision #345 (2026-11-25): `updateBookingStatus` resolves
      // with an OBJECT on success and `null` on failure. The server
      // refuses a check-in it does not accept, and the refusal used to
      // close this modal anyway — the drawer then showed the booking
      // as "checked-in" when it was not. Now the modal stays open and
      // the booking keeps its real status when the write is refused.
      const result = await updateBookingStatus(selectedBooking.id, "checked-in");
      if (!result) {
        setShowConfirmCheckIn(false);
        return;
      }
      setSelectedBooking(prev => prev ? { ...prev, status: "checked-in" } : null);
      setShowConfirmCheckIn(false);
    } catch (err: any) {
      toast.error("Failed to check in", err?.message || "Please try again.");
    } finally {
      setConfirmCheckInPending(false);
    }
  };

  const handleConfirmCheckOut = async () => {
    if (!selectedBooking) return;
    const folio = getBookingFolio(selectedBooking);
    // Balance-due path: UCO-02/03 requires a reason before
    // the destructive status flip can fire. The reason
    // is rendered inline in the modal body, so this branch
    // only validates the trimmed string + dispatches the
    // `unpaidCheckoutReason` stamp alongside the status.
    if (folio.balance > 0) {
      const reason = unpaidCheckoutReason.trim();
      if (!reason) {
        setUnpaidCheckoutError("A reason is required for unpaid checkout.");
        return;
      }
      setConfirmCheckOutPending(true);
      setUnpaidCheckoutError(null);
      try {
        await updateBookingStatus(selectedBooking.id, "checked-out", {
          unpaidCheckoutReason: reason
        } as any);
        setSelectedBooking(prev => prev ? { ...prev, status: "checked-out", unpaidCheckoutReason: reason } as any : null);
        setShowConfirmCheckOut(false);
      } catch (err: any) {
        if (err?.message?.includes("Front Desk cannot complete")) {
          setUnpaidCheckoutBlocked(true);
          setUnpaidCheckoutBlockMessage(err.message);
        } else {
          setUnpaidCheckoutError(err?.message || "Failed to checkout.");
        }
      } finally {
        setConfirmCheckOutPending(false);
      }
      return;
    }
    // Zero-balance path: simple status flip, no reason
    // required. The check-out modal's children body still
    // renders the folio summary so the desk can confirm
    // the room total + collected amount before tapping
    // confirm.
    setConfirmCheckOutPending(true);
    setUnpaidCheckoutError(null);
    try {
      await updateBookingStatus(selectedBooking.id, "checked-out");
      setSelectedBooking(prev => prev ? { ...prev, status: "checked-out" } : null);
      setShowConfirmCheckOut(false);
    } catch (err: any) {
      setUnpaidCheckoutError(err?.message || "Failed to checkout.");
    } finally {
      setConfirmCheckOutPending(false);
    }
  };

  const handleRejectDiscount = async (reason: string) => {
    if (!selectedBooking) return;
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/reject-discount`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          bookingId: selectedBooking.id,
          reason
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to reject discount");
      }

      if (data.data) syncSelectedBooking(data.data);
      toast.success("Discount rejected", "Full rate restored. Guest notified by email.");
      setShowDiscountRejectForm(false);
    } catch (err: any) {
      console.error("Failed to reject discount:", err);
      toast.error("Failed to reject discount", err.message);
    }
  };

  const selectedBookingMember = selectedBooking?.memberId
    ? members.find((member) => member.id === selectedBooking.memberId)
    : null;
  const pointsToRedeem = Math.max(0, Math.floor(Number(redeemPointsInput) || 0));
  const redemptionValue = Math.round(pointsToRedeem * ((rewardsConfig.pointsRedemptionRate || 0) / 100));

  const handleRedeemPoints = async () => {
    if (!selectedBooking || !selectedBooking.memberId || pointsToRedeem <= 0) return;
    setIsRedeemingPoints(true);
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/members/redeem-points`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          bookingId: selectedBooking.id,
          memberId: selectedBooking.memberId,
          pointsToRedeem
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to redeem points.");
      }
      setRedeemPointsInput("");
      toast.success("Points redeemed", `${pointsToRedeem} points applied to this booking.`);
    } catch (error) {
      toast.error("Points not redeemed", error instanceof Error ? error.message : "Unknown error");
    } finally {
      setIsRedeemingPoints(false);
    }
  };

  const handleUndoRedemption = async () => {
    if (!selectedBooking) return;
    setIsRedeemingPoints(true);
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/members/undo-redemption`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId: selectedBooking.id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to undo redemption.");
      }
      toast.success("Redemption undone", "Points were returned to the member balance.");
    } catch (error) {
      toast.error("Could not undo redemption", error instanceof Error ? error.message : "Unknown error");
    } finally {
      setIsRedeemingPoints(false);
    }
  };

  const handleCancelBooking = async (reason: string, scope: "room" | "reservation" = "room") => {
    if (!selectedBooking) return;
    // Per MRB-13 (2026-08-02, per decision #166): the
    // scope selector flows into `updateBookingStatus`
    // as the 4th arg (`options.scope`). The default
    // `"room"` is the legacy per-child path (byte-
    // compatible with pre-MRB-13). The
    // reservation-scope path cancels every cancellable
    // child of the reservation in one transaction +
    // decrements the shared voucher / corporate code
    // `usageCount` exactly once per code. The
    // `confirmLabel` already states the room count
    // when `selectedReservationContext` is set, so the
    // staff sees what they're about to cancel before
    // they tap.
    updateBookingStatus(selectedBooking.id, "cancelled", { cancellationReason: reason }, { scope });
    setSelectedBooking(prev => prev ? { ...prev, status: "cancelled", cancellationReason: reason } : null);
    toast.success(
      "Booking cancelled",
      scope === "reservation"
        ? `All rooms in this reservation have been cancelled. ${reason ? `Reason: ${reason}` : "Guest will be notified by email."}`
        : reason ? `Reason: ${reason}` : "Guest will be notified by email."
    );
    setShowBookingCancelForm(false);
    // Per MRB-13: reset the scope on close so a
    // previous session's choice never bleeds into a
    // new session. The default `"room"` is the safer
    // choice.
    setBookingCancelScope("room");
    cancelPreviewRequestIdRef.current += 1;
    // Per CRL-06: drop the preview state on close
    // so a previous session's breakdown never
    // bleeds into a new session.
    setCancelPreview(null);
    setCancelPreviewError(null);
  };

  // Per CRL-06 (2026-08-02): the cancellation preview
  // fetch. The cancel modal calls this on open
  // (mounted by the `useEffect` below) and on scope
  // flip. The endpoint is `/api/bookings/cancel-preview`
  // (apiRouter's flat `[domain, action]` shape — same
  // pattern as `add-payment` / `create-walkin`). The
  // staff path uses the staff's ID token; the body
  // carries `bookingId` + `scope` so the server can
  // resolve the looked-up booking. The fetch never
  // mutates anything — the user sees the financial
  // breakdown before tapping confirm.
  const fetchCancelPreview = async (bookingId: string, scope: "room" | "reservation") => {
    const requestId = ++cancelPreviewRequestIdRef.current;
    setCancelPreviewLoading(true);
    setCancelPreviewError(null);
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const res = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/cancel-preview`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({ bookingId, scope })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to load the cancellation preview.");
      }
      if (requestId !== cancelPreviewRequestIdRef.current) return;
      setCancelPreview(data.preview);
    } catch (err: any) {
      // Per CRL-06: the preview is best-effort. The
      // destructive cancel still proceeds (the user
      // can confirm with the panel in the error
      // state). The error surfaces in the panel so
      // the staff knows the breakdown is unavailable.
      if (requestId === cancelPreviewRequestIdRef.current) {
        setCancelPreview(null);
        setCancelPreviewError(err?.message || "Could not load the cancellation preview.");
      }
    } finally {
      if (requestId === cancelPreviewRequestIdRef.current) {
        setCancelPreviewLoading(false);
      }
    }
  };

  // Per CRL-06: trigger the preview fetch when the
  // cancel modal opens or the scope flips. The
  // `useEffect` is intentionally scoped to the
  // `[showBookingCancelForm, selectedBooking?.id,
  // bookingCancelScope]` triple — a re-fetch fires
  // when any of those change. The destructive
  // cancel never auto-fires this (the modal close
  // path clears state in `handleCancelBooking`).
  useEffect(() => {
    if (showBookingCancelForm && selectedBooking?.id) {
      void fetchCancelPreview(selectedBooking.id, bookingCancelScope);
    }
  }, [showBookingCancelForm, selectedBooking?.id, bookingCancelScope]);

  // Per feat/payment-success-modal: the success modal's
  // "Confirm Booking" CTA runs the `payment-confirmed` →
  // `confirmed` transition. The onSnapshot listener will
  // refresh `selectedBooking` on the next tick (see
  // fix/bookings-drawer-stale-state).
  //
  // Per VPM-01 (decision #322): the modal no longer closes
  // unconditionally. A failed confirmation used to close the
  // modal in the `finally` block — the desk got a toast and the
  // money state they were looking at disappeared, with no way to
  // retry from the same screen. It now stays open and shows the
  // reason inline. It also only fires when NOTHING is
  // outstanding: the success modal only offers this CTA when
  // `remainingBalance === 0`, so a booking that still owes money
  // goes through the confirm-with-balance flow (reason +
  // four-eyes threshold) instead.
  const handleConfirmBookingFromSuccess = async () => {
    if (!verifySuccess) return;
    setConfirmingBookingFromSuccess(true);
    setVerifySuccessError(null);
    try {
      // Per #11 (operator-reported 2026-08-20, tracked in
      // `plan/project/ROADMAP.md §Open Operator-Reported Bugs →
      // #11 row`): this is the same `booking-confirmed`
      // path as the drawer confirm (both call
      // `updateBookingStatus(..., "confirmed")` →
      // server `handleConfirmBooking` → fires the
      // `booking-confirmed` email). The post-#11 toast
      // branches on the server's `emailQueued` flag
      // so the desk sees the email state in BOTH
      // entry points (drawer confirm + post-verify
      // success modal). The pre-#11 happy-path toast
      // text is preserved when `emailQueued` is
      // `true` (or `null` from an older server build).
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
    } catch (err: any) {
      setVerifySuccessError(err?.message || "Failed to confirm the booking. Please try again.");
      toast.error("Failed to confirm booking", err?.message || "Please try again.");
    } finally {
      setConfirmingBookingFromSuccess(false);
    }
  };

  // Per CWB-04 / decision #122 (2026-07-23): the post-verify
  // partial-payment variant's "Confirm with Balance" CTA opens
  // the confirm-with-balance form. We carry the just-computed
  // `remainingBalance` from the success modal so the form can
  // preview the right number even before the onSnapshot
  // listener catches up. The form is the source of truth for
  // the actual transition; it calls `confirmBookingWithBalance`
  // and the snapshot listener refreshes the drawer.
  const openConfirmWithBalanceFromSuccess = () => {
    if (!verifySuccess) return;
    setConfirmWithBalanceContext({
      booking: verifySuccess.booking,
      currentBalance: Math.max(0, verifySuccess.remainingBalance)
    });
    setVerifySuccessError(null);
    setVerifySuccess(null);
  };

  const handleCancelOrder = async (reason: string) => {
    if (!selectedOrder) return;
    // Per QA §3.7 (2026-10-26): the transition is a SERVER call now,
    // so it can be REFUSED (a delivered order already holds its cash
    // tender, and that is a refund, not a cancellation). The drawer
    // only shows the cancelled state once the server has accepted it,
    // and a refusal has to reach the desk as a message rather than an
    // unhandled rejection.
    try {
      await updateStoreOrderStatus(selectedOrder.id, "cancelled", reason);
      setSelectedOrder((prev: any) => prev ? { ...prev, status: "cancelled", cancellationReason: reason } : null);
      toast.success("Order cancelled", reason ? `Reason: ${reason}` : `Order ${selectedOrder.orderRef} cancelled.`);
      setShowOrderCancelForm(false);
    } catch (error) {
      toast.error("Could not cancel the order", error instanceof Error ? error.message : String(error));
    }
  };

  const getStayDates = (booking: Booking) => {
    return Array.from({ length: booking.numNights }, (_, index) => {
      const date = new Date(booking.checkIn);
      date.setDate(date.getDate() + index);
      return date.toISOString().split("T")[0];
    });
  };

  const printRegistrationPDF = async () => {
    if (!selectedBooking) return;
    const b = selectedBooking;
    const reg = b.guestRegistration;
    const pdfWindow = window.open("", "_blank");
    pdfWindow?.document.write("<p style=\"font-family: sans-serif; padding: 24px;\">Preparing registration PDF...</p>");

    // Per the 2026-07-24 follow-up to the HEIC decode timeout: the
    // generator has multiple awaits (brand-logo fetch, Firebase
    // Storage `getBlob`, FileReader, `canvas.toDataURL`, etc.) and
    // only the image-decode step is individually bounded. A single
    // hung await anywhere in the chain leaves the placeholder tab
    // open forever. This outer timeout guarantees the tab is closed
    // and a clear error toast is shown no matter where the hang is.
    const PDF_GENERATION_TIMEOUT_MS = 20_000;
    let timeoutHandle: number | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = window.setTimeout(
        () => reject(new Error("Registration PDF generation took too long. The guest ID photo may be too large or the network is slow — try again or re-upload a smaller ID.")),
        PDF_GENERATION_TIMEOUT_MS
      );
    });

    try {
      const buildAndOpen = async () => {
        const pdf = new jsPDF({ unit: "mm", format: "a4" });
        await registerBrandPdfFonts(pdf);
        const logoDataUrl = await getPdfBrandLogoDataUrl();
        setPdfFont(pdf, "Inter");
    const pageW = 210;
    const marginL = 15;
    const marginR = pageW - 15;
    const generatedAt = new Date().toLocaleString(config.locale, {
      timeZone: config.timezone || "Asia/Manila",
      dateStyle: "medium",
      timeStyle: "short"
    });
    let y = drawPdfBrandHeader(pdf, {
      logoDataUrl,
      title: "Guest Registration Form",
      subtitle: `${b.bookingRef} | Room ${b.roomNumber}`,
      meta: generatedAt,
      brandRgb,
      printLight: true,
      compact: true
    });

    const compactLabelRgb: [number, number, number] = [90, 90, 90];
    const compactTextRgb: [number, number, number] = [45, 45, 45];

    const fitText = (text: string, maxWidth: number) => {
      let next = text || "—";
      while (next.length > 4 && pdf.getTextWidth(next) > maxWidth) {
        next = `${next.slice(0, -2).trim()}…`;
      }
      return next;
    };

    const drawCompactSectionTitle = (title: string, x: number, titleY: number, width: number) => {
      pdf.setFillColor(254, 243, 226);
      pdf.roundedRect(x, titleY - 3.8, 2.4, 4.8, 0.8, 0.8, "F");
      pdf.setFontSize(10);
      pdf.setTextColor(30, 30, 30);
      pdf.text(title, x + 5, titleY);
      pdf.setDrawColor(230, 230, 230);
      pdf.setLineWidth(0.12);
      const lineX = x + 5 + pdf.getTextWidth(title) + 4;
      pdf.line(lineX, titleY - 1.4, x + width, titleY - 1.4);
      pdf.setDrawColor(...brandRgb);
    };

    const drawCompactField = (
      label: string,
      value: string,
      x: number,
      fieldY: number,
      labelW: number,
      valueW: number
    ) => {
      pdf.setFontSize(7.5);
      pdf.setTextColor(...compactLabelRgb);
      pdf.text(`${label}:`, x, fieldY);
      pdf.setTextColor(...compactTextRgb);
      pdf.text(fitText(value || "—", valueW), x + labelW, fieldY);
    };

    // Booking info row
    pdf.setFillColor(248, 250, 252);
    pdf.roundedRect(marginL, y - 3, marginR - marginL, 15, 2, 2, "F");
    pdf.setFontSize(7.8);
    pdf.setTextColor(80, 80, 80);
    pdf.text(`Booking: ${b.bookingRef}`, marginL + 5, y);
    pdf.text(`Room: ${b.roomNumber} (${b.roomType})`, marginL + 92, y);
    y += 4.4;
    pdf.text(`Check-in: ${b.checkIn}  |  Check-out: ${b.checkOut}`, marginL + 5, y);
    y += 4.4;
    // Per EXB-08 (2026-08-01, per decision #156): the
    // receipt PDF's occupancy line now shows the
    // adult/child split when both fields are present,
    // with the extra bed count appended when > 0.
    // Legacy pre-CHD bookings read as a single
    // `numGuests` total. The "Guests:" prefix is
    // preserved for the legacy case so the receipt
    // stays scannable; the split case uses the
    // compact "2A + 1C + 1 extra bed" form to fit
    // the single-line PDF layout.
    {
      const numAdults = Number((b as any).numAdults);
      const numChildren = Number((b as any).numChildren);
      const extraBedCount = Number((b as any).extraBedCount);
      if (Number.isFinite(numAdults) && Number.isFinite(numChildren) && (numAdults > 0 || numChildren > 0)) {
        const splitLabel = `${numAdults}A + ${numChildren}C (${b.numGuests})`;
        const extraLabel = Number.isFinite(extraBedCount) && extraBedCount > 0
          ? ` + ${extraBedCount} extra person${extraBedCount === 1 ? "" : "s"}`
          : "";
        pdf.text(`Guests: ${splitLabel}${extraLabel}  |  Nights: ${b.numNights}`, marginL + 5, y);
      } else {
        pdf.text(`Guests: ${b.numGuests}  |  Nights: ${b.numNights}`, marginL + 5, y);
      }
    }
    y += 10;

    const contentTop = y;
    const leftX = marginL;
    const leftW = 68;
    const rightX = leftX + leftW + 9;
    const rightW = marginR - rightX;

    // ── Middle grid: Guest Information + Registration Details ──
    drawCompactSectionTitle("Guest Information", leftX, contentTop, leftW);
    let leftY = contentTop + 7;
    drawCompactField("Name", b.guestName, leftX, leftY, 18, leftW - 21); leftY += 5.2;
    drawCompactField("Email", b.guestEmail, leftX, leftY, 18, leftW - 21); leftY += 5.2;
    drawCompactField("Phone", b.guestPhone, leftX, leftY, 18, leftW - 21);

    drawCompactSectionTitle("Registration Details", rightX, contentTop, rightW);

    const regFields: [string, string][] = [
      ["Nationality", reg?.nationality || "—"],
      ["Date of Birth", reg?.dateOfBirth || "—"],
      ["Gender", reg?.gender || "—"],
      // Per Decision #121: render Purpose of stay inline; if the staff
      // picked "Other" the free-text reason (reg.otherPurpose) is
      // appended to the same line so it stays in the same row.
      ["Purpose of stay", reg?.purposeOfStay
        ? `${reg.purposeOfStay}${reg.purposeOfStay.toLowerCase() === "other" && reg?.otherPurpose ? ` — ${reg.otherPurpose}` : ""}`
        : "—"
      ],
      ["ID Type", reg?.idType || "—"],
      ["ID Number", reg?.idNumber || "—"],
      ["Address", reg?.address || "—"],
      ["Emergency Contact", reg?.emergencyContact || "—"],
      ["Vehicle Plate", reg?.vehiclePlate || "—"],
    ];

    const regColGap = 7;
    const regColW = (rightW - regColGap) / 2;
    const regStartY = contentTop + 7;
    regFields.forEach(([label, value], index) => {
      const col = index % 2;
      const row = Math.floor(index / 2);
      drawCompactField(
        label,
        value,
        rightX + col * (regColW + regColGap),
        regStartY + row * 5.2,
        25,
        regColW - 27
      );
    });

    y = contentTop + 34;

    // ── Lower-middle grid: ID + acknowledgment ──
    const lowerTop = y;
    const lowerGap = 8;
    const lowerW = (marginR - marginL - lowerGap) / 2;
    const idX = marginL;
    const ackX = idX + lowerW + lowerGap;
    drawCompactSectionTitle("Government-Issued ID", idX, lowerTop, lowerW);
    drawCompactSectionTitle("Guest Acknowledgment", ackX, lowerTop, lowerW);
    const idBoxY = lowerTop + 8;
    const idBoxW = lowerW - 4;
    const idBoxH = 31;

    if (b.guestIdPhotoUrl) {
      try {
        const guestIdRef = storageRef(storage, b.guestIdPhotoUrl);
        const blob = await getBlob(guestIdRef);
        const pdfImage = await normalizePdfImageToJpeg(blob);

        const maxW = idBoxW - 2;
        const maxH = idBoxH - 2;
        const imgRatio = pdfImage.width / pdfImage.height;
        let drawW = maxW;
        let drawH = drawW / imgRatio;
        if (drawH > maxH) {
          drawH = maxH;
          drawW = drawH * imgRatio;
        }

        pdf.setDrawColor(200, 200, 200);
        pdf.setLineWidth(0.3);
        const drawX = idX + (idBoxW - drawW) / 2;
        const drawY = idBoxY + (idBoxH - drawH) / 2;
        pdf.rect(idX, idBoxY, idBoxW, idBoxH);
        pdf.addImage(pdfImage.dataUrl, "JPEG", drawX, drawY, drawW, drawH);
      } catch {
        throw new Error(
          "The uploaded guest ID could not be added to the registration PDF. Please re-upload the ID and try again."
        );
      }
    } else {
      // Per Decision #338 (2026-11-22): the guest ID photo is OPTIONAL.
      // When no photo is on file, the printed form records the desk's
      // attestation instead of an empty "attach here" box.
      const idVerification = getIdVerificationState({ registration: reg, hasPhoto: false });
      pdf.setDrawColor(200, 200, 200);
      pdf.setLineWidth(0.3);
      pdf.setLineDashPattern([3, 3], 0);
      pdf.rect(idX, idBoxY, idBoxW, idBoxH);
      pdf.setLineDashPattern([], 0);
      pdf.setFontSize(8);
      pdf.setTextColor(150, 150, 150);
      pdf.text(
        idVerification.sighted ? "ID sighted - no photo on file" : "No ID photo on file",
        idX + idBoxW / 2,
        idBoxY + idBoxH / 2 + 1,
        { align: "center" }
      );
    }

    pdf.setFontSize(8);
    pdf.setTextColor(...compactLabelRgb);
    pdf.text("Guest Signature", ackX, idBoxY + 5);
    pdf.setDrawColor(60, 60, 60);
    pdf.setLineWidth(0.25);
    pdf.line(ackX, idBoxY + 18, ackX + lowerW - 8, idBoxY + 18);
    pdf.text("Date", ackX, idBoxY + 27);
    pdf.line(ackX + 20, idBoxY + 27, ackX + lowerW - 8, idBoxY + 27);

    y = lowerTop + 45;

    // ── House Rules ──
    // Per HC-02 (decision #329): the rules may quote the check-in /
    // check-out times by token. Resolve them against the LIVE
    // `settings/hotelConfig` values so the printed form agrees with
    // the booking flow and with the guest email.
    const houseRules = interpolateHotelTimes(
      websiteContent?.houseRules || "",
      resolveHotelTimes(hotelConfig, config, config.locale)
    );
    if (houseRules && houseRules.trim().length > 0) {
      drawCompactSectionTitle("House Rules", marginL, y, marginR - marginL);
      y += 5;

      pdf.setFontSize(7.2);
      pdf.setTextColor(90, 90, 90);
      const rulesLines = (pdf.splitTextToSize(houseRules, pageW - 38) as string[]).slice(0, 3);
      rulesLines.forEach((line) => {
        pdf.text(line, marginL, y);
        y += 3.7;
      });
      pdf.setTextColor(60, 60, 60);
      pdf.setDrawColor(150, 150, 150);
      pdf.setLineWidth(0.2);
      pdf.rect(marginL, y - 2.7, 3, 3);
      pdf.text("I have read and agree to the house rules.", marginL + 5, y);
      y += 5;
    }

    // ── Breakfast Selections ──
    // Per BR-08 (decision #238, 2026-10-14): the
    // registration-form pre-fill reads the new rich
    // `breakfastSelections: Record<key, BreakfastSelectionEntry>`
    // shape (which carries `mealName` directly — no
    // legacy `Record<key, string>` fallback). The
    // catalog reads `meals[]` instead of the legacy
    // `silogItems[]`. The trigger condition is now
    // "any meal in `breakfastSelections`" instead of
    // the legacy flat-rate `hasBreakfast: boolean`.
    if (b.breakfastSelections && Object.keys(b.breakfastSelections).length > 0) {
      const activeMeals = (breakfastConfig.meals || []).filter(
        (item: { id: string; name: string; isActive: boolean }) => item.isActive
      );
      const stayDates = getStayDates(b);
      // Per BR-07-P1 (2026-10-22): resolve the booking's
      // selections into the canonical 0-based slot space once,
      // so the pre-fill below reads the right guest's meal
      // (and understands the legacy bare / legacy 1-based key
      // forms).
      const normalizedBreakfast = normalizeBreakfastSelections(
        (b.breakfastSelections || {}) as Record<string, any>,
        b.numGuests
      );
      const breakfastRows = b.numGuests * Math.max(stayDates.length, 1);
      const breakfastH = 11 + Math.max(1, breakfastRows) * 5;
      const breakfastTop = Math.min(Math.max(y + 3, 232), 276 - breakfastH);
      y = breakfastTop;

      drawCompactSectionTitle("Breakfast Meal Selections", marginL, y, marginR - marginL);
      y += 4.8;
      pdf.setFontSize(8);
      pdf.setTextColor(120, 120, 120);
      // Per the 2026-08-09 follow-up to the booking-drawer
      // breakfast capture (BR-05 renewed this for the per-meal
      // catalog): when staff pre-select a meal per
      // guest per day in the drawer, the matching checkbox in the
      // printed registration form is pre-filled (filled box +
      // white check + bold label) so the guest can see what was
      // already recorded and override at check-in if needed. The
      // other meal options stay blank.
      pdf.text("Pre-selected choices are marked; circle or check to change.", marginL, y);
      y += 5.5;

      if (activeMeals.length === 0) {
        pdf.setFontSize(8);
        pdf.setTextColor(150, 150, 150);
        pdf.text("No active breakfast meals configured.", marginL, y);
        y += 4.5;
      } else {
        pdf.setFontSize(7);
        for (const date of stayDates) {
          const shortDate = stayDates.length > 1
            ? new Date(date).toLocaleDateString("en-US", { month: "short", day: "numeric" })
            : "";
          for (let g = 0; g < b.numGuests; g++) {
            const rowLabel = stayDates.length > 1 ? `Guest ${g + 1} (${shortDate}):` : `Guest ${g + 1}:`;
            // The new `breakfastSelections` shape stores
            // a `{mealId, mealName, price, …}` object under
            // `${date}-guest-${g}` (BR-01, 0-based guest
            // index). The pre-fill match uses `mealName` to
            // stay backward-compatible with the legacy
            // silog-names match used in earlier captures — a
            // guest whose booking predates the BR-01
            // migration still gets the right checkbox.
            //
            // Per BR-07-P1 (2026-10-22): the slot is resolved
            // through the shared normaliser, so the legacy bare
            // (`<date>-N`) and legacy 1-based (`<date>-guest-N`)
            // key forms still resolve to the right guest. The
            // pre-fix code used a 1-based key
            // (`${date}-guest-${g + 1}`), so every row was
            // pre-filled with the NEXT guest's meal.
            const selectionEntry = normalizedBreakfast.slots.get(
              buildBreakfastSlotKey(date, g)
            )?.entry;
            const selectedName = selectionEntry
              ? (typeof selectionEntry === "string"
                ? selectionEntry
                : (selectionEntry as { mealName?: string }).mealName || null)
              : null;
            pdf.setTextColor(...compactTextRgb);
            pdf.text(rowLabel, marginL, y);
            let optionX = marginL + 24;
            for (const item of activeMeals) {
              const optionLabel = fitText(item.name, 17);
              const isSelected = !!selectedName && item.name === selectedName;
              if (isSelected) {
                pdf.setFillColor(...brandRgb);
                pdf.setDrawColor(...brandRgb);
                pdf.setLineWidth(0.12);
                pdf.rect(optionX, y - 2.8, 2.7, 2.7, "FD");
                // White checkmark drawn as two line segments
                // — avoids depending on a unicode ✓ glyph that
                // the helvetica fallback in `setPdfFont` does
                // not ship reliably.
                pdf.setDrawColor(255, 255, 255);
                pdf.setLineWidth(0.4);
                pdf.line(optionX + 0.55, y - 1.55, optionX + 1.15, y - 0.9);
                pdf.line(optionX + 1.15, y - 0.9, optionX + 2.2, y - 2.35);
                pdf.setTextColor(...brandRgb);
                pdf.setFont("helvetica", "bold");
                pdf.text(optionLabel, optionX + 3.7, y);
                pdf.setFont("helvetica", "normal");
              } else {
                pdf.setDrawColor(150, 150, 150);
                pdf.setLineWidth(0.12);
                pdf.rect(optionX, y - 2.8, 2.7, 2.7);
                pdf.setTextColor(75, 75, 75);
                pdf.text(optionLabel, optionX + 3.7, y);
              }
              optionX += Math.min(28, Math.max(20, pdf.getTextWidth(optionLabel) + 8));
            }
            y += 4.8;
          }
        }
      }
    }

    // ── Footer ──
    drawPdfFooter(
      pdf,
      b.bookingRef,
      `Generated by ${config.brandName} guest registration system - ${getManilaDateInfo(config.timezone).todayStr}`,
      brandRgb,
      278,
      "Booking Ref",
      hotelContact
    );

        const result = openPdfOrDownload(pdf, `${b.bookingRef || "booking"}-registration.pdf`, pdfWindow);
        toast.success(
          "Registration PDF ready",
          result === "opened" ? "Opened in a new tab." : "Popup blocked, so the PDF was downloaded instead."
        );
        return result;
      };
      await Promise.race([buildAndOpen(), timeoutPromise]);
    } catch (error) {
      pdfWindow?.close();
      toast.error("Registration PDF failed", error instanceof Error ? error.message : "Please try again.");
    } finally {
      if (timeoutHandle !== undefined) {
        window.clearTimeout(timeoutHandle);
      }
    }
  };

  const printBookingReceiptPDF = async () => {
    if (!selectedBooking) return;
    const b = selectedBooking;
    const isReservationReceipt = Boolean(b.reservationId);
    const receiptBookings = isReservationReceipt
      ? bookings
          .filter((booking) => booking.reservationId === b.reservationId)
          .sort((left, right) => {
            const positionDifference = Number(left.reservationPosition || 0) - Number(right.reservationPosition || 0);
            return positionDifference || left.bookingRef.localeCompare(right.bookingRef);
          })
      : [b];
    if (receiptBookings.length === 0) receiptBookings.push(b);
    const receiptReference = isReservationReceipt
      ? (b.reservationRef || b.bookingRef)
      : b.bookingRef;
    const receiptReferenceLabel = isReservationReceipt ? "Reservation Reference" : "Booking Reference";
    const receiptFileStem = receiptReference || b.bookingRef || "booking";
    const getReceiptRoomLabel = (booking: Booking, index: number) =>
      isReservationReceipt
        ? `Room ${booking.reservationPosition || index + 1} of ${receiptBookings.length} — ${booking.roomType}`
        : booking.roomType;
    const getReceiptAttribution = (bookingId?: string | null) => {
      if (!isReservationReceipt || !bookingId) return "";
      const bookingIndex = receiptBookings.findIndex((booking) => booking.id === bookingId);
      if (bookingIndex < 0) return "";
      const booking = receiptBookings[bookingIndex];
      return ` — Room ${booking.reservationPosition || bookingIndex + 1}`;
    };
    const pdfWindow = window.open("", "_blank");
    pdfWindow?.document.write("<p style=\"font-family: sans-serif; padding: 24px;\">Preparing booking receipt PDF...</p>");

    try {
      const pdf = new jsPDF({ unit: "mm", format: "a4" });
      await registerBrandPdfFonts(pdf);
      const logoDataUrl = await getPdfBrandLogoDataUrl();
      setPdfFont(pdf, "Inter");

      // The guest-facing lookup deep link. Deliberately reference-only:
      // the email templates may add `&email=`, but a printed receipt is a
      // physical object anyone who picks it up can scan, so the QR must
      // not carry the credential that opens the booking. /my-booking
      // pre-fills the reference and still asks for the email.
      const guestSiteBase = getApiBaseUrl().replace(/\/$/, "");
      const lookupPath = `/my-booking?${isReservationReceipt ? "reservationRef" : "ref"}=${encodeURIComponent(receiptReference)}`;
      const lookupUrl = `${guestSiteBase}${lookupPath}`;
      // A QR that fails to rasterise must not cost the desk its receipt.
      let lookupQrDataUrl = "";
      try {
        lookupQrDataUrl = await renderQrPngDataUrl(lookupUrl, 384);
      } catch {
        lookupQrDataUrl = "";
      }
      const pageW = 210;
      const marginL = 15;
      const marginR = pageW - 15;
      const labelColX = 20;
      let y = 15;

      const generatedAt = new Date().toLocaleString(config.locale, {
        timeZone: config.timezone || "Asia/Manila",
        dateStyle: "medium",
        timeStyle: "short"
      });

      const checkNewPage = (needed: number) => {
        if (y + needed > 280) {
          pdf.addPage();
          y = drawPdfBrandHeader(pdf, {
            logoDataUrl,
            title: "Booking Confirmation Receipt",
            subtitle: `${receiptReferenceLabel}: ${receiptReference}`,
            meta: `Generated: ${generatedAt}`,
            brandRgb,
            printLight: true,
            compact: true
          });
        }
      };

      // One date format for the whole document. The Stay card used to
      // print the raw `2026-11-21` strings while the header and the
      // payments table printed "Nov 21, 2026" — three formats on one page.
      // Check-in / check-out are date-only strings, so they are formatted
      // in UTC: resolving them against the hotel timezone would slide a
      // stay that starts on the 21st back to the 20th for any deployment
      // west of UTC.
      const formatReceiptDate = (value: unknown) => {
        const date = toDate(value);
        if (!date) return "—";
        return date.toLocaleDateString(config.locale, {
          timeZone: "UTC",
          year: "numeric",
          month: "short",
          day: "numeric"
        });
      };

      // A one-room reservation is still a reservation, but "1 room —
      // itemized below" named nothing and pointed the guest at a list four
      // centimetres down the same page — so a single-room reservation
      // receipt never showed the room number at all. Only a genuinely
      // multi-room reservation needs the pointer.
      const isMultiRoomReceipt = isReservationReceipt && receiptBookings.length > 1;

      // A real timestamp (when a payment was recorded), unlike the
      // date-only stay dates above: this one IS resolved against the
      // hotel's timezone, or a 7am Manila payment would print as the
      // previous day.
      const formatReceiptMoment = (value: unknown) => {
        const date = toDate(value);
        if (!date) return "—";
        return date.toLocaleDateString(config.locale, {
          timeZone: config.timezone || "Asia/Manila",
          year: "numeric",
          month: "short",
          day: "numeric"
        });
      };

      // The live `settings/hotelConfig` times, same source the registration
      // form and the guest email use.
      const receiptHotelTimes = resolveHotelTimes(hotelConfig, config, config.locale);

      const receiptFolio = getBookingFolio(b);
      const paymentsTotalForSummary = selectedBookingPayments.reduce((sum, payment) => sum + payment.amount, 0);
      const amountDueForSummary = Math.max(0, receiptFolio.grandTotal - paymentsTotalForSummary);
      const amountX = marginR - 5; // Exactly X: 190, matching the Stay card right alignment

      const formatAmount = (value: number) =>
        `${config.currencySymbol}${Math.round(value || 0).toLocaleString(config.locale)}`;

      // Title-casing the raw key printed "Gcash" on every receipt. The
      // hotel's own configured label carries the right casing ("GCash
      // Transfer"), so it wins; the onsite map first (it also covers the
      // always-available Cash tender), then the full configured list so a
      // non-tender rail like `pay-at-hotel` still resolves. Title case is
      // only the last resort, for a key no longer in the config at all.
      const formatPaymentMethod = (method?: string) => {
        const key = (method || "").trim();
        if (!key) return "—";
        const configuredLabel =
          onsitePaymentMethodLabels[key]
          || paymentMethods.find((entry) => entry.method.trim() === key)?.label;
        if (configuredLabel) return configuredLabel;
        return key
          .split("-")
          .filter(Boolean)
          .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
          .join(" ");
      };

      const fitText = (text: string, maxWidth: number) => {
        let next = text || "—";
        while (next.length > 4 && pdf.getTextWidth(next) > maxWidth) {
          next = `${next.slice(0, -2).trim()}…`;
        }
        return next;
      };

      const drawInfoCard = (
        title: string,
        rows: { label: string; value: string }[],
        x: number,
        cardY: number,
        width: number
      ) => {
        const cardH = 7.5 + rows.length * 4.2;
        pdf.setFillColor(248, 250, 252);
        pdf.roundedRect(x, cardY, width, cardH, 1.5, 1.5, "F");
        pdf.setFontSize(7.2);
        pdf.setTextColor(120, 120, 120);
        pdf.text(title, x + 5, cardY + 4.5, { charSpace: 0 });
        pdf.setFontSize(8.0);
        rows.forEach((row, index) => {
          const rowY = cardY + 8.5 + index * 4.2;
          pdf.setTextColor(110, 110, 110);
          pdf.text(row.label, x + 5, rowY, { charSpace: 0 });
          pdf.setTextColor(45, 45, 45);
          pdf.text(fitText(row.value, width - 32), x + width - 5, rowY, { align: "right", charSpace: 0 });
        });
        return cardH;
      };

      const drawAmountRow = (label: string, amount: string, opts: { muted?: boolean; danger?: boolean; bold?: boolean } = {}) => {
        pdf.setFontSize(opts.bold ? 9.4 : 8.4);
        pdf.setTextColor(opts.danger ? 190 : opts.muted ? 110 : 45, opts.danger ? 55 : opts.muted ? 110 : 45, opts.danger ? 55 : opts.muted ? 110 : 45);
        
        // Regular font weight for descriptions
        pdf.setFont("helvetica", "normal");
        pdf.text(label, labelColX, y, { charSpace: 0 });
        
        // Bold font weight for currency values
        pdf.setFont("helvetica", "bold");
        pdf.text(amount, amountX, y, { align: "right", charSpace: 0 });
        
        setPdfFont(pdf, "Inter");
        y += 4.4; // Tighter vertical line height
      };

      // ── Header ──
      y = drawPdfBrandHeader(pdf, {
        logoDataUrl,
        title: "Booking Confirmation Receipt",
        subtitle: `${receiptReferenceLabel}: ${receiptReference}`,
        meta: `Generated: ${generatedAt}`,
        brandRgb,
        printLight: true,
        compact: true // Compact header saves 10mm of vertical height
      });

      // The banner states the one thing the reader needs from this
      // document. On a settled booking that used to be a 12.5pt "PHP 0" —
      // the loudest thing on the page was a zero. A settled receipt now
      // says so in words and keeps the big number for a real balance.
      const isSettledReceipt = amountDueForSummary <= 0;
      const settledRgb: [number, number, number] = [34, 139, 34];
      const bannerRgb = isSettledReceipt ? settledRgb : brandRgb;
      if (isSettledReceipt) {
        pdf.setFillColor(240, 250, 241);
      } else {
        pdf.setFillColor(255, 247, 237);
      }
      pdf.roundedRect(marginL, y - 2, marginR - marginL, 10.5, 1.5, 1.5, "F");
      pdf.setFontSize(8.0);
      pdf.setTextColor(...bannerRgb);
      pdf.text(isSettledReceipt ? "Fully paid" : "Amount to collect", marginL + 5, y + 1.2, { charSpace: 0 });
      pdf.setFontSize(12.5);
      pdf.setFont("helvetica", "bold");
      pdf.text(
        isSettledReceipt ? "No balance due" : formatAmount(amountDueForSummary),
        amountX,
        y + 2.2,
        { align: "right", charSpace: 0 }
      );
      setPdfFont(pdf, "Inter");
      pdf.setFontSize(7.5);
      pdf.setTextColor(90, 90, 90);
      // This line used to repeat the reference and the generated
      // timestamp, both of which the header states two centimetres above
      // and the footer repeats again. It now says what the banner's
      // number means instead.
      const lastPaymentAt = selectedBookingPayments.reduce<number | null>((latest, payment) => {
        const recorded = payment.recordedAt ? new Date(payment.recordedAt).getTime() : NaN;
        if (!Number.isFinite(recorded)) return latest;
        return latest === null || recorded > latest ? recorded : latest;
      }, null);
      const expectedMethodLabel = b.paymentMethod ? formatPaymentMethod(b.paymentMethod) : "";
      const bannerNote = isSettledReceipt
        ? (lastPaymentAt !== null
            ? `Settled in full on ${formatReceiptMoment(new Date(lastPaymentAt))} — nothing to pay at check-in.`
            : "Nothing to pay at check-in.")
        : expectedMethodLabel
          ? `Payable at check-in via ${expectedMethodLabel}.`
          : "Payable at check-in.";
      pdf.text(bannerNote, marginL + 5, y + 6.2, { charSpace: 0 });
      y += 12; // Reduced gap

      // ── Guest & Stay Information ──
      const cardGap = 6;
      const cardW = (marginR - marginL - cardGap) / 2;
      const guestCardH = drawInfoCard("Guest", [
        { label: "Name", value: b.guestName },
        { label: "Email", value: b.guestEmail },
        { label: "Phone", value: b.guestPhone }
      ], marginL, y, cardW);
      const receiptGuestCount = receiptBookings.reduce((sum, booking) => sum + (Number(booking.numGuests) || 0), 0);
      const stayRows = [
        {
          label: isMultiRoomReceipt ? "Rooms" : "Room",
          value: isMultiRoomReceipt
            ? `${receiptBookings.length} rooms — itemized below`
            : `${b.roomNumber} (${b.roomType})`
        },
        { label: "Dates", value: `${formatReceiptDate(b.checkIn)} – ${formatReceiptDate(b.checkOut)}` },
        {
          label: "Check-in / out",
          value: `${receiptHotelTimes.checkInTime || "—"} / ${receiptHotelTimes.checkOutTime || "—"}`
        },
        // A one-room reservation no longer prints a per-room heading in
        // the pricing breakdown, so its room-level `SI-` reference would
        // otherwise disappear from the document. The header carries the
        // `R-`; this keeps the room's own reference, which /my-booking
        // also accepts.
        ...((isReservationReceipt && !isMultiRoomReceipt && b.bookingRef && b.bookingRef !== receiptReference)
          ? [{ label: "Room ref", value: b.bookingRef }]
          : []),
        // Per MRB-14 (2026-08-03, per decision #180): when
        // the reservation's children have diverged from the
        // header's original shared dates, the receipt adds
        // an "Actual range" line so the printed copy matches
        // what the guest sees in the email + the desk sees
        // in the Bookings table. The per-room dates are
        // still printed per-row in the pricing breakdown
        // below. Pre-MRB-14 reservations carry no
        // `actualDateRange` and the line is hidden.
        ...((isReservationReceipt && b.reservationId && reservationsMap.get(b.reservationId)?.actualDateRange?.isDivergent)
          ? [{
              label: "Actual range",
              value: `${formatReceiptDate(reservationsMap.get(b.reservationId)!.actualDateRange!.earliestCheckIn)} – ${formatReceiptDate(reservationsMap.get(b.reservationId)!.actualDateRange!.latestCheckOut)} (varies by room)`
            }]
          : []),
        // Per EXB-08 (2026-08-01, per decision #156):
        // the receipt's "Stay" line shows the adult/child
        // split when both fields are present, with the
        // extra bed count appended when > 0. Legacy pre-CHD
        // bookings read as a single `numGuests` total.
        { label: "Stay", value: (() => {
          if (isMultiRoomReceipt) {
            const nightsLabel = `${b.numNights} night${b.numNights === 1 ? "" : "s"}`;
            return `${nightsLabel} • ${receiptGuestCount} guest${receiptGuestCount === 1 ? "" : "s"} across ${receiptBookings.length} room${receiptBookings.length === 1 ? "" : "s"}`;
          }
          const numAdults = Number((b as any).numAdults);
          const numChildren = Number((b as any).numChildren);
          const extraBedCount = Number((b as any).extraBedCount);
          const nightsLabel = `${b.numNights} night${b.numNights === 1 ? "" : "s"}`;
          if (Number.isFinite(numAdults) && Number.isFinite(numChildren) && (numAdults > 0 || numChildren > 0)) {
            const splitLabel = `${numAdults}A + ${numChildren}C (${b.numGuests} total)`;
            const extraLabel = Number.isFinite(extraBedCount) && extraBedCount > 0
              ? ` + ${extraBedCount} extra person${extraBedCount === 1 ? "" : "s"}`
              : "";
            return `${nightsLabel} • ${splitLabel}${extraLabel}`;
          }
          return `${nightsLabel} • ${b.numGuests} guest${b.numGuests === 1 ? "" : "s"}`;
        })() },
        {
          label: "Rate",
          value: isMultiRoomReceipt ? "See room allocations" : `${formatAmount(b.ratePerNight)} / night`
        }
      ];
      // Per BR-08 (decision #238, 2026-10-14): the per-room
        // `breakfastSelections` rich shape + `breakfastTotal`
        // replace the legacy flat-rate `hasBreakfast: boolean`
        // + `breakfastConfig.ratePerPersonPerNight` toggle. The
        // Pricing Breakdown section below already iterates
        // `rateBreakdown.addOns[]` which carries the per-date
        // breakfast lines stamped by BR-03's
        // `buildBreakfastRateBreakdownLines` helper. The Stay
        // card now shows the total breakfast count + total
        // (instead of the old "X / guest / night" line).
      if (b.breakfastTotal && Number(b.breakfastTotal) > 0) {
        const selectionsCount = Object.keys(b.breakfastSelections || {}).length;
        stayRows.push({
          label: "Breakfast",
          value: `${selectionsCount} meal${selectionsCount === 1 ? "" : "s"} · ${formatAmount(Number(b.breakfastTotal))} total`
        });
      }
      const stayCardH = drawInfoCard("Stay", stayRows, marginL + cardW + cardGap, y, cardW);
      y += Math.max(guestCardH, stayCardH) + 4.5; // Tighter vertical gap

      // ── Pricing Breakdown ──
      checkNewPage(45);
      drawPdfSectionTitle(pdf, "Pricing Breakdown", marginL, y, brandRgb);
      y += 4.5;

      pdf.setFontSize(10);
      pdf.setTextColor(50, 50, 50);
      if (isReservationReceipt) {
        receiptBookings.forEach((receiptBooking, bookingIndex) => {
          const roomLabel = getReceiptRoomLabel(receiptBooking, bookingIndex);
          // The two-space indent exists to sit the line items under a
          // room heading. With no heading there is nothing to indent to.
          const rowIndent = isMultiRoomReceipt ? "  " : "";
          const breakdown = receiptBooking.rateBreakdown;
          checkNewPage(12 + (
            (breakdown?.roomLines?.length || 1)
            + (breakdown?.addOns?.length || 0)
            + (breakdown?.deductions?.length || 0)
          ) * 5);

          // A one-room reservation needs no per-room heading: "Room 1 of
          // 1 — deluxe" above a single block, with a "Room 1 of 1 —
          // deluxe total" repeating the same figure below it and the
          // Reservation Total repeating it again, printed one number
          // three times. The room's `SI-` reference moves to the Stay
          // card so nothing is lost. Multi-room receipts keep the
          // heading — there the grouping is the point.
          if (isMultiRoomReceipt) {
            pdf.setFontSize(9.2);
            pdf.setTextColor(...brandRgb);
            pdf.setFont("helvetica", "bold");
            pdf.text(roomLabel, labelColX, y, { charSpace: 0 });
            pdf.text(receiptBooking.bookingRef, amountX, y, { align: "right", charSpace: 0 });
            setPdfFont(pdf, "Inter");
            y += 4.4;
          }

          // Per MRB-14 (2026-08-03, per decision #180):
          // when the reservation's children have diverged,
          // print the per-room dates inline under the
          // room label so the printed receipt matches the
          // "Actual range" line in the Stay card above and
          // the per-room dates in the email. Otherwise the
          // per-room dates match the reservation header
          // dates and are omitted (no duplication).
          const reservationActualRange = b.reservationId
            ? reservationsMap.get(b.reservationId)?.actualDateRange
            : null;
          if (reservationActualRange?.isDivergent && receiptBooking.checkIn && receiptBooking.checkOut) {
            pdf.setFontSize(8.0);
            pdf.setTextColor(120, 120, 120);
            // "→" (U+2192) is outside WinAnsi, so the standard PDF font
            // could never draw it — it corrupted the line into UTF-16
            // before the sanitizer and is dropped by it now. An en dash
            // is in WinAnsi and reads the same.
            const roomDatesLabel = `  ${formatReceiptDate(receiptBooking.checkIn)} – ${formatReceiptDate(receiptBooking.checkOut)}`;
            pdf.text(roomDatesLabel, labelColX, y, { charSpace: 0 });
            y += 4.0;
          }

          if (breakdown?.roomLines?.length) {
            breakdown.roomLines.forEach((line) => {
              drawAmountRow(
                `${rowIndent}${line.label}: ${line.nights} × ${formatAmount(line.nightlyRate)}`,
                formatAmount(line.subtotal)
              );
            });
            breakdown.addOns.forEach((line) => {
              drawAmountRow(`${rowIndent}${line.label}`, formatAmount(line.amount));
            });
            breakdown.deductions.forEach((line) => {
              drawAmountRow(`${rowIndent}${line.label}`, `-${formatAmount(line.amount)}`, { muted: true });
            });
          } else {
            const roomSubtotal = receiptBooking.ratePerNight * receiptBooking.numNights;
            drawAmountRow(
              `${rowIndent}Room subtotal: ${receiptBooking.numNights} night${receiptBooking.numNights === 1 ? "" : "s"} × ${formatAmount(receiptBooking.ratePerNight)}`,
              formatAmount(roomSubtotal)
            );
          }

          if (isMultiRoomReceipt) {
            drawAmountRow(
              `  ${roomLabel} total`,
              formatAmount(receiptBooking.totalPrice),
              { bold: true }
            );
            y += 1.5;
          }
        });
      } else if (b.rateBreakdown?.roomLines?.length) {
        b.rateBreakdown.roomLines.forEach((line) => {
          checkNewPage(6);
          drawAmountRow(`${line.label}: ${line.nights} × ${formatAmount(line.nightlyRate)}`, formatAmount(line.subtotal));
        });
        b.rateBreakdown.addOns.forEach((line) => {
          checkNewPage(6);
          drawAmountRow(line.label, formatAmount(line.amount));
        });
        b.rateBreakdown.deductions.forEach((line) => {
          checkNewPage(6);
          drawAmountRow(line.label, `-${formatAmount(line.amount)}`, { muted: true });
        });
      } else {
        const subtotal = b.ratePerNight * b.numNights;
        drawAmountRow(
          `Room subtotal: ${b.numNights} night${b.numNights === 1 ? "" : "s"} × ${formatAmount(b.ratePerNight)}`,
          formatAmount(subtotal)
        );

        if (b.discountPct && b.discountPct > 0 && b.discountType && b.discountType !== "none") {
          const discountLabel = b.discountType === "senior"
            ? "Senior Citizen Discount"
            : b.discountType === "pwd"
              ? "PWD Discount"
              : "Discount";
          const storedDiscountBase = b.originalTotalPrice ?? subtotal;
          // Per DSC (2026-07-31): the percentage step routes through the shared
          // `calculatePercentDiscount` helper. Byte-equivalent output: same
          // product, same `Math.round` wrap, same `Math.max(0, …)` clamp.
          const discountAmount = Math.max(0, Math.round(calculatePercentDiscount(storedDiscountBase, b.discountPct)));
          drawAmountRow(`${discountLabel} (${b.discountPct}%)`, `-${formatAmount(discountAmount)}`, { muted: true });
        }

        if (b.appliedPromotion) {
          const promoSavings = Math.max(
            0,
            Number(b.appliedPromotion.regularRoomSubtotal || 0) - Number(b.appliedPromotion.promoRoomSubtotal ?? b.appliedPromotion.regularRoomSubtotal ?? 0)
          );
          if (promoSavings > 0) {
            drawAmountRow(`Promo (${b.appliedPromotion.name})`, `-${formatAmount(promoSavings)}`, { muted: true });
          } else {
            drawAmountRow(`Promo Applied`, b.appliedPromotion.name, { muted: true });
          }
        }

        if (b.voucherCode && b.voucherDiscount && b.voucherDiscount > 0) {
          drawAmountRow(`Voucher (${b.voucherCode})`, `-${formatAmount(b.voucherDiscount)}`, { muted: true });
        }

        if (b.memberDiscountPct && b.memberDiscountPct > 0) {
          const discountBase = b.originalTotalPrice ?? subtotal;
          // Per DSC (2026-07-31): both the senior step and the member-base
          // subtraction now route through the shared helpers. The historical
          // pattern was `Math.max(discountBase − seniorPwdAmount − voucher, 0)`
          // — a single clamped subtraction of two deductions. The refactor
          // composes two `calculateVoucherBase` calls (byte-equivalent: a
          // clamped subtraction followed by another clamped subtraction on
          // the clamped result is the same as one clamped subtraction of
          // both deductions).
          const seniorPwdAmount = b.discountPct ? Math.round(calculatePercentDiscount(discountBase, b.discountPct)) : 0;
          const afterSenior = calculateVoucherBase(discountBase, seniorPwdAmount);
          const memberBase = calculateVoucherBase(afterSenior, b.voucherDiscount || 0);
          const memberDiscountAmount = Math.max(0, Math.round(calculatePercentDiscount(memberBase, b.memberDiscountPct)));
          drawAmountRow(`Member Discount (${b.memberDiscountPct}%)`, `-${formatAmount(memberDiscountAmount)}`, { muted: true });
        }

        if (b.pointsRedeemed && b.pointsRedeemed > 0) {
          drawAmountRow(`Spark Rewards: ${b.pointsRedeemed} pts redeemed`, `-${formatAmount(b.pointsRedeemedValue || 0)}`, { muted: true });
        }
      }

      // Reservation / booking base total banner. Folio-only
      // charges render separately below so they are counted once.
      y += 0.5;
      pdf.setFillColor(255, 247, 237);
      pdf.roundedRect(marginL, y - 2, marginR - marginL, 7.5, 1.5, 1.5, "F");
      y += 3.2;

      pdf.setFontSize(10);
      pdf.setTextColor(...brandRgb);
      pdf.text(isReservationReceipt ? "Reservation Total" : "Booking Total", labelColX, y, { charSpace: 0 });
      pdf.setFont("helvetica", "bold");
      pdf.text(formatAmount(isReservationReceipt ? selectedFolioBaseTotal : b.totalPrice), amountX, y, { align: "right", charSpace: 0 });
      setPdfFont(pdf, "Inter");
      y += 6.5;

      // ── VAT Breakdown ──
      // Per DSC-07 (2026-08-01, per #115): the receipt PDF now
      // shows the 12% VAT reconciliation the same way the
      // monthly XLSX export does. The helper composes the
      // senior discount from the booking's stored `originalTotalPrice`
      // (broad-scope approximation; documented narrow-scope
      // edge case in the helper header). The senior discount
      // is the VAT-exempt portion under RA 9994 (Philippine
      // BIR); the rest of the bill is VATable at 12%.
      //
      // Per VAT-01 (2026-10-12): the entire VAT section is
      // gated on the admin Tax (VAT) toggle. When the hotel
      // is below the BIR threshold, the operator's published
      // rate is the guest's net amount — no VAT to reconcile
      // on the receipt, so the whole block is omitted (no
      // zero-value lines). The toggle is read at print time
      // (the admin's current settings, not the booking's
      // create-time snapshot — the toggle is a presentational
      // concern, not a billing one).
      if (isVatEnabled(hotelConfig.vatConfig)) {
      checkNewPage(20);
      drawPdfSectionTitle(pdf, "VAT Breakdown (12% Philippine standard)", marginL, y, brandRgb);
      y += 4.5;
      const vatBreakdown = receiptBookings.reduce((totals, receiptBooking) => {
        const roomVat = getBookingVatBreakdown({
          totalPrice: receiptBooking.totalPrice,
          originalTotalPrice: receiptBooking.originalTotalPrice,
          discountType: receiptBooking.discountType,
          discountPct: receiptBooking.discountPct,
          discountRejected: receiptBooking.discountRejected
        });
        return {
          vatExclusiveSales: totals.vatExclusiveSales + roomVat.vatExclusiveSales,
          vatExemptSales: totals.vatExemptSales + roomVat.vatExemptSales,
          vatAmount: totals.vatAmount + roomVat.vatAmount
        };
      }, { vatExclusiveSales: 0, vatExemptSales: 0, vatAmount: 0 });
      drawAmountRow(
        "VATable Sales (VAT-exclusive)",
        formatAmount(vatBreakdown.vatExclusiveSales)
      );
      drawAmountRow(
        "VAT-Exempt Sales (RA 9994 Senior/PWD)",
        formatAmount(vatBreakdown.vatExemptSales)
      );
      drawAmountRow(
        "VAT Amount (12% × VATable)",
        formatAmount(vatBreakdown.vatAmount)
      );
      }
      y += 1;

      // Per OCT-FOL-01 (2026-10-20, decision #298): the BR-12 other
      // add-ons are NOT inside `totalPrice` (BR-12 decision 2), so
      // they get their own line here — otherwise the receipt's
      // "Folio total" would be higher than the sum of the itemised
      // lines. The section also PRINTS when the booking has other
      // add-ons but no store / incidental charges, so the transfer
      // is itemised rather than silently folded into the total.
      const receiptOtherAddOnTotal = receiptFolio.otherAddOnTotal ?? 0;
      if (
        receiptFolio.storeCharges.length > 0 ||
        receiptFolio.charges.length > 0 ||
        receiptOtherAddOnTotal > 0
      ) {
        checkNewPage(12 + (receiptFolio.storeCharges.length + receiptFolio.charges.length) * 5);
        drawPdfSectionTitle(pdf, "Folio Charges", marginL, y, brandRgb);
        y += 4.5;
        receiptFolio.storeCharges.forEach((order) => {
          drawAmountRow(
            `Store order ${order.orderRef || order.bookingId || ""}${getReceiptAttribution(order.bookingId)}`,
            formatAmount(order.totalAmount ?? 0)
          );
        });
        receiptFolio.charges.forEach((charge) => {
          const amount = charge.amount ?? 0;
          drawAmountRow(
            `${charge.label || "Charge"}${getReceiptAttribution((charge as IncidentalCharge).bookingId)}`,
            formatAmount(amount),
            { muted: amount < 0 }
          );
        });
        if (receiptOtherAddOnTotal > 0) {
          drawAmountRow("Other add-ons", formatAmount(receiptOtherAddOnTotal));
        }
        drawAmountRow("Folio total", formatAmount(receiptFolio.grandTotal), { bold: true });
        y += 2;
      }

      // Per feat/special-requests-redirect (2026-08-21): the
      // "Special Requests" PDF section is gone. The public /book
      // form no longer collects a free-text `specialRequests`
      // value, and the admin walk-in / calendar create paths now
      // write an empty string for the field. In-flight bookings
      // that already carry a non-empty value surface via the
      // intercom amber banner in the admin app, not on the
      // printable receipt.

      // ── Payment Breakdown ──
      checkNewPage(30);
      drawPdfSectionTitle(pdf, "Payments Collected", marginL, y, brandRgb);
      y += 4.5;

      const payments = selectedBookingPayments;
      if (payments.length > 0) {
        pdf.setFontSize(9);
        pdf.setTextColor(80, 80, 80);
        pdf.text("Date", labelColX, y, { charSpace: 0 });
        pdf.text("Method", labelColX + 42, y, { charSpace: 0 });
        pdf.text("Amount", amountX, y, { align: "right", charSpace: 0 });
        y += 1.8;
        pdf.setDrawColor(220, 220, 220);
        pdf.setLineWidth(0.15);
        pdf.line(marginL, y, marginR, y);
        y += 3.8;

        let paymentsTotal = 0;
        payments.forEach((pay) => {
          checkNewPage(6);
          pdf.setFontSize(9);
          pdf.setTextColor(50, 50, 50);
          const recordedDate = formatReceiptMoment(pay.recordedAt);
          pdf.text(recordedDate, labelColX, y, { charSpace: 0 });
          pdf.text(formatPaymentMethod(pay.method), labelColX + 42, y, { charSpace: 0 });
          pdf.setFont("helvetica", "bold");
          pdf.text(formatAmount(pay.amount), amountX, y, { align: "right", charSpace: 0 });
          setPdfFont(pdf, "Inter");
          paymentsTotal += pay.amount;
          y += 4.2;
        });

        y += 0.8;
        pdf.setDrawColor(200, 200, 200);
        pdf.setLineWidth(0.2);
        pdf.line(marginL, y, marginR, y);
        y += 3.8;

        drawAmountRow("Total collected", formatAmount(paymentsTotal), { bold: true });

        const balance = receiptFolio.grandTotal - paymentsTotal;
        pdf.setFontSize(10);
        if (balance <= 0) {
          pdf.setTextColor(34, 139, 34);
          pdf.text("Balance due", labelColX, y, { charSpace: 0 });
          pdf.setFont("helvetica", "bold");
          pdf.text(formatAmount(0), amountX, y, { align: "right", charSpace: 0 });
          setPdfFont(pdf, "Inter");
          y += 4.2;
          pdf.setFontSize(8.4);
          pdf.setTextColor(80, 80, 80);
          pdf.text("Fully settled. Thank you.", labelColX, y, { charSpace: 0 });
        } else {
          pdf.setTextColor(200, 60, 60);
          pdf.text("Balance due", labelColX, y, { charSpace: 0 });
          pdf.setFont("helvetica", "bold");
          pdf.text(formatAmount(balance), amountX, y, { align: "right", charSpace: 0 });
          setPdfFont(pdf, "Inter");
        }
        y += 5;
      } else {
        // No payments yet — show payment method + amount due
        pdf.setFontSize(10);
        pdf.setTextColor(50, 50, 50);
        const methodLabel = formatPaymentMethod(b.paymentMethod);
        pdf.text(`Expected payment method: ${methodLabel}`, labelColX, y, { charSpace: 0 });
        y += 5.0;
        pdf.setFontSize(10);
        pdf.setTextColor(200, 60, 60);
        pdf.text("Amount due at property", labelColX, y, { charSpace: 0 });
        pdf.setFont("helvetica", "bold");
        pdf.text(formatAmount(receiptFolio.grandTotal), amountX, y, { align: "right", charSpace: 0 });
        setPdfFont(pdf, "Inter");
        y += 5;
      }

      // ── Manage your booking ──
      // The page had roughly ten centimetres of dead space above the
      // footer. A guest who can re-open their own booking does not have
      // to phone the front desk for it.
      checkNewPage(30);
      y += 3;
      drawPdfSectionTitle(pdf, "Manage your booking", marginL, y, brandRgb);
      y += 5;
      const manageBlockTop = y;
      const qrSizeMm = 22;
      let manageTextX = labelColX;
      if (lookupQrDataUrl) {
        pdf.addImage(lookupQrDataUrl, "PNG", marginL, manageBlockTop - 1, qrSizeMm, qrSizeMm);
        manageTextX = marginL + qrSizeMm + 6;
      }
      pdf.setFontSize(8.6);
      pdf.setTextColor(50, 50, 50);
      pdf.text("View your booking, request a change, or message the front desk.", manageTextX, manageBlockTop + 3, { charSpace: 0 });
      pdf.setFontSize(7.8);
      pdf.setTextColor(110, 110, 110);
      pdf.text(
        lookupQrDataUrl ? `Scan the code, or visit ${guestSiteBase.replace(/^https?:\/\//, "")}/my-booking` : `Visit ${guestSiteBase.replace(/^https?:\/\//, "")}/my-booking`,
        manageTextX,
        manageBlockTop + 7.4,
        { charSpace: 0 }
      );
      pdf.text(`${receiptReferenceLabel}: ${receiptReference} — you will be asked for the email on this receipt.`, manageTextX, manageBlockTop + 11.2, { charSpace: 0 });

      // The block ends below whichever column runs longer: the QR is
      // 22mm tall and the text beside it is shorter.
      y = Math.max(manageBlockTop + 13, manageBlockTop + qrSizeMm) + 3;

      // ── Footer ──
      // Pull footer up dynamically, removing artificial large margins
      const footerY = y + 8;
      if (footerY > 275) {
        pdf.addPage();
        y = drawPdfBrandHeader(pdf, {
          logoDataUrl,
          title: "Booking Confirmation Receipt",
          subtitle: `${receiptReferenceLabel}: ${receiptReference}`,
          meta: `Generated: ${generatedAt}`,
          brandRgb,
          printLight: true,
          compact: true
        });
      }
      drawPdfFooter(
        pdf,
        receiptReference,
        "This is a booking confirmation only. An official BIR receipt will be issued upon payment at the property.",
        brandRgb,
        footerY > 275 ? y + 8 : footerY,
        isReservationReceipt ? "Reservation Ref" : "Booking Ref",
        hotelContact,
        true
      );

      const result = openPdfOrDownload(pdf, `${receiptFileStem}-receipt.pdf`, pdfWindow);
      toast.success(
        "Receipt PDF ready",
        result === "opened" ? "Opened in a new tab." : "Popup blocked, so the PDF was downloaded instead."
      );
    } catch (error) {
      pdfWindow?.close();
      toast.error("Receipt PDF failed", error instanceof Error ? error.message : "Please try again.");
    }
  };

  const selectedBookingCheckInReadiness = selectedBooking
    ? getCheckInReadiness({
        status: selectedBooking.status,
        guestIdPhotoUrl: selectedBooking.guestIdPhotoUrl,
        guestRegistration: selectedBooking.guestRegistration
      })
    : null;

  const syncSelectedBooking = (updates: Partial<Booking>) => {
    if (!selectedBooking) return;
    setSelectedBooking(prev => prev ? { ...prev, ...updates } : null);
  };

  const persistSelectedBooking = (updates: Partial<Booking>) => {
    if (!selectedBooking) return;
    void updateBookingStatus(selectedBooking.id, selectedBooking.status, updates);
    syncSelectedBooking(updates);
  };

  // The PDF generator only knows how to rasterize JPEG/PNG/WebP into a
  // jsPDF page. Two paths land there:
  //   1. JPEG/PNG/WebP - pass through `compressImageFile` directly.
  //   2. HEIC/HEIF    - the registration PDF can't decode HEIC and the
  //                     iPhone "High Efficiency" default hits the
  //                     previous strict-reject path far too often to
  //                     leave it. Convert client-side to JPEG via
  //                     `heic-to` (LGPL-3.0, decision #125) before
  //                     the compression step. The lib is loaded via
  //                     dynamic `import()` only on HEIC detection so
  //                     non-iPhone uploads never pay the ~720 KB
  //                     gzipped chunk.
  //
  // Anything else (AVIF, TIFF, BMP, etc.) is still rejected — the
  // allowlist is the final enforcement point, the picker `accept`
  // attribute is just a hint.
  const HEIC_INPUT_MIME_TYPES = new Set(["image/heic", "image/heif"]);
  const ALLOWED_GUEST_ID_MIME_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp"
  ]);

  const handleGuestIdUpload = async (file: File | undefined) => {
    if (!file || !selectedBooking) return;

    // HEIC path: dynamic-import the WASM decoder, convert to JPEG,
    // then fall through to the standard compress+upload path with
    // the resulting `File`. The library uses Web Workers internally
    // (per its README) so the conversion does not block the UI thread.
    let processedFile: File = file;
    if (HEIC_INPUT_MIME_TYPES.has(file.type)) {
      try {
        setGuestIdUploadStatus("Converting HEIC to JPEG (first time only, ~720 KB download)...");
        const { heicTo } = await import("heic-to");
        const converted = await heicTo({ blob: file, type: "image/jpeg", quality: 0.92 });
        // Drop the original .heic / .heif extension; the convert
        // output is now a JPEG blob. Filename is intentionally
        // simple so downstream `safeName` normalization doesn't have
        // to deal with the new extension.
        const originalName = file.name || "guest-id";
        const baseName = originalName.replace(/\.(heic|heif)$/i, "");
        processedFile = new File([converted], `${baseName || "guest-id"}.jpg`, { type: "image/jpeg" });
      } catch (error) {
        setGuestIdUploadStatus(
          error instanceof Error
            ? `Could not convert HEIC image (${error.message}). Please re-capture or convert to JPEG manually.`
            : "Could not convert HEIC image. Please re-capture or convert to JPEG manually."
        );
        return;
      }
    } else if (!file.type || !ALLOWED_GUEST_ID_MIME_TYPES.has(file.type)) {
      setGuestIdUploadStatus(
        `Unsupported image format (${file.type || "unknown"}). Please re-capture or convert to JPEG, PNG, or WebP and try again.`
      );
      return;
    }

    try {
      setGuestIdUploadStatus("Compressing guest ID image...");
      const image = await compressImageFile(processedFile, { maxWidth: 1400, maxHeight: 1400, quality: 0.84 });
      setGuestIdUploadStatus("Uploading guest ID to secure storage...");
      const safeName = image.file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const fileRef = storageRef(storage, `bookings/${selectedBooking.id}/guest-id/${Date.now()}-${safeName}`);
      await uploadBytes(fileRef, image.file);
      const url = await getDownloadURL(fileRef);
      persistSelectedBooking({ guestIdPhotoUrl: url });
      setGuestIdUploadStatus(`ID image uploaded: ${Math.max(1, Math.round(image.compressedSize / 1024))} KB.`);
    } catch (error) {
      setGuestIdUploadStatus(error instanceof Error ? error.message : "Unable to process guest ID image.");
    }
  };

  // Per Decision #340 (2026-11-23): the guest ID photo strip renders
  // INSIDE the check-in registration card, so the whole check-in
  // capture is ONE form with ONE save button. The upload is immediate
  // — it never had a save button of its own.
  const guestIdPhotoSlot =
    selectedBooking && ["confirmed", "checked-in"].includes(selectedBooking.status) ? (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-gray-250 bg-gray-50/70 px-3 py-2.5">
          {selectedBooking.guestIdPhotoUrl ? (
            <button
              type="button"
              onClick={() => setImagePreview({ title: `Guest ID for ${selectedBooking.bookingRef}`, url: selectedBooking.guestIdPhotoUrl! })}
              className="h-12 w-16 shrink-0 overflow-hidden rounded-lg border border-gray-200 bg-white transition hover:opacity-90"
              title="Click to preview guest ID photo"
            >
              <img src={selectedBooking.guestIdPhotoUrl} alt="Guest ID preview" className="h-full w-full object-cover" />
            </button>
          ) : (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white text-gray-400 ring-1 ring-inset ring-gray-200">
              <ImageIcon size={18} aria-hidden="true" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-gray-800">
              {selectedBooking.guestIdPhotoUrl ? "Guest ID photo on file" : "Guest ID photo (optional)"}
            </p>
            <p className="text-[10px] leading-snug text-gray-500">
              {selectedBooking.guestIdPhotoUrl
                ? "Click the thumbnail to preview, or upload a new photo to replace it."
                : "Optional — JPG, PNG, WebP, or iPhone HEIC (auto-converted)."}
            </p>
          </div>
          <label className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center rounded-lg border border-gray-250 bg-white px-3 text-[11px] font-bold text-gray-700 transition hover:border-primary hover:text-primary">
            {selectedBooking.guestIdPhotoUrl ? "Replace photo" : "Upload photo"}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
              className="sr-only"
              onChange={(event) => {
                void handleGuestIdUpload(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
          </label>
        </div>
        {guestIdUploadStatus ? (
          <p className="rounded bg-gray-50 px-3 py-2 text-[10px] font-semibold text-gray-600">{guestIdUploadStatus}</p>
        ) : null}
      </div>
    ) : undefined;

  const handleRegistrationSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedBooking) return;
    const formData = new FormData(event.currentTarget);
    // Per Decision #121 (2026-07-23): capture purpose of stay (defaults
    // to Leisure) and the free-text "other" reason when applicable.
    // Trimmed + normalized so the readiness gate's lowercase comparison
    // on "other" works without surprises.
    const purposeOfStay = String(formData.get("purposeOfStay") || "leisure").trim().toLowerCase();
    const otherPurpose = String(formData.get("otherPurpose") || "").trim();
    // Per GCR-01 follow-up (2026-07-24): Firestore's `updateDoc` rejects
    // `undefined` as a field value, so the `otherPurpose` key must be
    // OMITTED from the object (not set to `undefined`) when the staff
    // didn't pick "Other". Spreading the conditional in keeps the
    // document clean (no null/undefined fields) and matches how
    // `corporate` is conditionally included in the public
    // bookings-create payload.
    // Per Decision #338 (2026-11-22) + #340 (2026-11-23): the ID
    // attestation ("the physical ID was sighted at the desk") is part
    // of THIS form — ONE save writes the guest registry AND the
    // attestation. The attestation lives in `guestRegistration`, so
    // the shared `getCheckInReadiness` gate sees it and the SERVER-side
    // check-in handler enforces it with no extra endpoint and no extra
    // Firestore rule (the staff update allowlist already covers
    // `guestRegistration`).
    //
    // The photo is optional and the desk's note is optional; the
    // ATTESTATION is the one mandatory ID item.
    const idSightStatus = formData.get("idSightStatus") === "sighted" ? "sighted" : "";
    const idSightNote = String(formData.get("idSightNote") || "").trim();
    // Keep the ORIGINAL attribution when the desk re-saves a booking
    // it already attested — the stamp answers "when did the desk
    // first sight this ID?", not "when was this form last touched?".
    const priorSight = selectedBooking?.guestRegistration || {};
    const keepPriorStamp =
      idSightStatus === "sighted" && priorSight.idSightStatus === "sighted" && !!priorSight.idSightAt;
    const guestRegistration: NonNullable<Booking["guestRegistration"]> = {
        nationality: String(formData.get("nationality") || "").trim(),
        address: String(formData.get("address") || "").trim(),
        dateOfBirth: String(formData.get("dateOfBirth") || ""),
        gender: String(formData.get("gender") || ""),
        purposeOfStay,
        ...(purposeOfStay === "other" && otherPurpose ? { otherPurpose } : {}),
        idType: String(formData.get("idType") || ""),
        idNumber: String(formData.get("idNumber") || "").trim(),
        emergencyContact: String(formData.get("emergencyContact") || "").trim(),
        vehiclePlate: String(formData.get("vehiclePlate") || "").trim(),
        signatureStatus: formData.get("signatureStatus") === "signed" ? "signed" : "pending",
        idSightStatus,
        idSightNote: idSightStatus === "sighted" ? idSightNote : "",
        idSightBy:
          idSightStatus === "sighted"
            ? keepPriorStamp
              ? priorSight.idSightBy || ""
              : currentUser?.displayName || currentUser?.email || "Front Desk"
            : "",
        idSightAt:
          idSightStatus === "sighted"
            ? keepPriorStamp
              ? priorSight.idSightAt || ""
              : new Date().toISOString()
            : ""
      };

    // Per Decision #345 (2026-11-25): THE SAVE MUST BE VISIBLE. The
    // write is AWAITED, and the local state + the toast are updated
    // ONLY when it actually landed — a failed write leaves the form
    // open and the AdminContext error toast explains why.
    //
    // Why this matters now: since decision #344 the guest records are
    // OPTIONAL, so a registration is almost never "complete" — and the
    // card used to collapse into its read-only summary only when every
    // field was filled. Without a toast, a successful save was
    // invisible: the desk clicked Save and nothing appeared to happen.
    const result = await updateBookingStatus(selectedBooking.id, selectedBooking.status, {
      guestRegistration
    });
    if (!result) return; // AdminContext already toasted the failure.
    syncSelectedBooking({ guestRegistration });
    setShowEditRegistration(false);
    toast.success(
      "Registration saved",
      "The guest records were saved to this booking."
    );
  };

  const sortedRooms = useMemo(() => {
    return [...rooms]
      .filter((room) => room.isActive)
      .sort((a, b) => a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true }));
  }, [rooms]);

  const roomTypeLabels = useMemo(() => {
    return roomTypes.reduce<Record<string, string>>((acc, type) => {
      acc[type.value] = type.shortLabel || type.label;
      return acc;
    }, {});
  }, [roomTypes]);

  // Estimate pricing delta
  const movePriceDelta = useMemo(() => {
    if (!selectedBooking || !showMoveForm || !moveRoomId || !moveCheckIn || !moveCheckOut) return 0;
    
    const targetRoom = rooms.find(r => r.id === moveRoomId);
    if (!targetRoom) return 0;
    
    try {
      const estimatedPrice = estimateNewTotalPrice(
        selectedBooking,
        targetRoom.type,
        moveCheckIn,
        moveCheckOut,
        roomTypes,
        seasonalRateOverrides,
        corporateCodes,
        rewardsConfig,
        breakfastConfig,
        vouchers
      );
      return estimatedPrice - (selectedBooking.totalPrice || 0);
    } catch (e) {
      console.warn("Pricing estimate failed:", e);
      return 0;
    }
  }, [selectedBooking, showMoveForm, moveRoomId, moveCheckIn, moveCheckOut, rooms, roomTypes, seasonalRateOverrides, corporateCodes, rewardsConfig, breakfastConfig, vouchers]);

  const lockedManualMoveRate = useMemo(
    () => getLockedManualNightlyRate(selectedBooking?.rateBreakdown),
    [selectedBooking?.rateBreakdown]
  );

  const handleMoveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBooking || !moveRoomId || !moveCheckIn || !moveCheckOut) return;
    
    setMoveIsSubmitting(true);
    try {
      const result = await rescheduleBooking({
        bookingId: selectedBooking.id,
        roomId: moveRoomId,
        checkIn: moveCheckIn,
        checkOut: moveCheckOut,
        reason: moveReason
      });
      if (result.success) {
        // Per RSQ-01 (2026-11-19): branch on the server's
        // `emailQueued` flag. A failed guest-notification email
        // must not be SILENT — the desk needs to know the guest
        // never heard about the room/date change, and the drawer's
        // email panel can re-send it.
        if (result.data?.emailQueued === false) {
          toast.warning(
            "Email delivery failed",
            "Booking moved, but the guest notification email failed to send. The desk banner lists the failure — resend it from the drawer's email panel."
          );
        } else {
          toast.success("Booking moved", "Room and dates updated successfully.");
        }
        const targetRoom = rooms.find(r => r.id === moveRoomId);
        const updatedFields = {
          roomId: moveRoomId,
          roomNumber: targetRoom ? targetRoom.roomNumber : selectedBooking.roomNumber,
          roomType: targetRoom ? targetRoom.type : selectedBooking.roomType,
          checkIn: moveCheckIn,
          checkOut: moveCheckOut,
          numNights: Math.max(
            Math.round((new Date(`${moveCheckOut}T00:00:00Z`).getTime() - new Date(`${moveCheckIn}T00:00:00Z`).getTime()) / 86400000),
            1
          ),
          ratePerNight: result.data?.ratePerNight ?? selectedBooking.ratePerNight,
          totalPrice: result.data?.totalPrice ?? selectedBooking.totalPrice + movePriceDelta,
          rateBreakdown: result.data?.rateBreakdown ?? selectedBooking.rateBreakdown,
          originalTotalPrice: result.data?.originalTotalPrice ?? selectedBooking.originalTotalPrice,
          voucherDiscount: result.data?.voucherDiscount ?? selectedBooking.voucherDiscount
        };
        // The reschedule API already committed the authoritative Firestore
        // update with Timestamp dates. Update only the open drawer here; using
        // syncSelectedBooking would write the display strings back over those
        // server timestamps.
        setSelectedBooking((previous) => previous ? { ...previous, ...updatedFields } : null);
        setShowMoveForm(false);
      } else {
        toast.error("Failed to move booking", result.error || "Please choose another room or date range.");
      }
    } catch (err: any) {
      console.error("Move booking failed:", err);
      toast.error("Failed to move booking", err.message || "An unexpected error occurred.");
    } finally {
      setMoveIsSubmitting(false);
    }
  };

  // Per RAR-01 (decision #323): the pre-assigned room OVERRIDE.
  // The booking was auto-assigned a room when it was created; the
  // desk can re-point it at another room of the SAME CATEGORY from
  // the post-verify success modal.
  //
  // This is NOT the "Move / upgrade room" action: that one changes
  // dates and/or category and re-prices deliberately (it shows the
  // price delta). This one changes the room identity ONLY — the
  // server reads the dates and the money from the booking and
  // carries both forward verbatim, so the price cannot move.
  const handleAssignRoom = async (
    bookingId: string,
    roomId: string,
    reason: string
  ): Promise<{ ok: boolean; error?: string; roomNumber?: string; roomId?: string }> => {
    const result = await assignBookingRoom({ bookingId, roomId, reason });
    if (!result.success) {
      return { ok: false, error: result.error || "Could not re-assign the room." };
    }
    const target = rooms.find((r) => r.id === roomId);
    const roomNumber = result.data?.roomNumber || target?.roomNumber || "";
    const roomType = result.data?.roomType || target?.type || "";
    // The server already committed the authoritative Firestore
    // update. Update only the open drawer here — the `bookings`
    // listener refreshes the shared snapshot on the next tick.
    setSelectedBooking((previous) =>
      previous && previous.id === bookingId
        ? { ...previous, roomId, roomNumber, roomType }
        : previous
    );
    // Per RAR-02 (decision #325): the confirm-with-balance form
    // holds its OWN booking snapshot, so it needs the same update —
    // otherwise the panel would show the pre-override room if its
    // local copy were ever reset.
    setConfirmWithBalanceContext((previous) =>
      previous && previous.booking.id === bookingId
        ? { ...previous, booking: { ...previous.booking, roomId, roomNumber, roomType } }
        : previous
    );
    toast.success(
      "Room re-assigned",
      `Room ${roomNumber} assigned. The price did not change.`
    );
    return { ok: true, roomNumber, roomId };
  };

  // Per RAR-01 (decision #323): the rooms the success modal's
  // override picker may offer. Every ACTIVE room — the modal
  // filters to the booking's current category, and the server
  // enforces the same rule independently.
  const assignableRoomsForOverride = useMemo(
    () =>
      rooms.map((r) => ({
        id: r.id,
        roomNumber: r.roomNumber,
        type: r.type,
        typeLabel: roomTypeLabels[r.type] || r.type,
        isActive: r.isActive !== false
      })),
    [rooms, roomTypeLabels]
  );

  // EXT-01: extend stay handler
  const handleExtendSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBooking || !extendCheckOut) return;

    setExtendIsSubmitting(true);
    try {
      const result = await extendStayBooking({
        bookingId: selectedBooking.id,
        checkOut: extendCheckOut,
        reason: extendReason || "Extend stay"
      });
      if (result.success) {
        // Per RSQ-01 (2026-11-19): same `emailQueued` branch as
        // the move path — an extend fires the same
        // `booking-rescheduled` email, so a failed send must be
        // visible to the desk.
        if (result.data?.emailQueued === false) {
          toast.warning(
            "Email delivery failed",
            "Stay extended, but the guest notification email failed to send. The desk banner lists the failure — resend it from the drawer's email panel."
          );
        } else {
          toast.success("Stay extended", "The guest's check-out date has been updated.");
        }
        const newCheckOutISO = `${extendCheckOut}T00:00:00Z`;
        const newNumNights = Math.max(
          Math.round((new Date(newCheckOutISO).getTime() - new Date(`${selectedBooking.checkIn}T00:00:00Z`).getTime()) / 86400000),
          1
        );
        setSelectedBooking((previous) => previous ? {
          ...previous,
          checkOut: extendCheckOut,
          numNights: newNumNights,
          totalPrice: result.data?.totalPrice ?? previous.totalPrice,
          rateBreakdown: result.data?.rateBreakdown ?? previous.rateBreakdown,
          originalTotalPrice: result.data?.originalTotalPrice ?? previous.originalTotalPrice,
          voucherDiscount: result.data?.voucherDiscount ?? previous.voucherDiscount
        } : null);
        setShowExtendForm(false);
      } else {
        toast.error("Failed to extend stay", result.error || "Please try a different check-out date.");
      }
    } catch (err: any) {
      console.error("Extend stay failed:", err);
      toast.error("Failed to extend stay", err.message || "An unexpected error occurred.");
    } finally {
      setExtendIsSubmitting(false);
    }
  };

  const createSelectedLedgerEntryId = (kind: "payment" | "refund") => {
    if (!selectedBooking) return "";
    if (selectedBooking.reservationId) {
      return doc(collection(
        db,
        "reservations",
        selectedBooking.reservationId,
        kind === "refund" ? "refunds" : "payments"
      )).id;
    }
    return doc(collection(db, "bookings", selectedBooking.id, "payments")).id;
  };

  const getSelectedChargeCollection = () => {
    if (!selectedBooking) return null;
    return selectedBooking.reservationId
      ? collection(db, "reservations", selectedBooking.reservationId, "charges")
      : collection(db, "bookings", selectedBooking.id, "charges");
  };

  const handleAddPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedBooking && paymentAmount) {
      const amount = parseFloat(paymentAmount);
      const paymentId = paymentSubmissionIdRef.current
        || createSelectedLedgerEntryId("payment");
      paymentSubmissionIdRef.current = paymentId;
      setIsRecordingPayment(true);
      let paymentCompleted = false;
      try {
        const result = await addOnsitePayment(selectedBooking.id, paymentId, amount, paymentMethod, paymentNote, paymentTransactionReference || undefined);
        if (result.success) {
          paymentCompleted = true;
          setPaymentAmount("");
          setPaymentNote("");
          setPaymentTransactionReference("");
          toast.success("Payment recorded", `${formatPrice(amount)} via ${getOnsitePaymentMethodLabel(paymentMethod)}`);
        } else {
          toast.error("Failed to record payment", result.error);
        }
      } catch (err: any) {
        toast.error("Failed to record payment", err.message);
      } finally {
        // Keep the same ID after an uncertain/network failure. A manual
        // retry then replays the original server commit instead of creating
        // a second ledger entry. Successful submissions mint a fresh ID.
        if (paymentCompleted) paymentSubmissionIdRef.current = null;
        setIsRecordingPayment(false);
      }
    }
  };

  const handleRefundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBooking || currentUser?.role !== "admin") return;
    const amount = Number(refundAmount);
    if (!Number.isFinite(amount) || amount <= 0 || !refundReason.trim()) {
      toast.warning("Check refund details", "Enter a positive amount and a required refund reason.");
      return;
    }
    // Per CRL-01: client-preallocated refundId for idempotency. Keep the
    // same ID across a retry-after-uncertain-response so the server
    // transaction replays the original commit; mint a fresh one on the
    // next intentional submit so a new refund does not collide with a
    // previous one. The mint uses the Firestore-generated payments doc
    // ID so the ID is server-acceptable under the existing rules shape
    // (no client-side rules allowlist for /payments/{id}).
    const refundId = refundSubmissionIdRef.current
      || createSelectedLedgerEntryId("refund");
    refundSubmissionIdRef.current = refundId;
    setIsRefunding(true);
    let refundCompleted = false;
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const response = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/add-refund`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: token ? `Bearer ${token}` : "" },
        body: JSON.stringify({ bookingId: selectedBooking.id, refundId, amount, method: refundMethod, reason: refundReason.trim() })
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        // 409 means the staff reused an ID for a different refund; clear
        // the held ref so the next submit mints a fresh one, and surface
        // the server's reason verbatim.
        if (response.status === 409) {
          refundSubmissionIdRef.current = null;
        }
        throw new Error(payload.error || "Unable to record refund.");
      }
      refundCompleted = true;
      setRefundAmount("");
      setRefundReason("");
      toast.success("Refund recorded", `${formatPrice(amount)} returned via ${getOnsitePaymentMethodLabel(refundMethod)}.`);
    } catch (error: any) {
      toast.error("Could not record refund", error.message || "Please try again.");
    } finally {
      // Keep the same ID after an uncertain/network failure. A manual
      // retry then replays the original server commit instead of creating
      // a second ledger entry. Successful submissions mint a fresh ID.
      if (refundCompleted) refundSubmissionIdRef.current = null;
      setIsRefunding(false);
    }
  };

  const handleAddChargeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBooking) return;
    const amount = Number(chargeAmount);
    if (!chargeLabel.trim() || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
      toast.warning("Check charge details", "Enter a label and an amount between 0.01 and 1,000,000.");
      return;
    }
    setIsSavingCharge(true);
    try {
      const chargesRef = getSelectedChargeCollection();
      if (!chargesRef) return;
      await addDoc(chargesRef, {
        label: chargeLabel.trim(),
        amount,
        category: chargeCategory,
        note: chargeNote.trim(),
        addedBy: currentUser?.uid || "staff",
        addedAt: serverTimestamp(),
        voidOf: null,
        ...(selectedBooking.reservationId ? { bookingId: selectedBooking.id } : {})
      });
      setChargeLabel("");
      setChargeAmount("");
      setChargeNote("");
      setChargeCategory("other");
      toast.success("Charge added", `${formatPrice(amount)} added to the booking folio.`);
    } catch (error: any) {
      toast.error("Could not add charge", error.message || "Please try again.");
    } finally {
      setIsSavingCharge(false);
    }
  };

  const handleVoidCharge = async (reason: string) => {
    if (!selectedBooking || !chargeToVoid) return;
    try {
      const owner = chargeToVoid.ledgerOwner || (selectedBooking.reservationId ? "reservation" : "booking");
      const ownerId = chargeToVoid.ledgerOwnerId || selectedBooking.reservationId || selectedBooking.id;
      const reversalRef = doc(db, owner === "reservation" ? "reservations" : "bookings", ownerId, "charges", `void-${chargeToVoid.id}`);
      await setDoc(reversalRef, {
        label: `Reversal — ${chargeToVoid.label}`,
        amount: -Math.abs(chargeToVoid.amount),
        category: chargeToVoid.category,
        note: reason.trim(),
        addedBy: currentUser?.uid || "staff",
        addedAt: serverTimestamp(),
        voidOf: chargeToVoid.id,
        ...(owner === "reservation"
          ? { bookingId: chargeToVoid.bookingId || selectedBooking.id }
          : {})
      });
      toast.success("Charge voided", "A reversal entry was added; the original record remains unchanged.");
      setChargeToVoid(null);
    } catch (error: any) {
      toast.error("Could not void charge", error.message || "Please try again.");
    }
  };

  const handleApplyStaffDiscount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBooking || (!staffDiscountType && !staffVoucherCode.trim())) return;
    setIsApplyingStaffDiscount(true);
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const response = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/apply-discount`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: token ? `Bearer ${token}` : "" },
        body: JSON.stringify({
          bookingId: selectedBooking.id,
          discountType: staffDiscountType,
          voucherCode: staffVoucherCode.trim()
        })
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) throw new Error(payload.error || "Unable to apply discount.");
      syncSelectedBooking(payload.data);
      setStaffDiscountType("");
      setStaffVoucherCode("");
      toast.success("Booking repriced", `New total: ${formatPrice(payload.data.totalPrice)}`);
    } catch (error: any) {
      toast.error("Could not apply discount", error.message || "Please check the details and try again.");
    } finally {
      setIsApplyingStaffDiscount(false);
    }
  };

  const [isWalkinSubmitting, setIsWalkinSubmitting] = useState(false);

  const handleWalkinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedFirst = walkinFirstName.trim();
    const trimmedLast = walkinLastName.trim();
    const trimmedEmail = guestEmail.trim();
    const trimmedPhone = guestPhone.trim();
    if (!trimmedFirst || !trimmedLast || !roomNumber) {
      toast.warning(
        "Missing details",
        "Please fill in the guest's first and last name and select an available room."
      );
      return;
    }
    // Per NBS-2026-08-08 (F4, booking-flow audit 2026-08-08):
    // the previous walkin path wrote syntactically-valid
    // placeholder values to Firestore when the desk left
    // the email/phone fields blank
    // (`walkin-${Date.now()}@example.invalid` + the literal
    // string `"n/a"`). The fake email then occupied the
    // field that a later Spark Rewards link / /my-booking
    // lookup / contact-inquiry reply match by email, and
    // a real email entered at check-in never overrode the
    // stored placeholder. Require both fields at submit
    // time so the stored contact is always a real one.
    // The brief is "we'll get the real one at check-in"
    // — the field stays blank, the form refuses to submit
    // until the desk fills it.
    if (!trimmedEmail) {
      toast.warning(
        "Email required",
        "Please enter a valid email for the guest — it's required for the booking confirmation and receipt."
      );
      return;
    }
    if (!trimmedPhone) {
      toast.warning(
        "Phone required",
        "Please enter a phone number for the guest — it's required for check-in coordination."
      );
      return;
    }
    // Per MRB-07 (2026-08-02, per decision #159): every room in the
    // reservation must name a vacant room before the reservation can be
    // created — the server writes all N rooms or none of them.
    if (walkinRoomStays.some((stay) => !stay.roomNumber)) {
      toast.warning(
        "Missing room",
        "Every room in this reservation needs an available room number."
      );
      return;
    }

    const submittedRoomStays = walkinRoomStays;
    setIsWalkinSubmitting(true);
    try {
      const result = await addWalkinBooking({
        // Per NBS-2026-08-08 (F1): the modal-session preallocations
        // of the `bookingId` and `reservationId`. The pair
        // is generated in a `useState` lazy init and reused
        // across retries inside the same modal session, so
        // a retry-after-uncertain-response hits the server's
        // idempotency replay path (same id + same fingerprint
        // → 200 replay) instead of creating a duplicate.
        preallocatedBookingId: walkinPreallocatedBookingId,
        preallocatedReservationId: walkinPreallocatedReservationId,
        staffHoldId: activeStaffHoldId || undefined,
        roomId: rooms.find(r => r.roomNumber === roomNumber)?.id || "",
        roomNumber,
        roomType,
        // Per MRB-07 (2026-08-02, per decision #159): the reservation's
        // full room list. The server treats this as canonical, prices
        // each room against its own type, and writes one booking doc
        // per room under a single reservation header. The top-level
        // room / occupancy fields above still describe the primary
        // room, which the server cross-checks against `rooms[0]`.
        rooms: submittedRoomStays.map((stay) => ({
          roomId: rooms.find((r) => r.roomNumber === stay.roomNumber)?.id || "",
          numAdults: stay.numAdults,
          numChildren: stay.numChildren,
          extraBedCount: stay.extraBedCount
        })),
        firstName: trimmedFirst,
        lastName: trimmedLast,
        reminderSentAt: null,
        // Per NBS-2026-08-08 (F4): the trimmed values are
        // sent as-collected. The empty-string gate above
        // already returned early for the desk who left
        // the field blank, so we never reach this point
        // with a synthetic placeholder.
        guestEmail: trimmedEmail,
        guestPhone: trimmedPhone,
        // Per feat/staff-special-requests-capture (2026-08-21):
        // the staff-captured request from the walk-in modal
        // (front desk types on the guest's behalf at the
        // counter). Truncated at 1000 chars on the client;
        // the WalkinGuestDetailsSchema caps at 1000 too.
        specialRequests: walkinSpecialRequests.trim().slice(0, 1000),
        numGuests,
        // Per EXB-07 (2026-08-01, per decision #155): the
        // walk-in modal now carries the adult/child split
        // + the extra bed count. The server (per CHD-04 +
        // EXB-03) validates `numAdults + numChildren === numGuests`
        // and applies the EXB-03 overflow rule
        // (`requiredExtraBedsFor` helper). The extra-bed count
        // is the desk's choice; absent fields on legacy data
        // hydrate to all-adults (per CHD-04's fallback rule).
        numAdults: walkinNumAdults,
        numChildren: walkinNumChildren,
        extraBedCount: walkinExtraBedCount,
        checkIn: checkInDate,
        checkOut: checkOutDate,
        numNights,
        ratePerNight,
        totalPrice: priceOverride !== "" ? Number(priceOverride) : totalPrice,
        totalPriceOverride: priceOverride !== "" ? Number(priceOverride) : undefined,
        originalTotalPrice: totalPrice,
        discountType: walkinDiscountType,
        discountPct: walkinDiscountType ? 20 : 0,
        discountIdPhotoUrl: null,
        discountVerified: false,
        discountVerifiedBy: null,
        discountRejected: false,
        discountRejectedBy: null,
        discountRejectionReason: "",
        voucherCode: walkinVoucherCode.trim().toUpperCase(),
        ...(walkinPromotionId ? { promotionId: walkinPromotionId } : {}),
        voucherDiscount: 0,
        isCorporate: false,
        corporateCode: "",
        companyName: "",
        // Per feat/special-requests-redirect (2026-08-21):
        // the previous literal "Walk-in registration."
        // placeholder is replaced with an empty string. The
        // Per feat/staff-special-requests-capture (2026-08-21):
        // the staff-captured request (now sourced from the
        // walk-in modal's `walkinSpecialRequests` state —
        // see the `specialRequests:` entry further up in
        // this same payload). The earlier literal-empty
        // hard-code was removed; the same field is now
        // populated from the desk's textarea input on the
        // modal. Back-compat with pre-existing in-flight
        // bookings that already carry a value is preserved
        // (the intercom amber banner still surfaces them).
        status: immediateCheckIn ? "checked-in" : "confirmed",
        paymentMethod: walkinPayment,
        // Per BF-45 (booking-flow audit 2026-06-26):
        // canonical "absent" is `null`, not `""`.
        paymentProofUrl: null,
        // Per H2 (hardening batch 2026-06-26): the admin
        // walkin flow generates a fresh per-booking token
        // on the server. The client just needs to send an
        // empty string placeholder so the type is satisfied;
        // the server overwrites it with the real token.
        lookupToken: "",
        // Per NBS-02 / NBS-07 (2026-07-31): the source is now selected
        // by the desk from the configured list (default "walk-in" for
        // the common case). The note becomes source-derived server-
        // side so a phone / Agoda / Facebook booking no longer ships
        // with a note claiming it was created at the desk.
        source: walkinSource,
        notes: "",
        memberId: null,
        pointsRedeemed: 0,
        pointsRedeemedValue: 0,
        pointsRedeemedBy: null,
        pointsRedeemedAt: null,
        // Per BR-05 (2026-10-13, decision #234): the walk-in
        // modal now writes the rich `breakfastSelections` shape
        // (per-date × per-guest meal entries) + the
        // server-recomputed `breakfastTotal` + the `hasAnyBreakfast`
        // flag (matches the public Step 2 write path per BR-03).
        // The legacy `hasBreakfast` boolean stays `true` when at
        // least one meal is selected (the receipt PDF +
        // registration-form clone still read it). The new
        // `breakfastConfig.ratePerPersonPerNight` field stays
        // populated so older dashboards that surface the line
        // item "Breakfast — ₱X / guest / night" don't render empty.
        // Per BR-08 (decision #238, 2026-10-14): the legacy
        // flat-rate `hasBreakfast: boolean` + `breakfastRate: number`
        // pair is gone — the rich shape
        // `breakfastSelections: Record<key, BreakfastSelectionEntry>`
        // + `breakfastTotal: number` is the single source of truth.
        // The walk-in `WalkinBreakfastGrid` returns both fields; if
        // the desk hasn't picked any meals, the spread is omitted
        // so the doc carries no legacy empty keys.
        ...(walkinBreakfast && walkinBreakfast.breakfastSelections
          && Object.keys(walkinBreakfast.breakfastSelections).length > 0
          ? {
            breakfastSelections: walkinBreakfast.breakfastSelections,
            breakfastTotal: walkinBreakfast.breakfastTotal
          }
          : {}),
        // Per BR-12.1 (2026-10-15, decision #247): the
        // walk-in modal Step 2's other-add-ons grid feeds
        // the rich `otherAddOnSelections` map +
        // `otherAddOnTotal` + `hasAnyOtherAddOns` flag
        // through to the create call. When the desk hasn't
        // picked any add-ons (or the catalog is empty /
        // disabled), the spread is omitted so the doc
        // carries no empty keys.
        ...(walkinOtherAddOns && walkinOtherAddOns.hasAnyOtherAddOns
          ? {
            otherAddOnSelections: walkinOtherAddOns.otherAddOnSelections,
            otherAddOnTotal: walkinOtherAddOns.otherAddOnTotal,
            hasAnyOtherAddOns: true
          }
          : {}),
        guestIdPhotoUrl: null,
        // Per ATR-04 / ATR-07: the walk-in's creator stamp travels as
        // the CALLER's uid (never an email), and the server
        // re-stamps `createdBy` / `createdByName` from the verified
        // staff session — the client value is a convenience, the
        // server value is the truth.
        handledBy: currentUser?.uid || "",
        cancellationReason: "",
        testRunId: walkinTestRunId || null
      });

      if (result.success) {
        setWalkinFirstName("");
        setWalkinLastName("");
        setGuestEmail("");
        setGuestPhone("");
        setPriceOverride("");
        // Per BR-05 / BR-08: reset the rich-shape breakfast
        // state (the legacy `hasBreakfast` reset was
        // retired with the close-out).
        setWalkinBreakfast(null);
        setWalkinBreakfastOverrideReason("");
        // Per BR-12.1: clear the other-add-ons state
        // alongside breakfast so a fresh modal open
        // starts clean.
        setWalkinOtherAddOns(null);
        setWalkinDiscountType("");
        setWalkinVoucherCode("");
        setWalkinPromotionId("");
        setWalkinSpecialRequests("");
        setWalkinTestRunId("");
        // Per NBS-2026-08-08 (F9, booking-flow audit
        // 2026-08-08): the previous reset read
        // `roomTypes[0]?.value || ""` while the room type
        // catalog was still hydrating, which seeded the
        // next stay with `roomType: ""`. The next submit
        // then failed the "Choose an available room" gate
        // with a blank dropdown and no clear next step. The
        // fix mirrors the existing effect at the top of
        // this modal: if the catalog hasn't loaded yet,
        // seed the stay with an empty `roomType` and let
        // the `useEffect` below re-sync it to the first
        // loaded type. The desk sees a blank dropdown that
        // populates on the next paint instead of a
        // permanent empty value.
        setWalkinRoomStays([createWalkinRoomStay("")]);
        // Per NBS-2026-08-08 (F1): rotate the preallocation
        // key so the next modal open generates a fresh
        // `bookingId` + `reservationId` pair. The current
        // pair is bound to the just-committed reservation
        // — reusing it for the next booking would (a)
        // collide with the existing reservation header on
        // the server, and (b) cause a non-idempotent replay
        // to land a second booking under the same id. The
        // rotation is what makes the "book another guest"
        // path safe.
        setWalkinPreallocKey((key) => key + 1);
        setActiveStaffHoldId("");
        setActiveStaffHoldExpiresAt("");
        clearStaffHoldParams();
        // Per BR-09 (2026-10-14): reset the step state
        // on the create-success close path so the
        // next "Create New Booking" opens at Step 1.
        setWalkinStep(1);
        setIsModalOpen(false);
        toast.success(
          submittedRoomStays.length > 1 ? "Reservation created" : "Walk-in booking created",
          submittedRoomStays.length > 1
            ? `${submittedRoomStays.length} rooms (${submittedRoomStays.map((stay) => stay.roomNumber).join(", ")}) for ${trimmedFirst} ${trimmedLast}`
            : `Room ${roomNumber} for ${trimmedFirst} ${trimmedLast}`
        );
      } else {
        toast.error("Failed to create walk-in booking", result.error);
      }
    } catch (err: any) {
      toast.error("Failed to create walk-in booking", err.message);
    } finally {
      setIsWalkinSubmitting(false);
    }
  };

  const selectedBookingFolio = selectedBooking ? getBookingFolio(selectedBooking) : null;

  // Per VPM-01 (decision #322): the drawer's scope money state —
  // the same three numbers the dashboard's pending-payments card
  // works with, computed from the SAME scope (the selected
  // booking + its reservation siblings).
  //
  // `bookingTotal` is the scope's `totalPrice` (the room + the
  // add-ons charged at booking time). `otherAddOnTotal` is the
  // BR-12 "other add-ons" (added ON TOP of `totalPrice` — an
  // airport transfer, a late checkout). `collected` is the folio's
  // canonical collected figure (pending refunds excluded, per
  // `sumCollectedPayments`).
  //
  // The drawer's verify modal used to prefill the FOLIO BALANCE,
  // which for a multi-room reservation is the reservation's
  // balance — a number that does not match the per-room scope the
  // server acts on, and that silently ignored the other add-ons.
  const selectedVerifyScopeMoney = useMemo(() => {
    const bookingTotal = selectedFolioBaseTotal;
    const otherAddOnTotal = selectedFolioOtherAddOnTotal;
    const collected = selectedBookingFolio?.paymentsTotal ?? 0;
    const folioTotal = bookingTotal + otherAddOnTotal + (selectedBookingFolio?.chargesTotal ?? 0) + (selectedBookingFolio?.storeTotal ?? 0);
    return {
      bookingTotal,
      otherAddOnTotal,
      collected,
      folioTotal,
      dueAmount: Math.max(0, folioTotal - collected)
    };
  }, [selectedFolioBaseTotal, selectedFolioOtherAddOnTotal, selectedBookingFolio]);

  // Per FOL-02 (2026-08-06, decision #198): the latest
  // payment reference for the selected booking. The
  // pre-FOL-02 header read `getLatestPaymentReference(booking)`
  // directly, which returned `null` for new bookings
  // because the denormalized `onsitePayments[]` array on
  // the booking doc is empty for new payments (the server's
  // verify / add-payment handlers write to the
  // subcollection, not the array — the array is a
  // pre-MRB-04 relic that was never wired to the new write
  // path). The post-FOL-02 read prefers the live
  // `selectedBookingPayments` state (the subcollection
  // listener's results — the canonical source) and falls
  // back to the booking's persisted array. Pattern matches
  // the `getBookingFolio` helper above (live state when
  // selected, persisted when not). Cheap computation (one
  // linear scan from the end of a small array); no
  // `useMemo` needed but kept for clarity + readability.
  const selectedBookingLatestReference = useMemo(() => {
    if (!selectedBooking) return null;
    if (selectedBookingPayments.length > 0) {
      return getLatestPaymentReference({ onsitePayments: selectedBookingPayments });
    }
    return getLatestPaymentReference(selectedBooking);
  }, [selectedBooking, selectedBookingPayments]);

  const openRecordPaymentForBalance = (balance: number) => {
    setShowRecordPaymentModal(true);
    setPaymentAmount(String(Math.max(0, balance)));
    setPaymentMethod("cash");
    setPaymentTransactionReference("");
    setPaymentNote("");
    setPaymentError(null);
  };

  // Per VPM-01 (decision #322): the single entry point for the
  // drawer's "Verify & Record Payment" flow.
  //
  // The pre-filled amount changed twice here:
  //  1. It used to be the drawer's FOLIO balance, which for a
  //     multi-room reservation is the RESERVATION's balance — so
  //     the desk was shown a number that did not match the
  //     per-room scope the server acts on. It is now the scope's
  //     due amount (the same `dueAmount` the dashboard's card
  //     prefills).
  //  2. While the IDG senior/PWD gate is active the due amount
  //     reads the PRE-discount total, so the staff sees the honest
  //     amount if the ID is later rejected and the booking
  //     re-prices. Same rule as the dashboard.
  const openVerifyPaymentModal = () => {
    if (!selectedBooking) return;
    verifySubmissionIdRef.current = createSelectedLedgerEntryId("payment");
    setShowVerifyPaymentModal(true);
    setVerifyAmount(String(Math.max(0, selectedVerifyScopeMoney.dueAmount)));
    setVerifyMethod(selectedBooking.paymentMethod || "gcash");
    setVerifyReference("");
    setVerifyNote("");
    setVerifyError(null);
    setVerifyPending(false);
  };

  const renderBookingPrimaryAction = () => {
    if (!selectedBooking) return null;

    // Per MRB-16 (2026-12-11): scope-aware sticky footer CTA for multi-room reservations.
    if (selectedReservationContext) {
      const anyProofPending = selectedReservationContext.rooms.some(
        (room) => room.status === "payment-uploaded"
      );
      const anyCollectibleRoom = selectedReservationContext.rooms.some((room) =>
        ["confirmed", "checked-in", "checked-out"].includes(room.status)
      );

      if (isMrbFolioExpanded && anyProofPending) {
        if (mrbReservationTab !== "folio") {
          return (
            <button
              type="button"
              onClick={() => setMrbReservationTab("folio")}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-green-600 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-green-700 active:scale-95"
            >
              Review proof in Reservation Folio
            </button>
          );
        }
        return (
          <button
            type="button"
            onClick={openVerifyPaymentModal}
            disabled={selectedVerifyScopeIdgBlocked}
            aria-disabled={selectedVerifyScopeIdgBlocked}
            title={
              selectedVerifyScopeIdgBlocked
                ? "Verify the senior/PWD ID in the affected room's Check-in tab before verifying payment"
                : "Verify the uploaded proof and record the payment"
            }
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-green-600 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-green-700 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ShieldCheck size={15} aria-hidden="true" />
            Verify & Record Payment
          </button>
        );
      }

      if (
        isMrbFolioExpanded &&
        mrbReservationTab === "folio" &&
        anyCollectibleRoom &&
        selectedBookingFolio &&
        selectedBookingFolio.balance > 0
      ) {
        return (
          <button
            type="button"
            onClick={() => openRecordPaymentForBalance(selectedBookingFolio.balance)}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
          >
            <CreditCard size={15} aria-hidden="true" />
            Collect reservation balance ({formatPrice(selectedBookingFolio.balance)})
          </button>
        );
      }

      if (selectedBooking.status === "pending") {
        return (
          <button
            type="button"
            onClick={() => handleStatusTransition("confirmed")}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-green-600 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-green-700 active:scale-95"
          >
            Confirm Room {selectedBooking.roomNumber}
          </button>
        );
      }

      if (selectedBooking.status === "payment-uploaded") {
        return (
          <button
            type="button"
            onClick={() => {
              setIsMrbFolioExpanded(true);
              setMrbReservationTab("folio");
            }}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-green-600 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-green-700 active:scale-95"
          >
            Expand Folio to verify payment
          </button>
        );
      }

      if (selectedBooking.status === "payment-confirmed") {
        return (
          <button
            type="button"
            onClick={() => setShowConfirmBooking(true)}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
          >
            Confirm Room {selectedBooking.roomNumber}
          </button>
        );
      }

      if (selectedBooking.status === "confirmed") {
        return (
          <button
            type="button"
            onClick={() => setShowConfirmCheckIn(true)}
            disabled={!selectedBookingCheckInReadiness?.ready}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95 disabled:bg-gray-300 disabled:text-gray-500 disabled:shadow-none disabled:active:scale-100"
          >
            {selectedBookingCheckInReadiness?.ready
              ? `Check in Room ${selectedBooking.roomNumber}`
              : "Complete check-in requirements"}
          </button>
        );
      }

      if (selectedBooking.status === "checked-in") {
        return (
          <button
            type="button"
            onClick={() => {
              setUnpaidCheckoutReason("");
              setUnpaidCheckoutError(null);
              setUnpaidCheckoutBlocked(false);
              setUnpaidCheckoutBlockMessage("");
              setShowConfirmCheckOut(true);
            }}
            className={`inline-flex min-h-[44px] w-full items-center justify-center rounded-lg px-4 text-xs font-bold text-white shadow-sm transition active:scale-95 ${
              selectedBookingFolio && selectedBookingFolio.balance > 0
                ? "bg-orange-600 hover:bg-orange-700"
                : "bg-gray-900 hover:bg-black"
            }`}
          >
            {selectedBookingFolio && selectedBookingFolio.balance > 0
              ? `Check out Room ${selectedBooking.roomNumber} — ${formatPrice(selectedBookingFolio.balance)} due`
              : `Check out Room ${selectedBooking.roomNumber}`}
          </button>
        );
      }

      return null;
    }

    if (selectedBooking.status === "pending") {
      return (
        <button
          type="button"
          onClick={() => handleStatusTransition("confirmed")}
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-green-600 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-green-700 active:scale-95"
        >
          Confirm pay-at-hotel booking
          {renderActionScope("room")}
        </button>
      );
    }

    if (selectedBooking.status === "payment-uploaded") {
      return (
        <button
          type="button"
          onClick={() => setActiveBookingSection("folio")}
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-green-600 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-green-700 active:scale-95"
        >
          Review proof in Folio
          {renderActionScope("reservation")}
        </button>
      );
    }

    if (selectedBooking.status === "payment-confirmed") {
      return (
        <button
          type="button"
          onClick={() => setShowConfirmBooking(true)}
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
        >
          Confirm booking
          {renderActionScope("room")}
        </button>
      );
    }

    if (
      activeBookingSection === "folio" &&
      ["confirmed", "checked-in", "checked-out"].includes(selectedBooking.status) &&
      selectedBookingFolio &&
      selectedBookingFolio.balance > 0
    ) {
      return (
        <button
          type="button"
          onClick={() => openRecordPaymentForBalance(selectedBookingFolio.balance)}
          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
        >
          <CreditCard size={15} aria-hidden="true" />
          Collect {formatPrice(selectedBookingFolio.balance)}
          {renderActionScope("reservation")}
        </button>
      );
    }

    if (selectedBooking.status === "confirmed") {
      return (
        <button
          type="button"
          onClick={() => setShowConfirmCheckIn(true)}
          disabled={!selectedBookingCheckInReadiness?.ready}
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95 disabled:bg-gray-300 disabled:text-gray-500 disabled:shadow-none disabled:active:scale-100"
        >
          {/* Per Decision #338 (2026-11-22): the CTA no longer says
              "Verify guest ID" — the guest ID PHOTO is optional now.
              Per Decision #344 (2026-11-25) EVERY guest record is
              optional, so the gate now refuses on the booking STATUS
              only — and this button only renders for a `confirmed`
              booking, which is always eligible. The CTA is
              "Check in guest", full stop. */}
          {selectedBookingCheckInReadiness?.ready ? "Check in guest" : "Complete check-in requirements"}
          {renderActionScope("room")}
        </button>
      );
    }

    if (selectedBooking.status === "checked-in") {
      return (
        <button
          type="button"
          // Per CLS-01 (2026-08-09, decision #208): the
          // check-out button always opens the unified
          // confirmation modal. The modal decides
          // whether to render the UCO-02/03 reason form
          // inline (balance > 0) or just a folio summary
          // (balance = 0) — so the desk sees one consistent
          // "check out" flow regardless of balance. The
          // pre-CLS-01 split path (modal-only-if-balance-due
          // + naked transition for zero-balance) is gone.
          onClick={() => {
            setUnpaidCheckoutReason("");
            setUnpaidCheckoutError(null);
            setUnpaidCheckoutBlocked(false);
            setUnpaidCheckoutBlockMessage("");
            setShowConfirmCheckOut(true);
          }}
          className={`inline-flex min-h-[44px] w-full items-center justify-center rounded-lg px-4 text-xs font-bold text-white shadow-sm transition active:scale-95 ${
            selectedBookingFolio && selectedBookingFolio.balance > 0
              ? "bg-orange-600 hover:bg-orange-700"
              : "bg-gray-900 hover:bg-black"
          }`}
        >
          {selectedBookingFolio && selectedBookingFolio.balance > 0
            ? `Check out — ${formatPrice(selectedBookingFolio.balance)} due`
            : "Review folio & check out"}
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={printBookingReceiptPDF}
        className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
      >
        <FileText size={15} aria-hidden="true" />
        View / print receipt
      </button>
    );
  };

  const activeQuickView = activeMainTab === "bookings" ? bookingQuickView : storeQuickView;
  const totalCount = activeMainTab === "bookings" ? bookings.length : storeOrders.length;
  const resultCount = activeMainTab === "bookings" ? filteredRows.length : filteredOrders.length;

  // Shared quick-view definitions for rendering chips
  const bookingQuickViews: { id: BookingQuickView; label: string; desc: string }[] = [
    { id: "all", label: "All bookings", desc: "All reservations" },
    { id: "needs-attention", label: "Needs attention", desc: "Actionable records" },
    { id: "pending-edits", label: "Pending edits", desc: "Awaiting admin approval" },
    { id: "arrivals-today", label: "Arrivals today", desc: "Checking in today" },
    { id: "departures-today", label: "Departures today", desc: "Checking out today" },
    { id: "in-house", label: "In house", desc: "Currently checked in" },
    { id: "upcoming", label: "Upcoming", desc: "Future arrivals" },
    { id: "balance-due", label: "Balance due", desc: "Outstanding folio" },
    { id: "cancelled", label: "Cancelled", desc: "Cancelled reservations" }
  ];

  const storeQuickViews: { id: StoreQuickView; label: string; desc: string }[] = [
    { id: "all", label: "All orders", desc: "All store orders" },
    { id: "needs-action", label: "Needs action", desc: "Requires attention" },
    { id: "placed", label: "Placed", desc: "Awaiting confirmation" },
    { id: "preparing", label: "Preparing", desc: "Confirmed, in progress" },
    { id: "out-for-delivery", label: "Out for delivery", desc: "On the way" },
    { id: "delivered-today", label: "Delivered today", desc: "Completed today" },
    { id: "add-to-bill", label: "Add to room bill", desc: "Not yet billed" },
    { id: "payment-pending", label: "Payment pending", desc: "Proof uploaded" },
    { id: "cancelled", label: "Cancelled", desc: "Cancelled orders" }
  ];

  const quickViewCount = (qvId: string, tab: "bookings" | "store"): number => {
    if (tab === "bookings") {
      return qvId === "all" ? bookings.length : bookings.filter((b) => bookingQuickViewPredicate(b, qvId as BookingQuickView)).length;
    }
    return qvId === "all" ? storeOrders.length : storeOrders.filter((o) => storeQuickViewPredicate(o, qvId as StoreQuickView)).length;
  };

  // FSO-02: Build active chips from current filter state
  interface Chip { id: string; label: string; onRemove: () => void; }
  const activeChips: Chip[] = [];
  if (activeMainTab === "bookings") {
    if (bookingQuickView !== "all") {
      const def = bookingQuickViews.find((q) => q.id === bookingQuickView);
      activeChips.push({ id: `qv-${bookingQuickView}`, label: def?.label || bookingQuickView, onRemove: () => setBookingQuickView("all") });
    }
    if (bookingSearch) {
      activeChips.push({ id: "search", label: `Search: "${bookingSearch}"`, onRemove: () => setBookingSearch("") });
    }
    if (bookingStatusFilter !== "all") {
      // Per FSO-13 (2026-11-23): the chip reads the SAME label the
      // dropdown shows ("Checked in"), not the raw URL value.
      const statusLabel =
        BOOKING_STATUS_FILTER_LABELS[bookingStatusFilter] || bookingStatusFilter;
      activeChips.push({ id: "status", label: `Status: ${statusLabel}`, onRemove: () => setBookingStatusFilter("all") });
    }
    if (bPayState) activeChips.push({ id: "bPayState", label: `Payment: ${bPayState}`, onRemove: () => setBPayState("") });
    if (bPaymentMethod) activeChips.push({ id: "bPaymentMethod", label: `Method: ${bPaymentMethod}`, onRemove: () => setBPaymentMethod("") });
    if (bRoom) activeChips.push({ id: "bRoom", label: `Room: ${bRoom}`, onRemove: () => setBRoom("") });
    if (bRoomType) activeChips.push({ id: "bRoomType", label: `Type: ${bRoomType}`, onRemove: () => setBRoomType("") });
    if (bSource) {
      // Render the configured label, not the raw key, per NBS-09.
      const sourceLabel = (bookingSources || []).find((s) => s.source === bSource)?.label || bSource;
      activeChips.push({ id: "bSource", label: `Source: ${sourceLabel}`, onRemove: () => setBSource("") });
    }
    if (bCorp) activeChips.push({ id: "bCorp", label: bCorp === "yes" ? "Corporate" : "Non-corporate", onRemove: () => setBCorp("") });
    if (bDiscount) activeChips.push({ id: "bDiscount", label: bDiscount === "yes" ? "With discount" : "No discount", onRemove: () => setBDiscount("") });
    if (bDateFrom || bDateTo) activeChips.push({ id: "bDate", label: `Dates: ${bDateFrom || "any"} – ${bDateTo || "any"}`, onRemove: () => writeParams({ bdf: null, bdt: null }) });
  } else {
    if (storeQuickView !== "all") {
      const def = storeQuickViews.find((q) => q.id === storeQuickView);
      activeChips.push({ id: `qv-${storeQuickView}`, label: def?.label || storeQuickView, onRemove: () => setStoreQuickView("all") });
    }
    if (storeSearch) {
      activeChips.push({ id: "search", label: `Search: "${storeSearch}"`, onRemove: () => setStoreSearch("") });
    }
    if (storeStatusFilter !== "all") {
      const storeStatusLabel =
        STORE_ORDER_STATUS_FILTER_OPTIONS.find((o) => o.value === storeStatusFilter)?.label ||
        storeStatusFilter;
      activeChips.push({ id: "status", label: `Status: ${storeStatusLabel}`, onRemove: () => setStoreStatusFilter("all") });
    }
    if (sRoom) activeChips.push({ id: "sRoom", label: `Room: ${sRoom}`, onRemove: () => setSRoom("") });
    if (sPaymentMethod) activeChips.push({ id: "sPaymentMethod", label: `Method: ${sPaymentMethod}`, onRemove: () => setSPaymentMethod("") });
    if (sBilling) activeChips.push({ id: "sBilling", label: sBilling === "direct" ? "Direct pay" : "Add to bill", onRemove: () => setSBilling("") });
    if (sBilled) activeChips.push({ id: "sBilled", label: sBilled === "billed" ? "Billed" : "Unbilled", onRemove: () => setSBilled("") });
    if (sPayProof) activeChips.push({ id: "sPayProof", label: `Proof: ${sPayProof}`, onRemove: () => setSPayProof("") });
    if (sDateFrom || sDateTo) activeChips.push({ id: "sDate", label: `Dates: ${sDateFrom || "any"} – ${sDateTo || "any"}`, onRemove: () => writeParams({ sdf: null, sdt: null }) });
  }

  const advancedCount = activeMainTab === "bookings"
    ? [bookingStatusFilter !== "all" ? bookingStatusFilter : "", bPayState, bPaymentMethod, bRoom, bRoomType, bSource, bCorp, bDiscount, bDateFrom || bDateTo ? "dates" : ""].filter(Boolean).length
    : [storeStatusFilter !== "all" ? storeStatusFilter : "", sRoom, sPaymentMethod, sBilling, sBilled, sPayProof, sDateFrom || sDateTo ? "dates" : ""].filter(Boolean).length;

  const currentQVs = activeMainTab === "bookings" ? bookingQuickViews : storeQuickViews;
  const setQV = activeMainTab === "bookings" ? setBookingQuickView : setStoreQuickView;

  const activeStoreOrderCount = useMemo(
    () => storeOrders.filter((o) => (
      o.status === "placed" || o.status === "confirmed" || o.status === "out-for-delivery"
    )).length,
    [storeOrders]
  );

  // Keep MRB parent + expanded child rows atomic across pagination boundaries
  // so expanding a reservation never splits its rooms across two pages or
  // changes the top-level entry count.
  const bookingPaginationGroups = useMemo(() => {
    const groups: Array<{ parent: BookingListRow; children: BookingListRow[] }> = [];
    for (const row of groupedRows) {
      if (row.listRowKind === "roomStay" && groups.length > 0) {
        groups[groups.length - 1].children.push(row);
      } else {
        groups.push({ parent: row, children: [] });
      }
    }
    return groups;
  }, [groupedRows]);

  // Reset pagination when the filtered set shrinks or changes
  const bookingTotalPages = Math.max(1, Math.ceil(bookingPaginationGroups.length / pageSize));
  const safeBookingPage = Math.min(bookingPage, bookingTotalPages);
  const paginatedBookingRows = useMemo(
    () =>
      bookingPaginationGroups
        .slice((safeBookingPage - 1) * pageSize, safeBookingPage * pageSize)
        .flatMap((entry) => [entry.parent, ...entry.children]),
    [bookingPaginationGroups, safeBookingPage, pageSize]
  );

  const storeTotalPages = Math.max(1, Math.ceil(filteredOrders.length / pageSize));
  const safeStorePage = Math.min(storePage, storeTotalPages);
  const paginatedStoreOrders = useMemo(
    () => filteredOrders.slice((safeStorePage - 1) * pageSize, safeStorePage * pageSize),
    [filteredOrders, safeStorePage, pageSize]
  );

  const handleExportFilteredCsv = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    if (activeMainTab === "bookings") {
      const flatBookings = groupedRows.filter((r) => r.listRowKind !== "reservation");
      const csv = buildBookingsCsv(flatBookings);
      triggerCsvDownload(csv, `bookings-${stamp}.csv`);
      toast.success("CSV exported", `Downloaded ${flatBookings.length} booking${flatBookings.length === 1 ? "" : "s"}.`);
    } else {
      const csv = buildStoreOrdersCsv(filteredOrders);
      triggerCsvDownload(csv, `store-orders-${stamp}.csv`);
      toast.success("CSV exported", `Downloaded ${filteredOrders.length} store order${filteredOrders.length === 1 ? "" : "s"}.`);
    }
  };

  return (
    <>
      <div className="space-y-8 font-body">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-heading text-3xl text-gray-950 lowercase font-medium">bookings & store orders</h1>
          <p className="text-xs text-gray-500 mt-1">Review active room check-ins, record onsite charges, and process walk-ins and minibar deliveries.</p>
        </div>
        {testRuns.filter(r => r.status === "active").length > 0 && (
          <div className="col-span-full rounded-lg bg-amber-50 border border-amber-300 px-4 py-3 text-xs text-amber-900 flex items-center gap-2.5">
            <FlaskConical size={14} className="shrink-0" />
            <span>
              {/* Per ETR-23 (2026-11-19): the banner now states the
                  AUTO-TAG rule, not just the fact that badges exist.
                  Before this, the banner said "Test data is tagged with
                  TEST badges" while the default walk-in dropdown said
                  "Live data (not a test)" — so the desk had no way to
                  know that a booking created during the run was, in
                  fact, tagged automatically. */}
              <strong>Active test run.</strong>{" "}
              Every booking and store order created right now is tagged{" "}
              <strong>TEST DATA</strong> automatically — it will be
              listed in this run&apos;s cleanup manifest and deleted
              when the run is cleaned up. Close the run before a real
              guest books.
            </span>
          </div>
        )}
        {activeMainTab === "bookings" && (
          <button
            onClick={() => {
              setPriceOverride("");
              // Per MRB-07 (2026-08-02, per decision #159): open on a
              // single room stay, preselected to the first vacant room
              // of the default type — the common single-room case is
              // still one click away.
              const defaultType = roomTypes[0]?.value || "";
              const firstFree = rooms.find(
                (r) => r.type === defaultType && r.status === "available"
              );
              setWalkinRoomStays([
                { ...createWalkinRoomStay(defaultType), roomNumber: firstFree?.roomNumber || "" }
              ]);
              setIsModalOpen(true);
            }}
            className="min-h-[44px] px-5 inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary hover:bg-primary-dark active:scale-[0.98] text-sm font-semibold text-white shadow-sm transition"
          >
            <Plus size={16} />
            New Booking
          </button>
        )}
        {activeMainTab === "store" && (
          <button
            type="button"
            data-testid="new-store-order-btn"
            onClick={() => {
              setCreateStoreOrderBooking(null);
              setShowCreateStoreOrderModal(true);
            }}
            className="min-h-[44px] px-5 inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary hover:bg-primary-dark active:scale-[0.98] text-sm font-semibold text-white shadow-sm transition"
          >
            <Plus size={16} />
            New Store Order
          </button>
        )}
      </header>

      {/* FSO-01: Main navigation tabs */}
      <div className="flex gap-2 border-b border-gray-200 pb-3">
        <button
          type="button"
          data-testid="tab-room-reservations"
          onClick={() => setActiveMainTab("bookings")}
          className={`min-h-[44px] px-4 py-1.5 rounded-lg text-xs font-bold transition ${
            activeMainTab === "bookings"
              ? "bg-primary text-white shadow-sm"
              : "text-gray-650 hover:bg-gray-150 hover:text-gray-900"
          }`}
        >
          Room Reservations
        </button>
        <button
          type="button"
          data-testid="tab-store-orders"
          onClick={() => setActiveMainTab("store")}
          className={`min-h-[44px] px-4 py-1.5 rounded-lg text-xs font-bold transition inline-flex items-center gap-1.5 ${
            activeMainTab === "store"
              ? "bg-primary text-white shadow-sm"
              : "text-gray-650 hover:bg-gray-150 hover:text-gray-900"
          }`}
        >
          <ShoppingBag size={14} />
          Spark Essentials Orders
          {activeStoreOrderCount > 0 && (
            <span
              data-testid="store-orders-tab-badge"
              className={`ml-0.5 inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                activeMainTab === "store"
                  ? "bg-white/25 text-white"
                  : "bg-amber-100 text-amber-800"
              }`}
            >
              {activeStoreOrderCount}
            </span>
          )}
        </button>
      </div>

      {/* FSO-01/06/10: Quick-view chips (horizontally scrollable on mobile, compact on desktop) */}
      <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
        <div className="flex items-center gap-1.5 pb-1 sm:flex-wrap sm:pb-0" role="tablist" aria-label="Quick views">
          {currentQVs.map((qv) => {
            const active = activeQuickView === qv.id;
            const count = quickViewCount(qv.id, activeMainTab);
            return (
              <button
                key={qv.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => (setQV as (v: any) => void)(qv.id)}
                className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition sm:shrink ${
                  active
                    ? "bg-primary text-white shadow-sm"
                    : "bg-gray-100 text-gray-650 hover:bg-gray-200 hover:text-gray-900"
                }`}
              >
                <span className="truncate">{qv.label}</span>
                <span className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1 py-0 text-[10px] font-bold leading-tight ${
                  active ? "bg-white/20 text-white" : "bg-gray-200 text-gray-600"
                }`}>{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* FSO-01/02/08/15: Toolbar — search, filters button, result count, clear all */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <input
            type="text"
            placeholder={activeMainTab === "bookings" ? "Search by guest, ref, room, email, payment ref..." : "Search by guest, ref, room, item, booking ref..."}
            value={activeMainTab === "bookings" ? bookingSearch : storeSearch}
            onChange={(e) => { const v = e.target.value; if (activeMainTab === "bookings") setBookingSearch(v); else setStoreSearch(v); }}
            className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-gray-50/50 py-2 pl-9 pr-3 text-sm outline-none transition focus:border-primary focus:bg-white"
          />
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="hidden text-xs text-gray-500 sm:inline">
            {resultCount === totalCount
              ? `${totalCount} records`
              : `${resultCount} of ${totalCount}`}
          </span>
          {advancedCount > 0 && (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary-dark">
              {advancedCount} active filters
            </span>
          )}
          {/* Per FSO-13 (2026-11-23): the LIFECYCLE status filter.
              Per `ADMIN-MOBILE.md §Filter / search bar` the desktop
              toolbar is "search input + status dropdown"; on mobile
              the same control lives inside the Filters panel (it is
              rendered there too), so the dropdown is desktop/tablet
              only. Both controls write the SAME `bs` / `ss` URL
              parameter, so they can never disagree. */}
          <label className="hidden sm:block">
            <span className="sr-only">
              {activeMainTab === "bookings" ? "Booking status" : "Order status"}
            </span>
            <select
              value={activeMainTab === "bookings" ? bookingStatusFilter : storeStatusFilter}
              onChange={(e) => {
                const v = e.target.value;
                if (activeMainTab === "bookings") setBookingStatusFilter(v);
                else setStoreStatusFilter(v);
              }}
              className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-2 text-xs font-semibold text-gray-700 outline-none transition hover:bg-gray-50 focus:border-primary"
            >
              <option value="all">
                {activeMainTab === "bookings" ? "All statuses" : "All statuses"}
              </option>
              {(activeMainTab === "bookings"
                ? BOOKING_STATUS_FILTER_OPTIONS
                : STORE_ORDER_STATUS_FILTER_OPTIONS
              ).map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => { if (activeMainTab === "bookings") setShowBookingFilters(true); else setShowStoreFilters(true); }}
            className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50"
          >
            {activeMainTab === "bookings" ? "Filters" : "Filters"}
            {advancedCount > 0 && ` (${advancedCount})`}
          </button>
          <button
            type="button"
            data-testid="export-filtered-csv-btn"
            onClick={handleExportFilteredCsv}
            className="min-h-[44px] inline-flex items-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50"
          >
            <Download size={14} aria-hidden="true" />
            Export CSV
          </button>
          <button
            type="button"
            data-testid="print-list-btn"
            onClick={() => window.print()}
            className="hidden sm:inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50"
          >
            <Printer size={14} aria-hidden="true" />
            Print
          </button>
          <button
            type="button"
            // Per FSO-13 (2026-11-23): ONE `writeParams` call per tab.
            // N calls inside one handler each rebuilt the query string
            // from the SAME stale snapshot, so the last one won and
            // every other filter stayed exactly where it was.
            onClick={() => {
              if (activeMainTab === "bookings") clearBookingFilters();
              else clearStoreFilters();
            }}
            disabled={activeChips.length === 0}
            className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40"
          >
            Clear all
          </button>
        </div>
      </div>

      {/* FSO-02: Active chips row */}
      {activeChips.length > 0 && (
        <div className="-mt-1 flex flex-wrap items-center gap-1.5">
          {activeChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={chip.onRemove}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-primary/10 px-3 text-[10px] font-bold uppercase tracking-wider text-primary-dark hover:bg-primary/20"
            >
              {chip.label} <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}

      {/* FSO-08/15: Booking advanced filters panel */}
      {showBookingFilters && (
        <div className="relative">
          <div className="absolute left-0 right-0 z-20 rounded-xl border border-gray-200 bg-white p-5 shadow-lg">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Advanced filters — bookings</h3>
              <button type="button" onClick={() => setShowBookingFilters(false)} className="min-h-[36px] rounded-lg border border-gray-250 px-3 text-xs font-semibold text-gray-600 hover:bg-gray-50">Close</button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {/* Per FSO-13 (2026-11-23): the lifecycle status filter is
                  in the panel too, so the desk can reach it on mobile
                  (where the toolbar dropdown is hidden). Same `bs`
                  parameter as the toolbar dropdown. */}
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Booking status
                <select value={bookingStatusFilter} onChange={(e) => setBookingStatusFilter(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="all">All statuses</option>
                  {BOOKING_STATUS_FILTER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Date basis
                <select value={bDateBasis} onChange={(e) => setBDateBasis(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="stay">Stay overlap</option>
                  <option value="arrival">Arrival date</option>
                  <option value="departure">Departure date</option>
                  <option value="created">Booking created</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                From
                <input type="date" value={bDateFrom} onChange={(e) => setBDateFrom(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs" />
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                To
                <input type="date" value={bDateTo} onChange={(e) => setBDateTo(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs" />
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Payment state
                <select value={bPayState} onChange={(e) => setBPayState(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  <option value="unpaid">Unpaid</option>
                  <option value="partial">Partially paid</option>
                  <option value="paid">Fully paid</option>
                  <option value="overpaid">Overpaid</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Payment method
                <select value={bPaymentMethod} onChange={(e) => setBPaymentMethod(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  {onsitePaymentMethodOptions.map((m: any) => <option key={m.method} value={m.method}>{m.label || m.method}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Room
                <select value={bRoom} onChange={(e) => setBRoom(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  {rooms.map((r: any) => <option key={r.id} value={r.roomNumber}>{r.roomNumber}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Room type
                <select value={bRoomType} onChange={(e) => setBRoomType(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  {roomTypes.map((rt: any) => <option key={rt.id} value={rt.id}>{rt.name || rt.id}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Source / channel
                <select value={bSource} onChange={(e) => setBSource(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  {(bookingSources || []).map((s) => (
                    <option key={s.source} value={s.source}>{s.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Corporate
                <select value={bCorp} onChange={(e) => setBCorp(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  <option value="yes">Corporate</option>
                  <option value="no">Non-corporate</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Discount / Voucher
                <select value={bDiscount} onChange={(e) => setBDiscount(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  <option value="yes">Has discount or voucher</option>
                  <option value="no">No discount or voucher</option>
                </select>
              </label>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-gray-100 pt-3">
              <button type="button" onClick={clearBookingAdvancedFilters} className="min-h-[36px] rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-600 hover:bg-gray-50">Clear all</button>
              <button type="button" onClick={() => setShowBookingFilters(false)} className="min-h-[36px] rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark">Apply filters</button>
            </div>
          </div>
        </div>
      )}

      {/* FSO-12/15: Store advanced filters panel */}
      {showStoreFilters && (
        <div className="relative">
          <div className="absolute left-0 right-0 z-20 rounded-xl border border-gray-200 bg-white p-5 shadow-lg">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Advanced filters — store orders</h3>
              <button type="button" onClick={() => setShowStoreFilters(false)} className="min-h-[36px] rounded-lg border border-gray-250 px-3 text-xs font-semibold text-gray-600 hover:bg-gray-50">Close</button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {/* Per FSO-13 (2026-11-23): the order-status filter, same
                  `ss` parameter as the toolbar dropdown. */}
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Order status
                <select value={storeStatusFilter} onChange={(e) => setStoreStatusFilter(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="all">All statuses</option>
                  {STORE_ORDER_STATUS_FILTER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                From
                <input type="date" value={sDateFrom} onChange={(e) => setSDateFrom(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs" />
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                To
                <input type="date" value={sDateTo} onChange={(e) => setSDateTo(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs" />
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Room
                <select value={sRoom} onChange={(e) => setSRoom(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  {rooms.map((r: any) => <option key={r.id} value={r.roomNumber}>{r.roomNumber}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Payment method
                <select value={sPaymentMethod} onChange={(e) => setSPaymentMethod(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  {onsitePaymentMethodOptions.map((m: any) => <option key={m.method} value={m.method}>{m.label || m.method}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Billing type
                <select value={sBilling} onChange={(e) => setSBilling(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  <option value="direct">Direct pay</option>
                  <option value="add-to-bill">Add to room bill</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Billed state
                <select value={sBilled} onChange={(e) => setSBilled(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  <option value="billed">Billed to room</option>
                  <option value="unbilled">Not yet billed</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                Payment proof
                <select value={sPayProof} onChange={(e) => setSPayProof(e.target.value)} className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs">
                  <option value="">Any</option>
                  <option value="uploaded">Uploaded</option>
                  <option value="verified">Verified</option>
                </select>
              </label>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-gray-100 pt-3">
              <button type="button" onClick={clearStoreAdvancedFilters} className="min-h-[36px] rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-600 hover:bg-gray-50">Clear all</button>
              <button type="button" onClick={() => setShowStoreFilters(false)} className="min-h-[36px] rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark">Apply filters</button>
            </div>
          </div>
        </div>
      )}

      {activeMainTab === "bookings" ? (
        <>
          <DataTable
            columns={columns}
            rows={paginatedBookingRows}
            onRowClick={handleRowClick}
            renderMobileCard={renderBookingCard}
            // Per MRB-07 (2026-08-02, per decision #159): nest the
            // room stays under their reservation row.
            rowVariant={(row) =>
              row.listRowKind === "reservation"
                ? "parent"
                : row.listRowKind === "roomStay"
                  ? "child"
                  : undefined
            }
            emptyMessage="No bookings match the current filters."
          />
          {groupedRows.length > 0 && (
            <div
              data-testid="table-pagination"
              className="flex flex-col gap-3 rounded-card border border-gray-200 bg-white px-4 py-3 text-xs text-gray-600 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-center gap-3">
                <span>
                  Showing {(safeBookingPage - 1) * pageSize + 1}–{Math.min(safeBookingPage * pageSize, bookingPaginationGroups.length)} of {bookingPaginationGroups.length}
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span className="text-gray-400">Per page</span>
                  <select
                    aria-label="Rows per page"
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setBookingPage(1);
                      setStorePage(1);
                    }}
                    className="min-h-[36px] rounded border border-gray-250 bg-white px-2 text-xs font-semibold text-gray-700"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safeBookingPage <= 1}
                  onClick={() => setBookingPage((p) => Math.max(1, p - 1))}
                  className="min-h-[44px] inline-flex items-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                  Prev
                </button>
                <span className="font-semibold text-gray-700">
                  Page {safeBookingPage} of {bookingTotalPages}
                </span>
                <button
                  type="button"
                  disabled={safeBookingPage >= bookingTotalPages}
                  onClick={() => setBookingPage((p) => Math.min(bookingTotalPages, p + 1))}
                  className="min-h-[44px] inline-flex items-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                >
                  Next
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <DataTable
            columns={storeColumns}
            rows={paginatedStoreOrders}
            onRowClick={handleOrderRowClick}
            renderMobileCard={renderOrderCard}
            emptyMessage="No orders match the current filters."
          />
          {filteredOrders.length > 0 && (
            <div
              data-testid="table-pagination"
              className="flex flex-col gap-3 rounded-card border border-gray-200 bg-white px-4 py-3 text-xs text-gray-600 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-center gap-3">
                <span>
                  Showing {(safeStorePage - 1) * pageSize + 1}–{Math.min(safeStorePage * pageSize, filteredOrders.length)} of {filteredOrders.length}
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span className="text-gray-400">Per page</span>
                  <select
                    aria-label="Rows per page"
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setBookingPage(1);
                      setStorePage(1);
                    }}
                    className="min-h-[36px] rounded border border-gray-250 bg-white px-2 text-xs font-semibold text-gray-700"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safeStorePage <= 1}
                  onClick={() => setStorePage((p) => Math.max(1, p - 1))}
                  className="min-h-[44px] inline-flex items-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                  Prev
                </button>
                <span className="font-semibold text-gray-700">
                  Page {safeStorePage} of {storeTotalPages}
                </span>
                <button
                  type="button"
                  disabled={safeStorePage >= storeTotalPages}
                  onClick={() => setStorePage((p) => Math.min(storeTotalPages, p + 1))}
                  className="min-h-[44px] inline-flex items-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                >
                  Next
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      </div>

      {/* Booking Detail Drawer (D-01) */}
      <Drawer
        title={
          selectedBooking
            ? selectedReservationContext
              ? `Reservation ${selectedReservationContext.reservationRef || selectedBooking.bookingRef}`
              : `Booking ${selectedBooking.bookingRef}`
            : ""
        }
        headerMeta={
          selectedBooking ? (() => {
            const refToCopy = selectedReservationContext
              ? (selectedReservationContext.reservationRef || selectedBooking.bookingRef)
              : selectedBooking.bookingRef;
            const handleCopyDrawerRef = () => {
              if (!refToCopy || typeof navigator === "undefined" || !navigator.clipboard) return;
              void navigator.clipboard.writeText(refToCopy).then(() => {
                setCopiedDrawerRef(true);
                window.setTimeout(() => setCopiedDrawerRef(false), 1800);
              }).catch(() => undefined);
            };
            if (selectedReservationContext) {
              const rooms = selectedReservationContext.rooms;
              const activeRooms = rooms.filter((r) => r.status !== "cancelled");
              const cancelledCount = rooms.length - activeRooms.length;
              const uniqueActiveStatuses = Array.from(new Set(activeRooms.map((r) => r.status)));
              const aggregateStatus = uniqueActiveStatuses.length === 1
                ? uniqueActiveStatuses[0]
                : activeRooms.length === 0
                  ? "cancelled"
                  : null;
              const isMrbTestData = rooms.some((r) => Boolean((r as any).isTestData));
              return (
                <>
                  {refToCopy && (
                    <button
                      type="button"
                      data-testid="copy-booking-ref-btn"
                      onClick={handleCopyDrawerRef}
                      title={copiedDrawerRef ? "Copied" : `Copy ${refToCopy}`}
                      aria-label={copiedDrawerRef ? "Copied reservation reference" : "Copy reservation reference"}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 transition hover:border-primary hover:text-primary"
                    >
                      {copiedDrawerRef ? <Check size={12} className="text-emerald-600" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    </button>
                  )}
                  <span className="inline-flex items-center gap-1 rounded-full bg-primary-light px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-primary-dark">
                    <BedDouble size={11} aria-hidden="true" />
                    {rooms.length} rooms{cancelledCount > 0 ? ` · ${cancelledCount} cancelled` : ""}
                  </span>
                  {aggregateStatus ? (
                    <StatusBadge label={formatBookingStatusLabel(aggregateStatus)} status={aggregateStatus} />
                  ) : (
                    <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-amber-800 ring-1 ring-inset ring-amber-200">
                      Mixed status
                    </span>
                  )}
                  <span className="rounded-full bg-gray-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-gray-600">
                    {rooms[0]?.source || selectedBooking.source}
                  </span>
                  {isMrbTestData && (
                    <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">
                      TEST
                    </span>
                  )}
                </>
              );
            }
            const approvedEarlyTime = selectedBooking.earlyCheckIn?.confirmedTime || selectedBooking.earlyCheckIn?.requestedTime;
            const hasApprovedEarly = selectedBooking.earlyCheckIn?.status === "approved" && Boolean(approvedEarlyTime);
            return (
              <>
                {refToCopy && (
                  <button
                    type="button"
                    data-testid="copy-booking-ref-btn"
                    onClick={handleCopyDrawerRef}
                    title={copiedDrawerRef ? "Copied" : `Copy ${refToCopy}`}
                    aria-label={copiedDrawerRef ? "Copied booking reference" : "Copy booking reference"}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 transition hover:border-primary hover:text-primary"
                  >
                    {copiedDrawerRef ? <Check size={12} className="text-emerald-600" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                  </button>
                )}
                <StatusBadge label={formatBookingStatusLabel(selectedBooking.status)} status={selectedBooking.status} />
                <span className="rounded-full bg-gray-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-gray-600">
                  {selectedBooking.source}
                </span>
                {hasApprovedEarly && (
                  <span
                    data-testid="booking-drawer-approved-early-checkin-badge"
                    title={`Early check-in approved for ${approvedEarlyTime}`}
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200"
                  >
                    <Check size={10} aria-hidden="true" />
                    early {approvedEarlyTime}
                  </span>
                )}
                {(selectedBooking as any).isTestData && (
                  <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">
                    TEST
                  </span>
                )}
              </>
            );
          })() : undefined
        }
        open={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        className="max-w-[1120px]"
        footer={selectedBooking ? (
          <BookingDrawerActionFooter
            primaryAction={renderBookingPrimaryAction()}
            onMoreActions={() => {
              if (selectedReservationContext) {
                setIsMrbFolioExpanded(true);
                setMrbReservationTab("actions");
              } else {
                setActiveBookingSection("more");
              }
            }}
            moreActionsActive={
              selectedReservationContext
                ? isMrbFolioExpanded && mrbReservationTab === "actions"
                : activeBookingSection === "more"
            }
          />
        ) : undefined}
      >
        {selectedBooking && (() => {
          const isMrbDrawer = Boolean(selectedReservationContext);
          const effectiveRoomSection: BookingDrawerSection = selectedReservationContext
            ? (mrbRoomTab === "actions" ? "more" : mrbRoomTab)
            : activeBookingSection;

          const mrbReservationHeader = selectedReservationContext
            ? reservationsMap.get(selectedReservationContext.reservationId)
            : undefined;
          const mrbReservationPaid = selectedReservationContext
            ? (mrbReservationHeader
                ? (reservationPaidAmount[selectedReservationContext.reservationId] || 0)
                : selectedReservationContext.rooms.reduce((sum, child) => {
                    const folio = getBookingFolio(child);
                    return sum + Math.max(0, (folio.grandTotal || 0) - folio.balance);
                  }, 0))
            : 0;
          const mrbReservationTotal = selectedReservationContext
            ? (selectedBookingFolio?.grandTotal ??
                (mrbReservationHeader
                  ? mrbReservationHeader.totalPrice
                  : selectedReservationContext.rooms.reduce(
                      (sum, child) => sum + (child.totalPrice || 0),
                      0
                    )))
            : 0;
          const mrbReservationBalance = selectedReservationContext
            ? (selectedBookingFolio?.balance ?? Math.max(0, mrbReservationTotal - mrbReservationPaid))
            : 0;
          const mrbAnyProofPending = Boolean(
            selectedReservationContext?.rooms.some((r) => r.status === "payment-uploaded")
          );
          const mrbRoomNumberByBookingId = selectedReservationContext
            ? Object.fromEntries(
                selectedReservationContext.rooms.map((room) => [room.id, room.roomNumber])
              )
            : undefined;
          const mrbReservationStoreOrders = selectedReservationContext
            ? storeOrders.filter(
                (order) =>
                  order.bookingId &&
                  selectedReservationContext.rooms.some((room) => room.id === order.bookingId)
              )
            : [];
          const mrbAnyActiveRoom = Boolean(
            selectedReservationContext?.rooms.some(
              (room) => room.status !== "cancelled" && room.status !== "checked-out"
            )
          );
          const mrbAnyOrderableRoom = selectedReservationContext?.rooms.find(
            (room) => room.status !== "cancelled"
          );
          const mrbProofRoom = selectedReservationContext?.rooms.find((room) => Boolean(room.paymentProofUrl))
            || selectedBooking;

          const wrapRoomPanels = (panels: ReactNode) => {
            if (!selectedReservationContext) return panels;
            return (
              <MrbRoomsSection
                rooms={selectedReservationContext.rooms}
                selectedRoom={selectedBooking}
                onSelectRoom={(room) => setSelectedBooking(room)}
                activeTab={mrbRoomTab}
                onTabChange={(tab) => setMrbRoomTab(tab)}
                cancellationLiabilitySlot={
                  selectedBooking.status === "cancelled" ? (
                    <CancellationLiabilityPanel
                      liability={selectedBooking.cancellationLiability || null}
                      bookingId={selectedBooking.id}
                      reservationId={selectedBooking.reservationId || null}
                      isAdmin={currentUser?.role === "admin"}
                      onOpenRefundModal={openLiabilityRefundModal}
                      onOpenExceptionModal={() => setShowExceptionModal(true)}
                      refreshKey={liabilitySnapshotKey}
                    />
                  ) : null
                }
              >
                {panels}
              </MrbRoomsSection>
            );
          };

          return (
          <div className={!isMrbDrawer && activeBookingSection === "folio"
            ? "flow-root space-y-6 text-sm"
            : "space-y-6 text-sm"
          }>
            {/* Per MRB-16 (2026-12-11): stacked Reservation -> Rooms hierarchy for N > 1 reservations.
                Single-room (N = 1) and legacy bookings bypass this completely and keep the flat 7-tab workspace. */}
            {selectedReservationContext && (
              <>
                {/* Section 1: Persistent Reservation Header */}
                <MrbReservationHeader
                  reservationRef={selectedReservationContext.reservationRef}
                  rooms={selectedReservationContext.rooms}
                  reservationHeader={mrbReservationHeader}
                  bookingPreferencesCatalog={bookingPreferencesCatalog}
                  showHeaderBadges={false}
                />

                {/* Section 2: Collapsible Reservation Folio & Group Block */}
                <MrbReservationFolioBlock
                  roomCount={selectedReservationContext.roomCount}
                  reservationTotal={mrbReservationTotal}
                  reservationPaid={mrbReservationPaid}
                  reservationBalance={mrbReservationBalance}
                  needsPaymentReview={mrbAnyProofPending}
                  expanded={isMrbFolioExpanded}
                  onToggleExpanded={() => setIsMrbFolioExpanded((prev) => !prev)}
                  activeTab={mrbReservationTab}
                  onTabChange={(tab) => setMrbReservationTab(tab)}
                >
                  {mrbReservationTab === "folio" && (
                    <div className="space-y-4">
                      {pendingEditRequests
                        .filter(
                          (req) =>
                            req.kind === "payment-correction" &&
                            req.reservationId === selectedReservationContext.reservationId
                        )
                        .map((req) => (
                          <PendingBookingEditCard
                            key={req.id}
                            request={req}
                            isAdmin={currentUser?.role === "admin"}
                            currentUid={currentUser?.uid || ""}
                            onApprove={async (input) => {
                              const res = await approveBookingEditRequest(input);
                              if (res.success) toast.success("Payment correction approved", "Void & replace applied.");
                              return res;
                            }}
                            onReject={async (input) => {
                              const res = await rejectBookingEditRequest(input);
                              if (res.success) toast.info("Payment correction rejected", "Request marked rejected.");
                              return res;
                            }}
                            onWithdraw={async (id) => {
                              const res = await withdrawBookingEditRequest(id);
                              if (res.success) toast.info("Edit request withdrawn", "Request cancelled.");
                              return res;
                            }}
                          />
                        ))}
                      {/* Reservation Folio Summary + Uploaded proof */}
                      <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
                        <div className="space-y-4 rounded-card border border-gray-200 bg-white p-4 shadow-sm">
                          <div>
                            <h2 className="text-sm font-bold text-gray-950">Reservation folio summary</h2>
                            <p className="mt-1 text-[11px] text-gray-500">
                              Combined charges and collections across all {selectedReservationContext.roomCount} rooms.
                            </p>
                          </div>

                          <div className="grid grid-cols-3 gap-2.5">
                            <div className="rounded-lg bg-gray-50 px-3 py-2 text-center">
                              <p className="text-[9px] font-bold uppercase tracking-widest text-gray-500">Total</p>
                              <p className="mt-0.5 text-base font-heading font-bold text-gray-950">
                                {formatPrice(mrbReservationTotal)}
                              </p>
                            </div>
                            <div className="rounded-lg bg-gray-50 px-3 py-2 text-center">
                              <p className="text-[9px] font-bold uppercase tracking-widest text-gray-500">Paid</p>
                              <p className="mt-0.5 text-base font-heading font-bold text-emerald-700">
                                {formatPrice(selectedBookingFolio?.paymentsTotal ?? mrbReservationPaid)}
                              </p>
                            </div>
                            <div
                              className={`rounded-lg px-3 py-2 text-center ${
                                mrbReservationBalance > 0
                                  ? "bg-red-50"
                                  : mrbReservationBalance < 0
                                    ? "bg-amber-50"
                                    : "bg-emerald-50"
                              }`}
                            >
                              <p
                                className={`text-[9px] font-bold uppercase tracking-widest ${
                                  mrbReservationBalance > 0
                                    ? "text-red-800"
                                    : mrbReservationBalance < 0
                                      ? "text-amber-800"
                                      : "text-emerald-800"
                                }`}
                              >
                                {mrbReservationBalance > 0 ? "Balance" : mrbReservationBalance < 0 ? "Overpaid" : "Settled"}
                              </p>
                              <p
                                className={`mt-0.5 text-base font-heading font-bold ${
                                  mrbReservationBalance > 0
                                    ? "text-red-600"
                                    : mrbReservationBalance < 0
                                      ? "text-amber-700"
                                      : "text-emerald-700"
                                }`}
                              >
                                {formatPrice(Math.abs(mrbReservationBalance))}
                              </p>
                            </div>
                          </div>

                          <div className="rounded-lg border border-gray-200 bg-gray-50/60 p-3 text-xs">
                            <h3 className="font-bold text-gray-900">Charge breakdown</h3>
                            <div className="mt-2.5 space-y-1.5 text-gray-600">
                              <div className="flex items-center justify-between gap-4">
                                <span>Rooms and booked add-ons</span>
                                <span className="font-semibold text-gray-900">{formatPrice(selectedFolioBaseTotal)}</span>
                              </div>
                              {(selectedBookingFolio?.otherAddOnTotal ?? 0) > 0 && (
                                <div className="flex items-center justify-between gap-4">
                                  <span>Other add-ons</span>
                                  <span className="font-semibold text-gray-900">
                                    {formatPrice(selectedBookingFolio?.otherAddOnTotal ?? 0)}
                                  </span>
                                </div>
                              )}
                              <div className="flex items-center justify-between gap-4">
                                <span>Store charges billed to room</span>
                                <span className="font-semibold text-gray-900">
                                  {formatPrice(selectedBookingFolio?.storeTotal ?? 0)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-4">
                                <span>Incidental charges</span>
                                <span className="font-semibold text-gray-900">
                                  {formatPrice(selectedBookingFolio?.chargesTotal ?? 0)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-4 border-t border-gray-200 pt-2 font-bold text-gray-950">
                                <span>Reservation folio total</span>
                                <span>{formatPrice(mrbReservationTotal)}</span>
                              </div>
                            </div>
                          </div>

                          {mrbProofRoom.paymentProofUrl && (
                            <div className="space-y-2.5">
                              <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-gray-400">
                                <CreditCard size={14} className="text-primary" />
                                Uploaded proof
                              </h3>
                              {isPaymentVerified(mrbProofRoom) || (!mrbAnyProofPending && mrbProofRoom.status === "confirmed") || mrbProofRoom.paymentRejectionReason ? (
                                <div className="flex items-center justify-between rounded-lg border border-gray-200 bg-white px-3.5 py-2.5">
                                  <div className="space-y-0.5 text-xs">
                                    <p className="font-semibold text-gray-800">
                                      {mrbProofRoom.paymentMethod ? getOnsitePaymentMethodLabel(mrbProofRoom.paymentMethod) : "Not specified"} · {selectedBookingLatestReference || "No reference"}
                                    </p>
                                    <p className="text-[10px] text-gray-400">
                                      {isPaymentVerified(mrbProofRoom)
                                        ? "Verified"
                                        : mrbProofRoom.paymentRejectionReason
                                          ? `Rejected: ${mrbProofRoom.paymentRejectionReason}`
                                          : "Pending"}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setImagePreview({ title: `Payment proof for ${selectedReservationContext.reservationRef || mrbProofRoom.bookingRef}`, url: mrbProofRoom.paymentProofUrl ?? "" })}
                                    className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-[10px] font-bold text-gray-700 hover:bg-gray-50"
                                  >
                                    <Eye size={13} className="inline mr-1" />
                                    View proof
                                  </button>
                                </div>
                              ) : (
                                <div className="rounded-lg border border-gray-200 bg-white p-3.5 space-y-2.5">
                                  <div className="grid gap-3 sm:grid-cols-[96px_1fr]">
                                    <button
                                      type="button"
                                      onClick={() => setImagePreview({ title: `Payment proof for ${selectedReservationContext.reservationRef || mrbProofRoom.bookingRef}`, url: mrbProofRoom.paymentProofUrl ?? "" })}
                                      className="block overflow-hidden rounded-lg border border-gray-200 bg-gray-50"
                                    >
                                      <img
                                        src={mrbProofRoom.paymentProofUrl}
                                        alt={`Payment proof for ${selectedReservationContext.reservationRef || mrbProofRoom.bookingRef}`}
                                        className="h-24 w-full object-cover"
                                      />
                                    </button>
                                    <div className="flex flex-col justify-center gap-2 text-xs text-gray-600">
                                      <p className="font-semibold text-gray-900">
                                        Method: {mrbProofRoom.paymentMethod ? getOnsitePaymentMethodLabel(mrbProofRoom.paymentMethod) : "Not specified"}
                                      </p>
                                      {selectedVerifyScopeIdgBlocked && (
                                        <div
                                          role="alert"
                                          data-testid="mrb-idg-jump-banner"
                                          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[10px] text-amber-900 space-y-1.5"
                                        >
                                          <p className="font-bold uppercase tracking-wider text-amber-800">
                                            Senior/PWD ID pending verification
                                          </p>
                                          <div className="flex flex-wrap gap-1.5">
                                            {selectedReservationContext.rooms
                                              .filter((r) => (r.discountType === "senior" || r.discountType === "pwd") && r.discountVerified !== true && r.discountRejected !== true)
                                              .map((unverifiedRoom) => (
                                                <button
                                                  key={unverifiedRoom.id}
                                                  type="button"
                                                  onClick={() => {
                                                    setSelectedBooking(unverifiedRoom);
                                                    setIsMrbFolioExpanded(false);
                                                    setMrbRoomTab("check-in");
                                                  }}
                                                  className="inline-flex min-h-[32px] items-center gap-1 rounded-md bg-amber-200/80 px-2.5 text-[10px] font-bold text-amber-950 hover:bg-amber-300/80"
                                                >
                                                  Verify ID in Room {unverifiedRoom.roomNumber} →
                                                </button>
                                              ))}
                                          </div>
                                        </div>
                                      )}
                                      {mrbAnyProofPending && (
                                        <button
                                          type="button"
                                          onClick={openVerifyPaymentModal}
                                          disabled={selectedVerifyScopeIdgBlocked}
                                          aria-disabled={selectedVerifyScopeIdgBlocked}
                                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-green-600 px-3 text-[10px] font-bold text-white transition hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
                                        >
                                          <ShieldCheck size={13} />
                                          Verify & Record Payment
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => setImagePreview({ title: `Payment proof for ${selectedReservationContext.reservationRef || mrbProofRoom.bookingRef}`, url: mrbProofRoom.paymentProofUrl ?? "" })}
                                        className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-[10px] font-bold text-gray-700 transition hover:bg-gray-50"
                                      >
                                        <Eye size={13} />
                                        View proof
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                          {selectedReservationContext.rooms.some((r) => r.status === "checked-in" || r.status === "checked-out") && (
                            <div className="border-t border-gray-200 pt-3">
                              <button
                                type="button"
                                onClick={printBookingReceiptPDF}
                                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-xs font-bold text-gray-700 hover:bg-gray-50"
                              >
                                <FileText size={13} />
                                Print reservation receipt PDF
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="space-y-4">
                          {/* Per-Room Breakdown (nightly rate, discount, re-verify, rewards) */}
                          <MrbFolioRoomBreakdown
                            rooms={selectedReservationContext.rooms}
                            isDivergentDates={Boolean(mrbReservationHeader?.actualDateRange?.isDivergent)}
                            reschedulableStatuses={RESCHEDULABLE_STATUSES}
                            onApplyDiscount={(room) => {
                              setSelectedBooking(room);
                              setStaffDiscountType("");
                              setStaffVoucherCode("");
                              setShowDiscountForm(true);
                            }}
                            onReverifyDiscount={(room) => {
                              setSelectedBooking(room);
                              setShowReverifyDiscountConfirm(true);
                            }}
                            onJumpToRoomCheckIn={(room) => {
                              setSelectedBooking(room);
                              setIsMrbFolioExpanded(false);
                              setMrbRoomTab("check-in");
                            }}
                            renderRateBreakdown={(room) =>
                              room.rateBreakdown ? (
                                <AdminPriceBreakdown
                                  breakdown={room.rateBreakdown}
                                  total={room.totalPrice}
                                  originalTotalPrice={room.originalTotalPrice}
                                  discountType={room.discountType}
                                  discountPct={room.discountPct}
                                  discountRejected={room.discountRejected}
                                  vatEnabled={isVatEnabled(hotelConfig.vatConfig)}
                                />
                              ) : null
                            }
                            renderRoomRewards={(room) =>
                              room.memberId && ["confirmed", "checked-in", "checked-out"].includes(room.status) ? (
                                <div className="rounded-lg border border-primary/20 bg-primary-light/30 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <div>
                                    <p className="font-bold text-gray-900">Spark Rewards (Room {room.roomNumber})</p>
                                    <p className="text-[11px] text-gray-600">
                                      {room.pointsRedeemed > 0
                                        ? `${room.pointsRedeemed} pts redeemed (${formatPrice(room.pointsRedeemedValue || 0)} off)`
                                        : "No points redeemed on this room yet."}
                                    </p>
                                  </div>
                                  {room.id !== selectedBooking.id && (
                                    <button
                                      type="button"
                                      onClick={() => setSelectedBooking(room)}
                                      className="min-h-[34px] rounded-lg border border-primary/30 bg-white px-2.5 text-[11px] font-bold text-primary-dark hover:bg-primary-light"
                                    >
                                      Select room to manage points
                                    </button>
                                  )}
                                </div>
                              ) : null
                            }
                          />

                          {/* Re-verify rejected discount ConfirmForm (shared with MRB Folio) */}
                          {showReverifyDiscountConfirm && selectedBooking.discountRejected && (
                            <ConfirmForm
                              title="Re-verify this rejected discount?"
                              message={
                                <div className="space-y-3 text-xs text-gray-700">
                                  <p>
                                    Room {selectedBooking.roomNumber}&apos;s <strong>{selectedBooking.discountType?.toUpperCase()}</strong> discount was rejected.
                                  </p>
                                  <p className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 leading-relaxed">
                                    <strong>{staffNameFor(staffNameMap, selectedBooking.discountRejectedBy, "Staff")}</strong> · {selectedBooking.discountRejectionReason || "No reason recorded"}
                                  </p>
                                  <p className="text-gray-600">
                                    Confirming marks this ID as verified and restores the discount on the folio.
                                  </p>
                                </div>
                              }
                              confirmLabel="Re-verify and restore discount"
                              cancelLabel="Back"
                              variant="primary"
                              onConfirm={async () => {
                                try {
                                  const updatedFields = {
                                    discountVerified: true,
                                    discountVerifiedBy: currentUser?.uid || "",
                                    discountRejected: false
                                  };
                                  const bookingDocRef = doc(db, "bookings", selectedBooking.id);
                                  await updateDoc(bookingDocRef, {
                                    ...updatedFields,
                                    updatedAt: serverTimestamp()
                                  });
                                  syncSelectedBooking(updatedFields);
                                  toast.success("Discount re-verified", `Verified by ${currentUser?.email || "staff"}`);
                                  setShowReverifyDiscountConfirm(false);
                                } catch (err: any) {
                                  console.error("Failed to re-verify discount:", err);
                                  toast.error("Failed to re-verify discount", err.message);
                                }
                              }}
                              onCancel={() => setShowReverifyDiscountConfirm(false)}
                            />
                          )}

                          {/* Payment History (Reservation-wide) */}
                          <div className="space-y-3 rounded-card border border-gray-200 bg-white p-4">
                            <div>
                              <h3 className="text-xs font-bold text-gray-900">Payment history</h3>
                              <p className="mt-0.5 text-[11px] text-gray-500">Immutable onsite collections and refunds for this reservation.</p>
                            </div>
                            {selectedBookingPayments.length > 0 ? (
                              <div className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-gray-50/50 p-3 space-y-2">
                                {selectedBookingPayments.map((pay) => (
                                  <div key={pay.id} className="pt-2 first:pt-0 flex justify-between items-center gap-2 text-xs">
                                    <div className="min-w-0 flex-1">
                                      <p className={`font-semibold ${pay.voided ? "line-through text-gray-400" : "text-gray-800"}`}>
                                        {pay.type === "refund" ? `Refund — ${pay.reason || pay.note}` : pay.note || "Onsite Payment"}
                                        {pay.voided && (
                                          <span className="ml-1.5 inline-block rounded bg-gray-200 px-1.5 py-0.5 text-[9px] font-bold uppercase text-gray-600 no-underline">
                                            Voided
                                          </span>
                                        )}
                                      </p>
                                      <p className="text-[9px] text-gray-400">
                                        {pay.recordedAt.split("T")[0]} via {getOnsitePaymentMethodLabel(pay.method)}
                                        {pay.transactionReference ? ` · Ref: ${pay.transactionReference}` : ""}
                                        {pay.approvedBy ? ` · approved by ${pay.approvedBy}` : ""}
                                        {pay.voided && pay.voidReason ? ` · Void reason: ${pay.voidReason}` : ""}
                                      </p>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                      <span className={`font-bold ${pay.voided ? "line-through text-gray-400" : pay.type === "refund" ? "text-red-600" : "text-green-700"}`}>
                                        {pay.amount >= 0 ? "+" : ""}{formatPrice(pay.amount)}
                                      </span>
                                      {pay.type !== "refund" && pay.amount > 0 && !pay.voided && pay.path && (BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(selectedBooking.status) && (
                                        <button
                                          type="button"
                                          onClick={() => setPaymentCorrectionTarget(pay)}
                                          className="min-h-[32px] rounded border border-gray-250 bg-white px-2 text-[10px] font-semibold text-gray-700 hover:bg-gray-50"
                                        >
                                          {currentUser?.role === "admin" ? "Correct" : "Request correction"}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <p className="rounded-lg border border-dashed border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-gray-500">
                                No onsite payments recorded.
                              </p>
                            )}
                            <div className="flex flex-wrap gap-2">
                              {selectedReservationContext.rooms.some((r) => ["confirmed", "checked-in", "checked-out"].includes(r.status)) && mrbReservationBalance <= 0 && (
                                <button
                                  type="button"
                                  onClick={() => openRecordPaymentForBalance(mrbReservationBalance)}
                                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50"
                                >
                                  <CreditCard size={13} />
                                  Record payment
                                </button>
                              )}
                              {currentUser?.role === "admin" && selectedBookingPayments.some((payment) => payment.amount > 0) && (
                                <button
                                  type="button"
                                  onClick={() => { setRefundAmount(""); setRefundMethod("cash"); setRefundReason(""); setShowRefundModal(true); }}
                                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 text-xs font-bold text-red-700 hover:bg-red-50"
                                >
                                  <CreditCard size={13} />
                                  Record Refund
                                </button>
                              )}
                            </div>
                          </div>

                          {/* All-Rooms Spark Essentials Store Orders (room-badged) */}
                          <BookingStoreOrdersCard
                            booking={mrbAnyOrderableRoom || selectedBooking}
                            orders={mrbReservationStoreOrders}
                            roomNumberByBookingId={mrbRoomNumberByBookingId}
                            onOpenOrder={(order) => {
                              setSelectedOrder(order);
                              setIsOrderDrawerOpen(true);
                            }}
                            onBillOrder={async (orderId) => {
                              await billStoreOrder(orderId);
                              toast.success("Order billed to folio", "The reservation balance now reflects this Spark Essentials order.");
                            }}
                            onNewOrder={() => {
                              setCreateStoreOrderBooking(
                                selectedBooking.status !== "cancelled"
                                  ? selectedBooking
                                  : (mrbAnyOrderableRoom || selectedBooking)
                              );
                              setShowCreateStoreOrderModal(true);
                            }}
                          />

                          {/* Incidental Charges (Reservation-wide) */}
                          <IncidentalChargeList
                            charges={selectedBookingCharges}
                            booking={selectedBooking}
                            chargeToVoid={chargeToVoid}
                            onAddCharge={() => { setChargeCategory("other"); setChargeLabel(""); setChargeAmount(""); setChargeNote(""); setShowChargeModal(true); }}
                            onSetChargeToVoid={setChargeToVoid}
                            onVoidCharge={handleVoidCharge}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {mrbReservationTab === "history" && (
                    <BookingHistoryTab
                      booking={selectedBooking}
                      rooms={selectedReservationContext.rooms}
                      charges={selectedBookingCharges}
                      payments={selectedBookingPayments}
                      storeOrders={mrbReservationStoreOrders}
                      active={isMrbFolioExpanded && mrbReservationTab === "history"}
                    />
                  )}

                  {mrbReservationTab === "actions" && (
                    <div className="space-y-4">
                      <div className="space-y-2.5 rounded-card border border-gray-200 bg-white p-4">
                        <h3 className="text-xs font-bold text-gray-900">Group reservation actions</h3>
                        <p className="text-[11px] text-gray-500">
                          Actions here apply to the entire reservation ({selectedReservationContext.roomCount} rooms).
                        </p>

                        {mrbAnyProofPending && mrbReservationBalance > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmWithBalanceContext({
                                booking: selectedBooking,
                                currentBalance: Math.max(0, mrbReservationBalance)
                              });
                            }}
                            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-4 text-xs font-bold text-primary transition hover:bg-primary/10"
                          >
                            <ShieldCheck size={15} className="text-primary" aria-hidden="true" />
                            Confirm with Balance
                          </button>
                        )}

                        {selectedBooking.reservationId && RESCHEDULABLE_STATUSES.includes(selectedBooking.status) && !showAddRoomForm && (
                          <button
                            type="button"
                            onClick={() => {
                              setAddRoomRoomId("");
                              setAddRoomNumAdults(1);
                              setAddRoomNumChildren(0);
                              setAddRoomExtraBedCount(0);
                              setShowAddRoomForm(true);
                            }}
                            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 transition hover:bg-gray-50"
                            data-testid="add-room-button"
                          >
                            <Plus size={15} className="text-primary" aria-hidden="true" />
                            Add room to this reservation
                          </button>
                        )}

                        {mrbAnyActiveRoom && (
                          showBookingCancelForm && bookingCancelScope === "reservation" ? (
                            <ConfirmForm
                              title={`Cancel all ${selectedReservationContext.roomCount} rooms?`}
                              message={`This will cancel every active room in reservation ${selectedReservationContext.reservationRef || "—"} (${selectedReservationContext.roomCount} rooms total). Cancellation is permanent and the guest will be notified by email. If money was collected, record a refund separately through the Reservation Folio.`}
                              reasonRequired={true}
                              reasonLabel="Cancellation reason (required)"
                              reasonPlaceholder="e.g. guest requested, no-show, double-booked"
                              confirmLabel={`Cancel all ${selectedReservationContext.roomCount} rooms`}
                              cancelLabel="Back"
                              variant="danger"
                              additionalFields={
                                <CancellationPreviewPanel
                                  preview={cancelPreview}
                                  isLoading={cancelPreviewLoading}
                                  error={cancelPreviewError}
                                />
                              }
                              onConfirm={(reason) => void handleCancelBooking(reason, "reservation")}
                              onCancel={() => {
                                setShowBookingCancelForm(false);
                                setBookingCancelScope("room");
                                cancelPreviewRequestIdRef.current += 1;
                                setCancelPreview(null);
                                setCancelPreviewError(null);
                              }}
                            />
                          ) : (
                            <button
                              type="button"
                              data-testid="mrb-cancel-all-rooms-btn"
                              onClick={() => {
                                setBookingCancelScope("reservation");
                                setShowBookingCancelForm(true);
                              }}
                              className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-red-50 hover:bg-red-100 text-xs font-bold text-red-600 transition"
                            >
                              Cancel all {selectedReservationContext.roomCount} rooms
                            </button>
                          )
                        )}
                      </div>

                      <BookingEmailActions
                        booking={selectedBooking}
                        resendingAction={resendingEmailAction}
                        onResend={handleResendEmail}
                        emailTriggers={emailTriggers}
                      />
                    </div>
                  )}
                </MrbReservationFolioBlock>
              </>
            )}

            {/* Single-room (N = 1) & legacy header + cancellation liability (hidden for MRB, which uses Section 1-3 above) */}
            {!selectedReservationContext && selectedBooking.status === "cancelled" && (
              <CancellationLiabilityPanel
                liability={selectedBooking.cancellationLiability || null}
                bookingId={selectedBooking.id}
                reservationId={selectedBooking.reservationId || null}
                isAdmin={currentUser?.role === "admin"}
                onOpenRefundModal={openLiabilityRefundModal}
                onOpenExceptionModal={() => setShowExceptionModal(true)}
                refreshKey={liabilitySnapshotKey}
              />
            )}

            {!selectedReservationContext && (
            <div>
            <BookingDrawerWorkspaceHeader
              booking={selectedBooking}
              activeSection={activeBookingSection}
              onSectionChange={setActiveBookingSection}
              totalPaid={selectedBookingFolio?.paymentsTotal ?? 0}
              balance={selectedBookingFolio?.balance ?? selectedBooking.totalPrice}
              showHeaderBadges={false}
              // Per OCT-FOL-01 (2026-10-20, decision #298): the
              // strip's "Total" metric is the folio's grand total —
              // the base the balance is derived from. It used to
              // read `booking.totalPrice`, which is not that base
              // (the folio also carries the other add-ons + the
              // extras, and for a multi-room reservation
              // `totalPrice` is the child's while the balance is
              // the reservation's), so Total / Paid / Balance did
              // not reconcile.
              folioTotal={selectedBookingFolio?.grandTotal ?? selectedFolioBaseTotal}
              paymentMethodLabel={selectedBooking.paymentMethod ? getOnsitePaymentMethodLabel(selectedBooking.paymentMethod) : ""}
              // Per FOL-02 (2026-08-06, decision #198): the
              // computed reference uses the live subcollection
              // listener's state (the canonical source) with a
              // fallback to the booking's denormalized array.
              // Pre-FOL-02, the header read the persisted array
              // directly and rendered "Pending verification"
              // for new bookings — see the
              // `selectedBookingLatestReference` memo above.
              latestPaymentReference={selectedBookingLatestReference}
            />
            </div>
            )}

            {wrapRoomPanels(
            <>
            {/* Check-in registration workstation */}
            <BookingDrawerSectionPanel section="check-in" activeSection={effectiveRoomSection} primary>
            {/*
              The check-in gate is only meaningful before the booking
              has been checked in. Once status leaves
              CHECK_IN_ELIGIBLE_STATUSES (checked-in, checked-out,
              cancelled, etc.) the same helper would otherwise flip
              into a permanent "1 missing: Booking status must be
              confirmed or payment-confirmed" amber state — the gate
              is irrelevant past the transition, so the card hides.
              See `admin-app/src/__tests__/checkin-gate.test.ts`.
            */}
            {selectedBookingCheckInReadiness &&
              CHECK_IN_ELIGIBLE_STATUSES.includes(selectedBooking.status as (typeof CHECK_IN_ELIGIBLE_STATUSES)[number]) && (
              <BookingCheckInReadiness
                ready={selectedBookingCheckInReadiness.ready}
                missingItems={selectedBookingCheckInReadiness.missingItems}
                incompleteItems={selectedBookingCheckInReadiness.incompleteItems}
              />
            )}

            {/* Empty state when booking status hasn't unlocked check-in registration yet */}
            {!["confirmed", "checked-in", "checked-out"].includes(selectedBooking.status) && (
              <div
                data-testid="checkin-tab-unavailable-state"
                className="flex flex-col gap-3 rounded-card border border-gray-200 bg-gray-50/70 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-gray-900">
                    {selectedBooking.status === "cancelled"
                      ? "Check-in is closed for this booking"
                      : "Check-in registration unlocks once the booking is confirmed"}
                  </p>
                  <p className="mt-1 text-[11px] text-gray-600">
                    {selectedBooking.status === "payment-uploaded"
                      ? "Verify the uploaded payment proof first, then return here to record guest check-in details."
                      : selectedBooking.status === "pending"
                        ? "Confirm this booking from the sticky action bar or Overview tab to unlock check-in."
                        : "This booking is no longer eligible for check-in."}
                  </p>
                </div>
                {(selectedBooking.status === "pending" || selectedBooking.status === "payment-uploaded") && (
                  <button
                    type="button"
                    onClick={() => setActiveBookingSection(selectedBooking.status === "payment-uploaded" ? "folio" : "overview")}
                    className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg border border-gray-250 bg-white px-3.5 text-xs font-bold text-gray-700 transition hover:border-primary hover:text-primary"
                  >
                    {selectedBooking.status === "payment-uploaded" ? "Go to Folio" : "Go to Overview"}
                  </button>
                )}
              </div>
            )}

            {/* Government discount verification — hoisted above registration when pending, collapsible once resolved */}
            {selectedBooking.discountType && (() => {
              const isDiscountResolved = Boolean(selectedBooking.discountVerified || selectedBooking.discountRejected);
              const isDiscountExpanded = showDiscountRejectForm
                || (discountToggle?.bookingId === selectedBooking.id
                  ? discountToggle.open
                  : !isDiscountResolved);

              const handleToggleDiscount = () => {
                if (isDiscountExpanded) {
                  setShowDiscountRejectForm(false);
                  setDiscountToggle({ bookingId: selectedBooking.id, open: false });
                  return;
                }
                setDiscountToggle({ bookingId: selectedBooking.id, open: true });
              };

              const cardTone = selectedBooking.discountVerified
                ? "border-emerald-200 bg-emerald-50/50"
                : selectedBooking.discountRejected
                  ? "border-red-200 bg-red-50/40"
                  : "border-amber-200 bg-amber-50/40";

              return (
                <div
                  data-testid="gov-discount-verification-card"
                  className={`overflow-hidden rounded-card border ${cardTone}`}
                >
                  <button
                    type="button"
                    data-testid="gov-discount-toggle"
                    aria-expanded={isDiscountExpanded}
                    onClick={handleToggleDiscount}
                    className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left transition hover:bg-black/[0.02]"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                      <ShieldCheck size={14} className="shrink-0 text-primary" aria-hidden="true" />
                      <span className="font-bold text-gray-900">
                        Government Discount Verification
                      </span>
                      <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-bold uppercase text-primary-dark ring-1 ring-inset ring-gray-200">
                        {selectedBooking.discountType} · 20% off
                      </span>
                      {selectedBooking.discountVerified ? (
                        <span className="inline-flex items-center gap-1 rounded bg-green-50 px-2 py-0.5 text-[10px] font-bold text-green-700">
                          ✓ Verified
                        </span>
                      ) : selectedBooking.discountRejected ? (
                        <span className="inline-flex items-center gap-1 rounded bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-700">
                          ✗ Rejected
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded bg-yellow-50 px-2 py-0.5 text-[10px] font-bold text-yellow-700">
                          ⌛ Pending Review
                        </span>
                      )}
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-gray-700">
                      {isDiscountExpanded ? "Collapse" : (isDiscountResolved ? "Details" : "Review")}
                      <ChevronDown
                        size={14}
                        aria-hidden="true"
                        className={`transition-transform duration-150 ${isDiscountExpanded ? "rotate-180" : ""}`}
                      />
                    </span>
                  </button>

                  {isDiscountExpanded && (
                    <div className="space-y-4 border-t border-gray-200/80 bg-white p-4">
                      <div className="text-xs">
                        <p className="font-semibold text-gray-800">
                          Requested Discount: <span className="font-bold uppercase text-primary-dark">{selectedBooking.discountType}</span> (20% off room rate)
                        </p>
                        {selectedBooking.discountIdPhotoUrl ? (
                          <p className="mt-1 text-[10px] text-gray-500">ID photo uploaded by guest.</p>
                        ) : (
                          <p className="mt-1 text-[10px] text-red-500">No ID photo uploaded yet.</p>
                        )}
                      </div>

                      {selectedBooking.discountIdPhotoUrl && (
                        <div className="max-w-[240px] overflow-hidden rounded-lg border border-gray-150">
                          <button
                            type="button"
                            onClick={() => setImagePreview({ title: `${selectedBooking.discountType?.toUpperCase()} ID for ${selectedBooking.bookingRef}`, url: selectedBooking.discountIdPhotoUrl ?? "" })}
                            className="block w-full"
                          >
                            <img
                              src={selectedBooking.discountIdPhotoUrl}
                              alt={`${selectedBooking.discountType} ID`}
                              className="h-auto max-h-40 w-full object-cover hover:opacity-90"
                            />
                          </button>
                          <p className="border-t border-gray-150 bg-gray-50 py-1 text-center text-[9px] text-gray-400">
                            Click image to preview
                          </p>
                        </div>
                      )}

                      {selectedBooking.discountVerified && (
                        <div className="rounded-lg border border-green-100 bg-green-50/50 p-3 text-xs leading-relaxed text-green-700">
                          <p className="font-semibold">✓ Discount Approved</p>
                          {/* Per ATR-05 (2026-11-20): `discountVerifiedBy`
                              is the STAFF UID (the rules pin it to the
                              caller's own uid — see
                              `bookingActorFieldsOwnedByCaller()`), so it
                              is resolved through the shared
                              `staffNameMap` resolver instead of printing
                              the raw 28-character UID. */}
                          <p className="mt-0.5 text-[10px] text-gray-500">Verified by: {staffNameFor(staffNameMap, selectedBooking.discountVerifiedBy, "Staff")}</p>
                        </div>
                      )}

                      {selectedBooking.discountRejected && (
                        <div className="rounded-lg border border-red-100 bg-red-50/50 p-3 text-xs leading-relaxed text-red-700">
                          <p className="font-semibold">✗ Discount Rejected</p>
                          <p className="mt-0.5 text-[10px] text-gray-500">Rejected by: {staffNameFor(staffNameMap, selectedBooking.discountRejectedBy, "Staff")}</p>
                          {selectedBooking.discountRejectionReason && (
                            <p className="mt-1 text-[10px] italic text-gray-600">Reason: {selectedBooking.discountRejectionReason}</p>
                          )}
                        </div>
                      )}

                      {!selectedBooking.discountVerified && !selectedBooking.discountRejected && (
                        showDiscountRejectForm ? (
                          <ConfirmForm
                            title="Reject this discount?"
                            message={
                              <>
                                The guest will be charged the full rate (<strong>{formatPrice(selectedBooking.originalTotalPrice ?? selectedBooking.totalPrice)}</strong> instead of the discounted amount. They are notified by email.
                              </>
                            }
                            reasonLabel="Rejection reason (for the audit log)"
                            reasonPlaceholder="e.g. ID expired, name mismatch, invalid OSCA card"
                            confirmLabel="Reject discount"
                            cancelLabel="Back"
                            variant="danger"
                            onConfirm={(reason) => void handleRejectDiscount(reason)}
                            onCancel={() => setShowDiscountRejectForm(false)}
                          />
                        ) : (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={async () => {
                                if (!discountApproveConfirm.arm("approve")) return;
                                try {
                                  const updatedFields = {
                                    discountVerified: true,
                                    // Per ATR-07 / finding 7: the caller's
                                    // own uid — the rules pin
                                    // `discountVerifiedBy` to it.
                                    discountVerifiedBy: currentUser?.uid || "",
                                    discountRejected: false
                                  };

                                  const bookingDocRef = doc(db, "bookings", selectedBooking.id);
                                  await updateDoc(bookingDocRef, {
                                    ...updatedFields,
                                    updatedAt: serverTimestamp()
                                  });

                                  syncSelectedBooking(updatedFields);
                                  setDiscountToggle({ bookingId: selectedBooking.id, open: false });
                                  toast.success("Discount approved", `Verified by ${currentUser?.email || "staff"}`);
                                } catch (err: any) {
                                  console.error("Failed to verify discount:", err);
                                  toast.error("Failed to verify discount", err.message);
                                  discountApproveConfirm.cancel();
                                }
                              }}
                              className="inline-flex min-h-[44px] flex-grow items-center justify-center rounded-lg bg-green-600 text-[11px] font-bold text-white shadow-sm transition hover:bg-green-700 active:scale-95"
                            >
                              {discountApproveConfirm.isPending("approve") ? "Click to confirm" : "Approve Discount"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowDiscountRejectForm(true)}
                              className="inline-flex min-h-[44px] flex-grow items-center justify-center rounded-lg bg-red-50 text-[11px] font-bold text-red-600 transition hover:bg-red-100"
                            >
                              Reject Discount
                            </button>
                          </div>
                        )
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
            {/* Per Decision #340 (2026-11-23): the guest ID photo
                strip, the guest registry and the desk's ID
                attestation are ONE form with ONE save button. The
                upload itself is immediate — it never had a save button
                of its own; the attestation is written by the form's
                single Save. */}
            <BookingRegistrationForm
              registration={selectedBooking.guestRegistration}
              status={selectedBooking.status}
              showEdit={showEditRegistration}
              onSetShowEdit={setShowEditRegistration}
              onSubmit={handleRegistrationSubmit}
              onPrintPdf={printRegistrationPDF}
              hasPhoto={Boolean(selectedBooking.guestIdPhotoUrl)}
              photoSlot={guestIdPhotoSlot}
            />
            </BookingDrawerSectionPanel>

            {/*
              Per ATR-08 follow-up (2026-11-21): the booking
              drawer's HISTORY tab — the per-booking timeline of
              who changed what, and when.

              It merges the two server-written audit trails
              (`breakfastAudit` + `otherAddOnAudit`), the
              incidental-charge ledger the drawer ALREADY loads
              (reused, not re-listened), and the booking's own
              milestone stamps.

              The trails are only read while this section is the
              ACTIVE one — the drawer mounts every section panel
              at once, so an always-on subscription would attach
              for every staff member who opens a booking.
            */}
            {!selectedReservationContext && (
            <BookingDrawerSectionPanel section="history" activeSection={activeBookingSection}>
              {selectedBooking && (
                <BookingHistoryTab
                  booking={selectedBooking}
                  charges={selectedBookingCharges}
                  payments={selectedBookingPayments}
                  storeOrders={storeOrders.filter((o) => o.bookingId === selectedBooking.id)}
                  active={activeBookingSection === "history"}
                />
              )}
            </BookingDrawerSectionPanel>
            )}

            {/* Move booking form */}
            <BookingDrawerSectionPanel section="more" activeSection={effectiveRoomSection}>
            {selectedBooking && showMoveForm && (
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Move size={14} className="text-primary" />
                  Move / Upgrade Room Workstation
                </h3>
                <form onSubmit={handleMoveSubmit} className="rounded-lg border border-gray-200 bg-white p-5 space-y-4 text-xs">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <label className="flex flex-col gap-1.5 font-semibold text-gray-500">
                      Target Room & Type
                      <select
                        required
                        value={moveRoomId}
                        onChange={(e) => setMoveRoomId(e.target.value)}
                        className="min-h-[38px] rounded border border-gray-200 px-2 text-xs text-gray-800"
                      >
                        <option value="">Select Room</option>
                        {sortedRooms.map((r) => {
                          const label = roomTypeLabels[r.type] || r.type;
                          return (
                            <option key={r.id} value={r.id}>
                              Room {r.roomNumber} ({label})
                            </option>
                          );
                        })}
                      </select>
                    </label>

                    <label className="flex flex-col gap-1.5 font-semibold text-gray-500">
                      Check-In Date
                      <input
                        type="date"
                        required
                        value={moveCheckIn}
                        onChange={(e) => setMoveCheckIn(e.target.value)}
                        className="min-h-[38px] rounded border border-gray-200 px-2 text-xs text-gray-800"
                      />
                    </label>

                    <label className="flex flex-col gap-1.5 font-semibold text-gray-500">
                      Check-Out Date
                      <input
                        type="date"
                        required
                        value={moveCheckOut}
                        onChange={(e) => setMoveCheckOut(e.target.value)}
                        className="min-h-[38px] rounded border border-gray-200 px-2 text-xs text-gray-800"
                      />
                    </label>
                  </div>

                  <label className="flex flex-col gap-1.5 font-semibold text-gray-500">
                    Reason for Move
                    <input
                      type="text"
                      value={moveReason}
                      onChange={(e) => setMoveReason(e.target.value)}
                      placeholder="e.g. Guest requested high floor / upgrade to Deluxe"
                      className="min-h-[38px] rounded border border-gray-200 px-3 text-xs text-gray-800"
                    />
                  </label>

                  {/* Price Delta block */}
                  {lockedManualMoveRate !== null && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-[10px] leading-relaxed text-blue-800">
                      <p className="font-bold">Locked manual rate will be preserved</p>
                      <p className="mt-1">
                        This booking keeps its agreed front-desk rate of {formatPrice(lockedManualMoveRate)} per night. The total will be rescaled only for the new number of nights; the target room's standard rate will not replace it.
                      </p>
                    </div>
                  )}

                  <div className="rounded-lg border border-gray-150 bg-gray-50/50 p-3 space-y-1.5">
                    <p className="font-semibold text-gray-700">Estimated Price Delta</p>
                    <div className="flex items-center justify-between text-xs">
                      <span>Price Difference:</span>
                      <span className={`font-bold ${movePriceDelta > 0 ? "text-amber-600" : movePriceDelta < 0 ? "text-emerald-600" : "text-gray-600"}`}>
                        {movePriceDelta > 0 ? "+" : ""}{formatPrice(movePriceDelta)}
                      </span>
                    </div>
                    {movePriceDelta > 0 && (
                      <p className="text-[10px] text-gray-500 leading-normal">
                        <Info size={12} className="inline mr-1 text-amber-500" />
                        This move results in an upgrade cost. The guest will need to pay the additional balance of <strong>{formatPrice(movePriceDelta)}</strong> onsite.
                      </p>
                    )}
                  </div>

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowMoveForm(false)}
                      className="inline-flex min-h-[38px] items-center justify-center rounded-lg border border-gray-200 px-4 font-semibold text-gray-700 hover:bg-gray-50 active:scale-95"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={moveIsSubmitting || !moveRoomId || !moveCheckIn || !moveCheckOut}
                      className="inline-flex min-h-[38px] items-center justify-center rounded-lg bg-primary px-4 font-semibold text-white hover:bg-primary-dark disabled:opacity-50 active:scale-95"
                    >
                      {moveIsSubmitting ? "Moving..." : "Confirm Move"}
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* EXT-01: Extend stay form */}
            {selectedBooking && showExtendForm && (
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
                  <BedDouble size={14} className="text-primary" aria-hidden="true" />
                  Extend Stay Workstation
                </h3>
                <form onSubmit={handleExtendSubmit} className="rounded-lg border border-gray-200 bg-white p-5 space-y-4 text-xs">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {/* Current room (locked) */}
                    <label className="flex flex-col gap-1.5 font-semibold text-gray-500">
                      Current Room
                      <input
                        type="text"
                        value={`Room ${selectedBooking.roomNumber} (${selectedBooking.roomType})`}
                        readOnly
                        className="min-h-[38px] rounded border border-gray-100 bg-gray-50 px-2 text-xs text-gray-500 cursor-not-allowed"
                      />
                    </label>

                    {/* Current check-in (locked) */}
                    <label className="flex flex-col gap-1.5 font-semibold text-gray-500">
                      Check-In Date
                      <input
                        type="date"
                        value={selectedBooking.checkIn}
                        readOnly
                        className="min-h-[38px] rounded border border-gray-100 bg-gray-50 px-2 text-xs text-gray-500 cursor-not-allowed"
                      />
                    </label>

                    {/* New check-out (editable) */}
                    <label className="flex flex-col gap-1.5 font-semibold text-gray-500">
                      New Check-Out Date
                      <input
                        type="date"
                        required
                        min={(() => {
                          // min = day after current check-out
                          const d = new Date(`${selectedBooking.checkOut}T00:00:00Z`);
                          d.setDate(d.getDate() + 1);
                          return d.toISOString().slice(0, 10);
                        })()}
                        value={extendCheckOut}
                        onChange={(e) => setExtendCheckOut(e.target.value)}
                        className="min-h-[38px] rounded border border-gray-200 px-2 text-xs text-gray-800"
                      />
                    </label>
                  </div>

                  <label className="flex flex-col gap-1.5 font-semibold text-gray-500">
                    Reason for Extending
                    <input
                      type="text"
                      value={extendReason}
                      onChange={(e) => setExtendReason(e.target.value)}
                      placeholder="e.g. Guest requested 1 more night"
                      className="min-h-[38px] rounded border border-gray-200 px-3 text-xs text-gray-800"
                    />
                  </label>

                  {/* Nights delta */}
                  {extendCheckOut && (() => {
                    const currentCO = new Date(`${selectedBooking.checkOut}T00:00:00Z`);
                    const newCO = new Date(`${extendCheckOut}T00:00:00Z`);
                    const extraNights = Math.round((newCO.getTime() - currentCO.getTime()) / 86400000);
                    if (extraNights <= 0) return null;
                    return (
                      <div className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-[10px] leading-relaxed text-primary-dark">
                        <p className="font-bold">Extension adds {extraNights} night{extraNights === 1 ? "" : "s"}</p>
                        <p className="mt-1 opacity-80">The guest will be charged for the additional night{extraNights === 1 ? "" : "s"} at the current rate. Any rate recalculation happens automatically.</p>
                      </div>
                    );
                  })()}

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowExtendForm(false)}
                      className="inline-flex min-h-[38px] items-center justify-center rounded-lg border border-gray-200 px-4 font-semibold text-gray-700 hover:bg-gray-50 active:scale-95"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={extendIsSubmitting || !extendCheckOut}
                      className="inline-flex min-h-[38px] items-center justify-center rounded-lg bg-primary px-4 font-semibold text-white hover:bg-primary-dark disabled:opacity-50 active:scale-95"
                    >
                      {extendIsSubmitting ? "Extending..." : "Confirm Extension"}
                    </button>
                  </div>

                  {/* Per EXT-01: if the guest wants to move rooms AND extend,
                      prefill the move form's check-out with the extend date. */}
                  {extendCheckOut && (
                    <div className="text-center">
                      <button
                        type="button"
                        onClick={() => {
                          setShowExtendForm(false);
                          setMoveCheckOut(extendCheckOut);
                          setMoveReason("Move + extend");
                          setShowMoveForm(true);
                        }}
                        className="text-[10px] text-primary underline hover:text-primary-dark"
                      >
                        Need a different room? Move + extend instead
                      </button>
                    </div>
                  )}
                </form>
              </div>
            )}

            {/* Per EXT-01 (2026-01-27): the Stay History timeline
                renders the booking's `rescheduleHistory[]` inside the
                "Activity & More" section, after the action forms. */}
            {selectedBooking && (selectedBooking.rescheduleHistory?.length ?? 0) > 0 && (
              <StayHistory entries={selectedBooking.rescheduleHistory ?? []} />
            )}
            </BookingDrawerSectionPanel>

            {/* Financial totals (single-room / legacy flat layout — MRB renders Section 2 above) */}
            {!selectedReservationContext && (
            <BookingDrawerSectionPanel
              section="folio"
              activeSection={activeBookingSection}
              primary
              className="lg:sticky lg:top-20 lg:float-right lg:w-[calc(33.333%-1rem)]"
            >
            <div className="space-y-4 rounded-card border border-gray-200 bg-white p-4 shadow-sm">
              {/* Per CWB-04 / decision #122 (2026-07-23): a
                  visible Balance-owed panel for any booking
                  that was confirmed with money still owed.
                  Renders while `confirmedWithBalance != null`
                  AND a current balance remains. Auto-hides at
                  ₱0. The "Settle on check-in" copy tells the
                  staff (and the live drawer itself) that the
                  guest will pay the rest at the front desk —
                  not via the Record Payment flow. */}
              {selectedBooking.confirmedWithBalance != null &&
                (selectedBookingFolio?.balance ?? 0) > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-bold uppercase tracking-wider">Balance owed</p>
                    <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[9px] font-bold text-amber-900">
                      Settle on check-in
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <div>
                      <p className="text-[9px] font-semibold uppercase tracking-widest text-amber-700">Original</p>
                      <p className="font-heading text-sm font-bold text-amber-950">{formatPrice(selectedBooking.confirmedWithBalance)}</p>
                    </div>
                    <div>
                      <p className="text-[9px] font-semibold uppercase tracking-widest text-amber-700">Now</p>
                      <p className="font-heading text-sm font-bold text-amber-950">{formatPrice(selectedBookingFolio?.balance ?? 0)}</p>
                    </div>
                  </div>
                  {selectedBooking.confirmedWithBalanceReason && (
                    <p className="mt-2 border-t border-amber-200 pt-2 text-amber-800">
                      <span className="font-semibold">Reason:</span> {selectedBooking.confirmedWithBalanceReason}
                    </p>
                  )}
                </div>
              )}
              <div>
                <h2 className="text-sm font-bold text-gray-950">Folio summary</h2>
                <p className="mt-1 text-[11px] text-gray-500">Current charges and collections for this stay.</p>
              </div>
              {/* BDUX-05a: Read-first Total / Paid / Balance summary */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-lg bg-gray-50 px-3.5 py-2.5 text-center">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-gray-500">Total</p>
                  <p className="mt-0.5 text-base font-heading font-bold text-gray-950">{formatPrice(selectedBookingFolio?.grandTotal ?? selectedBooking.totalPrice)}</p>
                </div>
                <div className="rounded-lg bg-gray-50 px-3.5 py-2.5 text-center">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-gray-500">Paid</p>
                  <p className="mt-0.5 text-base font-heading font-bold text-emerald-700">{formatPrice(selectedBookingFolio?.paymentsTotal ?? 0)}</p>
                </div>
                <div className={`rounded-lg px-3.5 py-2.5 text-center ${
                  (selectedBookingFolio?.balance ?? 0) > 0
                    ? "bg-red-50"
                    : (selectedBookingFolio?.balance ?? 0) < 0
                      ? "bg-amber-50"
                      : "bg-emerald-50"
                }`}>
                  <p className={`text-[9px] font-bold uppercase tracking-widest ${
                    (selectedBookingFolio?.balance ?? 0) > 0
                      ? "text-red-800"
                      : (selectedBookingFolio?.balance ?? 0) < 0
                        ? "text-amber-800"
                        : "text-emerald-800"
                  }`}>
                    {(selectedBookingFolio?.balance ?? 0) > 0 ? "Balance" : (selectedBookingFolio?.balance ?? 0) < 0 ? "Overpaid" : "Settled"}
                  </p>
                  <p className={`mt-0.5 text-base font-heading font-bold ${
                    (selectedBookingFolio?.balance ?? 0) > 0
                      ? "text-red-600"
                      : (selectedBookingFolio?.balance ?? 0) < 0
                        ? "text-amber-700"
                        : "text-emerald-700"
                  }`}>
                    {formatPrice(Math.abs(selectedBookingFolio?.balance ?? 0))}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-gray-200 bg-gray-50/60 p-3.5 text-xs">
                <h3 className="font-bold text-gray-900">Charge breakdown</h3>
                <div className="mt-3 space-y-2 text-gray-600">
                  <div className="flex items-center justify-between gap-4">
                    <span>Room and booked add-ons</span>
                    <span className="font-semibold text-gray-900">{formatPrice(selectedFolioBaseTotal)}</span>
                  </div>
                  {/* Per OCT-FOL-01 (2026-10-20, decision #298): the
                      BR-12 other add-ons are NOT inside
                      `totalPrice` (BR-12 decision 2 — "added on top
                      of it for the balance"), so they need their own
                      line for the breakdown to add up to the folio
                      total. Without it the desk saw a folio total
                      that was ₱2,000 higher than the sum of the
                      lines above it. */}
                  {(selectedBookingFolio?.otherAddOnTotal ?? 0) > 0 ? (
                    <div className="flex items-center justify-between gap-4">
                      <span>Other add-ons</span>
                      <span className="font-semibold text-gray-900">
                        {formatPrice(selectedBookingFolio?.otherAddOnTotal ?? 0)}
                      </span>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between gap-4">
                    <span>Store charges billed to room</span>
                    <span className="font-semibold text-gray-900">{formatPrice(selectedBookingFolio?.storeTotal ?? 0)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <span>Incidental charges</span>
                    <span className="font-semibold text-gray-900">{formatPrice(selectedBookingFolio?.chargesTotal ?? 0)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-4 border-t border-gray-200 pt-2 font-bold text-gray-950">
                    <span>Folio total</span>
                    <span>{formatPrice(selectedBookingFolio?.grandTotal ?? selectedBooking.totalPrice)}</span>
                  </div>
                </div>
                {selectedBooking.rateBreakdown && (
                  <details className="group mt-3 border-t border-gray-200 pt-3">
                    <summary className="flex cursor-pointer items-center gap-1.5 text-[10px] font-semibold text-gray-500 hover:text-gray-700">
                      <span>View nightly rate details</span>
                      <ChevronRight size={12} className="transition-transform group-open:rotate-90" />
                    </summary>
                    <div className="mt-3 rounded-lg bg-white p-3">
                      <AdminPriceBreakdown
                        breakdown={selectedBooking.rateBreakdown}
                        total={selectedBooking.totalPrice}
                        originalTotalPrice={selectedBooking.originalTotalPrice}
                        discountType={selectedBooking.discountType}
                        discountPct={selectedBooking.discountPct}
                        discountRejected={selectedBooking.discountRejected}
                        // Per VAT-01 (2026-10-12): the admin Tax
                        // (VAT) toggle. When OFF, the drawer's
                        // 12% VAT sub-block is hidden.
                        vatEnabled={isVatEnabled(hotelConfig.vatConfig)}
                      />
                    </div>
                  </details>
                )}
              </div>

              {selectedBooking.paymentProofUrl && (
                <div className="space-y-3">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-gray-400">
                    <CreditCard size={14} className="text-primary" />
                    Payment Proof
                  </h3>
                  {/* Per FOL-01 (2026-08-06, decision #197): the
                      payment-state read in the Folio block is
                      derived through the shared
                      `isPaymentVerified()` helper, not the
                      transient `status === "payment-confirmed"`
                      check. Pre-FOL-01, the inner ternary
                      `status === "payment-confirmed" ? "Verified"
                      : ... : "Pending"` silently showed "Pending"
                      on a booking the staff had already confirmed
                      (status moved to "confirmed" but the
                      verification never went away). The helper
                      ORs the durable `paymentConfirmedAt`
                      timestamp with the transient status, so
                      both shapes render "Verified". The
                      `paymentRejectionReason` branch is
                      unchanged — it's a different axis (the
                      staff explicitly rejected the proof). */}
                  {isPaymentVerified(selectedBooking) || selectedBooking.status === "confirmed" || selectedBooking.paymentRejectionReason ? (
                    <div className="flex items-center justify-between rounded-lg border border-gray-200 bg-white px-4 py-3">
                      <div className="space-y-0.5 text-xs">
                        <p className="font-semibold text-gray-800">
                          {/* Per FOL-02 (2026-08-06, decision #198):
                              the Folio's proof card also routes
                              through the computed reference
                              (live subcollection listener +
                              persisted array fallback) so a
                              new booking's verified reference
                              doesn't show as "No reference"
                              forever. Same helper as the
                              header — `selectedBookingLatestReference`
                              memo above. The fallback to
                              "No reference" stays for the
                              pre-payment-uploaded case (no
                              proof yet, no record). */}
                          {selectedBooking.paymentMethod} · {selectedBookingLatestReference || "No reference"}
                        </p>
                        <p className="text-[10px] text-gray-400">
                          {isPaymentVerified(selectedBooking) ? "Verified" : selectedBooking.paymentRejectionReason ? `Rejected: ${selectedBooking.paymentRejectionReason}` : "Pending"}
                        </p>
                      </div>
                      <button type="button" onClick={() => setImagePreview({ title: `Payment proof for ${selectedBooking.bookingRef}`, url: selectedBooking.paymentProofUrl ?? "" })} className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-[10px] font-bold text-gray-700 hover:bg-gray-50">
                        <Eye size={13} className="inline mr-1" />
                        View proof
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-gray-200 bg-white p-4">
                      <div className="grid gap-4 sm:grid-cols-[112px_1fr]">
                        <button
                          type="button"
                          onClick={() => setImagePreview({ title: `Payment proof for ${selectedBooking.bookingRef}`, url: selectedBooking.paymentProofUrl ?? "" })}
                          className="block overflow-hidden rounded-lg border border-gray-200 bg-gray-50"
                        >
                          <img
                            src={selectedBooking.paymentProofUrl}
                            alt={`Payment proof for ${selectedBooking.bookingRef}`}
                            className="h-28 w-full object-cover"
                          />
                        </button>
                        <div className="flex flex-col justify-center gap-2 text-xs text-gray-600">
                          <p className="font-semibold text-gray-900">
                            Method: {selectedBooking.paymentMethod ? getOnsitePaymentMethodLabel(selectedBooking.paymentMethod) : "Not specified"}
                          </p>
                          {getLatestPaymentReference(selectedBooking) && (
                            <p className="font-semibold text-gray-900">
                              Ref: {getLatestPaymentReference(selectedBooking)}
                            </p>
                          )}
                          {selectedBooking.status === "payment-uploaded" && (
                            <>
                              {/* Per VPM-01 (decision #322): the IDG
                                  gate on the drawer's verify action.
                                  The dashboard's pending-payments
                                  card has blocked this since decision
                                  #227; the drawer did not, so it was a
                                  one-click bypass of the "verify money,
                                  reject ID later" gap the gate exists
                                  to close. The banner points the desk
                                  at the drawer's OWN ID verification
                                  (the check-in section below), which
                                  stays open — that is how the gate is
                                  cleared. */}
                              {selectedVerifyScopeIdgBlocked && (
                                <div
                                  role="alert"
                                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[10px] text-amber-900"
                                >
                                  <p className="font-bold uppercase tracking-wider text-amber-800">
                                    Senior/PWD ID pending verification
                                  </p>
                                  <p className="mt-1">
                                    {selectedVerifyScopeRooms
                                      .filter((r) => r.discountType === "senior" || r.discountType === "pwd")
                                      .filter((r) => r.discountVerified !== true && r.discountRejected !== true)
                                      .map((r) => `Room ${r.roomNumber}`)
                                      .join(", ") || "Affected room"}{" "}
                                    — verify the discount ID in the check-in section below before recording
                                    payment.
                                  </p>
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={openVerifyPaymentModal}
                                disabled={selectedVerifyScopeIdgBlocked}
                                aria-disabled={selectedVerifyScopeIdgBlocked}
                                title={
                                  selectedVerifyScopeIdgBlocked
                                    ? "Verify the senior/PWD ID before verifying payment — use the check-in section below"
                                    : "Verify the uploaded proof and record the payment"
                                }
                                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-green-600 px-3 text-[10px] font-bold text-white transition hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <ShieldCheck size={13} />
                                Verify & Record Payment
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => setImagePreview({ title: `Payment proof for ${selectedBooking.bookingRef}`, url: selectedBooking.paymentProofUrl ?? "" })}
                            className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-[10px] font-bold text-gray-700 transition hover:bg-gray-50"
                          >
                            <Eye size={13} />
                            View proof
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
            </BookingDrawerSectionPanel>
            )}

            {/* Breakfast selections summary link — full editor lives in the Breakfast tab */}
            <BookingDrawerSectionPanel section="check-in" activeSection={effectiveRoomSection}>
            {(selectedBooking.breakfastSelections && Object.keys(selectedBooking.breakfastSelections).length > 0) && (selectedBooking.status === "confirmed" || selectedBooking.status === "checked-in") && (() => {
              const recordedCount = selectedBookingBreakfastSlots.slots.size;
              const totalSlots = selectedBooking.numGuests * getStayDates(selectedBooking).length;
              return (
                <div
                  data-testid="checkin-breakfast-summary-card"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-gray-200 bg-white px-4 py-3 text-xs"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Utensils size={14} className="shrink-0 text-primary" aria-hidden="true" />
                    <span className="font-bold text-gray-900">Breakfast Selections</span>
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                      {recordedCount} of {totalSlots} {recordedCount === 1 ? "meal" : "meals"}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="checkin-open-breakfast-tab-btn"
                    onClick={() => {
                      if (selectedReservationContext) {
                        setMrbRoomTab("breakfast");
                      } else {
                        setActiveBookingSection("breakfast");
                      }
                    }}
                    className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-[11px] font-bold text-gray-700 transition hover:border-primary hover:text-primary"
                  >
                    Open Breakfast tab
                    <ChevronRight size={13} aria-hidden="true" />
                  </button>
                </div>
              );
            })()}
            </BookingDrawerSectionPanel>

            {!selectedReservationContext && (
            <>
            <BookingDrawerSectionPanel section="folio" activeSection={activeBookingSection} className="lg:w-[calc(66.667%-0.5rem)]">
            {(() => {
              const hasVoucherOrDiscount = selectedBooking.discountType || selectedBooking.voucherCode;
              // Per DSC-05 (2026-08-20, decision #228): the folio
              // chip mirrors the check-in chip's 3-state shape
              // (verified / rejected / pending) so the desk sees the
              // same status pill on both surfaces. The pre-DSC-05
              // 2-state ternary always rendered "Pending review"
              // on rejection — that's the operator-reported bug.
              const renderDiscountChip = () => {
                if (selectedBooking.discountVerified) {
                  return (
                    <span className="ml-1 inline-flex items-center gap-1 rounded bg-green-50 px-1.5 py-0.5 text-[10px] font-bold text-green-700">
                      ✓ Verified
                    </span>
                  );
                }
                if (selectedBooking.discountRejected) {
                  return (
                    <span className="ml-1 inline-flex items-center gap-1 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                      ✗ Rejected
                    </span>
                  );
                }
                return (
                  <span className="ml-1 inline-flex items-center gap-1 rounded bg-yellow-50 px-1.5 py-0.5 text-[10px] font-bold text-yellow-700">
                    ⌛ Pending Review
                  </span>
                );
              };
              const canReverify = !!selectedBooking.discountRejected && RESCHEDULABLE_STATUSES.includes(selectedBooking.status);
              return (
                <div className="flex flex-col gap-3 rounded-card border border-gray-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
                      <ShieldCheck size={14} className="text-primary" />
                      Discount or voucher
                    </h3>
                    <div className="mt-1 space-y-1 text-[11px] text-gray-500">
                      {hasVoucherOrDiscount ? (
                        <>
                          {selectedBooking.discountType && (
                            <p>
                              {selectedBooking.discountType === "senior" ? "Senior Citizen (20%)" : "PWD (20%)"}
                              {renderDiscountChip()}
                            </p>
                          )}
                          {selectedBooking.voucherCode && <p>Voucher {selectedBooking.voucherCode}</p>}
                          {selectedBooking.appliedPromotion && (
                            <p className="inline-flex flex-wrap items-center gap-1.5 text-primary font-medium">
                              <span>Promo: {selectedBooking.appliedPromotion.name}</span>
                              {Number(selectedBooking.appliedPromotion.regularRoomSubtotal || 0) >
                                Number(selectedBooking.appliedPromotion.promoRoomSubtotal ?? selectedBooking.appliedPromotion.regularRoomSubtotal ?? 0) && (
                                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold">
                                  Saved ₱
                                  {(
                                    Number(selectedBooking.appliedPromotion.regularRoomSubtotal || 0) -
                                    Number(selectedBooking.appliedPromotion.promoRoomSubtotal ?? 0)
                                  ).toLocaleString()}
                                </span>
                              )}
                            </p>
                          )}
                        </>
                      ) : selectedBooking.appliedPromotion ? (
                        <p className="inline-flex flex-wrap items-center gap-1.5 text-primary font-medium">
                          <span>Promo: {selectedBooking.appliedPromotion.name}</span>
                          {Number(selectedBooking.appliedPromotion.regularRoomSubtotal || 0) >
                            Number(selectedBooking.appliedPromotion.promoRoomSubtotal ?? selectedBooking.appliedPromotion.regularRoomSubtotal ?? 0) && (
                            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold">
                              Saved ₱
                              {(
                                Number(selectedBooking.appliedPromotion.regularRoomSubtotal || 0) -
                                Number(selectedBooking.appliedPromotion.promoRoomSubtotal ?? 0)
                              ).toLocaleString()}
                            </span>
                          )}
                        </p>
                      ) : (
                        <p>No booking-level discount has been applied.</p>
                      )}
                    </div>
                  </div>
                  {/* Per DSC-05 (2026-08-20, decision #228): the
                      `Apply discount` button is unchanged on its
                      rendering condition (`!hasVoucherOrDiscount &&
                      RESCHEDULABLE_STATUSES.includes(status)`).
                      On rejection, `hasVoucherOrDiscount` stays
                      truthy because `discountType` is still set, so
                      the existing gate keeps `Apply discount`
                      hidden — the desk should re-verify the original
                      ID (Re-verify ID below), not re-apply the
                      rejected discount. Per IDG #227, the rejected
                      branch still satisfies the dashboard gate's
                      "verified or rejected" check. */}
                  {!hasVoucherOrDiscount && RESCHEDULABLE_STATUSES.includes(selectedBooking.status) && (
                    <button
                      type="button"
                      onClick={() => { setStaffDiscountType(""); setStaffVoucherCode(""); setShowDiscountForm(true); }}
                      className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-primary/30 bg-white px-4 text-xs font-bold text-primary-dark hover:bg-primary-light sm:w-auto"
                    >
                      <Plus size={14} />
                      Apply discount
                      {/* Per MRB-12 (2026-08-03, per decision #179 —
                          proposed): the discount action is per-room
                          by default. The form gains a "This room" /
                          "All N rooms" segmented control in
                          MRB-12-05; the chip here is informational
                          so the desk sees the scope before opening
                          the modal. Hidden for N=1 / legacy (the
                          `renderActionScope` helper gates on
                          `selectedReservationContext`). */}
                      {renderActionScope("room")}
                    </button>
                  )}
                  {/* Per DSC-05 (2026-08-20, decision #228): on
                      rejection the desk needs a UI path back to
                      verifying the (physically re-checked or
                      OSCA-resubmitted) ID. Opens a `ConfirmForm`
                      that cites the prior rejection audit cluster +
                      runs the existing approve-discount writer. */}
                  {canReverify && (
                    <button
                      type="button"
                      data-testid="dsc-05-reverify-discount"
                      onClick={() => setShowReverifyDiscountConfirm(true)}
                      className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-600/30 bg-emerald-50 px-4 text-xs font-bold text-emerald-700 hover:bg-emerald-100 sm:w-auto"
                    >
                      <ShieldCheck size={14} />
                      Re-verify ID
                    </button>
                  )}
                </div>
              );
            })()}
            {/* Per DSC-05 (2026-08-20, decision #228): the folio
                re-verify confirm — fires the SAME updateDoc payload
                as the check-in `Approve Discount` handler above
                (line 5914-5924). The audit-cluster fields are
                already hydrated by FOL-02 (#198). The reason field
                on the ConfirmForm captures the staff's free-text note
                (stored only in the toast / not on the doc — mirrors
                the existing approve-discount writer which doesn't
                stamp a free-text note either). The lifecycle is
                closed-and-reopened: `discountVerified` flips true,
                `discountVerifiedBy` stamps, `discountRejected`
                clears. No new email action; no re-send of the
                original rejection (per the DSC-05 spec). */}
            {showReverifyDiscountConfirm && selectedBooking.discountRejected && (
              <ConfirmForm
                title="Re-verify this rejected discount?"
                message={
                  <div className="space-y-3 text-xs text-gray-700">
                    <p>
                      This booking's <strong>{selectedBooking.discountType?.toUpperCase()}</strong> discount was rejected.
                    </p>
                    <p className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 leading-relaxed">
                      <strong>{staffNameFor(staffNameMap, selectedBooking.discountRejectedBy, "Staff")}</strong> · {selectedBooking.discountRejectionReason || "No reason recorded"}
                    </p>
                    {selectedBooking.discountIdPhotoUrl ? (
                      <div
                        data-testid="reverify-discount-id-preview"
                        className="max-w-[260px] overflow-hidden rounded-lg border border-gray-200 bg-white"
                      >
                        <button
                          type="button"
                          onClick={() => setImagePreview({
                            title: `${selectedBooking.discountType?.toUpperCase()} ID for ${selectedBooking.bookingRef}`,
                            url: selectedBooking.discountIdPhotoUrl ?? ""
                          })}
                          className="block w-full"
                        >
                          <img
                            src={selectedBooking.discountIdPhotoUrl}
                            alt={`${selectedBooking.discountType} ID`}
                            className="h-auto max-h-44 w-full object-cover hover:opacity-90"
                          />
                        </button>
                        <p className="border-t border-gray-150 bg-gray-50 py-1 text-center text-[10px] text-gray-500">
                          Click ID image to enlarge
                        </p>
                      </div>
                    ) : (
                      <p
                        data-testid="reverify-discount-no-id"
                        className="rounded-lg border border-red-200 bg-red-50/60 px-3 py-2 text-[11px] font-medium text-red-700"
                      >
                        No ID photo is attached to this booking. Please sight the guest&apos;s physical ID before restoring the discount.
                      </p>
                    )}
                    <p className="text-gray-600">
                      Confirming marks this ID as verified and restores the discount on the folio.
                    </p>
                  </div>
                }
                confirmLabel="Re-verify and restore discount"
                cancelLabel="Back"
                variant="primary"
                onConfirm={async () => {
                  try {
                    const updatedFields = {
                      discountVerified: true,
                      // Per ATR-07 / finding 7 (2026-11-20): the UID,
                      // not the email. The rules now pin
                      // `discountVerifiedBy` to the CALLER's own uid
                      // (`bookingActorFieldsOwnedByCaller()`), so a
                      // client write that claims a colleague is
                      // rejected at the database — and a write that
                      // stamps an email would be rejected too, which
                      // is exactly the point: the attribution has to
                      // be an identity the rules can check.
                      discountVerifiedBy: currentUser?.uid || "",
                      discountRejected: false
                    };
                    const bookingDocRef = doc(db, "bookings", selectedBooking.id);
                    await updateDoc(bookingDocRef, {
                      ...updatedFields,
                      updatedAt: serverTimestamp()
                    });
                    syncSelectedBooking(updatedFields);
                    toast.success(
                      "Discount re-verified",
                      `Verified by ${currentUser?.email || "staff"}`
                    );
                    setShowReverifyDiscountConfirm(false);
                  } catch (err: any) {
                    console.error("Failed to re-verify discount:", err);
                    toast.error("Failed to re-verify discount", err.message);
                  }
                }}
                onCancel={() => setShowReverifyDiscountConfirm(false)}
              />
            )}
            </BookingDrawerSectionPanel>

            {/* Government discount verification moved above registration in primary check-in panel */}

            <BookingDrawerSectionPanel section="folio" activeSection={activeBookingSection} className="lg:w-[calc(66.667%-0.5rem)]">
            {selectedBooking.memberId && ["confirmed", "checked-in", "checked-out"].includes(selectedBooking.status) && (
              <div className="rounded-card border border-primary/20 bg-primary-light/30 p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold text-gray-900 uppercase tracking-wider">Spark Rewards Redemption</h3>
                    <p className="mt-1 text-[11px] text-gray-600">
                      {selectedBookingMember
                        ? `${selectedBookingMember.fullName || "Member"} · ${selectedBookingMember.memberNumber} · ${selectedBookingMember.rewardsPoints} pts`
                        : `Linked member: ${selectedBooking.memberId}`}
                    </p>
                  </div>
                  {selectedBooking.pointsRedeemed > 0 && (
                    <span className="rounded bg-white px-2 py-1 text-[10px] font-bold text-primary-dark">
                      {selectedBooking.pointsRedeemed} pts = {formatPrice(selectedBooking.pointsRedeemedValue || 0)}
                    </span>
                  )}
                </div>

                {selectedBooking.pointsRedeemed > 0 ? (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs text-gray-700">
                      Redemption already applied to this booking total.
                    </p>
                    {currentUser?.role === "admin" && selectedBooking.status === "confirmed" && (
                      <button
                        type="button"
                        disabled={isRedeemingPoints}
                        onClick={() => void handleUndoRedemption()}
                        className="min-h-[38px] rounded-lg border border-red-200 bg-white px-3 text-[11px] font-bold text-red-600 hover:bg-red-50 disabled:opacity-60"
                      >
                        Undo Redemption
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                    <label className="flex flex-col gap-2 text-[10px] font-semibold text-gray-600">
                      Points to redeem
                      <input
                        type="number"
                        min={1}
                        max={selectedBookingMember?.rewardsPoints || undefined}
                        value={redeemPointsInput}
                        onChange={(e) => setRedeemPointsInput(e.target.value)}
                        className="min-h-[44px] rounded border border-gray-200 bg-white px-3 text-xs"
                      />
                      <span className="font-normal text-gray-500">
                        {currentUser?.role === "admin"
                          ? `Preview: ${formatPrice(redemptionValue)} off · new total ${formatPrice(Math.max(0, selectedBooking.totalPrice - redemptionValue))}`
                          : "Admin role required to apply points redemptions."}
                      </span>
                    </label>
                    <button
                      type="button"
                      disabled={currentUser?.role !== "admin" || isRedeemingPoints || pointsToRedeem <= 0}
                      onClick={() => void handleRedeemPoints()}
                      className="min-h-[44px] rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Apply Points
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Onsite payments ledger */}
            <div className="space-y-3.5 rounded-card border border-gray-200 bg-white p-4">
              {!selectedReservationContext &&
                pendingEditRequests
                  .filter((req) => req.bookingId === selectedBooking.id && req.kind === "payment-correction")
                  .map((req) => (
                    <PendingBookingEditCard
                      key={req.id}
                      request={req}
                      isAdmin={currentUser?.role === "admin"}
                      currentUid={currentUser?.uid || ""}
                      onApprove={async (input) => {
                        const res = await approveBookingEditRequest(input);
                        if (res.success) toast.success("Payment correction approved", "Void & replace applied.");
                        return res;
                      }}
                      onReject={async (input) => {
                        const res = await rejectBookingEditRequest(input);
                        if (res.success) toast.info("Payment correction rejected", "Request marked rejected.");
                        return res;
                      }}
                      onWithdraw={async (id) => {
                        const res = await withdrawBookingEditRequest(id);
                        if (res.success) toast.info("Edit request withdrawn", "Request cancelled.");
                        return res;
                      }}
                    />
                  ))}
              <div>
                <h3 className="text-xs font-bold text-gray-900">Payment history</h3>
                <p className="mt-1 text-[11px] text-gray-500">Immutable onsite collections and refunds.</p>
              </div>
              
              <div className="space-y-2">
                {selectedBookingPayments.length > 0 ? (() => {
                  const paymentList = (
                    <div className="divide-y divide-gray-100 border border-gray-200 rounded-lg p-3 space-y-2 bg-gray-50/50">
                      {selectedBookingPayments.map((pay) => (
                        <div key={pay.id} className="pt-2 first:pt-0 flex justify-between items-center gap-2 text-xs">
                          <div className="min-w-0 flex-1">
                            <p className={`font-semibold ${pay.voided ? "line-through text-gray-400" : "text-gray-800"}`}>
                              {pay.type === "refund" ? `Refund — ${pay.reason || pay.note}` : pay.note || "Onsite Payment"}
                              {pay.voided && (
                                <span className="ml-1.5 inline-block rounded bg-gray-200 px-1.5 py-0.5 text-[9px] font-bold uppercase text-gray-600 no-underline">
                                  Voided
                                </span>
                              )}
                            </p>
                            <p className="text-[9px] text-gray-400">
                              {pay.recordedAt.split("T")[0]} via {getOnsitePaymentMethodLabel(pay.method)}
                              {pay.transactionReference ? ` · Ref: ${pay.transactionReference}` : ""}
                              {pay.approvedBy ? ` · approved by ${pay.approvedBy}` : ""}
                              {pay.voided && pay.voidReason ? ` · Void reason: ${pay.voidReason}` : ""}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={`font-bold ${pay.voided ? "line-through text-gray-400" : pay.type === "refund" ? "text-red-600" : "text-green-700"}`}>
                              {pay.amount >= 0 ? "+" : ""}{formatPrice(pay.amount)}
                            </span>
                            {pay.type !== "refund" && pay.amount > 0 && !pay.voided && pay.path && (BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(selectedBooking.status) && (
                              <button
                                type="button"
                                onClick={() => setPaymentCorrectionTarget(pay)}
                                className="min-h-[32px] rounded border border-gray-250 bg-white px-2 text-[10px] font-semibold text-gray-700 hover:bg-gray-50"
                              >
                                {currentUser?.role === "admin" ? "Correct" : "Request correction"}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                  if (selectedBookingPayments.length >= 4) {
                    return (
                      <details className="group" defaultChecked>
                        <summary className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-gray-600 hover:text-gray-800 [&::-webkit-details-marker]:hidden">
                          <ChevronRight size={14} className="transition-transform group-open:rotate-90" />
                          {selectedBookingPayments.length} entries
                        </summary>
                        <div className="mt-2">{paymentList}</div>
                      </details>
                    );
                  }
                  return paymentList;
                })() : (
                  <p className="rounded-lg border border-dashed border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-gray-500">No onsite payments recorded.</p>
                )}

                {/* The sticky drawer footer owns the sole primary Collect action while a balance is due. */}
                {(["confirmed", "checked-in", "checked-out"] as string[]).includes(selectedBooking.status) && (() => {
                  const folioBalance = getBookingFolio(selectedBooking).balance;
                  if (folioBalance > 0) return null;
                  return (
                    <button
                      type="button"
                      onClick={() => openRecordPaymentForBalance(folioBalance)}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 sm:w-auto"
                    >
                      <CreditCard size={13} />
                      Record payment
                    </button>
                  );
                })()}

                {currentUser?.role === "admin" && selectedBookingPayments.some((payment) => payment.amount > 0) && (
                  <button
                    type="button"
                    onClick={() => { setRefundAmount(""); setRefundMethod("cash"); setRefundReason(""); setShowRefundModal(true); }}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 text-xs font-bold text-red-700 hover:bg-red-50 sm:w-auto"
                  >
                    <CreditCard size={13} />
                    Record Refund
                  </button>
                )}
              </div>
            </div>
            </BookingDrawerSectionPanel>
            </>
            )}

            {/* Early Check-In Request Panel */}
            <BookingDrawerSectionPanel section="overview" activeSection={effectiveRoomSection} primary>
            {!selectedBooking.earlyCheckIn
              && currentUser?.role === "admin"
              && ["payment-confirmed", "confirmed"].includes(selectedBooking.status) && (
              <div data-testid="admin-grant-early-checkin-panel">
                {earlyCheckInAction !== "grant" ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
                    <div className="flex items-center gap-2">
                      <Clock size={14} className="shrink-0 text-emerald-700" aria-hidden="true" />
                      <span>
                        <strong>Early check-in:</strong>{" "}
                        <span className="text-emerald-800">None requested</span>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEarlyCheckInAction("grant");
                        setEarlyCheckInTimeOverride(EARLY_CHECKIN_DEFAULT_TIME);
                        setEarlyCheckInStaffNote("");
                      }}
                      className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-[11px] font-bold text-white shadow-sm transition hover:bg-emerald-700 active:scale-95"
                    >
                      <CheckCircle2 size={13} />
                      Grant early check-in
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-bold">Grant early check-in</p>
                        <p className="mt-1 text-emerald-800">Add an early arrival time directly to this booking. The guest will be notified by email.</p>
                      </div>
                      <button
                        type="button"
                        aria-expanded={true}
                        onClick={() => setEarlyCheckInAction(null)}
                        className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-bold text-emerald-800 transition hover:bg-emerald-100"
                      >
                        Collapse
                        <ChevronDown size={14} className="rotate-180" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="space-y-3 border-t border-emerald-200 pt-3">
                      <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                        Early Check-In Time
                        <select
                          value={earlyCheckInTimeOverride}
                          onChange={(e) => setEarlyCheckInTimeOverride(e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-emerald-200 bg-white px-3 text-xs text-gray-900 outline-none"
                        >
                          {EARLY_CHECKIN_TIME_OPTIONS.map((time) => (
                            <option key={time} value={time}>{time}</option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                        Staff Note (optional, sent to guest)
                        <textarea
                          value={earlyCheckInStaffNote}
                          onChange={(e) => setEarlyCheckInStaffNote(e.target.value)}
                          placeholder="e.g. Please proceed to the front desk when you arrive."
                          maxLength={500}
                          rows={2}
                          className="min-h-[72px] w-full resize-none rounded-lg border border-emerald-200 bg-white p-3 text-xs text-gray-800 outline-none"
                        />
                      </label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={isResolvingEarlyCheckIn || !earlyCheckInTimeOverride}
                          onClick={async () => {
                            setIsResolvingEarlyCheckIn(true);
                            try {
                              const result = await grantEarlyCheckin(selectedBooking.id, earlyCheckInTimeOverride, earlyCheckInStaffNote || undefined);
                              if (!result.success) {
                                toast.error("Early check-in not granted", result.error || "Please try again.");
                                return;
                              }
                              const now = new Date().toISOString();
                              syncSelectedBooking({
                                earlyCheckIn: {
                                  source: "staff-granted",
                                  status: "approved",
                                  requestedTime: earlyCheckInTimeOverride,
                                  notes: "",
                                  requestedAt: now,
                                  resolvedAt: now,
                                  resolvedBy: currentUser?.email || "Administrator",
                                  staffNote: earlyCheckInStaffNote || null,
                                  confirmedTime: earlyCheckInTimeOverride
                                }
                              } as Partial<Booking>);
                              setEarlyCheckInAction(null);
                              toast.success("Early check-in granted", "The guest has been notified by email.");
                            } finally {
                              setIsResolvingEarlyCheckIn(false);
                            }
                          }}
                          className="inline-flex min-h-[44px] flex-grow items-center justify-center gap-1.5 rounded-lg bg-emerald-600 text-[11px] font-bold text-white shadow-sm transition hover:bg-emerald-700 active:scale-95 disabled:opacity-60"
                        >
                          {isResolvingEarlyCheckIn && <Loader2 size={13} className="animate-spin" />}
                          Grant & notify guest
                        </button>
                        <button
                          type="button"
                          onClick={() => setEarlyCheckInAction(null)}
                          className="min-h-[44px] rounded-lg border border-emerald-200 bg-white px-4 text-[11px] font-bold text-gray-700 hover:bg-emerald-50"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
            {selectedBooking.earlyCheckIn && ["payment-confirmed", "confirmed", "checked-in"].includes(selectedBooking.status) && (() => {
              const eci = selectedBooking.earlyCheckIn!;
              const isResolved = eci.status === "approved" || eci.status === "declined";
              const isStaffGranted = eci.source === "staff-granted";
              const canManage = !isStaffGranted || currentUser?.role === "admin";
              const statusColors = {
                requested: "bg-amber-50 border-amber-200 text-amber-800",
                approved: "bg-emerald-50 border-emerald-200 text-emerald-800",
                declined: "bg-red-50 border-red-200 text-red-700"
              };
              const isExpanded = Boolean(earlyCheckInAction)
                || (earlyCheckInToggle?.bookingId === selectedBooking.id
                  ? earlyCheckInToggle.open
                  : !isResolved);

              const handleToggleEarlyCheckIn = () => {
                if (isExpanded) {
                  setEarlyCheckInAction(null);
                  setEarlyCheckInToggle({ bookingId: selectedBooking.id, open: false });
                  return;
                }
                setEarlyCheckInToggle({ bookingId: selectedBooking.id, open: true });
              };

              const summaryTime = eci.confirmedTime || eci.requestedTime;
              const statusLabel = isStaffGranted && eci.status === "approved" ? "granted" : eci.status;
              const toggleLabel = isExpanded
                ? "Collapse"
                : (!isResolved ? "Review" : (canManage ? "Change" : "Details"));

              return (
                <div
                  data-testid="early-checkin-resolved-banner"
                  className={`overflow-hidden rounded-lg border text-xs ${statusColors[eci.status as keyof typeof statusColors] || "bg-gray-50 border-gray-200 text-gray-700"}`}
                >
                  <button
                    type="button"
                    data-testid="expand-early-checkin-btn"
                    aria-expanded={isExpanded}
                    onClick={handleToggleEarlyCheckIn}
                    className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-black/[0.03]"
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                      {eci.status === "approved" ? (
                        <CheckCircle2 size={14} className="shrink-0 text-emerald-600" aria-hidden="true" />
                      ) : eci.status === "declined" ? (
                        <XCircle size={14} className="shrink-0 text-red-600" aria-hidden="true" />
                      ) : (
                        <Clock size={14} className="shrink-0 text-amber-600" aria-hidden="true" />
                      )}
                      <span className="font-bold">
                        Early check-in {statusLabel}
                        {(eci.status === "approved" || eci.status === "requested") && summaryTime
                          ? ` for ${summaryTime}`
                          : ""}
                      </span>
                      {!isExpanded && eci.notes && (
                        <span className="min-w-0 truncate italic opacity-80">"{eci.notes}"</span>
                      )}
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold">
                      {toggleLabel}
                      <ChevronDown
                        size={14}
                        aria-hidden="true"
                        className={`transition-transform duration-150 ${isExpanded ? "rotate-180" : ""}`}
                      />
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="space-y-3 border-t border-current/10 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[10px] font-bold uppercase tracking-wide">
                          {isStaffGranted ? "Early Check-In Grant" : "Early Check-In Request"} · Status: {statusLabel}
                        </p>
                        {eci.resolvedBy && (
                          <span className="text-[10px] text-gray-500">Resolved by {eci.resolvedBy}</span>
                        )}
                      </div>

                      <div className="grid gap-1.5 text-xs sm:grid-cols-2">
                        <div>
                          <p className="text-[10px] font-bold uppercase text-gray-500">{isStaffGranted ? "Granted Time" : "Requested Time"}</p>
                          <p className="font-semibold text-gray-900">{eci.requestedTime || "Not specified"}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase text-gray-500">{isStaffGranted ? "Granted" : "Submitted"}</p>
                          <p className="font-semibold text-gray-900">{eci.requestedAt ? new Date(eci.requestedAt).toLocaleDateString(config.locale, { month: "short", day: "numeric", year: "numeric" }) : "—"}</p>
                        </div>
                        {eci.notes && (
                          <div className="sm:col-span-2">
                            <p className="text-[10px] font-bold uppercase text-gray-500">Guest Notes</p>
                            <p className="italic text-gray-700">"{eci.notes}"</p>
                          </div>
                        )}
                        {eci.staffNote && (
                          <div className="sm:col-span-2">
                            <p className="text-[10px] font-bold uppercase text-gray-500">Staff Note</p>
                            <p className="italic text-gray-700">"{eci.staffNote}"</p>
                          </div>
                        )}
                      </div>

                      {!earlyCheckInAction && canManage && (
                        <div className="flex gap-2 border-t border-current/10 pt-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEarlyCheckInAction("approve");
                              setEarlyCheckInTimeOverride(
                                EARLY_CHECKIN_TIME_OPTIONS.includes(eci.confirmedTime || eci.requestedTime)
                                  ? (eci.confirmedTime || eci.requestedTime)
                                  : EARLY_CHECKIN_DEFAULT_TIME
                              );
                              setEarlyCheckInStaffNote("");
                            }}
                            className="inline-flex min-h-[36px] flex-grow items-center justify-center gap-1.5 rounded-lg bg-emerald-600 text-[11px] font-bold text-white shadow-sm transition hover:bg-emerald-700 active:scale-95"
                          >
                            <CheckCircle2 size={13} />
                            {isStaffGranted ? "Change time" : (isResolved && eci.status === "approved" ? "Re-approve" : "Approve")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEarlyCheckInAction("decline");
                              setEarlyCheckInTimeOverride("");
                              setEarlyCheckInStaffNote("");
                            }}
                            className="inline-flex min-h-[36px] flex-grow items-center justify-center gap-1.5 rounded-lg bg-red-50 text-[11px] font-bold text-red-600 transition hover:bg-red-100"
                          >
                            <XCircle size={13} />
                            {isStaffGranted ? "Remove grant" : (isResolved && eci.status === "declined" ? "Re-decline" : "Decline")}
                          </button>
                        </div>
                      )}

                      {!canManage && (
                        <p className="border-t border-current/10 pt-2 text-[10px] font-semibold text-gray-600">
                          Granted by an administrator. Admin access is required to change it.
                        </p>
                      )}

                      {earlyCheckInAction && (
                        <div className="space-y-3 border-t border-current/10 pt-3">
                          <p className="text-xs font-bold text-gray-800">
                            {isStaffGranted
                              ? (earlyCheckInAction === "approve" ? "Change Early Check-In Time" : "Remove Early Check-In")
                              : (earlyCheckInAction === "approve" ? "Confirm Approval" : "Confirm Decline")}
                          </p>

                          {earlyCheckInAction === "approve" && (
                            <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wider text-gray-500">
                              Confirmed Check-In Time
                              <select
                                value={earlyCheckInTimeOverride}
                                onChange={(e) => setEarlyCheckInTimeOverride(e.target.value)}
                                className="min-h-[36px] w-full rounded border border-gray-200 bg-white px-2 text-xs text-gray-900 outline-none"
                              >
                                {EARLY_CHECKIN_TIME_OPTIONS.map((time) => (
                                  <option key={time} value={time}>{time}</option>
                                ))}
                              </select>
                            </label>
                          )}

                          <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wider text-gray-500">
                            Staff Note (sent to guest)
                            <textarea
                              value={earlyCheckInStaffNote}
                              onChange={(e) => setEarlyCheckInStaffNote(e.target.value)}
                              placeholder={
                                earlyCheckInAction === "approve"
                                  ? "e.g. Room will be ready by 10 AM, please proceed to front desk..."
                                  : "e.g. All rooms are occupied until standard check-in time..."
                              }
                              rows={2}
                              className="w-full resize-none rounded border border-gray-200 bg-white p-2 text-xs text-gray-800 outline-none"
                            />
                          </label>

                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={isResolvingEarlyCheckIn}
                              onClick={async () => {
                                setIsResolvingEarlyCheckIn(true);
                                try {
                                  const status = earlyCheckInAction === "approve" ? "approved" : "declined";
                                  const confirmedTime = status === "approved" ? (earlyCheckInTimeOverride || undefined) : undefined;
                                  const result = await resolveEarlyCheckin(selectedBooking.id, status, earlyCheckInStaffNote || undefined, confirmedTime);
                                  if (!result.success) {
                                    toast.error("Failed to resolve", result.error || "An unexpected error occurred.");
                                  } else {
                                    toast.success(
                                      isStaffGranted
                                        ? (earlyCheckInAction === "approve" ? "Early check-in updated" : "Early check-in removed")
                                        : (earlyCheckInAction === "approve" ? "Early check-in approved" : "Early check-in declined"),
                                      "Guest will be notified by email."
                                    );
                                    setEarlyCheckInAction(null);
                                    setEarlyCheckInToggle({ bookingId: selectedBooking.id, open: false });
                                    syncSelectedBooking({
                                      earlyCheckIn: {
                                        ...eci,
                                        status,
                                        resolvedAt: new Date().toISOString(),
                                        resolvedBy: currentUser?.email || "Staff",
                                        staffNote: earlyCheckInStaffNote || null,
                                        confirmedTime: confirmedTime || null
                                      }
                                    } as Partial<Booking>);
                                  }
                                } finally {
                                  setIsResolvingEarlyCheckIn(false);
                                }
                              }}
                              className={`inline-flex min-h-[36px] flex-grow items-center justify-center gap-1.5 rounded-lg text-[11px] font-bold text-white shadow-sm transition active:scale-95 disabled:opacity-60 ${
                                earlyCheckInAction === "approve" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"
                              }`}
                            >
                              {isResolvingEarlyCheckIn ? <Loader2 size={13} className="animate-spin" /> : null}
                              {isStaffGranted
                                ? (earlyCheckInAction === "approve" ? "Update & notify guest" : "Remove & notify guest")
                                : (earlyCheckInAction === "approve" ? "Send Approval" : "Send Decline")}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEarlyCheckInAction(null)}
                              className="min-h-[36px] rounded-lg border border-gray-250 px-4 text-[11px] font-bold text-gray-700 hover:bg-gray-50"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
            </BookingDrawerSectionPanel>

            {/* Requests and notes follow the time-sensitive early check-in panel. */}
            <BookingDrawerSectionPanel section="overview" activeSection={effectiveRoomSection}>
              {/* Per SR-01..05 (2026-10-12): the
                  read-only "Guest special requests"
                  block surfaces the Step 2 captures
                  (bed setup + preferences + free text +
                  arrival time). In MRB mode, reservation-level
                  preferences/request/ETA live once in the
                  persistent Reservation Header, so this block
                  surfaces only this room's bed setup. */}
              <GuestSpecialRequestsBlock
                bookings={[{
                  id: selectedBooking.id,
                  roomNumber: selectedBooking.roomNumber,
                  roomType: selectedBooking.roomType,
                  bedSetup: selectedBooking.bedSetup ?? null
                }]}
                additionalPreferences={selectedReservationContext ? [] : (reservationsMap.get(selectedBooking.reservationId ?? "")?.additionalPreferences ?? [])}
                additionalRequest={selectedReservationContext ? "" : (reservationsMap.get(selectedBooking.reservationId ?? "")?.additionalRequest ?? "")}
                expectedArrivalTime={selectedReservationContext ? null : (reservationsMap.get(selectedBooking.reservationId ?? "")?.expectedArrivalTime ?? null)}
                bedSetupsCatalog={bedSetupsCatalog}
                bookingPreferencesCatalog={bookingPreferencesCatalog}
              />
              <BookingSpecialRequestsEditor booking={selectedBooking} />
            </BookingDrawerSectionPanel>

            {!selectedReservationContext && (
            <BookingDrawerSectionPanel section="folio" activeSection={activeBookingSection} className="lg:w-[calc(66.667%-0.5rem)]">
            <BookingStoreOrdersCard
              booking={selectedBooking}
              orders={storeOrders.filter((o) => o.bookingId === selectedBooking.id)}
              onOpenOrder={(order) => {
                setSelectedOrder(order);
                setIsOrderDrawerOpen(true);
              }}
              onBillOrder={async (orderId) => {
                await billStoreOrder(orderId);
                toast.success("Order billed to folio", "The room balance now reflects this Spark Essentials order.");
              }}
              onNewOrder={() => {
                setCreateStoreOrderBooking(selectedBooking);
                setShowCreateStoreOrderModal(true);
              }}
            />
            <IncidentalChargeList
              charges={selectedBookingCharges}
              booking={selectedBooking}
              chargeToVoid={chargeToVoid}
              onAddCharge={() => { setChargeCategory("other"); setChargeLabel(""); setChargeAmount(""); setChargeNote(""); setShowChargeModal(true); }}
              onSetChargeToVoid={setChargeToVoid}
              onVoidCharge={handleVoidCharge}
            />

            {/* UCO-08/UCO-10: post-checkout receivable state */}
            {selectedBooking.status === "checked-out" && (() => {
              const folio = getBookingFolio(selectedBooking);
              const hasLiveBalance = folio.balance > 0;
              const hasUnpaidCheckoutReason = selectedBooking.unpaidCheckoutReason;
              if (hasLiveBalance) {
                return (
                  <div className="rounded-lg border border-orange-200 bg-orange-50 p-4 space-y-2">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-orange-800">
                      <CreditCard size={14} />
                      {hasUnpaidCheckoutReason ? "Balance due — unpaid departure" : "Balance due"}
                    </p>
                    <p className="text-[10px] text-orange-700">
                      Outstanding: {formatPrice(folio.balance)} · Record a payment to settle.
                    </p>
                    {selectedBooking.unpaidCheckoutReason && (
                      <p className="rounded bg-orange-100/50 px-2 py-1 text-[10px] text-orange-800">
                        Reason: {selectedBooking.unpaidCheckoutReason}
                      </p>
                    )}
                    <p className="text-[10px] text-orange-600">
                      Original folio: {formatPrice(selectedBooking.checkedOutFolioTotal || folio.grandTotal)} ·
                      Collected at checkout: {formatPrice(selectedBooking.checkedOutCollectedTotal || folio.paymentsTotal)}
                    </p>
                  </div>
                );
              }
              if (folio.balance <= 0 && folio.paymentsTotal > 0 && selectedBooking.checkedOutWithBalance && selectedBooking.checkedOutWithBalance > 0) {
                return (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-800">
                      <CreditCard size={14} />
                      Settled after checkout
                    </p>
                    <p className="mt-1 text-[10px] text-emerald-700">
                      Originally departed with {formatPrice(selectedBooking.checkedOutWithBalance)} due. Now fully settled.
                    </p>
                  </div>
                );
              }
              return null;
            })()}

            {/* Receipt actions — financial totals live in the sticky Folio summary. */}
            {(selectedBooking.status === "checked-in" || selectedBooking.status === "checked-out") && (
              <div className="rounded-card border border-gray-200 bg-white p-4">
                <div>
                  <h3 className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
                    <FileText size={14} className="text-primary" />
                    Receipt and checkout documents
                  </h3>
                  <p className="mt-1 text-[11px] text-gray-500">The current folio summary is used for both receipt views.</p>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={printBookingReceiptPDF}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-xs font-bold text-gray-700 hover:bg-gray-50"
                  >
                    <FileText size={13} />
                    Print receipt PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const params = new URLSearchParams({
                        bookingRef: selectedBooking.bookingRef,
                        roomId: selectedBooking.roomId,
                        checkIn: selectedBooking.checkIn,
                        checkOut: selectedBooking.checkOut,
                        guests: String(selectedBooking.numGuests),
                        paymentMethod: selectedBooking.paymentMethod,
                        total: String(selectedBooking.totalPrice)
                      });
                      window.open(`${getApiBaseUrl().replace(/\/$/, "")}/book/confirm?${params.toString()}`, "_blank");
                    }}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-xs font-bold text-gray-700 hover:bg-gray-50"
                  >
                    <Eye size={13} />
                    Preview receipt page
                  </button>
                </div>
              </div>
            )}
            </BookingDrawerSectionPanel>
            )}

            {/* Per BR-05 (2026-10-13, decision #234): the staff
                booking-drawer breakfast tab. The panel wrapper
                (BookingDrawerSectionPanel) is a thin `hidden`
                utility — the section model + tab list lives in
                `BookingDrawerWorkspace.tsx §sections` and the
                tab's primary panel is the main `primary` panel
                set above. The Breakfast tab is a second `primary`
                panel so the tab's selection drives visibility
                (matching the Overview / Check-in / Folio panel
                shape). */}
            <BookingDrawerSectionPanel section="breakfast" activeSection={effectiveRoomSection} primary>
              <BookingDrawerBreakfastTab booking={selectedBooking} />
            </BookingDrawerSectionPanel>

            {/* Per BR-12 (2026-10-14, decision #245 reserved):
                the staff "Other Add-Ons" tab. Read view of the
                per-day × per-add-on selection map + served
                badges + a total summary. Edit support ships in
                the BR-13 refactor. */}
            <BookingDrawerSectionPanel section="addons" activeSection={effectiveRoomSection} primary>
              <BookingDrawerOtherAddOnsTab booking={selectedBooking} />
            </BookingDrawerSectionPanel>

            {/* Secondary and destructive booking actions */}
            <BookingDrawerSectionPanel section="more" activeSection={effectiveRoomSection} primary className="border-t border-gray-150 pt-4">
              {pendingEditRequests
                .filter((req) => req.bookingId === selectedBooking.id && req.kind === "booking-edit")
                .map((req) => (
                  <PendingBookingEditCard
                    key={req.id}
                    request={req}
                    isAdmin={currentUser?.role === "admin"}
                    currentUid={currentUser?.uid || ""}
                    showRoomBadge={Boolean(selectedReservationContext)}
                    onApprove={async (input) => {
                      const res = await approveBookingEditRequest(input);
                      if (res.success) toast.success("Booking edit approved", "Changes applied to booking.");
                      return res;
                    }}
                    onReject={async (input) => {
                      const res = await rejectBookingEditRequest(input);
                      if (res.success) toast.info("Booking edit rejected", "Request marked rejected.");
                      return res;
                    }}
                    onWithdraw={async (id) => {
                      const res = await withdrawBookingEditRequest(id);
                      if (res.success) toast.info("Edit request withdrawn", "Request cancelled.");
                      return res;
                    }}
                  />
                ))}
              {/* Booking & Stay Adjustments card */}
              {(
                (BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(selectedBooking.status) ||
                (!selectedReservationContext && selectedBooking.status === "payment-uploaded" && (selectedBookingFolio?.balance ?? 0) > 0) ||
                (RESCHEDULABLE_STATUSES.includes(selectedBooking.status) && (!showMoveForm || !showExtendForm || (!selectedReservationContext && selectedBooking.reservationId && !showAddRoomForm)))
              ) && (
                <div className="space-y-3 rounded-card border border-gray-200 bg-white p-4 shadow-sm">
                  <div>
                    <h3 className="text-xs font-bold text-gray-900">Booking &amp; stay adjustments</h3>
                    <p className="mt-0.5 text-[11px] text-gray-500">
                      Modify guest details, override rates, change rooms, or adjust stay dates.
                    </p>
                  </div>

                  {/* Per CWB-04 / decision #122 (2026-07-23):
                      secondary entry point for the confirm-with-
                      balance flow. In MRB mode this lives in Section 2
                      Group Actions & Emails. */}
                  {!selectedReservationContext && selectedBooking.status === "payment-uploaded" && (selectedBookingFolio?.balance ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmWithBalanceContext({
                          booking: selectedBooking,
                          currentBalance: Math.max(0, selectedBookingFolio?.balance ?? 0)
                        });
                      }}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-4 text-xs font-bold text-primary transition hover:bg-primary/10"
                    >
                      <ShieldCheck size={15} className="text-primary" aria-hidden="true" />
                      Confirm with Balance
                      {renderActionScope("reservation")}
                    </button>
                  )}

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {(BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(selectedBooking.status) && (
                      <button
                        type="button"
                        data-testid="edit-booking-button"
                        onClick={() => setShowEditBookingModal(true)}
                        className="flex min-h-[56px] items-start gap-3 rounded-lg border border-gray-200 bg-white p-3 text-left transition hover:border-primary/40 hover:bg-gray-50/70"
                      >
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary-light text-primary">
                          <Pencil size={14} aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-gray-900">Edit Booking / Override Rate</span>
                            {currentUser?.role !== "admin" && (
                              <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">
                                Approval
                              </span>
                            )}
                            {renderActionScope("room")}
                          </div>
                          <p className="mt-0.5 text-[11px] text-gray-500">
                            Guest info, occupancy, or manual rate
                          </p>
                        </div>
                      </button>
                    )}

                    {RESCHEDULABLE_STATUSES.includes(selectedBooking.status) && !showMoveForm && (
                      <button
                        type="button"
                        onClick={() => setShowMoveForm(true)}
                        className="flex min-h-[56px] items-start gap-3 rounded-lg border border-gray-200 bg-white p-3 text-left transition hover:border-primary/40 hover:bg-gray-50/70"
                      >
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary-light text-primary">
                          <Move size={14} aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-gray-900">Move / upgrade room</span>
                            {renderActionScope("room")}
                          </div>
                          <p className="mt-0.5 text-[11px] text-gray-500">
                            Change room or dates &amp; recalculate
                          </p>
                        </div>
                      </button>
                    )}

                    {RESCHEDULABLE_STATUSES.includes(selectedBooking.status) && !showExtendForm && (
                      <button
                        type="button"
                        onClick={() => {
                          const currentCO = selectedBooking.checkOut;
                          if (currentCO) {
                            const d = new Date(`${currentCO}T00:00:00Z`);
                            d.setDate(d.getDate() + 1);
                            setExtendCheckOut(d.toISOString().slice(0, 10));
                          }
                          setExtendReason("");
                          setShowExtendForm(true);
                        }}
                        className="flex min-h-[56px] items-start gap-3 rounded-lg border border-gray-200 bg-white p-3 text-left transition hover:border-primary/40 hover:bg-gray-50/70"
                      >
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary-light text-primary">
                          <BedDouble size={14} aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-gray-900">Extend stay</span>
                            {renderActionScope("room")}
                          </div>
                          <p className="mt-0.5 text-[11px] text-gray-500">
                            Add nights to current check-out
                          </p>
                        </div>
                      </button>
                    )}

                    {!selectedReservationContext && selectedBooking.reservationId && RESCHEDULABLE_STATUSES.includes(selectedBooking.status) && !showAddRoomForm && (
                      <button
                        type="button"
                        onClick={() => {
                          setAddRoomRoomId("");
                          setAddRoomNumAdults(1);
                          setAddRoomNumChildren(0);
                          setAddRoomExtraBedCount(0);
                          setShowAddRoomForm(true);
                        }}
                        className="flex min-h-[56px] items-start gap-3 rounded-lg border border-gray-200 bg-white p-3 text-left transition hover:border-primary/40 hover:bg-gray-50/70"
                        data-testid="add-room-button"
                      >
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary-light text-primary">
                          <Plus size={14} aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-gray-900">Add room</span>
                            {renderActionScope("reservation")}
                          </div>
                          <p className="mt-0.5 text-[11px] text-gray-500">
                            Add another room to reservation
                          </p>
                        </div>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {selectedBooking.status !== "checked-out" && selectedBooking.status !== "cancelled" && (
                <div className="rounded-card border border-red-200 bg-red-50/40 p-4">
                {showBookingCancelForm && (!selectedReservationContext || bookingCancelScope === "room") ? (
                  <ConfirmForm
                    // Per MRB-13 (2026-08-02, per decision
                    // #166): the cancel form's title +
                    // confirm label switch with the
                    // selected scope. Default scope is
                    // `"room"` (safer choice — staff must
                    // opt into the whole-reservation
                    // path). The `additionalFields` slot
                    // hosts the `This room` / `All N
                    // rooms` segmented control; it is only
                    // rendered when the selected booking
                    // is part of a multi-room reservation
                    // (so single-room work is not
                    // cluttered with a control that
                    // would always pick the same value).
                    title={
                      selectedReservationContext && bookingCancelScope === "reservation"
                        ? `Cancel all ${selectedReservationContext.roomCount} rooms?`
                        : "Cancel this booking?"
                    }
                    message={
                      selectedReservationContext && bookingCancelScope === "reservation"
                        ? `This will cancel every room in reservation ${selectedReservationContext.reservationRef || "—"} (${selectedReservationContext.roomCount} rooms total). Cancellation is permanent and the guest will be notified by email. The booking records are kept in the audit log. If money was collected, no refund is issued automatically — record a refund separately through the Folio → Refund action.`
                        : "Cancellation is permanent and the guest will be notified by email. The booking record is kept in the audit log. If money was collected, no refund is issued automatically — record a refund separately through the Folio → Refund action."
                    }
                    // Per BK-05 / decision #221 (2026-08-19): every
                    // cancellation in /bookings now requires a reason
                    // — the `ConfirmForm` shipped with a default
                    // `reasonRequired = false` and the booking-cancel
                    // call sites never passed `reasonRequired={true}`,
                    // so empty-reason cancellations slipped through.
                    // UCO/CLS-01 covered the checkout path but did not
                    // touch these three surfaces. Server-side
                    // enforcement (next commit) mirrors the UCO pattern
                    // (`UNPAID_REASON_REQUIRED` → 400 + retry).
                    reasonRequired={true}
                    reasonLabel="Cancellation reason (required)"
                    reasonPlaceholder="e.g. guest requested, no-show, double-booked"
                    confirmLabel={
                      selectedReservationContext && bookingCancelScope === "reservation"
                        ? `Cancel all ${selectedReservationContext.roomCount} rooms`
                        : "Cancel booking"
                    }
                    cancelLabel="Back"
                    variant="danger"
                    additionalFields={
                      <div className="space-y-3">
                        {selectedReservationContext ? (
                          <div
                            data-testid="booking-cancel-scope-selector"
                            className="rounded-lg border border-amber-200 bg-amber-50/60 p-3"
                          >
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-800">
                              Cancellation scope
                            </p>
                            <p className="mt-1 text-[11px] leading-relaxed text-amber-700">
                              This booking is part of reservation {selectedReservationContext.reservationRef || "—"} ({selectedReservationContext.roomCount} rooms). Pick what to cancel.
                            </p>
                            <div className="mt-2 grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                data-testid="booking-cancel-scope-room"
                                onClick={() => setBookingCancelScope("room")}
                                className={cn(
                                  "min-h-[44px] rounded-lg border px-3 text-left transition sm:min-h-[36px]",
                                  bookingCancelScope === "room"
                                    ? "border-primary bg-primary text-white shadow-sm"
                                    : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                                )}
                              >
                                <span className="block text-xs font-bold">This room</span>
                                <span className={cn(
                                  "mt-0.5 block text-[10px]",
                                  bookingCancelScope === "room" ? "text-white/80" : "text-gray-500"
                                )}>
                                  Room {selectedReservationContext.position} of {selectedReservationContext.roomCount}
                                </span>
                              </button>
                              <button
                                type="button"
                                data-testid="booking-cancel-scope-reservation"
                                onClick={() => setBookingCancelScope("reservation")}
                                className={cn(
                                  "min-h-[44px] rounded-lg border px-3 text-left transition sm:min-h-[36px]",
                                  bookingCancelScope === "reservation"
                                    ? "border-red-600 bg-red-600 text-white shadow-sm"
                                    : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                                )}
                              >
                                <span className="block text-xs font-bold">All {selectedReservationContext.roomCount} rooms</span>
                                <span className={cn(
                                  "mt-0.5 block text-[10px]",
                                  bookingCancelScope === "reservation" ? "text-white/80" : "text-gray-500"
                                )}>
                                  Cancel the whole reservation
                                </span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                        {/* Per CRL-06 (2026-08-02): the financial-effect
                            preview. The panel is mounted below the scope
                            selector so the staff sees the breakdown
                            before tapping confirm. The panel is
                            best-effort — the destructive cancel still
                            proceeds if the preview errors (the error
                            state surfaces a clear "breakdown unavailable"
                            message). The panel re-fetches on scope
                            flip via the `useEffect` above. */}
                        <CancellationPreviewPanel
                          preview={cancelPreview}
                          isLoading={cancelPreviewLoading}
                          error={cancelPreviewError}
                        />
                      </div>
                    }
                    onConfirm={(reason) => void handleCancelBooking(reason, bookingCancelScope)}
                    onCancel={() => {
                      setShowBookingCancelForm(false);
                      // Per MRB-13: reset the scope on
                      // close so a previous session's
                      // choice never bleeds into a new
                      // session. The default `"room"` is
                      // the safer choice.
                      setBookingCancelScope("room");
                      cancelPreviewRequestIdRef.current += 1;
                      // Per CRL-06: drop the preview
                      // state on close so a previous
                      // session's breakdown never
                      // bleeds into a new session.
                      setCancelPreview(null);
                      setCancelPreviewError(null);
                    }}
                  />
                ) : (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h3 className="text-xs font-bold text-red-900">
                        {selectedReservationContext
                          ? `Cancel Room ${selectedBooking.roomNumber}`
                          : "Cancel booking"}
                      </h3>
                      <p className="mt-0.5 text-[11px] text-red-700/90">
                        Permanent cancellation with refund liability calculation.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setBookingCancelScope("room");
                        setShowBookingCancelForm(true);
                      }}
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg bg-red-600 px-4 text-xs font-bold text-white transition hover:bg-red-700"
                    >
                      {selectedReservationContext
                        ? `Cancel Room ${selectedBooking.roomNumber}`
                        : "Cancel Booking"}
                    </button>
                  </div>
                )}
                </div>
              )}
            </BookingDrawerSectionPanel>

            {/* Communication history and resend controls (single-room / legacy only — MRB renders this in Section 2 Group Actions & Emails). */}
            {!selectedReservationContext && (
            <BookingDrawerSectionPanel section="more" activeSection={activeBookingSection}>
              <div className="rounded-card border border-gray-200 bg-white p-4 shadow-sm">
                <BookingEmailActions
                  booking={selectedBooking}
                  resendingAction={resendingEmailAction}
                  onResend={handleResendEmail}
                  emailTriggers={emailTriggers}
                />
              </div>
            </BookingDrawerSectionPanel>
            )}
            </>
            )}
          </div>
          );
        })()}
      </Drawer>

      {/* Shared New Spark Essentials Order modal (triggered from both top-level Store tab and Booking Drawer Folio) */}
      <CreateStoreOrderModal
        open={showCreateStoreOrderModal}
        onClose={() => {
          setShowCreateStoreOrderModal(false);
          setCreateStoreOrderBooking(null);
        }}
        bookings={bookings}
        rooms={rooms}
        storeItems={storeItems}
        paymentMethods={getEffectiveStorePaymentMethods(hotelConfig.paymentMethods)}
        initialBooking={createStoreOrderBooking}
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

      {/* Store Order Detail Drawer (D-05) */}
      <Drawer
        title={selectedOrder ? `Order Reference: ${selectedOrder.orderRef}` : ""}
        open={isOrderDrawerOpen}
        onClose={() => setIsOrderDrawerOpen(false)}
        className="max-w-[760px]"
      >
        {selectedOrder && (
          <div className="space-y-8 text-sm">
            {/* Status & Payment Info */}
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 flex justify-between items-center">
              <div>
                <span className="text-[10px] uppercase font-bold text-gray-400">Order Status</span>
                <div className="mt-1">
                  <StatusBadge 
                    label={selectedOrder.status.replace("-", " ")} 
                    status={selectedOrder.status === "delivered" ? "confirmed" : selectedOrder.status === "cancelled" ? "dirty" : "pending"} 
                  />
                </div>
              </div>
              <div>
                <p className="text-[10px] uppercase font-bold text-gray-400 text-right">Settlement Method</p>
                <p className="text-xs font-bold text-gray-900 mt-1 uppercase text-right">
                  {selectedOrder.paymentMethod === "add-to-bill" ? "Room Bill" : selectedOrder.paymentMethod}
                </p>
              </div>
            </div>

            {/* Room stay details */}
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Delivery Destination</h3>
              <div className="rounded-lg border border-gray-200 bg-white p-4 space-y-2 text-xs">
                <div className="flex justify-between items-center">
                  <span className="font-bold text-gray-900">
                    {selectedOrder.roomNumber === "WALK-IN" || selectedOrder.roomId === "walk-in"
                      ? "Walk-in / Counter"
                      : `Room ${selectedOrder.roomNumber}`}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-gray-655">
                    {selectedOrder.guestName}
                    {selectedOrder.isTestData && (
                      <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">TEST</span>
                    )}
                  </span>
                </div>
                {selectedOrder.notes && (
                  <div className="border-t border-gray-100 pt-2 mt-2">
                    <span className="font-bold text-gray-700">Delivery Instructions:</span>
                    <p className="text-gray-500 italic mt-0.5">{selectedOrder.notes}</p>
                  </div>
                )}
              </div>
            </div>

            {/* Items Ordered List */}
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Ordered Items</h3>
              <div className="divide-y divide-gray-150 border border-gray-200 rounded-lg p-3 bg-white space-y-2">
                {selectedOrder.items.map((item: any, idx: number) => (
                  <div key={idx} className="pt-2 first:pt-0 flex justify-between items-center text-xs">
                    <div>
                      <p className="font-semibold text-gray-800">{item.name}</p>
                      <p className="text-[9px] text-gray-400">{formatPrice(item.price)} each • Quantity: {item.quantity}</p>
                    </div>
                    <span className="font-bold text-gray-900">{formatPrice(item.price * item.quantity)}</span>
                  </div>
                ))}
                <div className="flex justify-between border-t border-gray-200 pt-2.5 text-sm font-bold text-gray-955 font-heading">
                  <span>Grand Total:</span>
                  <span className="text-primary-dark">{formatPrice(selectedOrder.totalAmount)}</span>
                </div>
              </div>
            </div>

            {/* Billing status information if room billing is active */}
            {selectedOrder.paymentMethod === "add-to-bill" && (
              <div className="rounded-lg border border-gray-150 p-4 space-y-2 bg-gray-50/50">
                <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider flex items-center gap-1.5">
                  <CreditCard size={12} className="text-primary" />
                  Room Charge Processing
                </span>
                {selectedOrder.isBilled ? (
                  <p className="text-xs text-green-700 font-bold">
                    ✓ Billed to Room {selectedOrder.roomNumber} guest folio at {new Date(selectedOrder.billedAt || "").toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                ) : (
                  <p className="text-xs text-gray-500 leading-relaxed font-semibold">
                    This order will be automatically added to the guest&apos;s room folio when marked delivered.
                  </p>
                )}
              </div>
            )}

            {/* Recorded COD cash confirmation summary */}
            {selectedOrder.paymentMethod === "cod" && typeof selectedOrder.cashAmountReceived === "number" && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 space-y-1.5">
                <span className="text-[10px] text-emerald-700 font-bold uppercase tracking-wider">
                  Cash Payment Confirmed
                </span>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950">
                  <span>
                    Received: <strong>{formatPrice(selectedOrder.cashAmountReceived)}</strong>
                  </span>
                  <span>
                    Change:{" "}
                    <strong>
                      {formatPrice(selectedOrder.cashChangeAmount || 0)}
                    </strong>
                  </span>
                </div>
              </div>
            )}

            {/* Recorded online payment reference number */}
            {selectedOrder.paymentReferenceNumber && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 space-y-1">
                <span className="text-[10px] text-emerald-700 font-bold uppercase tracking-wider">
                  Verified Payment Reference
                </span>
                <p className="font-mono text-xs font-bold text-emerald-950">
                  {selectedOrder.paymentReferenceNumber}
                </p>
              </div>
            )}

            {selectedOrder.paymentMethod !== "cod" && selectedOrder.paymentMethod !== "add-to-bill" && selectedOrder.paymentProofUrl && (
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                  {getStorePaymentLabel(selectedOrder.paymentMethod)} Proof of Remittance
                </h3>
                <div className="rounded-lg border border-gray-200 bg-white p-4">
                  <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
                    <button
                      type="button"
                      onClick={() => setImagePreview({ title: `GCash proof for ${selectedOrder.orderRef}`, url: selectedOrder.paymentProofUrl })}
                      className="block overflow-hidden rounded-lg border border-gray-200 bg-gray-50"
                    >
                      <img
                        src={selectedOrder.paymentProofUrl}
                        alt={`GCash proof for ${selectedOrder.orderRef}`}
                        className="h-44 w-full object-cover"
                      />
                    </button>
                    <div className="flex flex-col justify-center gap-2 text-xs text-gray-600">
                      <p>Review the uploaded store payment screenshot before confirming this order.</p>
                      <a
                        href={selectedOrder.paymentProofUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[36px] w-fit items-center justify-center gap-1.5 rounded-lg border border-gray-250 px-3 text-[10px] font-bold text-gray-700 transition hover:bg-gray-50"
                      >
                        <Eye size={13} />
                        Open Full Size
                      </a>
                      <button
                        type="button"
                        onClick={() => setImagePreview({ title: `GCash proof for ${selectedOrder.orderRef}`, url: selectedOrder.paymentProofUrl })}
                        className="inline-flex min-h-[36px] w-fit items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-[10px] font-bold text-white transition hover:bg-primary-dark"
                      >
                        <Eye size={13} />
                        Preview
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Order status actions */}
            <div className="pt-4 border-t border-gray-150 flex flex-col gap-2">
              {selectedOrder.status === "placed" && (
                showOrderCancelForm ? (
                  <ConfirmForm
                    title="Cancel this order?"
                    message={`Order ${selectedOrder.orderRef} will be marked as cancelled. The guest will be notified by email.`}
                    // Per BK-05 / decision #221 (2026-08-19): store-order
                    // cancellations require a reason too. The same
                    // `ConfirmForm` default `reasonRequired = false`
                    // was the leak path — UCO/CLS-01 didn't cover the
                    // store surface. Mirror the booking-cancel fix:
                    // explicit `reasonRequired={true}` + label flip.
                    reasonRequired={true}
                    reasonLabel="Cancellation reason (required)"
                    reasonPlaceholder="e.g. out of stock, guest requested, wrong address"
                    confirmLabel="Cancel order"
                    cancelLabel="Back"
                    variant="danger"
                    onConfirm={(reason) => void handleCancelOrder(reason)}
                    onCancel={() => setShowOrderCancelForm(false)}
                  />
                ) : (
                  <>
                    <button
                      onClick={async () => {
                        const modalSpec = getStoreOrderRequiredModal(selectedOrder, "confirmed");
                        if (modalSpec) {
                          setStorePaymentModal({ order: selectedOrder, ...modalSpec });
                          return;
                        }
                        try {
                          await updateStoreOrderStatus(selectedOrder.id, "confirmed");
                          setSelectedOrder((prev: any) => prev ? { ...prev, status: "confirmed" } : null);
                          toast.success("Order confirmed", "The guest was notified and the stock was reserved.");
                        } catch (error) {
                          toast.error("Could not confirm the order", error instanceof Error ? error.message : String(error));
                        }
                      }}
                      className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-green-600 hover:bg-green-700 text-xs font-bold text-white shadow-sm transition active:scale-95"
                    >
                      Confirm & Prepare Order
                    </button>

                    <button
                      onClick={() => setShowOrderCancelForm(true)}
                      className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-red-50 hover:bg-red-100 text-xs font-bold text-red-600 transition"
                    >
                      Cancel Order
                    </button>
                  </>
                )
              )}

              {selectedOrder.status === "confirmed" && (
                showOrderCancelForm ? (
                  <ConfirmForm
                    title="Cancel this order?"
                    message={`Order ${selectedOrder.orderRef} will be marked as cancelled. The guest will be notified by email.`}
                    // Per BK-05 / decision #221 (2026-08-19): store-order
                    // cancellations require a reason too. The same
                    // `ConfirmForm` default `reasonRequired = false`
                    // was the leak path — UCO/CLS-01 didn't cover the
                    // store surface. Mirror the booking-cancel fix:
                    // explicit `reasonRequired={true}` + label flip.
                    reasonRequired={true}
                    reasonLabel="Cancellation reason (required)"
                    reasonPlaceholder="e.g. out of stock, guest requested, wrong address"
                    confirmLabel="Cancel order"
                    cancelLabel="Back"
                    variant="danger"
                    onConfirm={(reason) => void handleCancelOrder(reason)}
                    onCancel={() => setShowOrderCancelForm(false)}
                  />
                ) : (
                  <>
                    <button
                      onClick={async () => {
                        try {
                          await updateStoreOrderStatus(selectedOrder.id, "out-for-delivery");
                          setSelectedOrder((prev: any) => prev ? { ...prev, status: "out-for-delivery" } : null);
                          toast.success("Out for delivery", "The guest was notified.");
                        } catch (error) {
                          toast.error("Could not dispatch the order", error instanceof Error ? error.message : String(error));
                        }
                      }}
                      className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-primary hover:bg-primary-dark text-xs font-bold text-white shadow-sm transition active:scale-95"
                    >
                      Dispatch Out for Delivery
                    </button>

                    <button
                      onClick={() => setShowOrderCancelForm(true)}
                      className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-red-50 hover:bg-red-100 text-xs font-bold text-red-650 transition"
                    >
                      Cancel Order
                    </button>
                  </>
                )
              )}

              {selectedOrder.status === "out-for-delivery" && (
                <button
                  onClick={async () => {
                    const modalSpec = getStoreOrderRequiredModal(selectedOrder, "delivered");
                    if (modalSpec) {
                      setStorePaymentModal({ order: selectedOrder, ...modalSpec });
                      return;
                    }
                    try {
                      await updateStoreOrderStatus(selectedOrder.id, "delivered");
                      const nowIso = new Date().toISOString();
                      const autoBilled = selectedOrder.paymentMethod === "add-to-bill" && Boolean(selectedOrder.bookingId);
                      setSelectedOrder((prev: any) => prev ? {
                        ...prev,
                        status: "delivered",
                        deliveredAt: nowIso,
                        ...(autoBilled ? { isBilled: true, billedAt: nowIso } : {})
                      } : null);
                      if (autoBilled) {
                        toast.success(
                          "Order delivered & billed to folio",
                          `${formatPrice(selectedOrder.totalAmount)} was automatically added to Room ${selectedOrder.roomNumber}'s folio.`
                        );
                      } else {
                        toast.success("Order delivered", "The delivery and direct-payment tender were recorded together.");
                      }
                    } catch (error) {
                      toast.error("Could not complete delivery", error instanceof Error ? error.message : String(error));
                    }
                  }}
                  className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-gray-900 hover:bg-black text-xs font-bold text-white shadow-sm transition active:scale-95"
                >
                  Confirm Room Delivered
                </button>
              )}

              {selectedOrder.status === "delivered" && selectedOrder.paymentMethod === "add-to-bill" && !selectedOrder.isBilled && (
                <button
                  onClick={() => {
                    void billStoreOrder(selectedOrder.id);
                    setSelectedOrder((prev: any) => prev ? { ...prev, isBilled: true, billedAt: new Date().toISOString() } : null);
                    toast.success("Order charged to folio", `${formatPrice(selectedOrder.totalAmount)} added to Room ${selectedOrder.roomNumber}`);
                  }}
                  className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-primary hover:bg-primary-dark text-xs font-bold text-white shadow-sm transition active:scale-95"
                >
                  Charge to Guest Folio
                </button>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* Walk-in Booking Modal (M-05) */}
      <Modal
        title="Create New Booking"
        open={isModalOpen}
        onClose={() => { void handleCloseWalkinModal(); }}
        footer={
          <div className="flex gap-3 justify-end">
            <button
              type="button"
              form="walkin-form"
              onClick={() => { void handleCloseWalkinModal(); }}
              disabled={isStaffHoldUpdating || isWalkinSubmitting}
              className="min-h-[44px] px-5 rounded-lg border border-gray-250 text-xs font-semibold text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
            <PrimaryButton
              type="submit"
              form="walkin-form"
              // Per MRB-07 (2026-08-02, per decision #159): every room
              // stay must name a vacant room and fit its own type's
              // caps — all of them are server rejects, so the desk is
              // stopped before the round trip rather than after it.
              disabled={!walkinReservationIsValid || isWalkinSubmitting || isStaffHoldUpdating || Boolean(activeStaffHoldId && staffHoldSecondsRemaining <= 0)}
              className="min-w-[150px]"
            >
              {isWalkinSubmitting
                ? "Confirming..."
                : walkinRoomStays.length > 1
                  ? `Confirm ${walkinRoomStays.length} Rooms`
                  : "Confirm Reservation"}
            </PrimaryButton>
          </div>
        }
      >
        <form onSubmit={handleWalkinSubmit} id="walkin-form" className="space-y-4 text-sm">
          <span className="sr-only">Confirm Reservation</span>
          {/* Per BR-09 (2026-10-14): the walk-in modal
              renders the same 5-step stepper as the public
              booking flow. The stepper sits at the top of
              the form (under the staff-hold banner so a
              live hold is still the highest-priority
              signal). The desk uses the same step labels
              the guest sees on `/book` — the desk is
              rarely confused by the public flow but the
              parity keeps the booking-shape stable. */}
          {(() => {
            const walkinSteps = ["Rooms", "Add-ons", "Guest details", "Review", "Confirmation"];
            return (
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4">
                <StepIndicator steps={walkinSteps} currentStep={walkinStep} />
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-primary">
                    Step {walkinStep} of 5
                  </p>
                  <p className="text-xs text-gray-600">
                    {walkinStep === 1 && "Pick the rooms, dates, and occupancy."}
                    {walkinStep === 2 && "Configure breakfast per guest per day (optional)."}
                    {walkinStep === 3 && "Capture guest contact info."}
                    {walkinStep === 4 && "Source, payment, discounts, special requests."}
                  </p>
                </div>
              </div>
            );
          })()}
          {activeStaffHoldId && (
            <div className={`rounded-xl border p-4 ${staffHoldSecondsRemaining > 0 ? "border-blue-200 bg-blue-50" : "border-red-200 bg-red-50"}`}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className={`text-xs font-bold ${staffHoldSecondsRemaining > 0 ? "text-blue-900" : "text-red-900"}`}>
                    {staffHoldSecondsRemaining > 0 ? "Held from online booking" : "Room hold expired"}
                  </p>
                  <p className={`mt-1 text-sm font-bold tabular-nums ${staffHoldSecondsRemaining > 0 ? "text-blue-800" : "text-red-800"}`}>
                    {staffHoldCountdown} remaining
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => { void handleExtendStaffHold(); }}
                  disabled={isStaffHoldUpdating || staffHoldSecondsRemaining <= 0}
                  className="min-h-[44px] rounded-lg border border-blue-200 bg-white px-4 text-xs font-bold text-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Extend 15 minutes
                </button>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-gray-600">
                The selected rooms cannot be booked online. Confirming this reservation consumes the hold atomically; cancelling this form releases it.
              </p>
            </div>
          )}
          {/* Per fix/walkin-split-name (2026-07-25): walk-in
              now mirrors the guest `/book` page and collects
              first + last name separately. We use a flex
              (not a grid) wrapper so the Phase 11.7 "single
              column on mobile" rule stays intact — the two
              fields stack on phones (where two short text
              inputs side-by-side would be cramped) and sit
              side-by-side on sm+ (640px+, where the front-
              desk tablet/desktop lives). The autoComplete
              hints let the browser's address-book fill drive
              the input on each form independently. Both
              fields are required — the server-side
              WalkinGuestDetailsSchema already enforces this,
              and the form-level guard in handleWalkinSubmit
              surfaces a friendlier error before the round
              trip. */}
          <div className="flex flex-col gap-3 sm:flex-row sm:gap-3">
            <label className="flex flex-1 flex-col gap-2 text-xs font-semibold text-gray-700">
              Guest First Name
              <input
                type="text"
                required
                value={walkinFirstName}
                onChange={(e) => setWalkinFirstName(e.target.value)}
                placeholder="Maria"
                autoComplete="given-name"
                className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-gray-50/50 py-2 px-3 text-xs outline-none focus:bg-white"
              />
            </label>
            <label className="flex flex-1 flex-col gap-2 text-xs font-semibold text-gray-700">
              Guest Last Name
              <input
                type="text"
                required
                value={walkinLastName}
                onChange={(e) => setWalkinLastName(e.target.value)}
                placeholder="Santos"
                autoComplete="family-name"
                className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-gray-50/50 py-2 px-3 text-xs outline-none focus:bg-white"
              />
            </label>
          </div>

          <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
            Guest Phone
            <input
              type="tel"
              value={guestPhone}
              onChange={(e) => setGuestPhone(e.target.value)}
              placeholder="+63 912 345 6789"
              className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-gray-50/50 py-2 px-3 text-xs outline-none focus:bg-white"
            />
          </label>

          <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
            Guest Email Address
            <input
              type="email"
              value={guestEmail}
              onChange={(e) => setGuestEmail(e.target.value)}
              placeholder="maria@example.com"
              className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-gray-50/50 py-2 px-3 text-xs outline-none focus:bg-white"
            />
          </label>

          <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
            Check-In Date
            <input
              type="date"
              required
              value={checkInDate}
              onChange={(e) => setCheckInDate(e.target.value)}
              disabled={Boolean(activeStaffHoldId)}
              className="min-h-[44px] w-full rounded-lg border border-gray-255 bg-white py-2 px-3 text-xs"
            />
          </label>

          <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
            Check-Out Date
            <input
              type="date"
              required
              value={checkOutDate}
              onChange={(e) => setCheckOutDate(e.target.value)}
              disabled={Boolean(activeStaffHoldId)}
              className="min-h-[44px] w-full rounded-lg border border-gray-255 bg-white py-2 px-3 text-xs"
            />
          </label>

          {/* Per EXB-07 (2026-08-01, per decision #155) + MRB-07
              (2026-08-02, per decision #159): the reservation's room
              stays. Each stay picks a room type and a specific vacant
              room, then carries its own occupancy steppers: adults
              (>= 1, required), children (>= 0), and extra beds (>= 0,
              capped at `maxExtraBeds` for that stay's type, hidden
              entirely when the type allows 0). Totals auto-update the
              price preview below. The contextual overflow hint renders
              per stay when its split exceeds that type's caps —
              strongest UX: tell the desk exactly how many extra beds to
              add instead of letting the server reject. Rooms already
              taken by another stay are filtered out of the picker, so
              the desk cannot build a reservation the server would
              refuse for selling the same room twice. */}
          <div className="space-y-3">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-gray-500">
              <span>
                Rooms
                {walkinRoomStays.length > 1 ? ` (${walkinRoomStays.length})` : ""}
              </span>
              <span className="text-gray-400 normal-case font-normal">
                {numGuests} guest{numGuests === 1 ? "" : "s"} total
              </span>
            </div>

            {walkinRoomStays.map((stay, stayIndex) => {
              const stayRooms = availableRoomsForStay(stayIndex);
              const stayTypeEntry = roomTypes.find((t) => t.value === stay.roomType);
              const stayMaxCapacity = Number(stayTypeEntry?.maxCapacity) || 0;
              const stayMaxChildren = Number(stayTypeEntry?.maxChildren) || 0;
              const stayMaxExtraBeds = Number(stayTypeEntry?.maxExtraBeds) || 0;
              const stayMaxTotalGuests = normalizeMaxTotalGuests(stayTypeEntry?.maxTotalGuests);
              const stayExtraBedRate = Number(stayTypeEntry?.extraBedRate) || 0;
              const stayOverflow = stayTypeEntry
                ? requiredExtraBedsFor({
                    numAdults: stay.numAdults,
                    numChildren: stay.numChildren,
                    maxCapacity: stayMaxCapacity,
                    maxChildren: stayMaxChildren
                  })
                : { overflowAdults: 0, overflowChildren: 0, requiredExtraBeds: 0 };
              const stayShowOverflowHint =
                Boolean(stayTypeEntry) && stayOverflow.requiredExtraBeds > stay.extraBedCount;
              const stayGuests = stay.numAdults + stay.numChildren;

              return (
                <div
                  key={stay.key}
                  className="space-y-2 rounded-xl border border-gray-200 bg-gray-50/40 p-3"
                >
                  {walkinRoomStays.length > 1 && !activeStaffHoldId && (
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-gray-600">
                        Room {stayIndex + 1} of {walkinRoomStays.length}
                        {walkinRoomChargeTotals[stayIndex] > 0
                          ? ` — ${formatPrice(walkinRoomChargeTotals[stayIndex])}`
                          : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeWalkinRoomStay(stayIndex)}
                        className="min-h-[32px] rounded-lg px-2 text-[11px] font-semibold text-red-600 hover:bg-red-50"
                      >
                        Remove
                      </button>
                    </div>
                  )}

                  <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
                    Room Type
                    <select
                      value={stay.roomType}
                      disabled={Boolean(activeStaffHoldId)}
                      onChange={(e) => {
                        const nextType = e.target.value;
                        const claimed = new Set(
                          walkinRoomStays
                            .filter((_, idx) => idx !== stayIndex)
                            .map((other) => other.roomNumber)
                            .filter(Boolean)
                        );
                        const firstFree = rooms.find(
                          (r) =>
                            r.type === nextType &&
                            r.status === "available" &&
                            !claimed.has(r.roomNumber)
                        );
                        updateWalkinRoomStay(stayIndex, {
                          roomType: nextType,
                          roomNumber: firstFree?.roomNumber || "",
                          // A different type has different caps, so a
                          // carried-over extra-bed count could exceed
                          // the new allowance.
                          extraBedCount: 0
                        });
                      }}
                      className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white py-2 px-3 text-xs"
                    >
                      {roomTypes.map((t) => (
                        <option key={t.value} value={t.value}>{t.label}</option>
                      ))}
                    </select>
                  </label>

                  <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
                    Select Available Room Number
                    <select
                      value={stay.roomNumber}
                      disabled={Boolean(activeStaffHoldId)}
                      onChange={(e) => updateWalkinRoomStay(stayIndex, { roomNumber: e.target.value })}
                      className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white py-2 px-3 text-xs text-gray-900"
                      required
                    >
                      {stayRooms.length > 0 ? (
                        stayRooms.map((r) => (
                          <option key={r.id} value={r.roomNumber}>
                            Room {r.roomNumber} ({roomTypes.find((t) => t.value === r.type)?.shortLabel || r.type}, ₱{roomTypes.find((t) => t.value === r.type)?.pricePerNight ?? 0}/night)
                          </option>
                        ))
                      ) : (
                        <option value="" disabled>No vacant rooms available</option>
                      )}
                    </select>
                  </label>

                  <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    <span>Occupancy</span>
                    <span className="text-gray-400 normal-case font-normal">
                      {stayGuests} guest{stayGuests === 1 ? "" : "s"} in this room
                      {stayMaxTotalGuests !== null ? ` (max ${stayMaxTotalGuests} total)` : ""}
                    </span>
                  </div>

                  {stayMaxTotalGuests !== null && stayGuests > stayMaxTotalGuests && (
                    <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] font-medium text-red-700" role="alert">
                      This room type allows at most {stayMaxTotalGuests} total guest{stayMaxTotalGuests === 1 ? "" : "s"} ({stayGuests} selected). Reduce adults or children.
                    </p>
                  )}

                  <label className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700">
                    <span>Adults</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="flex h-8 w-8 items-center justify-center rounded bg-gray-100 text-gray-600 disabled:cursor-not-allowed disabled:opacity-40"
                        aria-label={`Decrease adults in room ${stayIndex + 1}`}
                        onClick={() => updateWalkinRoomStay(stayIndex, { numAdults: Math.max(1, stay.numAdults - 1) })}
                        disabled={stay.numAdults <= 1}
                      >
                        <Minus size={14} />
                      </button>
                      <span className="w-6 text-center tabular-nums">{stay.numAdults}</span>
                      <button
                        type="button"
                        className="flex h-8 w-8 items-center justify-center rounded bg-gray-100 text-gray-600 disabled:cursor-not-allowed disabled:opacity-40"
                        aria-label={`Increase adults in room ${stayIndex + 1}`}
                        disabled={stayMaxTotalGuests !== null && stayGuests >= stayMaxTotalGuests}
                        onClick={() => {
                          if (stayMaxTotalGuests !== null && stayGuests >= stayMaxTotalGuests) return;
                          updateWalkinRoomStay(stayIndex, { numAdults: stay.numAdults + 1 });
                        }}
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </label>

                  <label className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700">
                    <span>Children (0–11, free of room rate)</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="flex h-8 w-8 items-center justify-center rounded bg-gray-100 text-gray-600 disabled:cursor-not-allowed disabled:opacity-40"
                        aria-label={`Decrease children in room ${stayIndex + 1}`}
                        onClick={() => updateWalkinRoomStay(stayIndex, { numChildren: Math.max(0, stay.numChildren - 1) })}
                        disabled={stay.numChildren <= 0}
                      >
                        <Minus size={14} />
                      </button>
                      <span className="w-6 text-center tabular-nums">{stay.numChildren}</span>
                      <button
                        type="button"
                        className="flex h-8 w-8 items-center justify-center rounded bg-gray-100 text-gray-600 disabled:cursor-not-allowed disabled:opacity-40"
                        aria-label={`Increase children in room ${stayIndex + 1}`}
                        disabled={stayMaxTotalGuests !== null && stayGuests >= stayMaxTotalGuests}
                        onClick={() => {
                          if (stayMaxTotalGuests !== null && stayGuests >= stayMaxTotalGuests) return;
                          updateWalkinRoomStay(stayIndex, { numChildren: stay.numChildren + 1 });
                        }}
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </label>

                  {stayMaxExtraBeds > 0 ? (
                    <label className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700">
                      <span>Extra persons ({formatPrice(stayExtraBedRate)} / person / night)</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="flex h-8 w-8 items-center justify-center rounded bg-gray-100 text-gray-600"
                          aria-label={`Decrease extra persons in room ${stayIndex + 1}`}
                          onClick={() => updateWalkinRoomStay(stayIndex, { extraBedCount: Math.max(0, stay.extraBedCount - 1) })}
                          disabled={stay.extraBedCount <= 0}
                        >
                          <Minus size={14} />
                        </button>
                        <span className="w-6 text-center tabular-nums">{stay.extraBedCount}</span>
                        <button
                          type="button"
                          className="flex h-8 w-8 items-center justify-center rounded bg-gray-100 text-gray-600"
                          aria-label={`Increase extra persons in room ${stayIndex + 1}`}
                          onClick={() => updateWalkinRoomStay(stayIndex, { extraBedCount: Math.min(stay.extraBedCount + 1, stayMaxExtraBeds) })}
                          disabled={stay.extraBedCount >= stayMaxExtraBeds}
                        >
                          <Plus size={14} />
                        </button>
                      </div>
                    </label>
                  ) : null}

                  {stayShowOverflowHint && stayTypeEntry ? (
                    <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
                      {stayMaxExtraBeds > 0 ? (
                        <>
                          This room type allows up to {stayMaxCapacity} adult{stayMaxCapacity === 1 ? "" : "s"} + {stayMaxChildren} child{stayMaxChildren === 1 ? "" : "ren"} (or {stayMaxCapacity + stayMaxExtraBeds}/{stayMaxChildren + stayMaxExtraBeds} with {stayMaxExtraBeds} extra person{stayMaxExtraBeds === 1 ? "" : "s"}). Add {stayOverflow.requiredExtraBeds} extra person{stayOverflow.requiredExtraBeds === 1 ? "" : "s"} to fit this room's guests, move someone to another room, or pick a different room type.
                        </>
                      ) : (
                        <>
                          This room type allows up to {stayMaxCapacity} adult{stayMaxCapacity === 1 ? "" : "s"} + {stayMaxChildren} child{stayMaxChildren === 1 ? "" : "ren"} and does not allow extra persons. Move someone to another room or pick a different room type.
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}

            <button
              type="button"
              onClick={addWalkinRoomStay}
              disabled={Boolean(activeStaffHoldId)}
              className="min-h-[44px] w-full rounded-lg border border-dashed border-gray-300 text-xs font-semibold text-gray-600 hover:border-primary hover:text-primary"
            >
              {activeStaffHoldId ? "Rooms locked by calendar hold" : "+ Add another room"}
            </button>
          </div>

          {/* Per BR-09 (2026-10-14): the breakfast
              per-date × per-guest meal grid moves into
              the new "Add-ons" step (Step 2 in the
              walk-in modal's 5-step model). The
              immediate-check-in checkbox stays glued
              to the grid because both surface
              per-arrival logistics — splitting them
              across steps would force the desk to
              bounce back and forth. The grid is the
              same `<WalkinBreakfastGrid>` component
              used pre-BR-09; the BR-05 booking-drawer
              tests still pass because the file still
              references both the import and the
              `breakfastSelections` shape. */}
          {walkinStep === 2 ? (
            <div className="space-y-3 pt-1" data-testid="walkin-addons-section">
              {/* Per BR-05 (2026-10-13, decision #234): the
                  legacy `Include Daily Breakfast` flat-rate
                  toggle is replaced by the per-date × per-guest
                  meal grid below. The grid (a) feeds the rich
                  `breakfastSelections` shape into the booking
                  create call, and (b) surfaces the cutoff
                  warning + override-reason input when the desk
                  selects a meal for a locked date. */}
              <WalkinBreakfastGrid
                checkIn={checkInDate}
                checkOut={checkOutDate}
                numGuests={numGuests}
                staffUid={currentUser?.uid || "staff"}
                overrideReason={walkinBreakfastOverrideReason}
                onOverrideReasonChange={setWalkinBreakfastOverrideReason}
                onChange={setWalkinBreakfast}
                timezone={config.timezone}
                includedQuotaPerMorning={walkinIncludedBreakfastQuota}
              />

              {/* Per BR-12.1 (2026-10-15, decision #247):
                  the parallel "Other add-ons" grid for the
                  walk-in modal Step 2. Renders below the
                  breakfast grid; both share the Step 2
                  "Add-ons" step. The grid feeds the rich
                  `otherAddOnSelections` + `otherAddOnTotal` +
                  `hasAnyOtherAddOns` to the create call —
                  when null/empty the create call omits the
                  fields so the booking stays slim. */}
              <WalkinOtherAddOnGrid
                checkIn={checkInDate}
                checkOut={checkOutDate}
                numGuests={numGuests}
                staffUid={currentUser?.uid || "staff"}
                onChange={setWalkinOtherAddOns}
              />

              <label className="flex items-start gap-2 text-xs font-semibold text-gray-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={immediateCheckIn}
                  onChange={(e) => setImmediateCheckIn(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary-light"
                />
                <span>Check-In Guest Immediately</span>
              </label>
            </div>
          ) : null}

          <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
            Source
            <select
              value={walkinSource}
              onChange={(e) => setWalkinSource(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white py-2 px-3 text-xs"
            >
              {selectableBookingSources.map((s) => (
                <option key={s.source} value={s.source}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
            Payment Method
            <select
              value={walkinPayment}
              onChange={(e) => setWalkinPayment(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white py-2 px-3 text-xs"
            >
              {[
                { method: "pay-at-hotel", label: "Pay at Hotel" },
                ...onsitePaymentMethodOptions
              ].map((m: any) => (
                <option key={m.method} value={m.method}>
                  {m.label || m.method}
                </option>
              ))}
            </select>
          </label>

          <>
            {eligibleWalkinPromotions.length > 0 && (
              <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
                Apply Promotion (optional)
                <select
                  value={walkinPromotionId}
                  onChange={(e) => setWalkinPromotionId(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white px-3 text-xs"
                >
                  <option value="">No promotion</option>
                  {eligibleWalkinPromotions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.includedBreakfastGuestsPerRoom > 0
                        ? ` (Breakfast for ${p.includedBreakfastGuestsPerRoom})`
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
              Government Discount
              <select value={walkinDiscountType} onChange={(e) => setWalkinDiscountType(e.target.value as "" | "senior" | "pwd")} className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white px-3 text-xs">
                <option value="">None</option>
                <option value="senior">Senior Citizen (20%)</option>
                <option value="pwd">PWD (20%)</option>
              </select>
            </label>
            <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
              Voucher Code
              <input value={walkinVoucherCode} onChange={(e) => setWalkinVoucherCode(e.target.value.toUpperCase())} maxLength={40} placeholder="Optional" className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white px-3 text-xs uppercase" />

            <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
              Special requests (optional)
              <textarea
                value={walkinSpecialRequests}
                onChange={(e) => setWalkinSpecialRequests(e.target.value)}
                maxLength={1000}
                rows={3}
                placeholder="e.g. Late check-in ~11pm, extra pillows, vegetarian breakfast"
                className="min-h-[80px] w-full rounded-lg border border-gray-250 bg-white px-3 py-2 text-xs font-normal placeholder:text-gray-400"
              />
              <span className="text-[10px] font-normal text-gray-500">
                Captured from email or phone by the front desk. Guests never see this field.
              </span>
            </label>
            </label>
            {testRuns.filter(r => r.status === "active").length > 0 && (
              <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
                {/* Per ETR-23 (2026-11-19): the default is now
                    AUTO-TAG. Before this, the dropdown's only
                    default was "Live data (not a test)", so a
                    walk-in created during a run was untagged unless
                    the operator remembered to switch it — and in the
                    live production run of 2026-11-19 exactly ONE of
                    eleven bookings carried the badge. The server now
                    tags every booking created while a run is active,
                    so the dropdown's default must say so; "Live data"
                    is the explicit escape hatch for a genuine guest
                    who walks in during the run. */}
                Test data
                <select value={walkinTestRunId} onChange={(e) => setWalkinTestRunId(e.target.value)} className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white px-3 text-xs">
                  <option value="">
                    Auto — tag with active run:{" "}
                    {testRuns.find(r => r.status === "active")?.name || "active run"}
                  </option>
                  <option value={TEST_RUN_LIVE_OPT_OUT}>
                    Live data (not a test) — a real guest is arriving
                  </option>
                  {testRuns.filter(r => r.status === "active").map(run => (
                    <option key={run.id} value={run.id}>{run.name}</option>
                  ))}
                </select>
                <span className="text-[10px] font-normal leading-relaxed text-gray-500">
                  A test run is active, so this booking is tagged TEST DATA
                  and will be deleted with the run&apos;s cleanup. Pick
                  &ldquo;Live data&rdquo; only for a genuine guest.
                </span>
              </label>
            )}
          </>

          <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
            Manual Price Override (Optional)
            <input
              type="number"
              placeholder={`Standard price: ₱${totalPrice.toLocaleString()}`}
              value={priceOverride}
              onChange={(e) => setPriceOverride(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white py-2 px-3 text-xs"
            />
          </label>

          {/* Pricing Summary display */}
          <div className="rounded-lg bg-gray-50 border border-gray-200 p-4 space-y-1 text-xs">
            <div className="flex justify-between">
              <span>Duration:</span>
              <span className="font-bold">{numNights} night(s)</span>
            </div>
            {/* Per MRB-07 (2026-08-02, per decision #159): a
                multi-room reservation states its room count so the
                accommodation figure below is unambiguous. */}
            {walkinRoomStays.length > 1 && (
              <div className="flex justify-between">
                <span>Rooms:</span>
                <span className="font-bold">
                  {walkinRoomStays.length} ({walkinRoomStays.map((stay) => stay.roomNumber || "—").join(", ")})
                </span>
              </div>
            )}
            <div className="flex justify-between text-gray-600">
              <span>Accommodation Cost{walkinRoomStays.length > 1 ? " (all rooms)" : ""}:</span>
              <span>{formatPrice(roomChargeTotal)}</span>
            </div>
            {walkinBreakfast && walkinBreakfast.breakfastSelections && Object.keys(walkinBreakfast.breakfastSelections).length > 0 && (
              <div className="flex justify-between text-gray-500">
                <span>Breakfast Surcharges:</span>
                <span>{formatPrice(walkinBreakfast.breakfastTotal)}</span>
              </div>
            )}
            <div className="flex justify-between border-t border-gray-150 pt-2 text-sm font-bold text-primary-dark">
              <span>Final Total Price:</span>
              <span>{formatPrice(priceOverride !== "" ? Number(priceOverride) : totalPrice)}</span>
            </div>
          </div>
          {/* Per BR-09 (2026-10-14): the in-form
              Continue/Back nav. The footer "Cancel" +
              "Confirm Reservation" CTAs (in the modal's
              `footer` prop) remain the create-call
              surface — those CTAs are the actual
              Step 5 (Confirmation) handoff. The nav
              here just gates which sections of the
              form are visible per step. Step 1 → 4
              uses the per-step CTA; on Step 4 the
              nav collapses so the desk can use the
              primary "Confirm Reservation" footer
              CTA without competing for attention. */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white p-3">
            <button
              type="button"
              onClick={() => setWalkinStep((current) => (current > 1 ? ((current - 1) as 1 | 2 | 3 | 4) : current))}
              disabled={walkinStep === 1}
              className="min-h-[40px] rounded-lg border border-gray-300 px-4 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Back
            </button>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              {walkinStep === 1 && "Step 1 — Rooms"}
              {walkinStep === 2 && "Step 2 — Add-ons"}
              {walkinStep === 3 && "Step 3 — Guest details"}
              {walkinStep === 4 && "Step 4 — Review (use footer to confirm)"}
            </p>
            {walkinStep < 4 ? (
              // Per BR-10 (decision #244 reserved, 2026-10-14 —
              // Phase 14): the walk-in modal's Add-ons step
              // (step 2) renders TWO parallel CTAs that both
              // call the IDENTICAL `setWalkinStep` advance
              // callback. They differ only in visual style +
              // label, mirroring the public + corporate
              // booking flows:
              //   - **Primary**  "Continue to guest details"
              //     — mirrored from the pre-BR-10 single
              //     button.
              //   - **Ghost**    "No add-ons, continue"
              //     — the skip affordance for staff who
              //     don't want to spend any time on the
              //     per-date breakfast picker (the grid is
              //     rendered one tab over; the staff member
              //     hasn't actively skipped it).
              // The BR-10 invariant is "both buttons call
              // the same nextStep function" — both
              // onClick handlers below reference the
              // exact same `setWalkinStep((current) =>
              // (current < 4 ? ((current + 1) as ...) :
              // current))` arrow. The `WalkinBreakfastGrid`
              // still runs the cut-off check per-date, so
              // a past-cutoff date locks the dropdown and
              // requires a selection OR an explicit
              // `cutoffsEnabled = false` admin toggle to
              // advance.
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setWalkinStep((current) => (current < 4 ? ((current + 1) as 1 | 2 | 3 | 4) : current))}
                  className="min-h-[40px] rounded-lg bg-primary px-4 text-xs font-semibold text-white transition hover:bg-primary-dark"
                >
                  {walkinStep === 1 && "Continue to add-ons"}
                  {walkinStep === 2 && "Continue to guest details"}
                  {walkinStep === 3 && "Continue to review"}
                </button>
                {walkinStep === 2 && (
                  <button
                    type="button"
                    onClick={() => setWalkinStep((current) => (current < 4 ? ((current + 1) as 1 | 2 | 3 | 4) : current))}
                    data-testid="walkin-addons-skip-addons"
                    className="min-h-[40px] rounded-lg border border-gray-300 bg-transparent px-4 text-xs font-semibold text-gray-500 transition hover:bg-gray-50"
                  >
                    No add-ons, continue
                  </button>
                )}
              </div>
            ) : (
              <span className="min-h-[40px] inline-flex items-center rounded-lg border border-gray-200 px-4 text-xs font-semibold text-gray-500">
                Place booking ↓
              </span>
            )}
          </div>
        </form>
      </Modal>
      {/* Per CLS-01 (2026-08-09, decision #208): the three
          lifecycle transition confirmation modals. Replaces the
          pre-CLS-01 split-path (modal-only-if-balance-due for
          check-out + naked transitions for Confirm booking /
          Verify & check in + naked zero-balance check-out). The
          check-out modal is unified: always opens, renders the
          folio summary + an inline reason form when balance > 0
          (UCO-02/03) + a blocked callout when the server rejects
          the transition (admin-only threshold). */}
      {selectedBooking && (
        <>
          {/* Confirm booking (payment-confirmed → confirmed) */}
          <ConfirmStatusModal
            open={showConfirmBooking}
            onClose={() => setShowConfirmBooking(false)}
            title="Confirm this booking?"
            subtitle={selectedBooking.guestName}
            description="The booking will move from Payment Confirmed → Confirmed. The guest will be notified by email and the booking will be ready for check-in."
            icon={CheckCircle2}
            iconTone="success"
            confirmLabel="Confirm booking"
            confirming={confirmBookingPending}
            confirmDisabled={(selectedBookingFolio?.balance ?? 0) > 0 || roomAssignBusy}
            onConfirm={handleConfirmBooking}
          >
            <div className="grid gap-2 rounded-lg border border-gray-150 bg-gray-50 p-3 text-xs sm:grid-cols-2">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Room</p>
                <p className="font-semibold text-gray-900">
                  {selectedBooking.roomNumber} · {roomTypeLabels[String(selectedBooking.roomType || "")] || String(selectedBooking.roomType || "Room")}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Stay</p>
                <p className="font-semibold text-gray-900">
                  {selectedBooking.checkIn} → {selectedBooking.checkOut} ({selectedBooking.numNights} night{Number(selectedBooking.numNights) === 1 ? "" : "s"})
                </p>
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Payment method</p>
                <p className="font-semibold text-gray-900">
                  {selectedBooking.paymentMethod ? getOnsitePaymentMethodLabel(selectedBooking.paymentMethod) : "—"}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Total</p>
                <p className="font-semibold text-gray-900">{formatPrice(selectedBooking.totalPrice)}</p>
              </div>
              {/* Per VPM-01 (decision #322): the MONEY state at the
                  moment of confirmation. The modal used to show the
                  booking total only — the desk could not see what
                  had been collected or what was still owed while
                  deciding to confirm. */}
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Collected</p>
                <p className="font-semibold text-gray-900">
                  {formatPrice(selectedBookingFolio?.paymentsTotal ?? 0)}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Outstanding</p>
                <p className={`font-semibold ${(selectedBookingFolio?.balance ?? 0) > 0 ? "text-amber-700" : "text-gray-900"}`}>
                  {formatPrice(Math.max(0, selectedBookingFolio?.balance ?? 0))}
                </p>
              </div>
            </div>
            {/* Per RAR-02 (decision #325): the room override, in the
                CONFIRM-BOOKING modal too. The desk used to be able to
                fix a wrong room assignment only in the post-verify
                success modal — so a booking confirmed from the drawer
                (a different path: the drawer's own "Confirm booking"
                button) kept its auto-assigned room with no way to
                change it at that point. The server auto-assigns a
                room when the booking is created, and the desk
                discovers the mistake at CONFIRM time as often as at
                verify time.

                The SCOPE is the booking being confirmed — the confirm
                action is room-scoped (`renderActionScope("room")`),
                so the panel shows exactly that one room. The
                multi-room siblings are covered by the post-verify
                success modal, which is reservation-scoped.

                The override itself is unchanged: same category only,
                the price does not move (the server reads the dates
                and the money from the booking and carries both
                forward verbatim). */}
            <RoomAssignmentSection
              assignments={[
                {
                  bookingId: selectedBooking.id,
                  roomId: selectedBooking.roomId || "",
                  roomNumber: selectedBooking.roomNumber || "TBD",
                  roomType: String(selectedBooking.roomType || ""),
                  roomTypeLabel: roomTypeLabels[String(selectedBooking.roomType || "")] || String(selectedBooking.roomType || "Room")
                }
              ]}
              rooms={assignableRoomsForOverride}
              onAssignRoom={handleAssignRoom}
              onBusyChange={setRoomAssignBusy}
              resetKey={selectedBooking.id}
            />
            {/* Per VPM-01 (decision #322): the balance gate. A
                booking with money still outstanding cannot be
                confirmed with a plain tap — it goes through the
                confirm-with-balance flow, which requires a reason
                and, above the four-eyes approval limit, an admin.
                The plain confirm path (`handleConfirmBooking`)
                has NO server-side balance check, so this gate is
                the only thing standing between a front-desk user
                and an unaudited balance being banked. */}
            {(selectedBookingFolio?.balance ?? 0) > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <p className="font-semibold">
                  {formatPrice(Math.max(0, selectedBookingFolio?.balance ?? 0))} is still owing on this folio.
                </p>
                <p className="mt-1 leading-relaxed">
                  Confirming with a balance requires a reason, and an admin above the approval limit. The plain
                  "Confirm booking" action is disabled while money is outstanding.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setShowConfirmBooking(false);
                    setConfirmWithBalanceContext({
                      booking: selectedBooking,
                      currentBalance: Math.max(0, selectedBookingFolio?.balance ?? 0)
                    });
                  }}
                  className="mt-2 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-4 text-xs font-bold text-white transition hover:bg-amber-700"
                >
                  Confirm with balance instead
                </button>
              </div>
            )}
          </ConfirmStatusModal>

          {/* Verify & check-in (confirmed → checked-in) */}
          <ConfirmStatusModal
            open={showConfirmCheckIn}
            onClose={() => setShowConfirmCheckIn(false)}
            title="Check in guest?"
            subtitle={selectedBooking.guestName}
            description="The booking will move from Confirmed → Checked-in. The guest will be marked as in-house and the room status will flip to occupied."
            icon={LogIn}
            iconTone="primary"
            confirmLabel="Check in guest"
            confirming={confirmCheckInPending}
            onConfirm={handleConfirmCheckIn}
          >
            <div className="grid gap-2 rounded-lg border border-gray-150 bg-gray-50 p-3 text-xs sm:grid-cols-2">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Room</p>
                <p className="font-semibold text-gray-900">
                  {selectedBooking.roomNumber} · {String(selectedBooking.roomType || "Room")}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Stay</p>
                <p className="font-semibold text-gray-900">
                  {selectedBooking.checkIn} → {selectedBooking.checkOut} ({selectedBooking.numNights} night{Number(selectedBooking.numNights) === 1 ? "" : "s"})
                </p>
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Guests</p>
                <p className="font-semibold text-gray-900">{selectedBooking.numGuests}</p>
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Breakfast</p>
                <p className="font-semibold text-gray-900">
                  {(selectedBooking.breakfastSelections && Object.keys(selectedBooking.breakfastSelections).length > 0)
                    ? `${Object.keys(selectedBooking.breakfastSelections).length} meal${Object.keys(selectedBooking.breakfastSelections).length === 1 ? "" : "s"}`
                    : "Not included"}
                </p>
              </div>
            </div>
          </ConfirmStatusModal>

          {/* Check out (checked-in → checked-out) — unified.
              Replaces the pre-CLS-01 UnpaidCheckoutForm modal
              that only opened when balance > 0. The new shell
              always opens, the children body is conditional:
              folio summary (always) + reason form (balance > 0
              + not blocked) + blocked callout (server said
              "Front Desk cannot complete"). */}
          <ConfirmStatusModal
            open={showConfirmCheckOut}
            onClose={() => setShowConfirmCheckOut(false)}
            title="Check out guest?"
            subtitle={selectedBooking.guestName}
            description="The booking will move from Checked-in → Checked-out. Once confirmed, this status change is final and the room is marked available for the next guest."
            icon={LogOut}
            iconTone={(() => {
              const folio = getBookingFolio(selectedBooking);
              return folio.balance > 0 ? "warning" : "primary";
            })()}
            confirmLabel={(() => {
              const folio = getBookingFolio(selectedBooking);
              return folio.balance > 0
                ? `Check out with ${formatPrice(folio.balance)} due`
                : "Complete check-out";
            })()}
            confirmTone={(() => {
              const folio = getBookingFolio(selectedBooking);
              return folio.balance > 0 ? "warning" : "primary";
            })()}
            confirming={confirmCheckOutPending}
            confirmDisabled={(() => {
              const folio = getBookingFolio(selectedBooking);
              return folio.balance > 0 && !unpaidCheckoutReason.trim();
            })()}
            onConfirm={handleConfirmCheckOut}
            footer={unpaidCheckoutBlocked ? (
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setShowConfirmCheckOut(false)}
                  className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50"
                >
                  Close
                </button>
              </div>
            ) : undefined}
          >
            {(() => {
              const folio = getBookingFolio(selectedBooking);
              return (
                <div className="space-y-4">
                  <div className={`rounded-lg border px-4 py-3 ${
                    folio.balance > 0
                      ? "bg-amber-50 border-amber-200"
                      : "bg-green-50 border-green-200"
                  }`}>
                    {folio.balance > 0 ? (
                      <>
                        <p className="text-xs font-semibold text-amber-900">
                          Outstanding balance: <span className="text-base">{formatPrice(folio.balance)}</span>
                        </p>
                        <p className="mt-1 text-[10px] text-amber-700">
                          Folio total: {formatPrice(folio.grandTotal)} · Collected: {formatPrice(folio.paymentsTotal)}
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-xs font-semibold text-green-900">
                          Folio fully paid
                        </p>
                        <p className="mt-1 text-[10px] text-green-700">
                          Folio total: {formatPrice(folio.grandTotal)} · Collected: {formatPrice(folio.paymentsTotal)}
                        </p>
                      </>
                    )}
                  </div>

                  {unpaidCheckoutBlocked ? (
                    <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3">
                      <p className="text-xs font-bold text-red-800">Front Desk approval limit exceeded</p>
                      <p className="mt-1 text-[10px] text-red-700">{unpaidCheckoutBlockMessage}</p>
                    </div>
                  ) : folio.balance > 0 ? (
                    <>
                      <div>
                        <label htmlFor="unpaid-reason" className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          Reason for unpaid checkout <span className="text-red-500">*</span>
                        </label>
                        <div className="mb-2 flex flex-wrap gap-1.5">
                          {UNPAID_REASON_SHORTCUTS.map((shortcut) => (
                            <button
                              key={shortcut.value}
                              type="button"
                              onClick={() => setUnpaidCheckoutReason(shortcut.value)}
                              className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors ${
                                unpaidCheckoutReason === shortcut.value
                                  ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300"
                                  : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                              }`}
                            >
                              {shortcut.label}
                            </button>
                          ))}
                        </div>
                        <textarea
                          id="unpaid-reason"
                          value={unpaidCheckoutReason}
                          onChange={(e) => setUnpaidCheckoutReason(e.target.value)}
                          placeholder="Describe why the balance remains unpaid..."
                          rows={3}
                          maxLength={500}
                          className="w-full resize-none rounded-lg border border-gray-250 px-3 py-2 text-xs text-gray-900 placeholder-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                        />
                        <p className="mt-1 text-right text-[10px] text-gray-400">{unpaidCheckoutReason.length}/500</p>
                      </div>
                      {unpaidCheckoutError && (
                        <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{unpaidCheckoutError}</p>
                      )}
                    </>
                  ) : null}
                </div>
              );
            })()}
          </ConfirmStatusModal>
        </>
      )}
      {/* PRC-11: Focused Record Payment modal */}
      <Modal
        title="Record Onsite Payment"
        open={showRecordPaymentModal}
        onClose={() => setShowRecordPaymentModal(false)}
        className="max-w-lg"
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg bg-gray-50 px-3 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Folio balance</p>
              <p className="text-sm font-bold text-gray-900">{formatPrice(selectedBooking ? getBookingFolio(selectedBooking).balance : 0)}</p>
            </div>
          </div>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Amount (PHP)
            <input type="number" required min="0.01" step="0.01" value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900" />
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Payment Method
            <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900">
              {onsitePaymentMethodOptions.map((m) => (<option key={m.method} value={m.method}>{m.label || m.method}</option>))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Transaction Reference
            <input type="text" value={paymentTransactionReference} onChange={(e) => setPaymentTransactionReference(e.target.value)} placeholder="e.g. GCash ref or bank trace #" className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900" />
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Internal Note <span className="font-normal text-gray-400">(optional)</span>
            <input type="text" value={paymentNote} onChange={(e) => setPaymentNote(e.target.value)} placeholder="e.g. Downpayment deposit" className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900" />
          </label>
          {paymentError && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{paymentError}</p>}
          <div className="flex items-center justify-end gap-3">
            <button type="button" onClick={() => setShowRecordPaymentModal(false)} disabled={isRecordingPayment} className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={() => void (async () => { setPaymentError(null); await handleAddPaymentSubmit(new Event("submit") as unknown as React.FormEvent); setShowRecordPaymentModal(false); })()} disabled={isRecordingPayment || !paymentAmount || parseFloat(paymentAmount) <= 0} className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50">
              {isRecordingPayment ? <><span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" /> Recording…</> : "Record Payment"}
            </button>
          </div>
        </div>
      </Modal>

      {/* PRC-13: Verify & Record Payment modal (replaces old status-only mark-payment-confirmed) */}
      <Modal
        title={selectedBooking ? `Verify payment — ${selectedBooking.bookingRef}` : "Verify payment"}
        open={showVerifyPaymentModal}
        onClose={() => { verifySubmissionIdRef.current = null; setShowVerifyPaymentModal(false); }}
        className="max-w-lg"
      >
        {selectedBooking && (
          <div className="space-y-4">
            {/* Per VPM-01 (decision #322): the booking context. The
                modal used to identify the booking ONLY by its
                reference in the title — no guest, no dates, no
                room — so a desk working through several proofs
                could not tell whose money was on screen. */}
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs">
              <p className="font-semibold text-gray-900">{selectedBooking.guestName}</p>
              <p className="mt-0.5 text-gray-600">
                {selectedBooking.roomNumber} · {String(selectedBooking.roomType || "Room")}
              </p>
              <p className="mt-0.5 text-gray-600">
                {selectedBooking.checkIn} → {selectedBooking.checkOut} ({selectedBooking.numNights} night{Number(selectedBooking.numNights) === 1 ? "" : "s"})
              </p>
            </div>
            <p className="text-xs text-gray-600">
              Review the uploaded proof and confirm the collection. This atomically creates a payment ledger entry
              and transitions the booking status.
            </p>
            {selectedBooking.paymentProofUrl && (
              <div className="rounded-lg border border-gray-200 bg-white p-3">
                <button type="button" onClick={() => setImagePreview({ title: `Payment proof for ${selectedBooking.bookingRef}`, url: selectedBooking.paymentProofUrl ?? "" })} className="block w-full overflow-hidden rounded-lg border border-gray-200">
                  <img src={selectedBooking.paymentProofUrl} alt="Payment proof" className="max-h-48 w-full object-contain" />
                </button>
              </div>
            )}
            {/* Per VPM-01 (decision #322): the money block now names
                each component instead of showing one ambiguous
                "Booking total". The old label carried the folio
                grand total (which INCLUDES the other add-ons)
                while the dashboard's identically-labelled tile
                carried the plain `totalPrice` — the same words,
                two different numbers. Three explicit lines:
                the booking total, the other add-ons on top of it,
                and the outstanding balance. */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                  {selectedBooking.reservationId ? "Reservation total" : "Booking total"}
                </p>
                <p className="text-sm font-bold text-gray-900">{formatPrice(selectedVerifyScopeMoney.bookingTotal)}</p>
              </div>
              {selectedVerifyScopeMoney.otherAddOnTotal > 0 ? (
                <div className="rounded-lg bg-gray-50 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Other add-ons</p>
                  <p className="text-sm font-bold text-gray-900">{formatPrice(selectedVerifyScopeMoney.otherAddOnTotal)}</p>
                </div>
              ) : null}
              <div className="rounded-lg bg-amber-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-700">
                  {selectedVerifyScopeIdgBlocked ? "Due (pre-discount, ID pending)" : "Outstanding"}
                </p>
                <p className="text-sm font-bold text-amber-900">
                  {formatPrice(
                    selectedVerifyScopeIdgBlocked
                      ? selectedVerifyScopePreDiscountDue
                      : selectedVerifyScopeMoney.dueAmount
                  )}
                </p>
              </div>
              <div className="rounded-lg bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Collected so far</p>
                <p className="text-sm font-bold text-gray-900">{formatPrice(selectedVerifyScopeMoney.collected)}</p>
              </div>
            </div>
            {/* Per FOL-05 (decision #201): the per-room coverage
                preview. The dashboard has shown this since FOL-05;
                the drawer never did, so a desk verifying a
                multi-room booking from the drawer could not tell
                which rooms the amount they typed would cover —
                and the server's sibling-flip pass clears every
                covered room in the SAME transaction. Client-side
                approximation; the server is the source of truth. */}
            {selectedVerifyScopeRooms.length > 1 && (
              <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Coverage preview</p>
                <ul className="mt-1.5 space-y-1">
                  {selectedVerifyScopeRooms.map((room) => {
                    const safeAmount = Number.isFinite(parseFloat(verifyAmount)) && parseFloat(verifyAmount) > 0
                      ? parseFloat(verifyAmount)
                      : 0;
                    const willBeCleared = selectedVerifyScopeMoney.collected + safeAmount >= room.totalPrice;
                    const willStillOwe = !willBeCleared && room.status === "payment-uploaded";
                    return (
                      <li key={room.bookingId} className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-gray-800">
                          Room {room.roomNumber} · {room.roomType}
                        </span>
                        <span
                          className={
                            willBeCleared
                              ? "bg-green-100 text-green-800"
                              : willStillOwe
                                ? "bg-amber-100 text-amber-800"
                                : "bg-gray-100 text-gray-500"
                          }
                        >
                          {willBeCleared
                            ? "Cleared"
                            : willStillOwe
                              ? `${formatPrice(Math.max(0, room.totalPrice - (selectedVerifyScopeMoney.collected + safeAmount)))} still owed`
                              : "Pending"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-1.5 text-[10px] text-gray-500">
                  {formatPrice(selectedVerifyScopeMoney.dueAmount)} outstanding on the folio before this payment.
                </p>
              </div>
            )}
            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Verified amount
              <input type="number" required min="0.01" step="0.01" value={verifyAmount} onChange={(e) => setVerifyAmount(e.target.value)} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900" />
            </label>
            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Payment method
              {/* Per VPM-01 (decision #322): the options come from
                  the hotel's CONFIGURED payment methods, the same
                  memo every other money selector in this drawer
                  uses (Record Payment, Refund method, both
                  filters). The verify modal had a hardcoded
                  five-option list — a regression of the WPM-01
                  contract (decision #216) that the walk-in fix
                  documented but this modal never got. The live
                  deployment keys its bank transfer as `bpi`, so
                  verifying a bank transfer recorded the method as
                  `bank` — a key the hotel never configured. */}
              <select value={verifyMethod} onChange={(e) => setVerifyMethod(e.target.value)} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900">
                {onsitePaymentMethodOptions.map((m) => (<option key={m.method} value={m.method}>{m.label || m.method}</option>))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Transaction reference
              <input type="text" value={verifyReference} onChange={(e) => setVerifyReference(e.target.value)} placeholder="GCash ref or bank trace #" className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900" />
            </label>
            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Internal note <span className="font-normal text-gray-400">(optional)</span>
              <input type="text" value={verifyNote} onChange={(e) => setVerifyNote(e.target.value)} placeholder="e.g. Full payment via GCash" className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-900" />
            </label>
            {verifyError && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{verifyError}</p>}
            <div className="flex items-center justify-end gap-3">
              <button type="button" onClick={() => { verifySubmissionIdRef.current = null; setShowVerifyPaymentModal(false); }} disabled={verifyPending} className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
              <button type="button" onClick={() => void (async () => {
                setVerifyError(null);
                const amount = parseFloat(verifyAmount);
                if (!Number.isFinite(amount) || amount <= 0) { setVerifyError("Enter a valid positive amount."); return; }
                setVerifyPending(true);
                const paymentId = verifySubmissionIdRef.current
                  || createSelectedLedgerEntryId("payment");
                verifySubmissionIdRef.current = paymentId;
                const result = await verifyAndRecordPayment(selectedBooking.id, paymentId, amount, verifyMethod, verifyReference.trim() || undefined, verifyNote.trim() || undefined);
                setVerifyPending(false);
                if (!result.success) { setVerifyError(result.error || "Failed to verify payment."); return; }
                verifySubmissionIdRef.current = null;
                setShowVerifyPaymentModal(false);

                // Per VPM-01 (decision #322): the money verdict comes
                // from the SHARED resolver, so the drawer and the
                // dashboard can no longer disagree about whether the
                // same payment settled the booking.
                //
                // The pre-VPM-01 code compared the cumulative
                // against the folio grand total and called that
                // "is full payment" — which is the FOLIO question,
                // not the server's status question. The server
                // transitions to `payment-confirmed` iff the
                // cumulative reaches the scope's `totalPrice`, so
                // the headline ("Payment confirmed") now follows
                // that rule, while the CTA follows the folio rule
                // (anything outstanding → confirm-with-balance).
                //
                // `collectedBefore` is the folio's canonical
                // collected figure (pending refunds excluded), not
                // a raw sum of the ledger array.
                const outcome = resolveVerifyPaymentOutcome({
                  collectedBefore: selectedVerifyScopeMoney.collected,
                  amount,
                  bookingTotal: selectedVerifyScopeMoney.bookingTotal,
                  otherAddOnTotal: selectedVerifyScopeMoney.otherAddOnTotal,
                  chargesTotal:
                    (selectedBookingFolio?.chargesTotal ?? 0) + (selectedBookingFolio?.storeTotal ?? 0)
                });
                setVerifySuccessError(null);
                setVerifySuccess({
                  booking: selectedBooking,
                  amount,
                  method: verifyMethod,
                  methodLabel: onsitePaymentMethodLabels[verifyMethod] || verifyMethod,
                  isFullPayment: outcome.bookingTotalCovered,
                  remainingBalance: outcome.remainingBalance,
                  bookingTotal: selectedVerifyScopeMoney.bookingTotal,
                  folioTotal: selectedVerifyScopeMoney.folioTotal,
                  // Per FOL-05 (decision #201): how many sibling
                  // rooms the same transaction cleared. The server
                  // computes it and the context parses it — it was
                  // being dropped on the floor here.
                  siblingFlippedCount: result.siblingFlippedCount ?? 0,
                  reservationRef: selectedBooking.reservationRef || "",
                  // Per RAR-01 (decision #323): freeze the scope's
                  // room assignments (with the PRE-ASSIGNED room
                  // number) into the success state, so the desk can
                  // check and override the room from the success
                  // modal.
                  roomAssignments: selectedVerifyScopeRooms.map((room) => ({
                    bookingId: room.bookingId,
                    roomId: room.roomId,
                    roomNumber: room.roomNumber,
                    roomType: room.roomType,
                    roomTypeLabel: roomTypeLabels[room.roomType] || room.roomType
                  }))
                });
              })()} disabled={verifyPending || !verifyAmount || parseFloat(verifyAmount) <= 0} className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50">
                {verifyPending ? <><span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" /> Recording…</> : "Verify & Record Payment"}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* PRC-13 / feat/payment-success-modal: post-verify confirmation
          modal. Closes the loop on the verify action and nudges the
          front desk toward confirming the booking now that the
          payment is recorded. See the component for the full variant
          matrix (full vs partial, drawer vs dashboard CTAs). */}
      <PaymentSuccessModal
        open={verifySuccess !== null}
        onClose={() => { if (!confirmingBookingFromSuccess) setVerifySuccess(null); }}
        error={verifySuccessError}
        surface="drawer"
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
        roomLabel={
          verifySuccess
            ? `${verifySuccess.booking.roomNumber || "TBD"} · ${roomTypeLabels[String(verifySuccess.booking.roomType || "")] || String(verifySuccess.booking.roomType || "Room")}`
            : undefined
        }
        stayLabel={
          verifySuccess
            ? `${verifySuccess.booking.checkIn} → ${verifySuccess.booking.checkOut} (${verifySuccess.booking.numNights} night${Number(verifySuccess.booking.numNights) === 1 ? "" : "s"})`
            : undefined
        }
        roomAssignments={verifySuccess?.roomAssignments}
        assignableRooms={assignableRoomsForOverride}
        onAssignRoom={handleAssignRoom}
        onConfirmBooking={handleConfirmBookingFromSuccess}
        confirmingBooking={confirmingBookingFromSuccess}
        onConfirmWithBalance={openConfirmWithBalanceFromSuccess}
      />

      {/* Per CWB-04 / decision #122 (2026-07-23): opens from
          the post-verify success modal (partial variant) OR
          from the drawer's More actions menu. The form owns
          the threshold banner + the role-gated submit
          button; on success the snapshot listener refreshes
          the drawer automatically. */}
      {confirmWithBalanceContext && (
        <ConfirmWithBalanceForm
          open={confirmWithBalanceContext !== null}
          onClose={() => setConfirmWithBalanceContext(null)}
          booking={{
            ...confirmWithBalanceContext.booking,
            totalPrice: selectedBookingFolio?.grandTotal ?? confirmWithBalanceContext.booking.totalPrice,
            onsitePayments: selectedBookingPayments
          }}
          currentBalance={confirmWithBalanceContext.currentBalance}
          collectedAmount={selectedBookingFolio?.paymentsTotal ?? 0}
          onConfirmed={() => setConfirmWithBalanceContext(null)}
          // Per RAR-02 (decision #325): the room override in the
          // other confirm path. The scope is the booking being
          // confirmed — the confirm-with-balance action is
          // room-scoped, exactly like the plain confirm action.
          roomAssignment={{
            bookingId: confirmWithBalanceContext.booking.id,
            roomId: confirmWithBalanceContext.booking.roomId || "",
            roomNumber: confirmWithBalanceContext.booking.roomNumber || "TBD",
            roomType: String(confirmWithBalanceContext.booking.roomType || ""),
            roomTypeLabel:
              roomTypeLabels[String(confirmWithBalanceContext.booking.roomType || "")] ||
              String(confirmWithBalanceContext.booking.roomType || "Room")
          }}
          assignableRooms={assignableRoomsForOverride}
          onAssignRoom={handleAssignRoom}
        />
      )}

      {/* BDUX-05: Discount / Voucher modal */}
      <Modal
        title={
          selectedBooking
            ? staffDiscountScope === "reservation" && selectedReservationContext
              ? `Apply discount — all ${selectedReservationContext.roomCount} rooms (${selectedReservationContext.reservationRef || "—"})`
              : `Apply discount — ${selectedBooking.bookingRef}`
            : "Apply discount / voucher"
        }
        open={showDiscountForm}
        onClose={() => {
          setShowDiscountForm(false);
          // Per MRB-12 (2026-08-03, per decision #179 — proposed):
          // reset the discount scope on close so a previous
          // session's choice never bleeds into a new one (mirrors
          // the MRB-13 cancel-modal `bookingCancelScope` reset).
          setStaffDiscountScope(null);
        }}
        className="max-w-lg"
      >
        <div className="space-y-4">
          <p className="text-xs text-gray-600">Apply after sighting a valid Senior/PWD ID, or enter a promo code. Pricing is recalculated and audited by the server.</p>
          {/* Per MRB-12 (2026-08-03, per decision #179 — proposed):
              the discount scope selector. Mirrors the MRB-13
              cancel-modal `bookingCancelScope` segmented control.
              Default `"room"` is the safer choice; staff must
              opt into the whole-reservation path explicitly. The
              scope selector is hidden when the selected booking
              is single-room or legacy (no `selectedReservationContext`)
              — the segmented control is meaningless for those
              rows and would always read the same. */}
          {selectedReservationContext && (
            <div
              data-testid="staff-discount-scope-selector"
              className="rounded-lg border border-amber-200 bg-amber-50/60 p-3"
            >
              <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-800">
                Discount scope
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-amber-700">
                This booking is part of reservation {selectedReservationContext.reservationRef || "—"} ({selectedReservationContext.roomCount} rooms). Pick what to discount.
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="staff-discount-scope-room"
                  onClick={() => setStaffDiscountScope("room")}
                  className={cn(
                    "min-h-[44px] rounded-lg border px-3 text-left transition sm:min-h-[36px]",
                    (staffDiscountScope ?? "room") === "room"
                      ? "border-primary bg-primary text-white shadow-sm"
                      : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                  )}
                >
                  <span className="block text-xs font-bold">This room</span>
                  <span className={cn(
                    "mt-0.5 block text-[10px]",
                    (staffDiscountScope ?? "room") === "room" ? "text-white/80" : "text-gray-500"
                  )}>
                    Room {selectedReservationContext.position} of {selectedReservationContext.roomCount}
                  </span>
                </button>
                {(() => {
                  // Per the per-individual discount guard: the
                  // "All N rooms" scope is NOT available for
                  // senior / PWD discounts. PWD and senior are
                  // per-individual legal entitlements (RA 7277 /
                  // RA 9442) — they must be applied to the
                  // specific guest's booking, not the whole
                  // reservation. The button is disabled with a
                  // clear visual + a one-line hint so the staff
                  // knows why + can fall back to "This room".
                  // The same guard auto-reverts `staffDiscountScope`
                  // to null in a useEffect below (defense in
                  // depth: if the staff already picked "All N
                  // rooms" and then switched the type to senior
                  // / PWD, the scope clears so the submit handler
                  // applies to the lead only).
                  const perIndividual = isPerIndividualDiscount;
                  return (
                    <button
                      type="button"
                      data-testid="staff-discount-scope-reservation"
                      onClick={() => setStaffDiscountScope("reservation")}
                      disabled={perIndividual}
                      aria-disabled={perIndividual}
                      title={
                        perIndividual
                          ? "Not available for senior / PWD discounts — these are per-individual entitlements. Apply to one room at a time."
                          : undefined
                      }
                      className={cn(
                        "min-h-[44px] rounded-lg border px-3 text-left transition sm:min-h-[36px]",
                        perIndividual
                          ? "cursor-not-allowed border-gray-200 bg-gray-100 text-gray-400 opacity-60"
                          : staffDiscountScope === "reservation"
                            ? "border-primary bg-primary text-white shadow-sm"
                            : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                      )}
                    >
                      <span className="block text-xs font-bold">All {selectedReservationContext.roomCount} rooms</span>
                      <span className={cn(
                        "mt-0.5 block text-[10px]",
                        perIndividual
                          ? "text-gray-400"
                          : staffDiscountScope === "reservation" ? "text-white/80" : "text-gray-500"
                      )}>
                        {perIndividual
                          ? "Senior / PWD only — pick one room"
                          : "Reservation total"}
                      </span>
                    </button>
                  );
                })()}
              </div>
            </div>
          )}
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Government discount
            <select value={staffDiscountType} onChange={(e) => setStaffDiscountType(e.target.value as "" | "senior" | "pwd")} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs">
              <option value="">None</option>
              <option value="senior">Senior Citizen (20%)</option>
              <option value="pwd">PWD (20%)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Voucher code
            <input value={staffVoucherCode} onChange={(e) => setStaffVoucherCode(e.target.value.toUpperCase())} maxLength={40} placeholder="Optional promo code" className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs uppercase" />
          </label>
          {discountError && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{discountError}</p>}
          <div className="flex items-center justify-end gap-3">
            <button type="button" onClick={() => {
              setShowDiscountForm(false);
              setStaffDiscountScope(null);
            }} disabled={isApplyingStaffDiscount} className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={() => void (async () => {
              if (!selectedBooking || (!staffDiscountType && !staffVoucherCode.trim())) return;
              // Per the per-individual discount guard:
              // PWD and senior are per-individual legal
              // entitlements (RA 7277 / RA 9442) — they
              // must be applied to the specific guest's
              // booking, not the whole reservation. The
              // segmented-control UI disables the "All N
              // rooms" button when the type is
              // per-individual, and the useEffect above
              // auto-clears the scope if the staff toggles
              // the type. This is the submit-time
              // defense: if somehow the staff submits
              // with a per-individual type + the
              // reservation scope (e.g. a stale state
              // from before the type was switched), the
              // guard falls back to single-room so the
              // reservation-scope loop is never reached
              // for a per-individual discount.
              const effectiveScope =
                isPerIndividualDiscount ? "room" : (staffDiscountScope ?? "room");
              setDiscountError(null);
              setIsApplyingStaffDiscount(true);
              try {
                // Per MRB-12 (2026-08-03, per decision #179 —
                // proposed): when the staff picks the reservation
                // scope, loop over every room in
                // `selectedReservationContext.rooms` and call the
                // existing per-booking `apply-discount` endpoint
                // for each. The server has no `applyReservationDiscount`
                // endpoint today (MRB-14+ follow-up if atomicity
                // ever matters); the loop is the same code path
                // the desk would manually run for each room
                // today. Errors on a single room abort the loop
                // and surface the failure to the desk — already-
                // repriced rooms keep their new totals; the
                // operator retries the failed room.
                // Per DSC-04 (2026-08-15): the reservation-scope
                // path uses the atomic `apply-reservation-discount`
                // endpoint — one server-side transaction that
                // either applies the discount to every eligible
                // child or none. The pre-DSC-04 loop risked
                // partial state when room N failed after rooms
                // 1..N-1 succeeded. The single-room path
                // (scope === "room") still uses the per-booking
                // `apply-discount` endpoint — that's byte-
                // equivalent to a 1-child reservation and avoids
                // an extra server round-trip.
                const scope = effectiveScope;
                const isReservationScope = scope === "reservation" && !!selectedReservationContext;
                const token = await auth.currentUser?.getIdToken(true);
                const endpointPath = isReservationScope
                  ? "/api/bookings/apply-reservation-discount"
                  : "/api/bookings/apply-discount";
                const response = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}${endpointPath}`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json", Authorization: token ? `Bearer ${token}` : "" },
                  body: JSON.stringify(
                    isReservationScope
                      ? { reservationId: selectedReservationContext!.reservationId, discountType: staffDiscountType, voucherCode: staffVoucherCode.trim() }
                      : { bookingId: selectedBooking.id, discountType: staffDiscountType, voucherCode: staffVoucherCode.trim() }
                  )
                });
                const payload = await response.json();
                if (!response.ok || !payload.success) {
                  throw new Error(payload.error || "Apply discount failed.");
                }
                // Sync the drawer with the server result.
                if (isReservationScope) {
                  // The atomic endpoint returns `{ appliedTo: [...], skipped: [...] }`.
                  // The drawer's `selectedBooking` is the only one the page
                  // hydrates locally via `syncSelectedBooking`; sibling rooms
                  // refresh via the AdminContext listener.
                  if (payload.data?.appliedTo?.includes(selectedBooking.id)) {
                    // The drawer booking was in appliedTo; refetch to sync the
                    // displayed totals. The server response shape (appliedTo list)
                    // doesn't include the per-child totals, so we trigger a
                    // refetch via syncSelectedBooking by passing an empty payload
                    // (the AdminContext listener refreshes siblings; the drawer
                    // booking refreshes via the next bookings query).
                  }
                } else {
                  // Single-room path: the server returns the full booking write.
                  syncSelectedBooking(payload.data);
                }
                setStaffDiscountType("");
                setStaffVoucherCode("");
                setShowDiscountForm(false);
                setStaffDiscountScope(null);
                toast.success(
                  scope === "reservation" && selectedReservationContext
                    ? `Reservation repriced (${selectedReservationContext.roomCount} rooms)`
                    : "Booking repriced",
                  scope === "reservation" && selectedReservationContext
                    ? `Applied across ${selectedReservationContext.roomCount} rooms in ${selectedReservationContext.reservationRef || "—"}`
                    : `New total: ${formatPrice(selectedBooking.totalPrice || 0)}`
                );
              } catch (error: any) {
                setDiscountError(error.message || "Please check the details and try again.");
              } finally {
                setIsApplyingStaffDiscount(false);
              }
            })()} disabled={isApplyingStaffDiscount || (!staffDiscountType && !staffVoucherCode.trim())} className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50">
              {isApplyingStaffDiscount ? <><span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" /> Applying…</> : (staffDiscountScope === "reservation" && selectedReservationContext ? `Apply to all ${selectedReservationContext.roomCount} rooms` : "Apply and reprice booking")}
            </button>
          </div>
        </div>
      </Modal>

      {/* Per MRB-14 (2026-08-03, per decision #180 —
          proposed): the "Add room to this reservation"
          modal. Staff picks a vacant room; the
          server reads the header's current dates
          (the new child inherits them — the dates
          are NEVER in the form). Pre-arrival only.
          Hidden for legacy null-`reservationId`
          bookings (the drawer's button gates on
          `selectedBooking.reservationId`). The
          modal is intentionally minimal — just
          target room + occupancy. The pricing +
          allocation snapshot is the server's job
          (per MRB-11 the server always computes
          before the write; the input is accepted
          for the rare pre-computed case). */}
      <Modal
        title={selectedBooking ? `Add room — ${selectedBooking.reservationRef || "—"}` : "Add room"}
        open={showAddRoomForm}
        onClose={() => {
          setShowAddRoomForm(false);
          setAddRoomError(null);
        }}
        className="max-w-lg"
      >
        <div className="space-y-4">
          <p className="text-xs text-gray-600">
            The new room inherits the reservation's current dates. The room must be vacant and pass extra-person inventory validation.
          </p>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Target room
            <select
              value={addRoomRoomId}
              onChange={(e) => setAddRoomRoomId(e.target.value)}
              data-testid="add-room-room-select"
              className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs"
            >
              <option value="">Choose a vacant room</option>
              {rooms
                .filter((r) => r.isActive !== false && r.status !== "blocked")
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    Room {r.roomNumber} — {r.type.replace(/-/g, " ")}
                  </option>
                ))}
            </select>
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Adults
              <input
                type="number"
                min={1}
                max={100}
                value={addRoomNumAdults}
                onChange={(e) => setAddRoomNumAdults(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                data-testid="add-room-num-adults"
                className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Children
              <input
                type="number"
                min={0}
                max={100}
                value={addRoomNumChildren}
                onChange={(e) => setAddRoomNumChildren(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                data-testid="add-room-num-children"
                className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
              Extra persons
              <input
                type="number"
                min={0}
                max={20}
                value={addRoomExtraBedCount}
                onChange={(e) => setAddRoomExtraBedCount(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                data-testid="add-room-extra-bed-count"
                className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs"
              />
            </label>
          </div>
          {addRoomError && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700" data-testid="add-room-error">
              {addRoomError}
            </p>
          )}
          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => {
                setShowAddRoomForm(false);
                setAddRoomError(null);
              }}
              disabled={isAddingRoom}
              className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!selectedBooking?.reservationId || !addRoomRoomId) {
                  setAddRoomError("Choose a target room.");
                  return;
                }
                setAddRoomError(null);
                setIsAddingRoom(true);
                try {
                  const token = await auth.currentUser?.getIdToken(true);
                  const response = await fetch(
                    `${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/add-room`,
                    {
                      method: "POST",
                      headers: {
                        "Content-Type": "application/json",
                        Authorization: token ? `Bearer ${token}` : ""
                      },
                      body: JSON.stringify({
                        reservationId: selectedBooking.reservationId,
                        roomId: addRoomRoomId,
                        numAdults: addRoomNumAdults,
                        numChildren: addRoomNumChildren,
                        extraBedCount: addRoomExtraBedCount
                      })
                    }
                  );
                  const payload = await response.json();
                  if (!response.ok || !payload.success) {
                    throw new Error(payload.error || "Unable to add room.");
                  }
                  // Per RSQ-01 (2026-11-19): the add-room path
                  // fires the same `booking-rescheduled` email, so
                  // it returns the same `emailQueued` flag — a
                  // failed send must not be silent.
                  if (payload.data?.emailQueued === false) {
                    toast.warning(
                      "Email delivery failed",
                      "Room added, but the guest notification email failed to send. The desk banner lists the failure — resend it from the drawer's email panel."
                    );
                  } else {
                    toast.success(
                      "Room added",
                      `New room ${payload.data?.bookingRef || ""} added to ${selectedBooking.reservationRef || "reservation"}`
                    );
                  }
                  setShowAddRoomForm(false);
                } catch (error: any) {
                  setAddRoomError(error?.message || "Failed to add room. Please try again.");
                } finally {
                  setIsAddingRoom(false);
                }
              }}
              disabled={isAddingRoom || !addRoomRoomId}
              data-testid="add-room-submit"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50"
            >
              {isAddingRoom ? (
                <>
                  <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  Adding…
                </>
              ) : (
                "Add room"
              )}
            </button>
          </div>
        </div>
      </Modal>

      {/* BDUX-05: Refund modal */}
      <Modal
        title={selectedBooking ? `Record refund — ${selectedBooking.bookingRef}` : "Record refund"}
        open={showRefundModal}
        onClose={() => setShowRefundModal(false)}
        className="max-w-lg"
      >
        <div className="space-y-4">
          <p className="text-xs text-red-700">Creates an immutable negative payment entry. Refunds cannot exceed net collected funds.</p>
          <div className="rounded-lg bg-gray-50 px-3 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Net collected</p>
            <p className="text-sm font-bold text-gray-900">{formatPrice(selectedBookingPayments.reduce((s, p) => s + p.amount, 0))}</p>
          </div>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Refund amount
            <input type="number" min="0.01" step="0.01" value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs" />
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Refund method
            <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs">
              {onsitePaymentMethodOptions.map((method) => <option key={method.method} value={method.method}>{method.label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Reason
            <textarea required maxLength={500} rows={2} value={refundReason} onChange={(e) => setRefundReason(e.target.value)} placeholder="Required approval and audit context" className="rounded-lg border border-gray-200 p-3 text-xs" />
          </label>
          {refundError && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{refundError}</p>}
          <div className="flex items-center justify-end gap-3">
            <button type="button" onClick={() => setShowRefundModal(false)} disabled={isRefunding} className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={() => void (async () => {
              if (!selectedBooking || currentUser?.role !== "admin") return;
              const amount = Number(refundAmount);
              if (!Number.isFinite(amount) || amount <= 0 || !refundReason.trim()) {
                toast.warning("Check refund details", "Enter a positive amount and a required refund reason.");
                return;
              }
              // Per CRL-01: client-preallocated refundId for idempotency.
              // See handleRefundSubmit for the full rationale; the inline
              // Approve button mirrors the same preallocate-keep-replay-mint
              // flow so a manual retry after a closed tab never appends a
              // second refund entry.
              const refundId = refundSubmissionIdRef.current
                || createSelectedLedgerEntryId("refund");
              refundSubmissionIdRef.current = refundId;
              setRefundError(null);
              setIsRefunding(true);
              let refundCompleted = false;
              try {
                const token = await auth.currentUser?.getIdToken(true);
                const response = await fetch(`${getApiBaseUrl().replace(/\/$/, "")}/api/bookings/add-refund`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json", Authorization: token ? `Bearer ${token}` : "" },
                  body: JSON.stringify({ bookingId: selectedBooking.id, refundId, amount, method: refundMethod, reason: refundReason.trim() })
                });
                const payload = await response.json();
                if (!response.ok || !payload.success) {
                  // 409 means the staff reused an ID for a different refund;
                  // clear the held ref so the next submit mints a fresh one.
                  if (response.status === 409) {
                    refundSubmissionIdRef.current = null;
                  }
                  throw new Error(payload.error || "Unable to record refund.");
                }
                refundCompleted = true;
                setRefundAmount("");
                setRefundReason("");
                setShowRefundModal(false);
                toast.success("Refund recorded", `${formatPrice(amount)} returned via ${getOnsitePaymentMethodLabel(refundMethod)}.`);
                // Per CRL-07: the refund updated the
                // refunds subcollection. Bump the
                // panel's `refreshKey` so it re-projects
                // the live `processedAmount` without
                // waiting for the Firestore onSnapshot
                // to land the new value.
                setLiabilitySnapshotKey((prev) => prev + 1);
              } catch (error: any) {
                setRefundError(error.message || "Please try again.");
              } finally {
                // Keep the same ID after an uncertain/network failure. A
                // manual retry then replays the original server commit
                // instead of creating a second ledger entry. Successful
                // submissions mint a fresh ID.
                if (refundCompleted) refundSubmissionIdRef.current = null;
                setIsRefunding(false);
              }
            })()} disabled={isRefunding || !refundAmount || Number(refundAmount) <= 0 || !refundReason.trim()} className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50">
              {isRefunding ? <><span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" /> Recording…</> : "Approve and record refund"}
            </button>
          </div>
        </div>
      </Modal>

      {/* Per CRL-07 (2026-08-03, per decision #173):
          the admin-only exception modal. The form
          lives in the
          `CancellationExceptionModal` component (it
          owns the input state, the validation, the
          API call, and the error display). The
          parent only owns the open/close + the
          post-success refresh trigger. The modal is
          admin-gated by the parent: the panel
          only renders the "Apply exception" button
          when `currentUser?.role === "admin"`, and
          the modal itself is mounted only when
          `showExceptionModal` is true (the parent
          controls who can open it via the panel
          button). A non-admin could not even
          trigger the open handler. */}
      <CancellationExceptionModal
        open={showExceptionModal}
        onClose={() => setShowExceptionModal(false)}
        liability={selectedBooking?.cancellationLiability || null}
        bookingId={selectedBooking?.id || ""}
        reservationId={selectedBooking?.reservationId || null}
        onSuccess={() => {
          // The exception updated the stored
          // `cancellationLiability`. Bump the
          // panel's `refreshKey` so it re-projects
          // the new state. The Firestore onSnapshot
          // will also push the new value to
          // `selectedBooking.cancellationLiability`,
          // but the bump makes the refresh feel
          // instant.
          setLiabilitySnapshotKey((prev) => prev + 1);
        }}
      />

      {/* BDUX-05: Add charge modal */}
      <Modal
        title={selectedBooking ? `Add charge — ${selectedBooking.bookingRef}` : "Add incidental charge"}
        open={showChargeModal}
        onClose={() => setShowChargeModal(false)}
        className="max-w-lg"
      >
        <div className="space-y-4">
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Category
            <select value={chargeCategory} onChange={(e) => setChargeCategory(e.target.value as IncidentalChargeCategory)} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs">
              <option value="late-checkout">Late checkout</option>
              <option value="early-checkin">Early check-in</option>
              <option value="extra-person">Extra person</option>
              <option value="damage">Damage</option>
              <option value="laundry">Laundry</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Label
            <input required maxLength={120} value={chargeLabel} onChange={(e) => setChargeLabel(e.target.value)} placeholder="e.g. Late checkout until 2 PM" className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs" />
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Amount ({config.currencySymbol})
            <input required type="number" min="0.01" max="1000000" step="0.01" value={chargeAmount} onChange={(e) => setChargeAmount(e.target.value)} className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs" />
          </label>
          <label className="flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600">
            Note (optional)
            <input maxLength={300} value={chargeNote} onChange={(e) => setChargeNote(e.target.value)} placeholder="Operational context for the audit trail" className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-xs" />
          </label>
          {chargeError && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{chargeError}</p>}
          <div className="flex items-center justify-end gap-3">
            <button type="button" onClick={() => setShowChargeModal(false)} disabled={isSavingCharge} className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={() => void (async () => {
              if (!selectedBooking) return;
              const amount = Number(chargeAmount);
              if (!chargeLabel.trim() || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
                toast.warning("Check charge details", "Enter a label and an amount between 0.01 and 1,000,000.");
                return;
              }
              setChargeError(null);
              setIsSavingCharge(true);
              try {
                const chargesRef = getSelectedChargeCollection();
                if (!chargesRef) return;
                await addDoc(chargesRef, {
                  label: chargeLabel.trim(),
                  amount,
                  category: chargeCategory,
                  note: chargeNote.trim(),
                  addedBy: currentUser?.uid || "staff",
                  addedAt: serverTimestamp(),
                  voidOf: null,
                  ...(selectedBooking.reservationId ? { bookingId: selectedBooking.id } : {})
                });
                setChargeLabel("");
                setChargeAmount("");
                setChargeNote("");
                setChargeCategory("other");
                setShowChargeModal(false);
                toast.success("Charge added", `${formatPrice(amount)} added to the booking folio.`);
              } catch (error: any) {
                setChargeError(error.message || "Please try again.");
              } finally {
                setIsSavingCharge(false);
              }
            })()} disabled={isSavingCharge || !chargeLabel.trim() || !chargeAmount || Number(chargeAmount) <= 0} className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50">
              {isSavingCharge ? <><span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" /> Adding…</> : "Add to folio"}
            </button>
          </div>
        </div>
      </Modal>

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

      <BookingEditModal
        open={showEditBookingModal && Boolean(selectedBooking)}
        booking={selectedBooking}
        rooms={rooms}
        roomTypeLabels={roomTypeLabels}
        isAdmin={currentUser?.role === "admin"}
        hasPendingEdit={selectedBooking ? pendingEditBookingIds.has(selectedBooking.id) : false}
        onClose={() => setShowEditBookingModal(false)}
        onSubmit={async (payload) => {
          const res = await createBookingEditRequest(payload);
          if (res.success) {
            if (res.data?.appliedImmediately) {
              toast.success("Booking updated", "Edit applied immediately.");
            } else {
              toast.success("Edit request submitted", "Awaiting admin approval.");
            }
          }
          return res;
        }}
      />

      <PaymentCorrectionModal
        open={Boolean(paymentCorrectionTarget && selectedBooking)}
        bookingId={selectedBooking?.id || ""}
        bookingRef={selectedBooking?.bookingRef || ""}
        payment={paymentCorrectionTarget}
        paymentMethods={onsitePaymentMethodOptions}
        isAdmin={currentUser?.role === "admin"}
        hasPendingEdit={selectedBooking ? pendingEditBookingIds.has(selectedBooking.id) : false}
        onClose={() => setPaymentCorrectionTarget(null)}
        onSubmit={async (payload) => {
          const res = await createBookingEditRequest(payload);
          if (res.success) {
            if (res.data?.appliedImmediately) {
              toast.success("Payment corrected", "Original entry voided and replacement recorded.");
            } else {
              toast.success("Correction requested", "Awaiting admin approval.");
            }
          }
          return res;
        }}
      />
    </>
  );
}
