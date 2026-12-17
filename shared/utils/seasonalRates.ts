import type { BookingRateLine, SeasonalRateOverride } from "../types";
import { eachStayNight, isWeekendNight, startOfDayUtc, type DateInput } from "./dates";
import {
  isPromotionActiveForBookingDate,
  isPromotionUsageAvailable,
  resolvePromoNightlyRate,
  type PromotionLike,
} from "./promotions";

function dateKey(value: DateInput) {
  return startOfDayUtc(value).toISOString().slice(0, 10);
}

function appliesToRoomType(override: SeasonalRateOverride, roomType: string) {
  return override.roomTypeValues.length === 0 || override.roomTypeValues.includes(roomType);
}

export function normalizeSeasonalRateOverride(raw: unknown): SeasonalRateOverride | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const id = String(entry.id ?? "").trim();
  const name = String(entry.name ?? "").trim();
  const startDate = String(entry.startDate ?? "").trim();
  const endDate = String(entry.endDate ?? "").trim();
  const rate = Number(entry.rate);
  if (!id || !name || !startDate || !endDate || !Number.isFinite(rate) || rate < 0) return null;

  return {
    id,
    name,
    startDate,
    endDate,
    rate,
    roomTypeValues: Array.isArray(entry.roomTypeValues)
      ? entry.roomTypeValues.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : [],
    isActive: entry.isActive !== false
  };
}

export function normalizeSeasonalRateOverrides(raw: unknown): SeasonalRateOverride[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeSeasonalRateOverride)
    .filter((entry): entry is SeasonalRateOverride => Boolean(entry));
}

export function getSeasonalRateForNight(
  night: DateInput,
  roomType: string,
  overrides: SeasonalRateOverride[]
): SeasonalRateOverride | null {
  const key = dateKey(night);
  const matches = overrides.filter((override) =>
    override.isActive &&
    key >= override.startDate &&
    key <= override.endDate &&
    appliesToRoomType(override, roomType)
  );
  if (matches.length === 0) return null;

  return matches.sort((a, b) => {
    const specificity = Number(b.roomTypeValues.length > 0) - Number(a.roomTypeValues.length > 0);
    if (specificity !== 0) return specificity;
    if (a.startDate !== b.startDate) return b.startDate.localeCompare(a.startDate);
    return b.id.localeCompare(a.id);
  })[0];
}

export function calculateSeasonalAwareRoomTotal(input: {
  checkIn: DateInput;
  checkOut: DateInput;
  roomType: string;
  baseRate: number;
  weekendRate?: number;
  seasonalRateOverrides?: SeasonalRateOverride[];
  promotions?: PromotionLike[];
  todayIso?: string;
  selectedPromotionId?: string | null;
  includeLinkOnly?: boolean;
  promoSlug?: string | null;
}) {
  return calculateSeasonalAwareRoomBreakdown(input).roomSubtotal;
}

export function calculateSeasonalAwareRoomBreakdown(input: {
  checkIn: DateInput;
  checkOut: DateInput;
  roomType: string;
  baseRate: number;
  weekendRate?: number;
  seasonalRateOverrides?: SeasonalRateOverride[];
  promotions?: PromotionLike[];
  todayIso?: string;
  selectedPromotionId?: string | null;
  includeLinkOnly?: boolean;
  /** Phase 2 (PRM-10): unlocks matching `link_only` promotion via `?promo=<slug>`. */
  promoSlug?: string | null;
}): {
  roomSubtotal: number;
  roomLines: BookingRateLine[];
  regularRoomSubtotal: number;
  winningPromotion: PromotionLike | null;
  matchedPromotions: PromotionLike[];
} {
  const baseRate = Math.max(0, Number(input.baseRate) || 0);
  const weekendRate = Math.max(0, Number(input.weekendRate) || 0);
  const overrides = input.seasonalRateOverrides ?? [];
  const promotions = input.promotions ?? [];
  const todayIso = input.todayIso ?? "";
  const requestedPromoSlug = String(input.promoSlug ?? "").trim().toLowerCase();
  const stayNights = eachStayNight(input.checkIn, input.checkOut);
  const totalStayNights = stayNights.length;
  const lines: BookingRateLine[] = [];
  let regularRoomSubtotal = 0;
  let winningPromotion: PromotionLike | null = null;
  const matchedPromoById = new Map<string, { promo: PromotionLike; nights: number }>();

  for (const night of stayNights) {
    const date = dateKey(night);
    const nightDayOfWeek = startOfDayUtc(night).getUTCDay();
    const seasonal = getSeasonalRateForNight(night, input.roomType, overrides);
    const nonPromoLine = seasonal
      ? { source: "seasonal" as const, label: seasonal.name, nightlyRate: seasonal.rate }
      : isWeekendNight(night) && weekendRate
        ? { source: "weekend" as const, label: "Weekend nights", nightlyRate: weekendRate }
        : { source: "regular" as const, label: "Regular nights", nightlyRate: baseRate };

    regularRoomSubtotal += nonPromoLine.nightlyRate;

    let chosenPromo: { promo: PromotionLike; nightlyRate: number } | null = null;
    if (promotions.length > 0 && todayIso) {
      const candidates: Array<{ promo: PromotionLike; nightlyRate: number }> = [];
      for (const promo of promotions) {
        if (input.selectedPromotionId && promo.id !== input.selectedPromotionId) continue;
        if (promo.applicationMode === "link_only") {
          const matchesId = Boolean(input.selectedPromotionId && promo.id === input.selectedPromotionId);
          const matchesSlug = Boolean(requestedPromoSlug && promo.slug.toLowerCase() === requestedPromoSlug);
          if (!input.includeLinkOnly && !matchesId && !matchesSlug) continue;
        }
        if (!isPromotionActiveForBookingDate(promo, todayIso)) continue;
        if (!isPromotionUsageAvailable(promo)) continue;
        if (promo.minNights && promo.minNights > 0 && totalStayNights < promo.minNights) continue;
        if (date < promo.stayStartDate || date > promo.stayEndDate) continue;
        if (
          Array.isArray(promo.applicableDaysOfWeek) &&
          promo.applicableDaysOfWeek.length > 0 &&
          !promo.applicableDaysOfWeek.includes(nightDayOfWeek)
        ) {
          continue;
        }
        if (Array.isArray(promo.blackoutDates) && promo.blackoutDates.includes(date)) continue;
        if (seasonal && !promo.beatsSeasonalOverride) continue;
        const rate = resolvePromoNightlyRate(promo, input.roomType, nonPromoLine.nightlyRate);
        if (rate === null) continue;
        candidates.push({ promo, nightlyRate: rate });
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => {
          if (a.nightlyRate !== b.nightlyRate) return a.nightlyRate - b.nightlyRate;
          if (b.promo.priority !== a.promo.priority) return b.promo.priority - a.promo.priority;
          const ua = typeof a.promo.updatedAt === "string" ? a.promo.updatedAt : "";
          const ub = typeof b.promo.updatedAt === "string" ? b.promo.updatedAt : "";
          if (ub !== ua) return ub.localeCompare(ua);
          return b.promo.id.localeCompare(a.promo.id);
        });
        chosenPromo = candidates[0];
        const prevMatch = matchedPromoById.get(chosenPromo.promo.id);
        if (prevMatch) {
          prevMatch.nights += 1;
        } else {
          matchedPromoById.set(chosenPromo.promo.id, { promo: chosenPromo.promo, nights: 1 });
        }
        if (!winningPromotion) {
          winningPromotion = chosenPromo.promo;
        }
      }
    }

    const line = chosenPromo
      ? { source: "promo" as const, label: chosenPromo.promo.name, nightlyRate: chosenPromo.nightlyRate }
      : nonPromoLine;

    const previous = lines[lines.length - 1];
    if (previous && previous.source === line.source && previous.label === line.label && previous.nightlyRate === line.nightlyRate) {
      previous.endDate = date;
      previous.nights += 1;
      previous.subtotal += line.nightlyRate;
    } else {
      lines.push({
        source: line.source,
        label: line.label,
        startDate: date,
        endDate: date,
        nights: 1,
        nightlyRate: line.nightlyRate,
        subtotal: line.nightlyRate
      });
    }
  }

  const matchedEntries = Array.from(matchedPromoById.values());
  if (matchedEntries.length > 1) {
    matchedEntries.sort((a, b) => b.nights - a.nights);
    winningPromotion = matchedEntries[0].promo;
  }

  return {
    roomSubtotal: lines.reduce((total, line) => total + line.subtotal, 0),
    roomLines: lines,
    regularRoomSubtotal,
    winningPromotion,
    matchedPromotions: matchedEntries.map((entry) => entry.promo),
  };
}
