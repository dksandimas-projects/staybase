import type {
  AppliedPromotionSnapshot,
  Promotion,
  PromotionApplicationMode,
  PromotionDerivedStatus,
  PromotionPricingType,
  PromotionStatus,
} from "../types";
import type { PublicPromotion } from "../types/publicHotelConfig";
import { calculateDiscountChain, type DiscountScope } from "./bookingDiscounts";

export type PromotionLike = Pick<
  Promotion,
  | "id"
  | "name"
  | "slug"
  | "tagline"
  | "badgeLabel"
  | "termsText"
  | "showOnHomepage"
  | "applicationMode"
  | "bookingStartDate"
  | "bookingEndDate"
  | "stayStartDate"
  | "stayEndDate"
  | "pricingType"
  | "rateByRoomType"
  | "discountValue"
  | "applicableRoomTypes"
  | "extraBedRateOverride"
  | "includedBreakfastGuestsPerRoom"
  | "allowVoucherStacking"
  | "allowMemberDiscountStacking"
  | "beatsSeasonalOverride"
  | "priority"
> & {
  status?: PromotionStatus;
  posterImageUrl?: string;
  allowWalkIn?: boolean;
  repriceOnRescheduleOutsideWindow?: boolean;
  minNights?: number | null;
  applicableDaysOfWeek?: number[];
  blackoutDates?: string[];
  usageCap?: number | null;
  usageCount?: number;
  updatedAt?: string | Date;
};

function toIsoStringMaybe(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value === "string") return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof (value as { toDate?: () => Date }).toDate === "function") {
    const d = (value as { toDate: () => Date }).toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined;
  }
  return undefined;
}

export function slugifyPromotionName(name: string): string {
  return String(name ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

export function normalizePromotion(id: string, raw: unknown): Promotion | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const name = String(r.name ?? "").trim();
  const bookingStartDate = String(r.bookingStartDate ?? "").trim();
  const bookingEndDate = String(r.bookingEndDate ?? "").trim();
  const stayStartDate = String(r.stayStartDate ?? "").trim();
  const stayEndDate = String(r.stayEndDate ?? "").trim();
  if (!id || !name || !bookingStartDate || !bookingEndDate || !stayStartDate || !stayEndDate) {
    return null;
  }

  const rawStatus = String(r.status ?? "draft");
  const status: PromotionStatus =
    rawStatus === "active" || rawStatus === "paused" || rawStatus === "draft" ? rawStatus : "draft";

  const rawPricingType = String(r.pricingType ?? "fixed_rate");
  const pricingType: PromotionPricingType =
    rawPricingType === "percent_off" || rawPricingType === "amount_off" || rawPricingType === "fixed_rate"
      ? rawPricingType
      : "fixed_rate";

  const rawMode = String(r.applicationMode ?? "auto");
  const applicationMode: PromotionApplicationMode = rawMode === "link_only" ? "link_only" : "auto";

  const rateByRoomType: Record<string, number> = {};
  if (r.rateByRoomType && typeof r.rateByRoomType === "object") {
    for (const [k, v] of Object.entries(r.rateByRoomType as Record<string, unknown>)) {
      const n = Number(v);
      if (k.trim() && Number.isFinite(n) && n >= 0) {
        rateByRoomType[k.trim()] = Math.round(n * 100) / 100;
      }
    }
  }

  const applicableRoomTypes = Array.isArray(r.applicableRoomTypes)
    ? r.applicableRoomTypes.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : [];

  const discountValueRaw = r.discountValue !== undefined && r.discountValue !== null ? Number(r.discountValue) : undefined;
  const discountValue = discountValueRaw !== undefined && Number.isFinite(discountValueRaw) ? discountValueRaw : undefined;

  const extraBedRaw =
    r.extraBedRateOverride !== undefined && r.extraBedRateOverride !== null && r.extraBedRateOverride !== ""
      ? Number(r.extraBedRateOverride)
      : null;
  const extraBedRateOverride =
    extraBedRaw !== null && Number.isFinite(extraBedRaw) && extraBedRaw >= 0 ? Math.round(extraBedRaw * 100) / 100 : null;

  const breakfastQuotaRaw = Number(r.includedBreakfastGuestsPerRoom ?? 0);
  const includedBreakfastGuestsPerRoom = Number.isFinite(breakfastQuotaRaw)
    ? Math.max(0, Math.floor(breakfastQuotaRaw))
    : 0;

  const priorityRaw = Number(r.priority ?? 0);
  const priority = Number.isFinite(priorityRaw) ? Math.round(priorityRaw) : 0;

  const minNightsRaw =
    r.minNights !== undefined && r.minNights !== null && r.minNights !== ""
      ? Number(r.minNights)
      : null;
  const minNights =
    minNightsRaw !== null && Number.isFinite(minNightsRaw) && Math.floor(minNightsRaw) >= 1
      ? Math.floor(minNightsRaw)
      : null;

  const applicableDaysOfWeek = Array.isArray(r.applicableDaysOfWeek)
    ? Array.from(
        new Set(
          r.applicableDaysOfWeek
            .map((d) => Number(d))
            .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        )
      ).sort((a, b) => a - b)
    : [];

  const blackoutDates = Array.isArray(r.blackoutDates)
    ? Array.from(
        new Set(
          r.blackoutDates
            .map((d) => String(d ?? "").trim())
            .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        )
      ).sort()
    : [];

  const usageCapRaw =
    r.usageCap !== undefined && r.usageCap !== null && r.usageCap !== ""
      ? Number(r.usageCap)
      : null;
  const usageCap =
    usageCapRaw !== null && Number.isFinite(usageCapRaw) && Math.floor(usageCapRaw) >= 1
      ? Math.floor(usageCapRaw)
      : null;

  const usageCountRaw = Number(r.usageCount ?? 0);
  const usageCount =
    Number.isFinite(usageCountRaw) && usageCountRaw >= 0 ? Math.floor(usageCountRaw) : 0;

  const posterImageUrl = typeof r.posterImageUrl === "string" && r.posterImageUrl.trim() ? r.posterImageUrl.trim() : undefined;

  return {
    id,
    name,
    slug: String(r.slug ?? "").trim() || slugifyPromotionName(name) || id,
    tagline: String(r.tagline ?? "").trim(),
    badgeLabel: String(r.badgeLabel ?? "").trim() || "Promo Rate",
    termsText: String(r.termsText ?? "").trim(),
    ...(posterImageUrl ? { posterImageUrl } : {}),
    status,
    showOnHomepage: r.showOnHomepage === true,
    applicationMode,
    bookingStartDate,
    bookingEndDate,
    stayStartDate,
    stayEndDate,
    pricingType,
    rateByRoomType,
    ...(discountValue !== undefined ? { discountValue } : {}),
    applicableRoomTypes,
    extraBedRateOverride,
    includedBreakfastGuestsPerRoom,
    allowVoucherStacking: r.allowVoucherStacking === true,
    allowMemberDiscountStacking: r.allowMemberDiscountStacking === true,
    allowWalkIn: r.allowWalkIn !== false,
    beatsSeasonalOverride: r.beatsSeasonalOverride !== false,
    repriceOnRescheduleOutsideWindow: r.repriceOnRescheduleOutsideWindow !== false,
    priority,
    minNights,
    applicableDaysOfWeek,
    blackoutDates,
    usageCap,
    usageCount,
    createdAt: toIsoStringMaybe(r.createdAt),
    createdBy: typeof r.createdBy === "string" ? r.createdBy : null,
    updatedAt: toIsoStringMaybe(r.updatedAt),
    updatedBy: typeof r.updatedBy === "string" ? r.updatedBy : null,
  };
}

export function toPublicPromotion(promo: Promotion): PublicPromotion {
  return {
    id: promo.id,
    name: promo.name,
    slug: promo.slug,
    tagline: promo.tagline,
    badgeLabel: promo.badgeLabel,
    termsText: promo.termsText,
    ...(promo.posterImageUrl ? { posterImageUrl: promo.posterImageUrl } : {}),
    showOnHomepage: promo.showOnHomepage,
    applicationMode: promo.applicationMode,
    bookingStartDate: promo.bookingStartDate,
    bookingEndDate: promo.bookingEndDate,
    stayStartDate: promo.stayStartDate,
    stayEndDate: promo.stayEndDate,
    pricingType: promo.pricingType,
    rateByRoomType: { ...promo.rateByRoomType },
    ...(promo.discountValue !== undefined ? { discountValue: promo.discountValue } : {}),
    applicableRoomTypes: [...promo.applicableRoomTypes],
    extraBedRateOverride: promo.extraBedRateOverride ?? null,
    includedBreakfastGuestsPerRoom: promo.includedBreakfastGuestsPerRoom,
    allowVoucherStacking: promo.allowVoucherStacking,
    allowMemberDiscountStacking: promo.allowMemberDiscountStacking,
    beatsSeasonalOverride: promo.beatsSeasonalOverride,
    priority: promo.priority,
    minNights: promo.minNights ?? null,
    applicableDaysOfWeek: Array.isArray(promo.applicableDaysOfWeek) ? [...promo.applicableDaysOfWeek] : [],
    blackoutDates: Array.isArray(promo.blackoutDates) ? [...promo.blackoutDates] : [],
    ...(typeof promo.updatedAt === "string" ? { updatedAt: promo.updatedAt } : {}),
  };
}

/**
 * Per PRM-11: returns `true` when the promotion has no usage cap or still has
 * remaining capacity (`usageCount < usageCap`).
 */
export function isPromotionUsageAvailable(
  promo: Pick<PromotionLike, "usageCap" | "usageCount">
): boolean {
  if (promo.usageCap === undefined || promo.usageCap === null || promo.usageCap <= 0) {
    return true;
  }
  const used = Math.max(0, Math.floor(Number(promo.usageCount ?? 0) || 0));
  return used < Math.floor(promo.usageCap);
}

export function getDerivedPromotionStatus(
  promo: Pick<Promotion, "status" | "bookingStartDate" | "bookingEndDate">,
  todayIso: string
): PromotionDerivedStatus {
  if (promo.status === "draft") return "draft";
  if (promo.status === "paused") return "paused";
  if (todayIso < promo.bookingStartDate) return "scheduled";
  if (todayIso > promo.bookingEndDate) return "ended";
  return "active";
}

export function isPromotionActiveForBookingDate(
  promo: Pick<PromotionLike, "status" | "bookingStartDate" | "bookingEndDate">,
  todayIso: string
): boolean {
  if (promo.status !== undefined && promo.status !== "active") return false;
  return todayIso >= promo.bookingStartDate && todayIso <= promo.bookingEndDate;
}

export function selectHomepageBannerPromotion<T extends PromotionLike>(
  promos: T[],
  todayIso: string
): T | null {
  const eligible = promos.filter(
    (p) =>
      p.showOnHomepage &&
      p.applicationMode === "auto" &&
      isPromotionActiveForBookingDate(p, todayIso) &&
      isPromotionUsageAvailable(p)
  );
  if (eligible.length === 0) return null;
  return eligible.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const ua = toIsoStringMaybe(a.updatedAt) ?? "";
    const ub = toIsoStringMaybe(b.updatedAt) ?? "";
    if (ub !== ua) return ub.localeCompare(ua);
    return b.id.localeCompare(a.id);
  })[0];
}

export function resolvePromoNightlyRate(
  promo: PromotionLike,
  roomType: string,
  underlyingRate: number
): number | null {
  if (promo.pricingType === "fixed_rate") {
    const fixed = promo.rateByRoomType?.[roomType];
    if (typeof fixed === "number" && Number.isFinite(fixed) && fixed >= 0) {
      return Math.round(fixed * 100) / 100;
    }
    return null;
  }

  const allowed =
    !promo.applicableRoomTypes ||
    promo.applicableRoomTypes.length === 0 ||
    promo.applicableRoomTypes.includes(roomType);
  if (!allowed) return null;

  const val = Number(promo.discountValue ?? 0);
  if (!Number.isFinite(val) || val <= 0) return null;

  if (promo.pricingType === "percent_off") {
    const pct = Math.min(99, Math.max(1, val));
    return Math.max(0, Math.round(underlyingRate * (1 - pct / 100)));
  }

  return Math.max(0, Math.round((underlyingRate - val) * 100) / 100);
}

export function buildAppliedPromotionSnapshot(input: {
  promo: PromotionLike;
  regularRoomSubtotal: number;
  promoRoomSubtotal?: number;
  seniorBestOfTwoWinner?: "promo" | "senior" | null;
}): AppliedPromotionSnapshot {
  const { promo } = input;
  return {
    promotionId: promo.id,
    name: promo.name,
    slug: promo.slug,
    badgeLabel: promo.badgeLabel,
    pricingType: promo.pricingType,
    bookingEndDate: promo.bookingEndDate,
    stayStartDate: promo.stayStartDate,
    stayEndDate: promo.stayEndDate,
    includedBreakfastGuestsPerRoom: promo.includedBreakfastGuestsPerRoom,
    allowVoucherStacking: promo.allowVoucherStacking,
    allowMemberDiscountStacking: promo.allowMemberDiscountStacking,
    repriceOnRescheduleOutsideWindow: promo.repriceOnRescheduleOutsideWindow !== false,
    regularRoomSubtotal: Math.round(input.regularRoomSubtotal * 100) / 100,
    ...(input.promoRoomSubtotal !== undefined
      ? { promoRoomSubtotal: Math.round(input.promoRoomSubtotal * 100) / 100 }
      : {}),
    ...(promo.extraBedRateOverride !== undefined
      ? { extraBedRateOverride: promo.extraBedRateOverride }
      : {}),
    ...(input.seniorBestOfTwoWinner !== undefined
      ? { seniorBestOfTwoWinner: input.seniorBestOfTwoWinner }
      : {}),
  };
}

/**
 * Per `PROMOTIONS.md §Locked Business Rules #2`:
 * Philippine Senior Citizen / PWD (20%, RA 9994 / RA 10754) uses "best-of-two":
 * the guest receives whichever produces the LOWER final price:
 *   - Path A: Promotional rate (no Senior/PWD 20% stacked on top)
 *   - Path B: Regular/weekend/seasonal rate with 20% Senior/PWD discount applied
 */
export function evaluateSeniorVsPromoBestOfTwo(input: {
  promoRoomSubtotal: number;
  regularRoomSubtotal: number;
  promoExtraBedTotal: number;
  regularExtraBedTotal: number;
  breakfastTotal: number;
  promoBreakfastTotal?: number;
  regularBreakfastTotal?: number;
  seniorPct: number;
  voucherAmount?: number;
  promoVoucherAmount?: number;
  regularVoucherAmount?: number;
  memberPct?: number;
  allowVoucherStacking: boolean;
  allowMemberDiscountStacking: boolean;
  scope?: DiscountScope | null;
}): {
  winner: "promo" | "senior";
  promoTotal: number;
  seniorTotal: number;
  chosenChain: ReturnType<typeof calculateDiscountChain>;
} {
  const promoChain = calculateDiscountChain({
    roomTotal: input.promoRoomSubtotal,
    breakfastTotal: input.promoBreakfastTotal ?? input.breakfastTotal,
    extraBedTotal: input.promoExtraBedTotal,
    seniorPct: 0,
    voucherAmount: input.allowVoucherStacking ? (input.promoVoucherAmount ?? input.voucherAmount) : 0,
    memberPct: input.allowMemberDiscountStacking ? input.memberPct : 0,
    scope: input.scope,
    round: true,
  });

  const seniorChain = calculateDiscountChain({
    roomTotal: input.regularRoomSubtotal,
    breakfastTotal: input.regularBreakfastTotal ?? input.breakfastTotal,
    extraBedTotal: input.regularExtraBedTotal,
    seniorPct: input.seniorPct,
    voucherAmount: input.regularVoucherAmount ?? input.voucherAmount,
    memberPct: input.memberPct,
    scope: input.scope,
    round: true,
  });

  const winner = promoChain.total <= seniorChain.total ? "promo" : "senior";
  return {
    winner,
    promoTotal: promoChain.total,
    seniorTotal: seniorChain.total,
    chosenChain: winner === "promo" ? promoChain : seniorChain,
  };
}

export interface PromotionAttributionBookingLike {
  id: string;
  status?: string;
  numNights?: number;
  totalPrice?: number;
  appliedPromotion?: AppliedPromotionSnapshot | null;
}

export interface PromotionAttributionRow {
  promotionId: string;
  name: string;
  slug: string;
  bookingCount: number;
  roomNights: number;
  regularRoomSubtotal: number;
  promoRoomRevenue: number;
  totalSavings: number;
  totalBookingRevenue: number;
}

export interface PromotionAttributionSummary {
  totalPromoBookings: number;
  totalRoomNights: number;
  totalPromoRoomRevenue: number;
  totalRegularRoomSubtotal: number;
  totalPromoSavings: number;
  avgSavingsPerBooking: number;
  rows: PromotionAttributionRow[];
}

/**
 * Per PRM-12 (Promotions Phase 2): aggregates promo revenue attribution and
 * savings across non-cancelled bookings that carry `appliedPromotion`.
 */
export function computePromotionRevenueAttribution(
  bookings: readonly PromotionAttributionBookingLike[] | null | undefined
): PromotionAttributionSummary {
  const byPromo = new Map<string, PromotionAttributionRow>();
  let totalPromoBookings = 0;
  let totalRoomNights = 0;
  let totalPromoRoomRevenue = 0;
  let totalRegularRoomSubtotal = 0;
  let totalPromoSavings = 0;

  if (Array.isArray(bookings)) {
    for (const b of bookings) {
      if (!b || b.status === "cancelled" || !b.appliedPromotion) continue;
      const snap = b.appliedPromotion;
      const promoId = String(snap.promotionId || "").trim();
      if (!promoId) continue;

      const nights = Math.max(0, Math.floor(Number(b.numNights) || 0));
      const regularSub = Math.max(0, Number(snap.regularRoomSubtotal) || 0);
      const promoSub = Math.max(
        0,
        Number(snap.promoRoomSubtotal ?? snap.regularRoomSubtotal ?? 0) || 0
      );
      const savings = Math.max(0, Math.round((regularSub - promoSub) * 100) / 100);
      const bookingRevenue = Math.max(0, Number(b.totalPrice) || 0);

      totalPromoBookings += 1;
      totalRoomNights += nights;
      totalRegularRoomSubtotal += regularSub;
      totalPromoRoomRevenue += promoSub;
      totalPromoSavings += savings;

      const existing = byPromo.get(promoId);
      if (existing) {
        existing.bookingCount += 1;
        existing.roomNights += nights;
        existing.regularRoomSubtotal = Math.round((existing.regularRoomSubtotal + regularSub) * 100) / 100;
        existing.promoRoomRevenue = Math.round((existing.promoRoomRevenue + promoSub) * 100) / 100;
        existing.totalSavings = Math.round((existing.totalSavings + savings) * 100) / 100;
        existing.totalBookingRevenue = Math.round((existing.totalBookingRevenue + bookingRevenue) * 100) / 100;
      } else {
        byPromo.set(promoId, {
          promotionId: promoId,
          name: String(snap.name || promoId),
          slug: String(snap.slug || ""),
          bookingCount: 1,
          roomNights: nights,
          regularRoomSubtotal: Math.round(regularSub * 100) / 100,
          promoRoomRevenue: Math.round(promoSub * 100) / 100,
          totalSavings: savings,
          totalBookingRevenue: Math.round(bookingRevenue * 100) / 100
        });
      }
    }
  }

  const rows = Array.from(byPromo.values()).sort((a, b) => {
    if (b.promoRoomRevenue !== a.promoRoomRevenue) return b.promoRoomRevenue - a.promoRoomRevenue;
    return b.bookingCount - a.bookingCount;
  });

  return {
    totalPromoBookings,
    totalRoomNights,
    totalPromoRoomRevenue: Math.round(totalPromoRoomRevenue * 100) / 100,
    totalRegularRoomSubtotal: Math.round(totalRegularRoomSubtotal * 100) / 100,
    totalPromoSavings: Math.round(totalPromoSavings * 100) / 100,
    avgSavingsPerBooking:
      totalPromoBookings > 0
        ? Math.round((totalPromoSavings / totalPromoBookings) * 100) / 100
        : 0,
    rows
  };
}
