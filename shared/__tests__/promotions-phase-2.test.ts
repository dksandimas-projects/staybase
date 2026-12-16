// Per PRM-09..12 (Promotions Phase 2): behavioral unit tests for
// `minNights`, `applicableDaysOfWeek`, `blackoutDates`, `link_only`,
// `usageCap`/`usageCount`, `toPublicPromotion` redaction, and
// `computePromotionRevenueAttribution`.

import { describe, expect, it } from "vitest";
import {
  calculateSeasonalAwareRoomBreakdown,
  computePromotionRevenueAttribution,
  isPromotionUsageAvailable,
  normalizePromotion,
  toPublicPromotion,
  PromotionWriteSchema,
  type Promotion
} from "@spark-inn/shared";

function makePromo(overrides: Partial<Promotion> = {}): Promotion {
  return {
    id: "promo-1",
    name: "Phase 2 Test Promo",
    slug: "phase-2-test",
    tagline: "Special deal",
    badgeLabel: "Promo Rate",
    termsText: "",
    status: "active",
    showOnHomepage: false,
    applicationMode: "auto",
    bookingStartDate: "2026-12-01",
    bookingEndDate: "2026-12-31",
    stayStartDate: "2026-12-01",
    stayEndDate: "2027-03-31",
    pricingType: "fixed_rate",
    rateByRoomType: { deluxe: 2000 },
    applicableRoomTypes: [],
    extraBedRateOverride: null,
    includedBreakfastGuestsPerRoom: 0,
    allowVoucherStacking: false,
    allowMemberDiscountStacking: false,
    allowWalkIn: true,
    beatsSeasonalOverride: true,
    repriceOnRescheduleOutsideWindow: true,
    priority: 10,
    minNights: null,
    applicableDaysOfWeek: [],
    blackoutDates: [],
    usageCap: null,
    usageCount: 0,
    ...overrides
  };
}

describe("PRM-09 — minNights, applicableDaysOfWeek, blackoutDates", () => {
  it("enforces minNights (blocks shorter stays, unlocks qualifying stays)", () => {
    const promo = makePromo({ minNights: 3 });

    const shortStay = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2026-12-20T00:00:00Z",
      checkOut: "2026-12-22T00:00:00Z", // 2 nights
      roomType: "deluxe",
      baseRate: 3000,
      promotions: [promo],
      todayIso: "2026-12-16"
    });
    expect(shortStay.winningPromotion).toBeNull();
    expect(shortStay.roomSubtotal).toBe(6000);

    const longStay = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2026-12-20T00:00:00Z",
      checkOut: "2026-12-23T00:00:00Z", // 3 nights
      roomType: "deluxe",
      baseRate: 3000,
      promotions: [promo],
      todayIso: "2026-12-16"
    });
    expect(longStay.winningPromotion?.id).toBe("promo-1");
    expect(longStay.roomSubtotal).toBe(6000);
  });

  it("restricts promo to applicableDaysOfWeek (weekday escape Mon-Thu)", () => {
    // 2026-12-24 is Thu (4), 2026-12-25 is Fri (5), 2026-12-26 is Sat (6)
    const promo = makePromo({ applicableDaysOfWeek: [1, 2, 3, 4] });
    const bd = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2026-12-24T00:00:00Z",
      checkOut: "2026-12-27T00:00:00Z", // Thu, Fri, Sat
      roomType: "deluxe",
      baseRate: 3000,
      promotions: [promo],
      todayIso: "2026-12-16"
    });
    // Thu = 2000 (promo), Fri = 3000 (regular), Sat = 3000 (regular) => 8000
    expect(bd.winningPromotion?.id).toBe("promo-1");
    expect(bd.roomSubtotal).toBe(8000);
  });

  it("excludes blackoutDates while keeping promo on non-blackout nights", () => {
    const promo = makePromo({ blackoutDates: ["2026-12-25"] });
    const bd = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2026-12-24T00:00:00Z",
      checkOut: "2026-12-27T00:00:00Z", // 24, 25 (blackout), 26
      roomType: "deluxe",
      baseRate: 3000,
      promotions: [promo],
      todayIso: "2026-12-16"
    });
    // 24 = 2000, 25 = 3000, 26 = 2000 => 7000
    expect(bd.roomSubtotal).toBe(7000);
  });
});

describe("PRM-10 & PRM-11 — link_only slug & usageCap enforcement", () => {
  it("applies link_only promo only when promoSlug matches", () => {
    const promo = makePromo({ applicationMode: "link_only", slug: "vip-fb-ad" });

    const withoutSlug = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2026-12-20T00:00:00Z",
      checkOut: "2026-12-22T00:00:00Z",
      roomType: "deluxe",
      baseRate: 3000,
      promotions: [promo],
      todayIso: "2026-12-16"
    });
    expect(withoutSlug.winningPromotion).toBeNull();
    expect(withoutSlug.roomSubtotal).toBe(6000);

    const withSlug = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2026-12-20T00:00:00Z",
      checkOut: "2026-12-22T00:00:00Z",
      roomType: "deluxe",
      baseRate: 3000,
      promotions: [promo],
      todayIso: "2026-12-16",
      promoSlug: "VIP-FB-AD"
    });
    expect(withSlug.winningPromotion?.id).toBe("promo-1");
    expect(withSlug.roomSubtotal).toBe(4000);
  });

  it("blocks exhausted usageCap promos and strips usageCount/usageCap from PublicPromotion", () => {
    const exhausted = makePromo({ usageCap: 10, usageCount: 10 });
    const available = makePromo({ usageCap: 10, usageCount: 9 });

    expect(isPromotionUsageAvailable(exhausted)).toBe(false);
    expect(isPromotionUsageAvailable(available)).toBe(true);

    const bd = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2026-12-20T00:00:00Z",
      checkOut: "2026-12-22T00:00:00Z",
      roomType: "deluxe",
      baseRate: 3000,
      promotions: [exhausted],
      todayIso: "2026-12-16"
    });
    expect(bd.winningPromotion).toBeNull();

    const pub = toPublicPromotion(available) as unknown as Record<string, unknown>;
    expect("usageCap" in pub).toBe(false);
    expect("usageCount" in pub).toBe(false);
  });

  it("normalizes and validates Phase 2 fields via normalizePromotion & PromotionWriteSchema", () => {
    const normalized = normalizePromotion("p1", {
      name: "Weekday Escape",
      bookingStartDate: "2026-12-01",
      bookingEndDate: "2026-12-31",
      stayStartDate: "2026-12-01",
      stayEndDate: "2027-03-31",
      pricingType: "fixed_rate",
      rateByRoomType: { deluxe: 2200 },
      minNights: 3,
      applicableDaysOfWeek: [4, 1, 1, 99],
      blackoutDates: ["2026-12-25", "not-a-date", "2026-12-25"],
      usageCap: 50,
      usageCount: 12
    });
    expect(normalized?.minNights).toBe(3);
    expect(normalized?.applicableDaysOfWeek).toEqual([1, 4]);
    expect(normalized?.blackoutDates).toEqual(["2026-12-25"]);
    expect(normalized?.usageCap).toBe(50);
    expect(normalized?.usageCount).toBe(12);

    const parsed = PromotionWriteSchema.safeParse({
      name: "Weekday Escape",
      slug: "weekday-escape",
      bookingStartDate: "2026-12-01",
      bookingEndDate: "2026-12-31",
      stayStartDate: "2026-12-01",
      stayEndDate: "2027-03-31",
      pricingType: "fixed_rate",
      rateByRoomType: { deluxe: 2200 },
      applicationMode: "link_only",
      minNights: 3,
      applicableDaysOfWeek: [1, 2, 3, 4],
      blackoutDates: ["2026-12-25"],
      usageCap: 50
    });
    expect(parsed.success).toBe(true);
  });
});

describe("PRM-12 — computePromotionRevenueAttribution", () => {
  it("aggregates revenue and savings by campaign and excludes cancelled bookings", () => {
    const summary = computePromotionRevenueAttribution([
      {
        id: "b1",
        status: "confirmed",
        numNights: 2,
        totalPrice: 4000,
        appliedPromotion: {
          promotionId: "p-holiday",
          name: "Holiday Sale",
          slug: "holiday-sale",
          pricingType: "fixed_rate",
          bookingEndDate: "2026-12-31",
          stayStartDate: "2026-12-01",
          stayEndDate: "2027-03-31",
          includedBreakfastGuestsPerRoom: 2,
          allowVoucherStacking: false,
          allowMemberDiscountStacking: false,
          repriceOnRescheduleOutsideWindow: true,
          regularRoomSubtotal: 5600,
          promoRoomSubtotal: 4000
        }
      },
      {
        id: "b2",
        status: "checked-in",
        numNights: 3,
        totalPrice: 6500,
        appliedPromotion: {
          promotionId: "p-holiday",
          name: "Holiday Sale",
          slug: "holiday-sale",
          pricingType: "fixed_rate",
          bookingEndDate: "2026-12-31",
          stayStartDate: "2026-12-01",
          stayEndDate: "2027-03-31",
          includedBreakfastGuestsPerRoom: 2,
          allowVoucherStacking: false,
          allowMemberDiscountStacking: false,
          repriceOnRescheduleOutsideWindow: true,
          regularRoomSubtotal: 8400,
          promoRoomSubtotal: 6000
        }
      },
      {
        id: "b3",
        status: "cancelled",
        numNights: 2,
        totalPrice: 4000,
        appliedPromotion: {
          promotionId: "p-holiday",
          name: "Holiday Sale",
          slug: "holiday-sale",
          pricingType: "fixed_rate",
          bookingEndDate: "2026-12-31",
          stayStartDate: "2026-12-01",
          stayEndDate: "2027-03-31",
          includedBreakfastGuestsPerRoom: 2,
          allowVoucherStacking: false,
          allowMemberDiscountStacking: false,
          repriceOnRescheduleOutsideWindow: true,
          regularRoomSubtotal: 5600,
          promoRoomSubtotal: 4000
        }
      }
    ]);

    expect(summary.totalPromoBookings).toBe(2);
    expect(summary.totalRoomNights).toBe(5);
    expect(summary.totalPromoRoomRevenue).toBe(10000);
    expect(summary.totalRegularRoomSubtotal).toBe(14000);
    expect(summary.totalPromoSavings).toBe(4000);
    expect(summary.avgSavingsPerBooking).toBe(2000);
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0].bookingCount).toBe(2);
  });
});
