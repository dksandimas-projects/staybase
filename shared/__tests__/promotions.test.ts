import { describe, expect, test } from "vitest";
import {
  buildAppliedPromotionSnapshot,
  calculateSeasonalAwareRoomBreakdown,
  computeRequestFingerprint,
  evaluateSeniorVsPromoBestOfTwo,
  getDerivedPromotionStatus,
  normalizePromotion,
  resolvePromoNightlyRate,
  selectHomepageBannerPromotion,
  toPublicPromotion,
} from "../index";

const basePromo = {
  name: "Book Now, Stay Until March 2027",
  slug: "stay-until-mar-2027",
  tagline: "Special launch promo",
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
  rateByRoomType: {
    standard: 1790,
    superior: 2290,
    deluxe: 2490,
  },
  includedBreakfastGuestsPerRoom: 2,
  allowVoucherStacking: false,
  allowMemberDiscountStacking: false,
  allowWalkIn: true,
  beatsSeasonalOverride: true,
  repriceOnRescheduleOutsideWindow: true,
  priority: 10,
  updatedAt: "2026-12-10T00:00:00.000Z",
};

describe("Promotions shared helpers (PRM-01)", () => {
  test("normalizes promotion and strips internal fields in toPublicPromotion", () => {
    const promo = normalizePromotion("promo-1", {
      ...basePromo,
      createdBy: "staff-uid-1",
      updatedBy: "staff-uid-2",
    });
    expect(promo).not.toBeNull();
    expect(promo?.rateByRoomType.standard).toBe(1790);
    expect(promo?.includedBreakfastGuestsPerRoom).toBe(2);

    const pub = toPublicPromotion(promo!);
    expect(pub).not.toHaveProperty("createdBy");
    expect(pub).not.toHaveProperty("updatedBy");
    expect(pub).not.toHaveProperty("allowWalkIn");
    expect(pub).not.toHaveProperty("repriceOnRescheduleOutsideWindow");
    expect(pub.name).toBe(basePromo.name);
  });

  test("derives scheduled / active / ended / draft / paused statuses", () => {
    const promo = normalizePromotion("promo-1", basePromo)!;
    expect(getDerivedPromotionStatus(promo, "2026-11-30")).toBe("scheduled");
    expect(getDerivedPromotionStatus(promo, "2026-12-15")).toBe("active");
    expect(getDerivedPromotionStatus(promo, "2027-01-01")).toBe("ended");
    expect(getDerivedPromotionStatus({ ...promo, status: "draft" }, "2026-12-15")).toBe("draft");
    expect(getDerivedPromotionStatus({ ...promo, status: "paused" }, "2026-12-15")).toBe("paused");
  });

  test("selectHomepageBannerPromotion picks highest priority, tie-broken by updatedAt", () => {
    const p1 = normalizePromotion("p1", { ...basePromo, priority: 5, updatedAt: "2026-12-11T00:00:00Z" })!;
    const p2 = normalizePromotion("p2", { ...basePromo, priority: 10, updatedAt: "2026-12-09T00:00:00Z" })!;
    const p3 = normalizePromotion("p3", { ...basePromo, priority: 10, updatedAt: "2026-12-12T00:00:00Z" })!;
    const winner = selectHomepageBannerPromotion([p1, p2, p3], "2026-12-15");
    expect(winner?.id).toBe("p3");
  });

  test("resolves fixed_rate, percent_off, and amount_off nightly rates", () => {
    const fixed = normalizePromotion("p1", basePromo)!;
    expect(resolvePromoNightlyRate(fixed, "superior", 3000)).toBe(2290);
    expect(resolvePromoNightlyRate(fixed, "suite", 3000)).toBeNull();

    const pct = normalizePromotion("p2", {
      ...basePromo,
      pricingType: "percent_off",
      discountValue: 25,
      applicableRoomTypes: ["standard"],
    })!;
    expect(resolvePromoNightlyRate(pct, "standard", 2000)).toBe(1500);
    expect(resolvePromoNightlyRate(pct, "superior", 2000)).toBeNull();

    const amt = normalizePromotion("p3", {
      ...basePromo,
      pricingType: "amount_off",
      discountValue: 500,
      applicableRoomTypes: [],
    })!;
    expect(resolvePromoNightlyRate(amt, "deluxe", 3200)).toBe(2700);
  });

  test("calculateSeasonalAwareRoomBreakdown splits mixed-window stays and respects beatsSeasonalOverride", () => {
    const promo = normalizePromotion("p1", {
      ...basePromo,
      stayStartDate: "2027-03-29",
      stayEndDate: "2027-03-31",
      beatsSeasonalOverride: true,
    })!;

    const mixed = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2027-03-30",
      checkOut: "2027-04-02",
      roomType: "standard",
      baseRate: 2100,
      weekendRate: 2400,
      promotions: [promo],
      todayIso: "2026-12-15",
    });

    // Mar 30 & Mar 31 = promo (1790 * 2 = 3580); Apr 1 = regular (2100)
    expect(mixed.roomSubtotal).toBe(1790 * 2 + 2100);
    expect(mixed.regularRoomSubtotal).toBe(2100 * 3);
    expect(mixed.roomLines).toHaveLength(2);
    expect(mixed.roomLines[0].source).toBe("promo");
    expect(mixed.roomLines[0].nights).toBe(2);
    expect(mixed.roomLines[1].source).toBe("regular");
    expect(mixed.roomLines[1].nights).toBe(1);

    // When beatsSeasonalOverride is false, seasonal override wins on overlapping night
    const nonBeatingPromo = normalizePromotion("p2", {
      ...basePromo,
      stayStartDate: "2026-12-20",
      stayEndDate: "2026-12-25",
      beatsSeasonalOverride: false,
    })!;
    const withSeasonal = calculateSeasonalAwareRoomBreakdown({
      checkIn: "2026-12-24",
      checkOut: "2026-12-25",
      roomType: "standard",
      baseRate: 2100,
      seasonalRateOverrides: [
        {
          id: "xmas",
          name: "Christmas Peak",
          startDate: "2026-12-24",
          endDate: "2026-12-25",
          rate: 3500,
          roomTypeValues: [],
          isActive: true,
        },
      ],
      promotions: [nonBeatingPromo],
      todayIso: "2026-12-15",
    });
    expect(withSeasonal.roomSubtotal).toBe(3500);
    expect(withSeasonal.roomLines[0].source).toBe("seasonal");
  });

  test("evaluateSeniorVsPromoBestOfTwo chooses whichever yields lower final price", () => {
    // Regular 2000 - 20% = 1600 vs Promo 1790 -> Senior wins
    const seniorWins = evaluateSeniorVsPromoBestOfTwo({
      promoRoomSubtotal: 1790,
      regularRoomSubtotal: 2000,
      promoExtraBedTotal: 0,
      regularExtraBedTotal: 0,
      breakfastTotal: 0,
      seniorPct: 20,
      allowVoucherStacking: false,
      allowMemberDiscountStacking: false,
    });
    expect(seniorWins.winner).toBe("senior");
    expect(seniorWins.chosenChain.total).toBe(1600);
    expect(seniorWins.chosenChain.seniorDeduction).toBe(400);

    // Regular 2500 - 20% = 2000 vs Promo 1790 -> Promo wins
    const promoWins = evaluateSeniorVsPromoBestOfTwo({
      promoRoomSubtotal: 1790,
      regularRoomSubtotal: 2500,
      promoExtraBedTotal: 0,
      regularExtraBedTotal: 0,
      breakfastTotal: 0,
      seniorPct: 20,
      allowVoucherStacking: false,
      allowMemberDiscountStacking: false,
    });
    expect(promoWins.winner).toBe("promo");
    expect(promoWins.chosenChain.total).toBe(1790);
    expect(promoWins.chosenChain.seniorDeduction).toBe(0);
  });

  test("buildAppliedPromotionSnapshot and reservationFingerprint include promotionId", () => {
    const promo = normalizePromotion("p1", basePromo)!;
    const snap = buildAppliedPromotionSnapshot({
      promo,
      regularRoomSubtotal: 4200,
      promoRoomSubtotal: 3580,
      seniorBestOfTwoWinner: null,
    });
    expect(snap.promotionId).toBe("p1");
    expect(snap.regularRoomSubtotal).toBe(4200);

    const baseReq = {
      reservationId: "res-1",
      roomLines: [{ type: "standard", quantity: 1, adults: 2, children: 0, extraBeds: 0 }],
      checkIn: "2026-12-20",
      checkOut: "2026-12-22",
      leadGuestName: "Jane Doe",
      leadGuestEmail: "jane@example.com",
      leadGuestPhone: "09171234567",
      source: "website",
      isCorporate: false,
      corporateCode: "",
      companyName: "",
      voucherCode: "",
      memberDiscountPct: 0,
      discountScope: {
        senior: { room: true, breakfast: true, extraBed: true },
        voucher: { room: true, breakfast: true, extraBed: true },
        member: { room: true, breakfast: true, extraBed: true },
      },
      termsVersion: "v1",
      privacyVersion: "v1",
    };
    const fpNoPromo = computeRequestFingerprint(baseReq);
    const fpWithPromo = computeRequestFingerprint({ ...baseReq, promotionId: "p1" });
    expect(fpWithPromo).not.toBe(fpNoPromo);
  });
});
