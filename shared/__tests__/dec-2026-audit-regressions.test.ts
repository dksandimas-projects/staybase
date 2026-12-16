import { describe, expect, it } from "vitest";
import {
  applyComplimentaryBreakfastQuota,
  createCancellationPolicySnapshot,
  evaluateSeniorVsPromoBestOfTwo,
  isBookingOccupyingRoom,
  recomputeBreakfastTotal,
  sumCollectedPayments,
  sumLedgerEntryAmounts,
} from "../index";

describe("Dec 2026 Audit Regressions — Shared Behavioral Invariants", () => {
  describe("Senior/PWD vs Promotion best-of-two", () => {
    it("compares promo-zeroed breakfast against regular full-price breakfast accurately", () => {
      // Room: regular ₱3,000, promo ₱2,600 (saves ₱400)
      // Senior 20% on regular room alone = ₱2,400 (cheaper by ₱200)
      // BUT promo includes 2 complimentary breakfasts (₱0) while regular pays ₱600
      // Promo total: 2,600 + 0 = ₱2,600
      // Senior total: (3,000 + 600) * 0.80 = ₱2,880
      // Promo MUST win because Senior does not inherit promo's complimentary breakfast!
      const result = evaluateSeniorVsPromoBestOfTwo({
        promoRoomSubtotal: 2600,
        regularRoomSubtotal: 3000,
        promoExtraBedTotal: 0,
        regularExtraBedTotal: 0,
        breakfastTotal: 0,
        promoBreakfastTotal: 0,
        regularBreakfastTotal: 600,
        seniorPct: 20,
        voucherAmount: 0,
        memberPct: 0,
        allowVoucherStacking: false,
        allowMemberDiscountStacking: false,
      });

      expect(result.promoTotal).toBe(2600);
      expect(result.seniorTotal).toBe(2880);
      expect(result.winner).toBe("promo");
    });

    it("uses each path's own percentage voucher base (promo vs Senior)", () => {
      // Regular room ₱5,000, promo room ₱4,500, 10% voucher, voucher stacking allowed
      // Promo path: ₱4,500 - 10% (₱450) = ₱4,050
      // Senior path: ₱5,000 - 20% (₱1,000) = ₱4,000; then 10% voucher (₱400) = ₱3,600
      const result = evaluateSeniorVsPromoBestOfTwo({
        promoRoomSubtotal: 4500,
        regularRoomSubtotal: 5000,
        promoExtraBedTotal: 0,
        regularExtraBedTotal: 0,
        breakfastTotal: 0,
        seniorPct: 20,
        promoVoucherAmount: 450,
        regularVoucherAmount: 400,
        memberPct: 0,
        allowVoucherStacking: true,
        allowMemberDiscountStacking: false,
      });

      expect(result.promoTotal).toBe(4050);
      expect(result.seniorTotal).toBe(3600);
      expect(result.winner).toBe("senior");
    });
  });

  describe("Voided payment exclusion", () => {
    it("excludes voided payments from sumCollectedPayments and sumLedgerEntryAmounts", () => {
      const entries = [
        { amount: 5000, type: "payment", voided: true },
        { amount: 1000, type: "payment", voided: false },
      ];

      expect(sumCollectedPayments(entries as any)).toBe(1000);
      expect(sumLedgerEntryAmounts(entries as any)).toBe(1000);
    });
  });

  describe("Complimentary breakfast quota on meal change", () => {
    it("prices changed meals using the new catalog price once stale originalPrice is cleared", () => {
      // Guest had 2 meals on 2026-12-20 with quota 1:
      // g1 = ₱250 (complimentary -> ₱0, originalPrice: 250)
      // g2 = ₱300 (paid -> ₱300, originalPrice: 300)
      // Guest changes g2 to a ₱180 meal; handler clears stale originalPrice before re-applying quota.
      const selectionsAfterChange = {
        "2026-12-20_g1": { mealId: "m1", mealName: "Tapsilog", price: 250, removedAt: null },
        "2026-12-20_g2": { mealId: "m2", mealName: "Pancakes", price: 180, removedAt: null },
      };

      const priced = applyComplimentaryBreakfastQuota(selectionsAfterChange as any, 1);
      expect(priced["2026-12-20_g1"].price).toBe(0);
      expect(priced["2026-12-20_g1"].isComplimentary).toBe(true);
      expect(priced["2026-12-20_g2"].price).toBe(180);
      expect(priced["2026-12-20_g2"].isComplimentary).toBe(false);
      expect(recomputeBreakfastTotal(priced as any)).toBe(180);
    });

    it("restores originalPrice when quota drops to 0 (e.g. after promo cleared on reschedule)", () => {
      const previouslyComplimentary = {
        "2026-12-20-g1": {
          mealId: "m1",
          mealName: "Tapsilog",
          price: 0,
          originalPrice: 250,
          isComplimentary: true,
          removedAt: null,
        },
      };

      const restored = applyComplimentaryBreakfastQuota(previouslyComplimentary as any, 0);
      expect(restored["2026-12-20-g1"].price).toBe(250);
      expect(restored["2026-12-20-g1"].isComplimentary).toBe(false);
      expect(recomputeBreakfastTotal(restored as any)).toBe(250);
    });
  });

  describe("Cancellation policy live summary fallback", () => {
    it("builds live summary text in percentage mode when custom copy is blank but cutoff/refund fields are configured", () => {
      const snapshot = createCancellationPolicySnapshot({
        websiteContent: {
          cancellationPolicy: "",
          cancellationPenaltyMode: "percentage",
          cancellationCutoffHours: 72,
          cancellationRefundPctBefore: 100,
          cancellationRefundPctAfter: 50,
        },
        hotelConfig: { checkInTime: "14:00", timezone: "Asia/Manila" },
        checkInDateKey: "2026-12-25",
        corporateCodeData: null,
      });

      expect(snapshot.source).toBe("settings");
      expect(snapshot.policyText).toContain("72 hours");
      expect(snapshot.policyText).toContain("50%");
    });

    it("preserves legacy-fallback when no policy fields are configured at all", () => {
      const snapshot = createCancellationPolicySnapshot({
        websiteContent: {},
        hotelConfig: { checkInTime: "14:00", timezone: "Asia/Manila" },
        checkInDateKey: "2026-12-25",
        corporateCodeData: null,
      });

      expect(snapshot.source).toBe("legacy-fallback");
    });
  });

  describe("Firestore Timestamp parsing in isBookingOccupyingRoom", () => {
    it("treats expired pending holds with Firestore Timestamp-like holdExpiresAt as non-occupying", () => {
      const now = new Date("2026-12-16T12:00:00.000Z");
      const past = new Date("2026-12-16T11:00:00.000Z");
      const future = new Date("2026-12-16T13:00:00.000Z");

      // Timestamp with .toDate()
      expect(
        isBookingOccupyingRoom(
          { status: "pending", holdExpiresAt: { toDate: () => past } as any },
          now
        )
      ).toBe(false);
      expect(
        isBookingOccupyingRoom(
          { status: "pending", holdExpiresAt: { toDate: () => future } as any },
          now
        )
      ).toBe(true);

      // Plain serialized Timestamp ({ _seconds })
      expect(
        isBookingOccupyingRoom(
          { status: "pending", holdExpiresAt: { _seconds: Math.floor(past.getTime() / 1000) } as any },
          now
        )
      ).toBe(false);
    });
  });
});
