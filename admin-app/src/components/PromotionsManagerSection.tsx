import React, { useMemo, useState } from "react";
import {
  Calendar,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Coffee,
  Copy,
  Edit2,
  Eye,
  Globe,
  Image as ImageIcon,
  Layers,
  Link2,
  Minus,
  Pause,
  Percent,
  Play,
  Plus,
  Sparkles,
  Tag,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from "lucide-react";
import {
  getDateKeyInTimezone,
  getDerivedPromotionStatus,
  isPromotionUsageAvailable,
  slugifyPromotionName,
  type Promotion,
  type PromotionPricingType,
  type PromotionStatus,
  type PromotionWriteInput,
} from "@spark-inn/shared";
import config from "@config";
import { useAdmin } from "../context/AdminContext";
import { cn } from "../utils/cn";
import { DataTable, type DataTableColumn } from "./DataTable";
import { Modal } from "./Modal";
import { useToast } from "./Toast";

const PROMO_FORM_ID = "promotion-studio-form";

type FilterStatus = "all" | "active" | "scheduled" | "paused" | "draft" | "ended";

const STATUS_META: Record<string, { label: string; badge: string; dot: string }> = {
  active: {
    label: "Active",
    badge: "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200",
    dot: "bg-emerald-500",
  },
  scheduled: {
    label: "Scheduled",
    badge: "bg-blue-50 text-blue-800 ring-1 ring-inset ring-blue-200",
    dot: "bg-blue-500",
  },
  paused: {
    label: "Paused",
    badge: "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200",
    dot: "bg-amber-500",
  },
  draft: {
    label: "Draft",
    badge: "bg-gray-100 text-gray-700 ring-1 ring-inset ring-gray-200",
    dot: "bg-gray-400",
  },
  ended: {
    label: "Ended",
    badge: "bg-gray-100 text-gray-500 ring-1 ring-inset ring-gray-200",
    dot: "bg-gray-300",
  },
  cap_reached: {
    label: "Cap Reached",
    badge: "bg-rose-50 text-rose-800 ring-1 ring-inset ring-rose-200",
    dot: "bg-rose-500",
  },
};

const WEEKDAY_LABELS: Array<{ day: number; short: string }> = [
  { day: 0, short: "Sun" },
  { day: 1, short: "Mon" },
  { day: 2, short: "Tue" },
  { day: 3, short: "Wed" },
  { day: 4, short: "Thu" },
  { day: 5, short: "Fri" },
  { day: 6, short: "Sat" },
];

const PRICING_MODE_OPTIONS: Array<{ value: PromotionPricingType; label: string; hint: string }> = [
  { value: "fixed_rate", label: "Fixed Rate", hint: "Set exact nightly prices" },
  { value: "percent_off", label: "% Off", hint: "Percentage discount" },
  { value: "amount_off", label: `${config.currencySymbol} Off`, hint: "Flat amount discount" },
];

const RULES_CONFIG: Array<{
  key:
    | "allowVoucherStacking"
    | "allowMemberDiscountStacking"
    | "allowWalkIn"
    | "beatsSeasonalOverride"
    | "repriceOnRescheduleOutsideWindow";
  label: string;
  description: string;
}> = [
  {
    key: "allowWalkIn",
    label: "Available for walk-in & front desk",
    description: "Staff can apply this offer in walk-in bookings. Turn off for online-only.",
  },
  {
    key: "beatsSeasonalOverride",
    label: "Override seasonal / holiday rates",
    description: "Promo rate takes priority over seasonal rate overrides on overlapping dates.",
  },
  {
    key: "repriceOnRescheduleOutsideWindow",
    label: "Reprice if rescheduled outside stay window",
    description: "Moving a booking past the stay window reverts out-of-window nights to standard rates.",
  },
  {
    key: "allowVoucherStacking",
    label: "Allow voucher code stacking",
    description: "Let guests combine a promo voucher code on top of this campaign.",
  },
  {
    key: "allowMemberDiscountStacking",
    label: "Allow member discount stacking",
    description: "Let Spark Rewards members stack their discount on top of this campaign.",
  },
];

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function diffDaysIso(startIso: string, endIso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) return null;
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  const s = Date.UTC(sy, sm - 1, sd);
  const e = Date.UTC(ey, em - 1, ed);
  return Math.round((e - s) / 86_400_000);
}

function formatReadableDate(iso: string, includeYear = true): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || "—";
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(includeYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  }).format(dt);
}

function formatDateRange(startIso: string, endIso: string): string {
  if (!startIso && !endIso) return "—";
  if (startIso === endIso) return formatReadableDate(startIso);
  const sameYear = startIso.slice(0, 4) === endIso.slice(0, 4);
  return `${formatReadableDate(startIso, !sameYear)} – ${formatReadableDate(endIso, true)}`;
}

function getWindowCue(
  startIso: string,
  endIso: string,
  todayIso: string
): { label: string; tone: string } | null {
  const daysToStart = diffDaysIso(todayIso, startIso);
  const daysToEnd = diffDaysIso(todayIso, endIso);
  if (daysToStart === null || daysToEnd === null) return null;
  if (daysToEnd < 0) return { label: "Ended", tone: "text-gray-400" };
  if (daysToStart > 0) return { label: `Starts in ${daysToStart}d`, tone: "text-blue-600" };
  if (daysToEnd === 0) return { label: "Ends today", tone: "text-rose-600 font-semibold" };
  if (daysToEnd <= 7) return { label: `Ends in ${daysToEnd}d`, tone: "text-amber-700 font-semibold" };
  return { label: `${daysToEnd}d left`, tone: "text-emerald-700" };
}

function emptyFormState(todayIso: string): PromotionWriteInput {
  return {
    name: "",
    slug: "",
    tagline: "",
    badgeLabel: "Promo Rate",
    termsText: "",
    posterImageUrl: "",
    status: "draft",
    showOnHomepage: true,
    applicationMode: "auto",
    bookingStartDate: todayIso,
    bookingEndDate: addDaysIso(todayIso, 30),
    stayStartDate: todayIso,
    stayEndDate: addDaysIso(todayIso, 90),
    pricingType: "fixed_rate",
    rateByRoomType: {},
    discountValue: undefined,
    applicableRoomTypes: [],
    extraBedRateOverride: null,
    includedBreakfastGuestsPerRoom: 0,
    allowVoucherStacking: false,
    allowMemberDiscountStacking: false,
    allowWalkIn: true,
    beatsSeasonalOverride: true,
    repriceOnRescheduleOutsideWindow: true,
    priority: 0,
    minNights: null,
    applicableDaysOfWeek: [],
    blackoutDates: [],
    usageCap: null,
  };
}

interface PromoTemplate {
  id: string;
  label: string;
  subtitle: string;
  build: (todayIso: string) => Partial<PromotionWriteInput>;
}

const PROMO_TEMPLATES: PromoTemplate[] = [
  {
    id: "book-stay-later",
    label: "Book Now, Stay Later",
    subtitle: "Fixed rate + breakfast for 2",
    build: (todayIso) => ({
      name: "Book Now, Stay Later",
      slug: "book-now-stay-later",
      tagline: "Lock in special rates with complimentary breakfast for 2.",
      badgeLabel: "Limited Offer",
      termsText: "Breakfast included for 2 persons per room per night.",
      bookingStartDate: todayIso,
      bookingEndDate: addDaysIso(todayIso, 30),
      stayStartDate: todayIso,
      stayEndDate: addDaysIso(todayIso, 120),
      pricingType: "fixed_rate",
      includedBreakfastGuestsPerRoom: 2,
      showOnHomepage: true,
      applicationMode: "auto",
      allowWalkIn: true,
    }),
  },
  {
    id: "flash-sale",
    label: "Flash Sale 20% Off",
    subtitle: "7-day booking window",
    build: (todayIso) => ({
      name: "7-Day Flash Sale",
      slug: "flash-sale-20",
      tagline: "Save 20% off regular nightly rates for a limited time.",
      badgeLabel: "20% Off",
      termsText: "Valid on new bookings made during the flash sale window.",
      bookingStartDate: todayIso,
      bookingEndDate: addDaysIso(todayIso, 7),
      stayStartDate: todayIso,
      stayEndDate: addDaysIso(todayIso, 60),
      pricingType: "percent_off",
      discountValue: 20,
      includedBreakfastGuestsPerRoom: 0,
      showOnHomepage: true,
      applicationMode: "auto",
      allowWalkIn: false,
      usageCap: 30,
    }),
  },
  {
    id: "weekday-escape",
    label: "Weekday Escape",
    subtitle: "Sun–Thu · 15% off",
    build: (todayIso) => ({
      name: "Weekday Escape",
      slug: "weekday-escape",
      tagline: "Midweek calm with 15% off Sunday to Thursday nights.",
      badgeLabel: "Weekday Deal",
      termsText: "Valid for Sunday through Thursday stay nights only.",
      bookingStartDate: todayIso,
      bookingEndDate: addDaysIso(todayIso, 60),
      stayStartDate: todayIso,
      stayEndDate: addDaysIso(todayIso, 90),
      pricingType: "percent_off",
      discountValue: 15,
      applicableDaysOfWeek: [0, 1, 2, 3, 4],
      includedBreakfastGuestsPerRoom: 2,
      showOnHomepage: true,
      applicationMode: "auto",
    }),
  },
  {
    id: "social-ad",
    label: "Social Ad Link-Only",
    subtitle: "Private ?promo= link",
    build: (todayIso) => ({
      name: "Exclusive Social Offer",
      slug: "social-exclusive",
      tagline: "Special rate unlocked exclusively from our social link.",
      badgeLabel: "Exclusive",
      termsText: "Accessible via direct promotional link only.",
      bookingStartDate: todayIso,
      bookingEndDate: addDaysIso(todayIso, 14),
      stayStartDate: todayIso,
      stayEndDate: addDaysIso(todayIso, 60),
      pricingType: "percent_off",
      discountValue: 15,
      includedBreakfastGuestsPerRoom: 0,
      showOnHomepage: false,
      applicationMode: "link_only",
      allowWalkIn: false,
    }),
  },
];

function StatusPill({ statusKey }: { statusKey: string }) {
  const meta = STATUS_META[statusKey] || STATUS_META.draft;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider whitespace-nowrap",
        meta.badge
      )}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", meta.dot)} aria-hidden="true" />
      {meta.label}
    </span>
  );
}

function UsageBar({ used, cap }: { used: number; cap: number | null | undefined }) {
  if (!cap || cap <= 0) {
    return (
      <div className="space-y-0.5">
        <span className="text-xs font-semibold text-gray-800">{used.toLocaleString()}</span>
        <span className="block text-[10px] text-gray-400">Unlimited</span>
      </div>
    );
  }
  const pct = Math.min(100, Math.round((used / cap) * 100));
  const barColor = pct >= 100 ? "bg-rose-500" : pct >= 80 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="min-w-[96px] space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="font-semibold text-gray-900">
          {used} <span className="font-normal text-gray-400">/ {cap}</span>
        </span>
        <span className={cn("text-[10px] font-semibold", pct >= 100 ? "text-rose-700" : pct >= 80 ? "text-amber-700" : "text-gray-500")}>
          {pct}%
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
        <div className={cn("h-full rounded-full transition-all", barColor)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex min-h-[52px] w-full items-start justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition",
        checked ? "border-primary/40 bg-primary-light/40" : "border-gray-200 bg-white hover:bg-gray-50"
      )}
    >
      <span className="space-y-0.5">
        <span className="block text-xs font-semibold text-gray-900">{label}</span>
        <span className="block text-[11px] leading-snug text-gray-500">{description}</span>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full transition-colors",
          checked ? "bg-primary" : "bg-gray-300"
        )}
      >
        <span
          className={cn(
            "inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform mt-0.5",
            checked ? "translate-x-4" : "translate-x-0.5"
          )}
        />
      </span>
    </button>
  );
}

export function PromotionsManagerSection() {
  const {
    promotions,
    roomTypes,
    hotelConfig,
    currentUser,
    createPromotion,
    updatePromotion,
    deletePromotion,
    uploadPromotionPoster,
  } = useAdmin();
  const toast = useToast();

  const isAdmin = currentUser?.role === "admin";
  const todayIso = getDateKeyInTimezone(String(hotelConfig?.timezone || "Asia/Manila"));

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingPromo, setEditingPromo] = useState<Promotion | null>(null);
  const [form, setForm] = useState<PromotionWriteInput>(() => emptyFormState(todayIso));
  const [slugTouched, setSlugTouched] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingPoster, setIsUploadingPoster] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [blackoutDateDraft, setBlackoutDateDraft] = useState("");
  const [statusFilter, setStatusFilter] = useState<FilterStatus>("all");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [previewTab, setPreviewTab] = useState<"banner" | "card">("banner");

  const roomTypeMap = useMemo(() => {
    const map = new Map<string, { label: string; shortLabel: string; pricePerNight: number }>();
    for (const rt of roomTypes) {
      map.set(rt.value, {
        label: rt.label,
        shortLabel: rt.shortLabel || rt.label,
        pricePerNight: rt.pricePerNight,
      });
    }
    return map;
  }, [roomTypes]);

  const sortedPromos = useMemo(() => {
    return [...promotions].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.bookingStartDate.localeCompare(a.bookingStartDate);
    });
  }, [promotions]);

  const statusCounts = useMemo(() => {
    const counts: Record<FilterStatus, number> = {
      all: sortedPromos.length,
      active: 0,
      scheduled: 0,
      paused: 0,
      draft: 0,
      ended: 0,
    };
    let homepageLive = 0;
    let totalRedemptions = 0;
    let cappedCount = 0;
    for (const p of sortedPromos) {
      const derived = getDerivedPromotionStatus(p, todayIso) as FilterStatus;
      if (derived in counts) counts[derived] += 1;
      if (derived === "active" && p.showOnHomepage && isPromotionUsageAvailable(p)) {
        homepageLive += 1;
      }
      totalRedemptions += p.usageCount ?? 0;
      if (p.usageCap && p.usageCap > 0) cappedCount += 1;
    }
    return { counts, homepageLive, totalRedemptions, cappedCount };
  }, [sortedPromos, todayIso]);

  const filteredPromos = useMemo(() => {
    if (statusFilter === "all") return sortedPromos;
    return sortedPromos.filter((p) => getDerivedPromotionStatus(p, todayIso) === statusFilter);
  }, [sortedPromos, statusFilter, todayIso]);

  const previewSampleRoom = useMemo(() => {
    if (roomTypes.length === 0) return null;
    if (form.pricingType === "fixed_rate") {
      const configured = roomTypes.find((rt) => typeof form.rateByRoomType[rt.value] === "number");
      return configured || roomTypes[0];
    }
    if (form.applicableRoomTypes.length > 0) {
      return roomTypes.find((rt) => form.applicableRoomTypes.includes(rt.value)) || roomTypes[0];
    }
    return roomTypes[0];
  }, [form.applicableRoomTypes, form.pricingType, form.rateByRoomType, roomTypes]);

  const previewPricing = useMemo(() => {
    if (!previewSampleRoom) return null;
    const regular = previewSampleRoom.pricePerNight;
    let promo = regular;
    if (form.pricingType === "fixed_rate") {
      const fixed = form.rateByRoomType[previewSampleRoom.value];
      if (typeof fixed === "number" && fixed >= 0) promo = fixed;
    } else if (form.pricingType === "percent_off" && form.discountValue) {
      promo = Math.max(0, Math.round(regular * (1 - form.discountValue / 100)));
    } else if (form.pricingType === "amount_off" && form.discountValue) {
      promo = Math.max(0, Math.round(regular - form.discountValue));
    }
    const savings = Math.max(0, regular - promo);
    const pct = regular > 0 ? Math.round((savings / regular) * 100) : 0;
    return { regular, promo, savings, pct, hasDiscount: promo < regular };
  }, [form.discountValue, form.pricingType, form.rateByRoomType, previewSampleRoom]);

  const advancedSummary = useMemo(() => {
    const parts: string[] = [];
    if (form.minNights && form.minNights > 1) parts.push(`Min ${form.minNights} nights`);
    else parts.push("No min stay");
    if ((form.applicableDaysOfWeek ?? []).length > 0) {
      const days = (form.applicableDaysOfWeek ?? [])
        .map((d) => WEEKDAY_LABELS.find((w) => w.day === d)?.short)
        .filter(Boolean)
        .join(", ");
      parts.push(days);
    } else {
      parts.push("All days");
    }
    if ((form.blackoutDates ?? []).length > 0) {
      parts.push(`${(form.blackoutDates ?? []).length} blackout`);
    }
    parts.push(form.usageCap ? `Cap ${form.usageCap}` : "Unlimited");
    parts.push(form.allowWalkIn ? "Walk-ins on" : "Online-only");
    return parts.join(" · ");
  }, [form.allowWalkIn, form.applicableDaysOfWeek, form.blackoutDates, form.minNights, form.usageCap]);

  if (!isAdmin) return null;

  const openCreate = (template?: PromoTemplate) => {
    const base = emptyFormState(todayIso);
    const prefilled = template ? { ...base, ...template.build(todayIso) } : base;
    setEditingPromo(null);
    setForm(prefilled);
    setSlugTouched(Boolean(template));
    setBlackoutDateDraft("");
    setShowAdvanced(
      Boolean(
        template &&
          ((prefilled.applicableDaysOfWeek?.length ?? 0) > 0 ||
            prefilled.usageCap ||
            prefilled.minNights)
      )
    );
    setPreviewTab("banner");
    setIsModalOpen(true);
  };

  const openEdit = (promo: Promotion) => {
    const hasCustomLimits =
      Boolean(promo.minNights && promo.minNights > 1) ||
      Boolean(promo.usageCap && promo.usageCap > 0) ||
      (promo.applicableDaysOfWeek?.length ?? 0) > 0 ||
      (promo.blackoutDates?.length ?? 0) > 0 ||
      promo.priority !== 0;

    setEditingPromo(promo);
    setForm({
      name: promo.name,
      slug: promo.slug,
      tagline: promo.tagline,
      badgeLabel: promo.badgeLabel,
      termsText: promo.termsText,
      posterImageUrl: promo.posterImageUrl || "",
      status: promo.status,
      showOnHomepage: promo.showOnHomepage,
      applicationMode: promo.applicationMode,
      bookingStartDate: promo.bookingStartDate,
      bookingEndDate: promo.bookingEndDate,
      stayStartDate: promo.stayStartDate,
      stayEndDate: promo.stayEndDate,
      pricingType: promo.pricingType,
      rateByRoomType: { ...promo.rateByRoomType },
      discountValue: promo.discountValue,
      applicableRoomTypes: [...promo.applicableRoomTypes],
      extraBedRateOverride: promo.extraBedRateOverride ?? null,
      includedBreakfastGuestsPerRoom: promo.includedBreakfastGuestsPerRoom,
      allowVoucherStacking: promo.allowVoucherStacking,
      allowMemberDiscountStacking: promo.allowMemberDiscountStacking,
      allowWalkIn: promo.allowWalkIn,
      beatsSeasonalOverride: promo.beatsSeasonalOverride,
      repriceOnRescheduleOutsideWindow: promo.repriceOnRescheduleOutsideWindow,
      priority: promo.priority,
      minNights: promo.minNights ?? null,
      applicableDaysOfWeek: [...(promo.applicableDaysOfWeek ?? [])],
      blackoutDates: [...(promo.blackoutDates ?? [])],
      usageCap: promo.usageCap ?? null,
    });
    setBlackoutDateDraft("");
    setSlugTouched(true);
    setShowAdvanced(hasCustomLimits);
    setPreviewTab("banner");
    setIsModalOpen(true);
  };

  const applyTemplate = (template: PromoTemplate) => {
    setForm((prev) => ({
      ...emptyFormState(todayIso),
      ...template.build(todayIso),
      posterImageUrl: prev.posterImageUrl,
    }));
    setSlugTouched(true);
    toast.success("Template applied", `${template.label} defaults loaded — adjust as needed.`);
  };

  const handleDuplicate = async (promo: Promotion) => {
    const res = await createPromotion({
      name: `${promo.name} (Copy)`,
      slug: `${promo.slug}-copy-${Date.now().toString(36).slice(-4)}`,
      tagline: promo.tagline,
      badgeLabel: promo.badgeLabel,
      termsText: promo.termsText,
      posterImageUrl: promo.posterImageUrl || "",
      status: "draft",
      showOnHomepage: false,
      applicationMode: promo.applicationMode,
      bookingStartDate: promo.bookingStartDate,
      bookingEndDate: promo.bookingEndDate,
      stayStartDate: promo.stayStartDate,
      stayEndDate: promo.stayEndDate,
      pricingType: promo.pricingType,
      rateByRoomType: { ...promo.rateByRoomType },
      discountValue: promo.discountValue,
      applicableRoomTypes: [...promo.applicableRoomTypes],
      extraBedRateOverride: promo.extraBedRateOverride ?? null,
      includedBreakfastGuestsPerRoom: promo.includedBreakfastGuestsPerRoom,
      allowVoucherStacking: promo.allowVoucherStacking,
      allowMemberDiscountStacking: promo.allowMemberDiscountStacking,
      allowWalkIn: promo.allowWalkIn,
      beatsSeasonalOverride: promo.beatsSeasonalOverride,
      repriceOnRescheduleOutsideWindow: promo.repriceOnRescheduleOutsideWindow,
      priority: promo.priority,
      minNights: promo.minNights ?? null,
      applicableDaysOfWeek: [...(promo.applicableDaysOfWeek ?? [])],
      blackoutDates: [...(promo.blackoutDates ?? [])],
      usageCap: promo.usageCap ?? null,
    });
    if (res.success) {
      toast.success("Promotion duplicated", "Saved as a draft campaign.");
    } else {
      toast.error("Duplicate failed", res.error || "Could not duplicate promotion.");
    }
  };

  const handleTogglePause = async (promo: Promotion) => {
    const nextStatus: PromotionStatus = promo.status === "active" ? "paused" : "active";
    const res = await updatePromotion(promo.id, { status: nextStatus });
    if (res.success) {
      toast.success(nextStatus === "active" ? "Promotion activated" : "Promotion paused", promo.name);
    } else {
      toast.error("Status update failed", res.error || "Could not update promotion.");
    }
  };

  const handleCopyLink = (promo: Promotion) => {
    const host = String(config.domain || "").replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    const origin = host
      ? `https://${host.startsWith("www.") ? host : `www.${host}`}`
      : window.location.origin;
    const url = `${origin}/book?promo=${encodeURIComponent(promo.slug)}`;
    void navigator.clipboard?.writeText(url);
    toast.success("Promo link copied", url);
  };

  const handleDelete = async (promo: Promotion) => {
    if (confirmDeleteId !== promo.id) {
      setConfirmDeleteId(promo.id);
      return;
    }
    const res = await deletePromotion(promo.id);
    setConfirmDeleteId(null);
    if (res.success) {
      toast.success("Promotion deleted", promo.name);
    } else {
      toast.error("Cannot delete promotion", res.error || "Delete failed.");
    }
  };

  const handlePosterFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingPoster(true);
    try {
      const folderId = editingPromo?.id || `draft-${Date.now().toString(36)}`;
      const url = await uploadPromotionPoster(folderId, file);
      setForm((prev) => ({ ...prev, posterImageUrl: url }));
      toast.success("Poster uploaded", "Save the campaign to apply.");
    } catch (err: any) {
      toast.error("Poster upload failed", err?.message || "Could not upload image.");
    } finally {
      setIsUploadingPoster(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const payload: PromotionWriteInput = {
        ...form,
        slug: form.slug || slugifyPromotionName(form.name),
      };
      const res = editingPromo
        ? await updatePromotion(editingPromo.id, payload)
        : await createPromotion(payload);
      if (res.success) {
        toast.success(editingPromo ? "Promotion updated" : "Promotion created", payload.name);
        setIsModalOpen(false);
      } else {
        toast.error("Validation error", res.error || "Please check the promotion details.");
      }
    } finally {
      setIsSaving(false);
    }
  };

  const renderPricingLines = (promo: Promotion) => {
    if (promo.pricingType === "fixed_rate") {
      const entries = Object.entries(promo.rateByRoomType);
      if (entries.length === 0) return <span className="text-gray-500">Fixed rates</span>;
      const visible = entries.slice(0, 2);
      const remaining = entries.length - visible.length;
      return (
        <div className="space-y-0.5">
          {visible.map(([rtKey, rate]) => {
            const label = roomTypeMap.get(rtKey)?.shortLabel || rtKey;
            return (
              <div key={rtKey} className="text-xs text-gray-700">
                <span className="text-gray-500">{label}:</span>{" "}
                <span className="font-semibold text-gray-900">
                  {config.currencySymbol}
                  {Number(rate).toLocaleString()}
                </span>
              </div>
            );
          })}
          {remaining > 0 && (
            <span className="text-[10px] font-medium text-gray-400">+{remaining} more room type{remaining > 1 ? "s" : ""}</span>
          )}
        </div>
      );
    }
    if (promo.pricingType === "percent_off") {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-primary-light px-2 py-0.5 text-xs font-bold text-primary-dark">
          <Percent size={11} />
          {promo.discountValue ?? 0}% off
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-primary-light px-2 py-0.5 text-xs font-bold text-primary-dark">
        {config.currencySymbol}
        {Number(promo.discountValue ?? 0).toLocaleString()} off
      </span>
    );
  };

  const renderActionButtons = (promo: Promotion, compact = false) => (
    <div className={cn("inline-flex items-center gap-1", compact && "flex-wrap justify-end")}>
      <button
        type="button"
        onClick={() => void handleTogglePause(promo)}
        title={promo.status === "active" ? "Pause promotion" : "Activate promotion"}
        aria-label={promo.status === "active" ? `Pause ${promo.name}` : `Activate ${promo.name}`}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-600 transition hover:bg-gray-50 hover:text-gray-900"
      >
        {promo.status === "active" ? <Pause size={15} /> : <Play size={15} />}
      </button>
      {promo.applicationMode === "link_only" ? (
        <button
          type="button"
          onClick={() => handleCopyLink(promo)}
          title={`Copy link-only URL (?promo=${promo.slug})`}
          aria-label={`Copy promo link for ${promo.name}`}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
        >
          <Link2 size={14} />
          Link
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => openEdit(promo)}
        title="Edit promotion"
        aria-label={`Edit ${promo.name}`}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-600 transition hover:bg-gray-50 hover:text-gray-900"
      >
        <Edit2 size={15} />
      </button>
      <button
        type="button"
        onClick={() => void handleDuplicate(promo)}
        title="Duplicate as draft"
        aria-label={`Duplicate ${promo.name}`}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-600 transition hover:bg-gray-50 hover:text-gray-900"
      >
        <Copy size={15} />
      </button>
      <button
        type="button"
        onClick={() => void handleDelete(promo)}
        title={confirmDeleteId === promo.id ? "Click again to confirm delete" : "Delete promotion"}
        aria-label={confirmDeleteId === promo.id ? `Confirm delete ${promo.name}` : `Delete ${promo.name}`}
        className={cn(
          "inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition",
          confirmDeleteId === promo.id
            ? "border-red-600 bg-red-600 text-white"
            : "border-gray-200 bg-white text-red-600 hover:bg-red-50"
        )}
      >
        <Trash2 size={15} />
        {confirmDeleteId === promo.id ? "Confirm" : null}
      </button>
    </div>
  );

  const columns: Array<DataTableColumn<Promotion>> = [
    {
      key: "campaign",
      header: "Campaign",
      render: (promo) => {
        const flags: Array<{ label: string; className: string }> = [];
        if (promo.showOnHomepage) {
          flags.push({ label: "Homepage", className: "bg-primary/10 text-primary-dark" });
        }
        if (promo.applicationMode === "link_only") {
          flags.push({ label: "Link-only", className: "bg-indigo-50 text-indigo-700" });
        } else if (!promo.allowWalkIn) {
          flags.push({ label: "Online-only", className: "bg-gray-100 text-gray-600" });
        }
        if (promo.minNights && promo.minNights > 1 && flags.length < 2) {
          flags.push({ label: `Min ${promo.minNights}n`, className: "bg-gray-100 text-gray-600" });
        }

        return (
          <div className="flex items-center gap-3 min-w-[220px]">
            {promo.posterImageUrl ? (
              <img
                src={promo.posterImageUrl}
                alt={promo.name}
                className="h-11 w-14 shrink-0 rounded-lg border border-gray-200 bg-gray-50 object-cover"
              />
            ) : (
              <div
                aria-hidden="true"
                className="flex h-11 w-14 shrink-0 items-center justify-center rounded-lg border border-primary/15 bg-gradient-to-br from-primary-light to-white text-primary"
              >
                <Sparkles size={16} />
              </div>
            )}
            <div className="min-w-0 space-y-0.5">
              <div className="truncate font-semibold text-gray-950">{promo.name}</div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[10px] text-gray-400">/{promo.slug}</span>
                {flags.map((flag) => (
                  <span
                    key={flag.label}
                    className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", flag.className)}
                  >
                    {flag.label}
                  </span>
                ))}
              </div>
            </div>
          </div>
        );
      },
    },
    {
      key: "windows",
      header: "Windows",
      render: (promo) => {
        const bookingCue = getWindowCue(promo.bookingStartDate, promo.bookingEndDate, todayIso);
        return (
          <div className="space-y-1 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="w-9 text-[10px] font-bold uppercase tracking-wider text-gray-400">Book</span>
              <span className="font-medium text-gray-800">{formatDateRange(promo.bookingStartDate, promo.bookingEndDate)}</span>
              {bookingCue && (
                <span className={cn("text-[10px]", bookingCue.tone)}>· {bookingCue.label}</span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-9 text-[10px] font-bold uppercase tracking-wider text-gray-400">Stay</span>
              <span className="text-gray-600">{formatDateRange(promo.stayStartDate, promo.stayEndDate)}</span>
            </div>
          </div>
        );
      },
    },
    {
      key: "pricing",
      header: "Rates & Perks",
      render: (promo) => (
        <div className="space-y-1.5">
          {renderPricingLines(promo)}
          {promo.includedBreakfastGuestsPerRoom > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200/70">
              <Coffee size={10} />
              Breakfast for {promo.includedBreakfastGuestsPerRoom}
            </span>
          )}
        </div>
      ),
    },
    {
      key: "usage",
      header: "Usage",
      render: (promo) => <UsageBar used={promo.usageCount ?? 0} cap={promo.usageCap} />,
    },
    {
      key: "status",
      header: "Status",
      render: (promo) => {
        const derived = getDerivedPromotionStatus(promo, todayIso);
        const statusKey = derived === "active" && !isPromotionUsageAvailable(promo) ? "cap_reached" : derived;
        return <StatusPill statusKey={statusKey} />;
      },
    },
    {
      key: "actions",
      header: "Actions",
      align: "end",
      render: (promo) => renderActionButtons(promo),
    },
  ];

  const renderMobileCard = (promo: Promotion) => {
    const derived = getDerivedPromotionStatus(promo, todayIso);
    const statusKey = derived === "active" && !isPromotionUsageAvailable(promo) ? "cap_reached" : derived;
    const bookingCue = getWindowCue(promo.bookingStartDate, promo.bookingEndDate, todayIso);
    return (
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {promo.posterImageUrl ? (
              <img
                src={promo.posterImageUrl}
                alt={promo.name}
                className="h-12 w-16 shrink-0 rounded-lg border border-gray-200 object-cover"
              />
            ) : (
              <div className="flex h-12 w-16 shrink-0 items-center justify-center rounded-lg border border-primary/15 bg-gradient-to-br from-primary-light to-white text-primary">
                <Sparkles size={16} />
              </div>
            )}
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-gray-950">{promo.name}</div>
              <div className="font-mono text-[10px] text-gray-400">/{promo.slug}</div>
            </div>
          </div>
          <StatusPill statusKey={statusKey} />
        </div>

        <div className="grid grid-cols-2 gap-2 rounded-lg bg-gray-50 p-2.5 text-[11px]">
          <div>
            <span className="block text-[10px] font-bold uppercase tracking-wider text-gray-400">Book</span>
            <span className="font-medium text-gray-800">{formatDateRange(promo.bookingStartDate, promo.bookingEndDate)}</span>
            {bookingCue && <span className={cn("block text-[10px]", bookingCue.tone)}>{bookingCue.label}</span>}
          </div>
          <div>
            <span className="block text-[10px] font-bold uppercase tracking-wider text-gray-400">Stay</span>
            <span className="text-gray-700">{formatDateRange(promo.stayStartDate, promo.stayEndDate)}</span>
          </div>
        </div>

        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            {renderPricingLines(promo)}
            {promo.includedBreakfastGuestsPerRoom > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                <Coffee size={10} />
                Breakfast for {promo.includedBreakfastGuestsPerRoom}
              </span>
            )}
          </div>
          <UsageBar used={promo.usageCount ?? 0} cap={promo.usageCap} />
        </div>

        <div className="flex items-center justify-end border-t border-gray-100 pt-2.5">
          {renderActionButtons(promo, true)}
        </div>
      </div>
    );
  };

  const bookingDays = diffDaysIso(form.bookingStartDate, form.bookingEndDate);
  const stayDays = diffDaysIso(form.stayStartDate, form.stayEndDate);

  const filterTabs: Array<{ id: FilterStatus; label: string }> = [
    { id: "all", label: "All" },
    { id: "active", label: "Active" },
    { id: "scheduled", label: "Scheduled" },
    { id: "paused", label: "Paused" },
    { id: "draft", label: "Draft" },
    { id: "ended", label: "Ended" },
  ];

  const modalFooter = (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-2 text-[11px] text-gray-500">
        <StatusPill statusKey={form.status} />
        {form.applicationMode === "link_only" ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700">
            <Link2 size={10} />
            Link-only
          </span>
        ) : form.showOnHomepage ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary-light px-2 py-0.5 font-semibold text-primary-dark">
            <Globe size={10} />
            Homepage Banner
          </span>
        ) : (
          <span>Hidden from homepage</span>
        )}
      </div>
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setIsModalOpen(false)}
          className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-4 text-xs font-semibold text-gray-700 transition hover:bg-gray-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          form={PROMO_FORM_ID}
          disabled={isSaving || isUploadingPoster}
          className="min-h-[44px] rounded-lg bg-primary px-5 text-xs font-semibold text-white shadow-sm transition hover:bg-primary-dark disabled:opacity-50"
        >
          {isSaving ? "Saving..." : editingPromo ? "Save Changes" : "Create Promotion"}
        </button>
      </div>
    </div>
  );

  return (
    <section className="rounded-card bg-white p-5 sm:p-6 shadow-sm ring-1 ring-gray-200 space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Sparkles size={19} />
          </div>
          <div>
            <h2 className="text-lg font-heading text-gray-950 tracking-tight">Promotional Campaigns</h2>
            <p className="mt-0.5 text-xs text-gray-500">
              Time-bound rate campaigns with separate booking and stay windows, complimentary breakfast quotas, and live storefront banners.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => openCreate()}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-semibold text-white shadow-sm transition hover:bg-primary-dark active:scale-[0.99]"
        >
          <Plus size={16} />
          New Promotion
        </button>
      </div>

      {/* KPI Strip */}
      {sortedPromos.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-card border border-gray-200 bg-gray-50/60 p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-gray-500">
              Active now
              <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
            </div>
            <div className="mt-1 text-2xl font-bold tracking-tight text-gray-950">{statusCounts.counts.active}</div>
            <div className="mt-0.5 text-[10px] text-gray-500">Qualifying for bookings today</div>
          </div>
          <div className="rounded-card border border-gray-200 bg-gray-50/60 p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-gray-500">
              Scheduled
              <CalendarClock size={14} className="text-blue-500" aria-hidden="true" />
            </div>
            <div className="mt-1 text-2xl font-bold tracking-tight text-gray-950">{statusCounts.counts.scheduled}</div>
            <div className="mt-0.5 text-[10px] text-gray-500">Queued for upcoming dates</div>
          </div>
          <div className="rounded-card border border-gray-200 bg-gray-50/60 p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-gray-500">
              Homepage live
              <Globe size={14} className="text-primary" aria-hidden="true" />
            </div>
            <div className="mt-1 text-2xl font-bold tracking-tight text-gray-950">{statusCounts.homepageLive}</div>
            <div className="mt-0.5 text-[10px] text-gray-500">Visible storefront banners</div>
          </div>
          <div className="rounded-card border border-gray-200 bg-gray-50/60 p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-gray-500">
              Redemptions
              <TrendingUp size={14} className="text-emerald-600" aria-hidden="true" />
            </div>
            <div className="mt-1 text-2xl font-bold tracking-tight text-gray-950">
              {statusCounts.totalRedemptions.toLocaleString()}
            </div>
            <div className="mt-0.5 text-[10px] text-gray-500">
              {statusCounts.cappedCount > 0 ? `${statusCounts.cappedCount} capped campaign${statusCounts.cappedCount > 1 ? "s" : ""}` : "Across all campaigns"}
            </div>
          </div>
        </div>
      )}

      {/* Status Filter Tabs */}
      {sortedPromos.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Filter promotions by status">
          {filterTabs.map((tab) => {
            const count = statusCounts.counts[tab.id];
            const active = statusFilter === tab.id;
            if (tab.id !== "all" && count === 0 && !active) return null;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.id)}
                className={cn(
                  "inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition",
                  active
                    ? "bg-gray-950 text-white shadow-sm"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200 hover:text-gray-900"
                )}
              >
                {tab.label}
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none",
                    active ? "bg-white/20 text-white" : "bg-white text-gray-500"
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Empty State / Table */}
      {sortedPromos.length === 0 ? (
        <div className="rounded-card border border-dashed border-gray-200 bg-gradient-to-b from-gray-50/70 to-white px-6 py-10 text-center space-y-5">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-light text-primary">
            <Sparkles size={22} />
          </div>
          <div className="mx-auto max-w-md space-y-1.5">
            <h3 className="text-sm font-semibold text-gray-950">Launch your first promotional campaign</h3>
            <p className="text-xs leading-relaxed text-gray-500">
              Drive direct bookings with seasonal discounts, complimentary breakfast perks, or private social-ad links — no voucher codes required.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => openCreate(PROMO_TEMPLATES[0])}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-primary px-4 text-xs font-semibold text-white shadow-sm transition hover:bg-primary-dark"
            >
              <Sparkles size={14} />
              Start: Book Now, Stay Later
            </button>
            <button
              type="button"
              onClick={() => openCreate(PROMO_TEMPLATES[1])}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-gray-200 bg-white px-4 text-xs font-semibold text-gray-700 transition hover:bg-gray-50"
            >
              <Percent size={14} />
              Start: 20% Flash Sale
            </button>
          </div>
        </div>
      ) : (
        <DataTable
          columns={columns}
          rows={filteredPromos}
          renderMobileCard={renderMobileCard}
          emptyMessage={`No ${statusFilter === "all" ? "" : `${statusFilter} `}campaigns match this filter.`}
        />
      )}

      {/* Campaign Studio Modal */}
      <Modal
        open={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingPromo ? `Edit Campaign — ${editingPromo.name}` : "Create Promotional Campaign"}
        className="max-w-5xl"
        footer={modalFooter}
      >
        <form id={PROMO_FORM_ID} onSubmit={handleSubmit} className="space-y-6 text-xs">
          {/* Starter Templates (Create mode only) */}
          {!editingPromo && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-gray-400">
                  Quick-Start Templates
                </span>
                <span className="text-[11px] text-gray-400">Optional — prefills smart defaults</span>
              </div>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                {PROMO_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="group rounded-lg border border-gray-200 bg-gray-50/60 p-3 text-left transition hover:border-primary/40 hover:bg-primary-light/30"
                  >
                    <div className="font-semibold text-gray-900 group-hover:text-primary-dark">{tpl.label}</div>
                    <div className="mt-0.5 text-[11px] text-gray-500">{tpl.subtitle}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* LEFT: Form Controls */}
            <div className="space-y-6 lg:col-span-7">
              {/* Campaign Details */}
              <section className="space-y-3 rounded-card border border-gray-200 bg-white p-4">
                <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">
                  <Tag size={13} className="text-primary" />
                  Campaign Basics
                </h3>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 font-semibold text-gray-700">
                    Campaign Name *
                    <input
                      type="text"
                      required
                      value={form.name}
                      onChange={(e) => {
                        const name = e.target.value;
                        setForm((prev) => ({
                          ...prev,
                          name,
                          slug: slugTouched ? prev.slug : slugifyPromotionName(name),
                        }));
                      }}
                      placeholder="Book Now, Stay Until March 2027"
                      className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </label>
                  <label className="flex flex-col gap-1 font-semibold text-gray-700">
                    URL Slug *
                    <input
                      type="text"
                      required
                      value={form.slug}
                      onChange={(e) => {
                        setSlugTouched(true);
                        const nextSlug = e.target.value
                          .toLowerCase()
                          .replace(/[^a-z0-9-]+/g, "-")
                          .replace(/-{2,}/g, "-");
                        setForm((prev) => ({ ...prev, slug: nextSlug }));
                      }}
                      onBlur={() => {
                        setForm((prev) => ({ ...prev, slug: slugifyPromotionName(prev.slug) }));
                      }}
                      placeholder="stay-until-mar-2027"
                      className="min-h-[44px] rounded-lg border border-gray-200 px-3 font-mono text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="flex flex-col gap-1 font-semibold text-gray-700 sm:col-span-2">
                    Tagline / Subtitle
                    <input
                      type="text"
                      value={form.tagline}
                      onChange={(e) => setForm((prev) => ({ ...prev, tagline: e.target.value }))}
                      placeholder="Lock in special rates with breakfast for 2"
                      className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </label>
                  <label className="flex flex-col gap-1 font-semibold text-gray-700">
                    Badge Label
                    <input
                      type="text"
                      value={form.badgeLabel}
                      onChange={(e) => setForm((prev) => ({ ...prev, badgeLabel: e.target.value }))}
                      placeholder="Promo Rate"
                      className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </label>
                </div>

                <label className="flex flex-col gap-1 font-semibold text-gray-700">
                  Terms &amp; Fine Print
                  <textarea
                    rows={2}
                    value={form.termsText}
                    onChange={(e) => setForm((prev) => ({ ...prev, termsText: e.target.value }))}
                    placeholder="Breakfast included for 2 persons only."
                    className="rounded-lg border border-gray-200 p-3 text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </label>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 font-semibold text-gray-700">
                    Campaign Status
                    <select
                      value={form.status}
                      onChange={(e) => setForm((prev) => ({ ...prev, status: e.target.value as PromotionStatus }))}
                      className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-3 text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      <option value="draft">Draft (hidden)</option>
                      <option value="active">Active (live in window)</option>
                      <option value="paused">Paused (temporarily off)</option>
                    </select>
                  </label>

                  <label className="flex flex-col gap-1 font-semibold text-gray-700">
                    Application Mode
                    <select
                      value={form.applicationMode}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          applicationMode: e.target.value === "link_only" ? "link_only" : "auto",
                        }))
                      }
                      data-testid="promo-application-mode-select"
                      className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-3 text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      <option value="auto">Auto-apply (public)</option>
                      <option value="link_only">Link-only (?promo=slug)</option>
                    </select>
                  </label>
                </div>

                {form.applicationMode === "link_only" && (
                  <p className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] text-indigo-800">
                    Link-only campaigns stay hidden from public storefront pages and activate when guests open{" "}
                    <code className="font-mono font-bold">/book?promo={form.slug || "your-slug"}</code>.
                  </p>
                )}

                <ToggleSwitch
                  checked={form.showOnHomepage}
                  onChange={(next) => setForm((prev) => ({ ...prev, showOnHomepage: next }))}
                  label="Feature on homepage banner"
                  description="Display this campaign's poster, rates, and deadline in the public homepage promo section while active."
                />

                {/* Poster Upload Dropzone */}
                <div className="space-y-2 pt-1">
                  <span className="block font-semibold text-gray-700">Campaign Poster (Optional)</span>
                  {form.posterImageUrl ? (
                    <div className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 sm:flex-row sm:items-center">
                      <img
                        src={form.posterImageUrl}
                        alt="Promo poster preview"
                        className="h-24 w-auto max-w-[160px] rounded-lg border border-gray-200 bg-white object-contain"
                      />
                      <div className="flex flex-wrap gap-2">
                        <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-gray-200 bg-white px-3.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-100">
                          <ImageIcon size={14} />
                          {isUploadingPoster ? "Uploading..." : "Replace"}
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={handlePosterFile}
                            className="hidden"
                            disabled={isUploadingPoster}
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => setForm((prev) => ({ ...prev, posterImageUrl: "" }))}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3.5 text-xs font-semibold text-red-600 transition hover:bg-red-50"
                        >
                          <Trash2 size={14} />
                          Remove
                        </button>
                      </div>
                    </div>
                  ) : (
                    <label className="flex min-h-[88px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-gray-300 bg-gray-50/70 px-4 py-4 text-center transition hover:border-primary/50 hover:bg-primary-light/20">
                      <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-gray-500 shadow-sm ring-1 ring-gray-200">
                        <Upload size={16} />
                      </div>
                      <span className="text-xs font-semibold text-gray-800">
                        {isUploadingPoster ? "Uploading poster..." : "Click to upload poster image"}
                      </span>
                      <span className="text-[10px] text-gray-500">JPG, PNG, or WebP · max 5 MB · shown uncropped</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handlePosterFile}
                        className="hidden"
                        disabled={isUploadingPoster}
                      />
                    </label>
                  )}
                </div>
              </section>

              {/* Date Windows */}
              <section className="space-y-3 rounded-card border border-gray-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">
                    <Calendar size={13} className="text-primary" />
                    Date Windows
                  </h3>
                  <div className="flex items-center gap-2 text-[10px] font-medium text-gray-500">
                    {bookingDays !== null && bookingDays >= 0 && (
                      <span className="rounded-full bg-gray-100 px-2 py-0.5">{bookingDays + 1}d booking</span>
                    )}
                    {stayDays !== null && stayDays >= 0 && (
                      <span className="rounded-full bg-primary-light px-2 py-0.5 text-primary-dark">
                        {stayDays + 1}d stay
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-2 rounded-lg border border-gray-100 bg-gray-50/70 p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Booking Window</div>
                    <p className="text-[11px] text-gray-500">When guests can book this promo.</p>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex flex-col gap-1 font-semibold text-gray-700">
                        Start *
                        <input
                          type="date"
                          required
                          value={form.bookingStartDate}
                          onChange={(e) => setForm((prev) => ({ ...prev, bookingStartDate: e.target.value }))}
                          className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-2.5 text-gray-900"
                        />
                      </label>
                      <label className="flex flex-col gap-1 font-semibold text-gray-700">
                        End *
                        <input
                          type="date"
                          required
                          value={form.bookingEndDate}
                          onChange={(e) => setForm((prev) => ({ ...prev, bookingEndDate: e.target.value }))}
                          className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-2.5 text-gray-900"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2 rounded-lg border border-gray-100 bg-gray-50/70 p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Stay Window</div>
                    <p className="text-[11px] text-gray-500">Check-in nights that qualify.</p>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex flex-col gap-1 font-semibold text-gray-700">
                        Start *
                        <input
                          type="date"
                          required
                          value={form.stayStartDate}
                          onChange={(e) => setForm((prev) => ({ ...prev, stayStartDate: e.target.value }))}
                          className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-2.5 text-gray-900"
                        />
                      </label>
                      <label className="flex flex-col gap-1 font-semibold text-gray-700">
                        End *
                        <input
                          type="date"
                          required
                          value={form.stayEndDate}
                          onChange={(e) => setForm((prev) => ({ ...prev, stayEndDate: e.target.value }))}
                          className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-2.5 text-gray-900"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </section>

              {/* Pricing & Perks */}
              <section className="space-y-4 rounded-card border border-gray-200 bg-white p-4">
                <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">
                  <Layers size={13} className="text-primary" />
                  Pricing &amp; Perks
                </h3>

                {/* Segmented Pricing Mode */}
                <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-gray-100 p-1" role="radiogroup" aria-label="Pricing mode">
                  {PRICING_MODE_OPTIONS.map((option) => {
                    const selected = form.pricingType === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setForm((prev) => ({ ...prev, pricingType: option.value }))}
                        className={cn(
                          "min-h-[44px] rounded-md px-2 text-center transition",
                          selected
                            ? "bg-white text-gray-950 shadow-sm ring-1 ring-gray-200"
                            : "text-gray-600 hover:text-gray-900"
                        )}
                      >
                        <span className="block text-xs font-bold">{option.label}</span>
                        <span className="hidden text-[10px] font-normal text-gray-500 sm:block">{option.hint}</span>
                      </button>
                    );
                  })}
                </div>

                {form.pricingType === "fixed_rate" ? (
                  <div className="space-y-2">
                    {roomTypes.map((rt) => {
                      const val = form.rateByRoomType[rt.value];
                      const hasVal = typeof val === "number" && !Number.isNaN(val);
                      const diff = hasVal ? rt.pricePerNight - val : 0;
                      const pct = hasVal && rt.pricePerNight > 0 ? Math.round((diff / rt.pricePerNight) * 100) : 0;
                      return (
                        <div
                          key={rt.value}
                          className="flex flex-col gap-2 rounded-lg border border-gray-200 bg-gray-50/50 p-3 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="space-y-0.5">
                            <div className="font-semibold text-gray-900">{rt.label}</div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-500">
                              <span>
                                Regular {config.currencySymbol}
                                {rt.pricePerNight.toLocaleString()}/night
                              </span>
                              {hasVal && diff > 0 && (
                                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                                  -{pct}% · save {config.currencySymbol}
                                  {diff.toLocaleString()}/nt
                                </span>
                              )}
                              {hasVal && diff < 0 && (
                                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-inset ring-amber-200">
                                  Higher than regular
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="relative w-full sm:w-40 shrink-0">
                            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-gray-400">
                              {config.currencySymbol}
                            </span>
                            <input
                              type="number"
                              min={0}
                              aria-label={`${rt.label} promo rate`}
                              value={hasVal ? val : ""}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setForm((prev) => {
                                  const nextRates = { ...prev.rateByRoomType };
                                  if (raw === "") {
                                    delete nextRates[rt.value];
                                  } else {
                                    nextRates[rt.value] = Number(raw);
                                  }
                                  return { ...prev, rateByRoomType: nextRates };
                                });
                              }}
                              placeholder={String(rt.pricePerNight)}
                              className="min-h-[44px] w-full rounded-lg border border-gray-200 bg-white pl-7 pr-3 text-right font-semibold text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1 font-semibold text-gray-700">
                      {form.pricingType === "percent_off"
                        ? "Discount Percentage (1–99%)"
                        : `Discount Amount (${config.currencySymbol})`}
                      <input
                        type="number"
                        min={1}
                        max={form.pricingType === "percent_off" ? 99 : undefined}
                        required
                        value={form.discountValue ?? ""}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            discountValue: e.target.value === "" ? undefined : Number(e.target.value),
                          }))
                        }
                        className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                      />
                    </label>
                    <div className="flex flex-col gap-1.5">
                      <span className="font-semibold text-gray-700">Applicable Rooms (none = all)</span>
                      <div className="flex flex-wrap gap-1.5">
                        {roomTypes.map((rt) => {
                          const checked = form.applicableRoomTypes.includes(rt.value);
                          return (
                            <button
                              key={rt.value}
                              type="button"
                              aria-pressed={checked}
                              onClick={() =>
                                setForm((prev) => ({
                                  ...prev,
                                  applicableRoomTypes: checked
                                    ? prev.applicableRoomTypes.filter((v) => v !== rt.value)
                                    : [...prev.applicableRoomTypes, rt.value],
                                }))
                              }
                              className={cn(
                                "min-h-[38px] rounded-lg border px-2.5 text-[11px] font-semibold transition",
                                checked
                                  ? "border-primary bg-primary text-white"
                                  : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                              )}
                            >
                              {rt.shortLabel || rt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 border-t border-gray-100 pt-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <span className="font-semibold text-gray-700">Complimentary Breakfast / Room</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Decrease complimentary breakfast guests"
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            includedBreakfastGuestsPerRoom: Math.max(0, prev.includedBreakfastGuestsPerRoom - 1),
                          }))
                        }
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                      >
                        <Minus size={15} />
                      </button>
                      <div className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 font-semibold text-gray-900">
                        <Coffee size={14} className={form.includedBreakfastGuestsPerRoom > 0 ? "text-amber-600" : "text-gray-400"} />
                        {form.includedBreakfastGuestsPerRoom === 0
                          ? "None"
                          : `${form.includedBreakfastGuestsPerRoom} guest${form.includedBreakfastGuestsPerRoom > 1 ? "s" : ""}`}
                      </div>
                      <button
                        type="button"
                        aria-label="Increase complimentary breakfast guests"
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            includedBreakfastGuestsPerRoom: Math.min(20, prev.includedBreakfastGuestsPerRoom + 1),
                          }))
                        }
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                      >
                        <Plus size={15} />
                      </button>
                    </div>
                  </div>

                  <label className="flex flex-col gap-1 font-semibold text-gray-700">
                    Extra Bed Rate Override ({config.currencySymbol})
                    <input
                      type="number"
                      min={0}
                      value={form.extraBedRateOverride ?? ""}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          extraBedRateOverride: e.target.value === "" ? null : Number(e.target.value),
                        }))
                      }
                      placeholder="Inherit room type rate"
                      className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900 transition focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </label>
                </div>
              </section>

              {/* Collapsible Advanced Rules & Limits (PRM-09..11) */}
              <section className="rounded-card border border-gray-200 bg-white overflow-hidden" data-testid="promo-phase2-constraints">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  aria-expanded={showAdvanced}
                  className="flex min-h-[56px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-gray-50"
                >
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-gray-600">
                      Advanced Rules &amp; Limits
                    </div>
                    <div className="mt-0.5 text-[11px] text-gray-500">{advancedSummary}</div>
                  </div>
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-600">
                    {showAdvanced ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                  </span>
                </button>

                {showAdvanced && (
                  <div className="space-y-4 border-t border-gray-100 p-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="flex flex-col gap-1 font-semibold text-gray-700">
                        Min Nights (optional)
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={form.minNights ?? ""}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            setForm((prev) => ({
                              ...prev,
                              minNights: raw === "" ? null : Math.max(1, Math.floor(Number(raw) || 1)),
                            }));
                          }}
                          placeholder="No minimum"
                          data-testid="promo-min-nights-input"
                          className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                        />
                      </label>

                      <label className="flex flex-col gap-1 font-semibold text-gray-700">
                        Booking Usage Cap
                        <input
                          type="number"
                          min={1}
                          max={1000000}
                          value={form.usageCap ?? ""}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            setForm((prev) => ({
                              ...prev,
                              usageCap: raw === "" ? null : Math.max(1, Math.floor(Number(raw) || 1)),
                            }));
                          }}
                          placeholder="Unlimited"
                          data-testid="promo-usage-cap-input"
                          className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                        />
                      </label>

                      <label className="flex flex-col gap-1 font-semibold text-gray-700">
                        Priority (higher wins)
                        <input
                          type="number"
                          value={form.priority}
                          onChange={(e) => setForm((prev) => ({ ...prev, priority: Number(e.target.value) || 0 }))}
                          className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                        />
                      </label>
                    </div>

                    <div className="space-y-1.5">
                      <span className="block font-semibold text-gray-700">
                        Applicable Stay Nights (none selected = every day)
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {WEEKDAY_LABELS.map(({ day, short }) => {
                          const selected = (form.applicableDaysOfWeek ?? []).includes(day);
                          return (
                            <button
                              key={day}
                              type="button"
                              data-testid={`promo-weekday-${day}`}
                              aria-pressed={selected}
                              onClick={() =>
                                setForm((prev) => {
                                  const current = prev.applicableDaysOfWeek ?? [];
                                  const next = selected
                                    ? current.filter((d) => d !== day)
                                    : [...current, day].sort((a, b) => a - b);
                                  return { ...prev, applicableDaysOfWeek: next };
                                })
                              }
                              className={cn(
                                "min-h-[44px] min-w-[44px] rounded-lg border px-3 text-xs font-bold transition",
                                selected
                                  ? "border-primary bg-primary text-white shadow-sm"
                                  : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                              )}
                            >
                              {short}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="block font-semibold text-gray-700">
                        Blackout Stay Dates (excluded from promo)
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="date"
                          value={blackoutDateDraft}
                          onChange={(e) => setBlackoutDateDraft(e.target.value)}
                          data-testid="promo-blackout-date-input"
                          className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                        />
                        <button
                          type="button"
                          data-testid="promo-blackout-date-add"
                          onClick={() => {
                            const d = blackoutDateDraft.trim();
                            if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
                            setForm((prev) => {
                              const current = prev.blackoutDates ?? [];
                              if (current.includes(d)) return prev;
                              return { ...prev, blackoutDates: [...current, d].sort() };
                            });
                            setBlackoutDateDraft("");
                          }}
                          className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-3.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-50"
                        >
                          Add blackout date
                        </button>
                      </div>
                      {(form.blackoutDates ?? []).length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {(form.blackoutDates ?? []).map((date) => (
                            <span
                              key={date}
                              className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-[11px] font-semibold text-gray-700"
                            >
                              {formatReadableDate(date)}
                              <button
                                type="button"
                                onClick={() =>
                                  setForm((prev) => ({
                                    ...prev,
                                    blackoutDates: (prev.blackoutDates ?? []).filter((d) => d !== date),
                                  }))
                                }
                                aria-label={`Remove blackout date ${date}`}
                                className="rounded-full p-0.5 text-gray-500 hover:bg-gray-200 hover:text-gray-800"
                              >
                                <X size={11} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2 border-t border-gray-100 pt-3">
                      <span className="block text-[11px] font-bold uppercase tracking-wider text-gray-400">
                        Rules &amp; Precedence
                      </span>
                      <div className="space-y-2">
                        {RULES_CONFIG.map((rule) => (
                          <ToggleSwitch
                            key={rule.key}
                            checked={Boolean(form[rule.key])}
                            onChange={(next) => setForm((prev) => ({ ...prev, [rule.key]: next }))}
                            label={rule.label}
                            description={rule.description}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>

            {/* RIGHT: Live Guest Preview */}
            <aside className="lg:col-span-5">
              <div className="space-y-3 rounded-card border border-gray-200 bg-gray-50/70 p-4 lg:sticky lg:top-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">
                    <Eye size={13} className="text-primary" />
                    Live Guest Preview
                  </span>
                  <div className="inline-flex rounded-lg bg-white p-0.5 ring-1 ring-gray-200">
                    <button
                      type="button"
                      onClick={() => setPreviewTab("banner")}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-[10px] font-bold transition",
                        previewTab === "banner" ? "bg-gray-950 text-white" : "text-gray-500 hover:text-gray-900"
                      )}
                    >
                      Banner
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewTab("card")}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-[10px] font-bold transition",
                        previewTab === "card" ? "bg-gray-950 text-white" : "text-gray-500 hover:text-gray-900"
                      )}
                    >
                      Room Card
                    </button>
                  </div>
                </div>

                {previewTab === "banner" ? (
                  <div className="overflow-hidden rounded-card bg-white shadow-sm ring-1 ring-gray-200">
                    <div className="relative aspect-[16/10] w-full overflow-hidden bg-gradient-to-br from-primary-light via-section-bg to-white">
                      {form.posterImageUrl ? (
                        <img
                          src={form.posterImageUrl}
                          alt="Campaign banner preview"
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 p-4 text-center">
                          <Sparkles size={24} className="text-primary/70" />
                          <span className="text-[11px] font-medium text-gray-500">
                            Upload a poster to preview it here
                          </span>
                        </div>
                      )}
                      {form.badgeLabel && (
                        <span className="absolute left-3 top-3 rounded-full bg-primary px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-white shadow-sm">
                          {form.badgeLabel}
                        </span>
                      )}
                    </div>
                    <div className="space-y-2.5 p-4">
                      <div>
                        <h4 className="text-base font-heading leading-snug text-gray-950">
                          {form.name || "Your Campaign Title"}
                        </h4>
                        <p className="mt-1 text-xs leading-relaxed text-gray-600">
                          {form.tagline || "Short subtitle inviting guests to lock in this limited-time offer."}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
                        <span className="rounded-full bg-gray-100 px-2.5 py-1 text-gray-700">
                          Book until {formatReadableDate(form.bookingEndDate)}
                        </span>
                        {form.includedBreakfastGuestsPerRoom > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-amber-800">
                            <Coffee size={10} />
                            Breakfast for {form.includedBreakfastGuestsPerRoom}
                          </span>
                        )}
                      </div>
                      {form.termsText && (
                        <p className="text-[10px] leading-relaxed text-gray-400">{form.termsText}</p>
                      )}
                      <div className="pt-1">
                        <span className="inline-flex min-h-[38px] w-full items-center justify-center rounded-lg bg-primary text-xs font-semibold text-white">
                          Book This Offer
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-card bg-white shadow-sm ring-1 ring-gray-200 p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="inline-flex rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                          {form.badgeLabel || "Promo Rate"}
                        </span>
                        <h4 className="mt-1.5 text-sm font-semibold text-gray-950">
                          {previewSampleRoom?.label || "Standard Room"}
                        </h4>
                        <p className="text-[11px] text-gray-500">
                          Stay: {formatDateRange(form.stayStartDate, form.stayEndDate)}
                        </p>
                      </div>
                      {previewPricing?.hasDiscount && (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                          -{previewPricing.pct}%
                        </span>
                      )}
                    </div>

                    {previewPricing && (
                      <div className="flex items-baseline gap-2 border-t border-gray-100 pt-3">
                        {previewPricing.hasDiscount && (
                          <span className="text-xs text-gray-400 line-through">
                            {config.currencySymbol}
                            {previewPricing.regular.toLocaleString()}
                          </span>
                        )}
                        <span className="text-xl font-bold text-primary-dark">
                          {config.currencySymbol}
                          {previewPricing.promo.toLocaleString()}
                        </span>
                        <span className="text-[11px] text-gray-500">/ night</span>
                      </div>
                    )}

                    {form.includedBreakfastGuestsPerRoom > 0 && (
                      <div className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800">
                        <Coffee size={13} />
                        Breakfast included for {form.includedBreakfastGuestsPerRoom}
                      </div>
                    )}
                  </div>
                )}

                <p className="text-[10px] leading-relaxed text-gray-400">
                  Preview is illustrative. Final prices and complimentary breakfast quotas are always calculated server-side in{" "}
                  <span className="font-medium text-gray-500">{String(hotelConfig?.timezone || "Asia/Manila")}</span>.
                </p>
              </div>
            </aside>
          </div>
        </form>
      </Modal>
    </section>
  );
}
