/**
 * Behavioral Promotions lifecycle tests using the reusable FOL-03-enforcing
 * in-memory Firestore harness (`_helpers/inMemoryFirestore.ts`).
 *
 * Unlike source-text regex tests, these execute the real server handlers
 * (`handleHoldExpiryCron`, `handleRescheduleBooking`, `readPromotionReleases`,
 * `applyPromotionReleases`, `computePromotionRevenueAttribution`) against live
 * transactional state and assert the resulting Firestore writes.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";
import { computePromotionRevenueAttribution } from "@spark-inn/shared";
import { createInMemoryFirestore, createMockRes } from "./_helpers/inMemoryFirestore";

const mockDb = createInMemoryFirestore();

vi.mock("../../server/lib/firebase-admin", () => ({
  adminDb: mockDb,
  adminAuth: { verifyIdToken: vi.fn() }
}));

vi.mock("../../server/lib/resend", () => ({
  resend: {
    emails: {
      send: vi.fn().mockResolvedValue({ id: "mock-email-id" })
    }
  }
}));

vi.mock("../../server/handlers/email", () => ({
  sendBookingEmail: vi.fn().mockResolvedValue({ success: true }),
  sendBookingTrigger: vi.fn().mockResolvedValue({ success: true }),
  sendHoldExpiredEmail: vi.fn().mockResolvedValue({ success: true }),
  buildReservationEmailView: vi.fn().mockReturnValue({}),
  loadReservationEmailViewById: vi.fn().mockResolvedValue(null)
}));

vi.mock("../../server/lib/notifications", () => ({
  createStaffNotification: vi.fn().mockResolvedValue(undefined)
}));

describe("Promotions Behavioral Lifecycle (in-memory Firestore + FOL-03)", () => {
  beforeEach(() => {
    mockDb._clear();
    process.env.CRON_SECRET = "test-cron-secret";
  });

  it("enforces Firestore FOL-03 read-before-write rule inside runTransaction", async () => {
    mockDb._seed({
      promotions: {
        "promo-1": { name: "Test", usageCount: 1 }
      }
    });

    await expect(
      mockDb.runTransaction(async (tx: any) => {
        const ref = mockDb.collection("promotions").doc("promo-1");
        tx.update(ref, { usageCount: 2 });
        // Read AFTER write must throw just like real Firestore SDK
        await tx.get(ref);
      })
    ).rejects.toThrow("Firestore transactions require all reads to be executed before all writes");

    // Atomic rollback: write was NOT committed
    expect(mockDb._getDoc("promotions/promo-1")?.usageCount).toBe(1);
  });

  it("readPromotionReleases + applyPromotionReleases decrements usageCount and floors at 0", async () => {
    const { readPromotionReleases, applyPromotionReleases } = await import(
      "../../server/lib/voucherRelease"
    );
    mockDb._seed({
      promotions: {
        "promo-a": { usageCount: 2 },
        "promo-zero": { usageCount: 0 }
      }
    });

    const now = new Date("2026-12-17T00:00:00Z");
    await mockDb.runTransaction(async (tx: any) => {
      const release = await readPromotionReleases(tx, [
        { promotionId: "promo-a", count: 1, now },
        { promotionId: "promo-zero", count: 2, now },
        { promotionId: "non-existent", count: 1, now }
      ]);
      applyPromotionReleases(tx, release);
    });

    expect(mockDb._getDoc("promotions/promo-a")?.usageCount).toBe(1);
    expect(mockDb._getDoc("promotions/promo-zero")?.usageCount).toBe(0);
  });

  it("handleHoldExpiryCron releases promotion usageCount once per expired multi-room reservation", async () => {
    const { handleHoldExpiryCron } = await import("../../server/handlers/hold-expiry");
    const past = Timestamp.fromDate(new Date("2026-12-16T00:00:00Z"));

    mockDb._seed({
      promotions: {
        "promo-launch": {
          name: "Launch Deal",
          usageCap: 10,
          usageCount: 3
        }
      },
      bookings: {
        "bk-room-1": {
          bookingRef: "SI-20261216-00001",
          reservationId: "res-1",
          reservationPosition: 1,
          reservationRoomCount: 2,
          status: "pending",
          paymentMethod: "gcash",
          holdExpiresAt: past,
          appliedPromotion: {
            promotionId: "promo-launch",
            name: "Launch Deal"
          }
        },
        "bk-room-2": {
          bookingRef: "SI-20261216-00002",
          reservationId: "res-1",
          reservationPosition: 2,
          reservationRoomCount: 2,
          status: "pending",
          paymentMethod: "gcash",
          holdExpiresAt: past,
          appliedPromotion: {
            promotionId: "promo-launch",
            name: "Launch Deal"
          }
        }
      }
    });

    const res = createMockRes();
    await handleHoldExpiryCron(
      {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret" },
        query: {},
        body: {}
      } as any,
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.retired).toBe(2);
    expect(mockDb._getDoc("bookings/bk-room-1")?.status).toBe("cancelled");
    expect(mockDb._getDoc("bookings/bk-room-2")?.status).toBe("cancelled");
    // Decremented by exactly 1 (3 -> 2), NOT 2!
    expect(mockDb._getDoc("promotions/promo-launch")?.usageCount).toBe(2);
  });

  it("handleRescheduleBooking preserves locked promo rate when usageCap is exhausted and updates snapshot subtotals", async () => {
    const { handleRescheduleBooking } = await import("../../server/handlers/bookings");

    mockDb._seed({
      settings: {
        hotelConfig: {
          timezone: "Asia/Manila",
          roomTypes: [
            {
              value: "standard",
              label: "Standard Room",
              pricePerNight: 2500,
              weekendRate: 2500,
              maxCapacity: 2,
              maxChildren: 1,
              maxExtraBeds: 1,
              extraBedRate: 600
            }
          ],
          seasonalRateOverrides: []
        },
        breakfastConfig: {
          defaultIncludedBreakfastGuestsPerRoom: 0,
          meals: []
        }
      },
      rooms: {
        "room-101": {
          roomNumber: "101",
          type: "standard",
          status: "available",
          isActive: true
        }
      },
      promotions: {
        "promo-capped": {
          name: "Book Now Stay Until Mar 2027",
          slug: "stay-until-mar-2027",
          badgeLabel: "Promo Rate",
          status: "active",
          applicationMode: "auto",
          bookingStartDate: "2026-12-01",
          bookingEndDate: "2026-12-31",
          stayStartDate: "2026-12-01",
          stayEndDate: "2027-03-31",
          pricingType: "fixed_rate",
          rateByRoomType: { standard: 1790 },
          includedBreakfastGuestsPerRoom: 2,
          allowVoucherStacking: false,
          allowMemberDiscountStacking: false,
          allowWalkIn: true,
          beatsSeasonalOverride: true,
          repriceOnRescheduleOutsideWindow: true,
          usageCap: 10,
          usageCount: 10 // Cap is already exhausted!
        }
      },
      bookings: {
        "bk-1": {
          bookingRef: "SI-20261215-00001",
          roomId: "room-101",
          roomNumber: "101",
          roomType: "standard",
          status: "confirmed",
          isCorporate: false,
          checkIn: Timestamp.fromDate(new Date("2027-01-10T00:00:00Z")),
          checkOut: Timestamp.fromDate(new Date("2027-01-12T00:00:00Z")), // 2 nights
          numNights: 2,
          numGuests: 2,
          numAdults: 2,
          numChildren: 0,
          ratePerNight: 2500,
          totalPrice: 3580,
          originalTotalPrice: 3580,
          paidAmount: 0,
          guestName: "Jane Doe",
          guestEmail: "jane@example.com",
          appliedPromotion: {
            promotionId: "promo-capped",
            name: "Book Now Stay Until Mar 2027",
            slug: "stay-until-mar-2027",
            badgeLabel: "Promo Rate",
            pricingType: "fixed_rate",
            bookingEndDate: "2026-12-31",
            stayStartDate: "2026-12-01",
            stayEndDate: "2027-03-31",
            includedBreakfastGuestsPerRoom: 2,
            allowVoucherStacking: false,
            allowMemberDiscountStacking: false,
            repriceOnRescheduleOutsideWindow: true,
            regularRoomSubtotal: 5000,
            promoRoomSubtotal: 3580
          }
        }
      }
    });

    const res = createMockRes();
    await handleRescheduleBooking(
      {
        method: "POST",
        headers: {},
        staff: { uid: "staff-1", email: "desk@sparkinn.test", role: "admin" },
        body: {
          bookingId: "bk-1",
          roomId: "room-101",
          checkIn: "2027-01-10",
          checkOut: "2027-01-13", // extended to 3 nights within stay window
          reason: "Guest extended stay by 1 night",
          mode: "extend"
        }
      } as any,
      res
    );

    expect(res.statusCode).toBe(200);
    const updated = mockDb._getDoc("bookings/bk-1");
    // Promo rate preserved despite usageCount === usageCap: 3 nights * 1790 = 5370
    expect(updated?.totalPrice).toBe(5370);
    // Snapshot subtotals updated for /reports attribution
    expect(updated?.appliedPromotion?.regularRoomSubtotal).toBe(7500);
    expect(updated?.appliedPromotion?.promoRoomSubtotal).toBe(5370);

    const attr = computePromotionRevenueAttribution([
      { id: "bk-1", ...updated }
    ]);
    expect(attr.totalPromoRoomRevenue).toBe(5370);
    expect(attr.totalRegularRoomSubtotal).toBe(7500);
    expect(attr.totalPromoSavings).toBe(2130);
  });
});
