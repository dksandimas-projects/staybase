import { describe, expect, test } from "vitest";
import { buildPublicHotelConfig } from "../../server/lib/publicHotelConfig";
import { toPublicPromotion, normalizePromotion } from "@spark-inn/shared";

describe("Promotions public projection & server contract (PRM-03 / PRM-04)", () => {
  test("buildPublicHotelConfig projects activePromotions and strips internal staff fields", () => {
    const promo = normalizePromotion("promo-launch", {
      name: "Book Now, Stay Until March 2027",
      slug: "stay-until-mar-2027",
      tagline: "Launch promo",
      badgeLabel: "Promo Rate",
      termsText: "Breakfast included for 2 persons only.",
      status: "active",
      showOnHomepage: true,
      applicationMode: "auto",
      bookingStartDate: "2026-12-01",
      bookingEndDate: "2026-12-31",
      stayStartDate: "2026-12-01",
      stayEndDate: "2027-03-31",
      pricingType: "fixed_rate",
      rateByRoomType: { standard: 1790, superior: 2290, deluxe: 2490 },
      includedBreakfastGuestsPerRoom: 2,
      allowVoucherStacking: false,
      allowMemberDiscountStacking: false,
      allowWalkIn: true,
      beatsSeasonalOverride: true,
      repriceOnRescheduleOutsideWindow: true,
      priority: 10,
      createdBy: "secret-staff-uid",
      updatedBy: "secret-staff-uid",
    })!;

    const projected = buildPublicHotelConfig(
      { hotelName: "Spark Inn", timezone: "Asia/Manila", roomTypes: [] },
      { storeEnabled: true, activePromotions: [toPublicPromotion(promo)] }
    );

    expect(projected.activePromotions).toHaveLength(1);
    expect(projected.activePromotions?.[0].name).toBe("Book Now, Stay Until March 2027");
    expect(projected.activePromotions?.[0]).not.toHaveProperty("createdBy");
    expect(projected.activePromotions?.[0]).not.toHaveProperty("allowWalkIn");
    expect(projected.activePromotions?.[0]).not.toHaveProperty("repriceOnRescheduleOutsideWindow");
  });
});
