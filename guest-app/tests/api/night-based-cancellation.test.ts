import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildLiveCancellationPolicyText,
  createCancellationPolicySnapshot,
  evaluateCancelPreview,
  normalizeCancellationPenaltyMode,
  normalizeCancellationPenaltyNights,
  normalizeGuestCancellationEnabled
} from "@spark-inn/shared";

const ROOT = path.resolve(__dirname, "../../..");

describe("Addendum #4: Configurable Night-Based Cancellation Policy & Guest Self-Cancellation Toggle", () => {
  describe("Normalizers & policy text builder", () => {
    it("defaults guestCancellationEnabled to true (fail-open) and handles booleans/strings", () => {
      expect(normalizeGuestCancellationEnabled(undefined)).toBe(true);
      expect(normalizeGuestCancellationEnabled(null)).toBe(true);
      expect(normalizeGuestCancellationEnabled(true)).toBe(true);
      expect(normalizeGuestCancellationEnabled(false)).toBe(false);
      expect(normalizeGuestCancellationEnabled("false")).toBe(false);
      expect(normalizeGuestCancellationEnabled("FALSE")).toBe(false);
      expect(normalizeGuestCancellationEnabled("true")).toBe(true);
    });

    it("normalizes penaltyMode and penaltyNightsAfter safely", () => {
      expect(normalizeCancellationPenaltyMode(undefined)).toBe("percentage");
      expect(normalizeCancellationPenaltyMode("nights")).toBe("nights");
      expect(normalizeCancellationPenaltyMode("NIGHTS")).toBe("nights");
      expect(normalizeCancellationPenaltyMode("invalid")).toBe("percentage");

      expect(normalizeCancellationPenaltyNights(undefined)).toBe(1);
      expect(normalizeCancellationPenaltyNights(0)).toBe(1);
      expect(normalizeCancellationPenaltyNights(-2)).toBe(1);
      expect(normalizeCancellationPenaltyNights(2)).toBe(2);
      expect(normalizeCancellationPenaltyNights(100)).toBe(30);
    });

    it("builds readable live policy text for night-based and percentage modes", () => {
      const nightsText = buildLiveCancellationPolicyText({
        cutoffHours: 72,
        refundPctBefore: 100,
        refundPctAfter: 0,
        penaltyMode: "nights",
        penaltyNightsAfter: 1
      });
      expect(nightsText).toContain("3 days");
      expect(nightsText).toContain("1-night room-rate charge per cancelled room");

      const pctText = buildLiveCancellationPolicyText({
        cutoffHours: 48,
        refundPctBefore: 100,
        refundPctAfter: 0,
        penaltyMode: "percentage"
      });
      expect(pctText).toContain("48 hours");
      expect(pctText).toContain("non-refundable");
    });
  });

  describe("createCancellationPolicySnapshot", () => {
    it("captures penaltyMode='nights' and penaltyNightsAfter from websiteContent", () => {
      const snap = createCancellationPolicySnapshot({
        websiteContent: {
          cancellationCutoffHours: 72,
          cancellationRefundPctBefore: 100,
          cancellationRefundPctAfter: 0,
          cancellationPenaltyMode: "nights",
          cancellationPenaltyNightsAfter: 1
        },
        hotelConfig: { checkInTime: "14:00" },
        checkInDateKey: "2026-12-20"
      });
      expect(snap.source).toBe("settings");
      expect(snap.cutoffHours).toBe(72);
      expect(snap.penaltyMode).toBe("nights");
      expect(snap.penaltyNightsAfter).toBe(1);
      expect(snap.policyText).toContain("1-night room-rate charge");
    });

    it("preserves corporate-override as percentage mode even when live settings use nights", () => {
      const snap = createCancellationPolicySnapshot({
        websiteContent: {
          cancellationCutoffHours: 72,
          cancellationPenaltyMode: "nights",
          cancellationPenaltyNightsAfter: 1
        },
        hotelConfig: { checkInTime: "14:00" },
        checkInDateKey: "2026-12-20",
        corporateCodeData: {
          cancellationCutoffHours: 24,
          cancellationRefundPctBefore: 100,
          cancellationRefundPctAfter: 50
        }
      });
      expect(snap.source).toBe("corporate-override");
      expect(snap.penaltyMode).toBe("percentage");
      expect(snap.cutoffHours).toBe(24);
      expect(snap.refundPctAfter).toBe(50);
    });
  });

  describe("evaluateCancelPreview night-based penalty math", () => {
    const nightSnapshot = createCancellationPolicySnapshot({
      websiteContent: {
        cancellationCutoffHours: 72,
        cancellationRefundPctBefore: 100,
        cancellationRefundPctAfter: 0,
        cancellationPenaltyMode: "nights",
        cancellationPenaltyNightsAfter: 1
      },
      hotelConfig: { checkInTime: "14:00" },
      checkInDateKey: "2026-12-20"
    });

    it("refunds 100% when cancelling before the 72h (3-day) cutoff", () => {
      const booking = {
        id: "b1",
        bookingRef: "SPK-1001",
        status: "confirmed",
        roomType: "Deluxe Room",
        totalPrice: 12000, // 3 nights x 4000
        firstNightRate: 4000,
        ratePerNight: 4000,
        numNights: 3,
        reservationPosition: 1,
        cancellationPolicySnapshot: nightSnapshot
      };
      // 4 days before check-in (before 72h cutoff)
      const preview = evaluateCancelPreview({
        scope: "room",
        now: new Date("2026-12-16T00:00:00+08:00"),
        lookedUpBooking: booking,
        reservation: null,
        cancellableChildren: [booking],
        reservationNetCollected: 12000,
        allocationSubtotal: 12000
      });
      expect(preview.isBeforeCutoff).toBe(true);
      expect(preview.retainedAmount).toBe(0);
      expect(preview.policyRefund).toBe(12000);
      expect(preview.penaltyMode).toBe("nights");
    });

    it("charges first night's rate after cutoff on a multi-night stay", () => {
      const booking = {
        id: "b1",
        bookingRef: "SPK-1002",
        status: "confirmed",
        roomType: "Deluxe Room",
        totalPrice: 12500, // Night 1 = 4500 (weekend), Night 2-3 = 4000
        firstNightRate: 4500,
        ratePerNight: 4000,
        numNights: 3,
        reservationPosition: 1,
        cancellationPolicySnapshot: nightSnapshot
      };
      // 1 day before check-in (after 72h cutoff)
      const preview = evaluateCancelPreview({
        scope: "room",
        now: new Date("2026-12-19T14:00:00+08:00"),
        lookedUpBooking: booking,
        reservation: null,
        cancellableChildren: [booking],
        reservationNetCollected: 12500,
        allocationSubtotal: 12500
      });
      expect(preview.isBeforeCutoff).toBe(false);
      expect(preview.retainedAmount).toBe(4500);
      expect(preview.policyRefund).toBe(8000);
    });

    it("caps late penalty at netCollected when partial deposit is less than 1 night (no extra invoice)", () => {
      const booking = {
        id: "b1",
        bookingRef: "SPK-1003",
        status: "confirmed",
        roomType: "Deluxe Room",
        totalPrice: 12000,
        firstNightRate: 4000,
        numNights: 3,
        reservationPosition: 1,
        cancellationPolicySnapshot: nightSnapshot
      };
      const preview = evaluateCancelPreview({
        scope: "room",
        now: new Date("2026-12-19T14:00:00+08:00"),
        lookedUpBooking: booking,
        reservation: null,
        cancellableChildren: [booking],
        reservationNetCollected: 2000,
        allocationSubtotal: 12000
      });
      expect(preview.retainedAmount).toBe(2000);
      expect(preview.policyRefund).toBe(0);
    });

    it("charges 1 night per cancelled room on multi-room reservation cancellations", () => {
      const room1 = {
        id: "b1",
        bookingRef: "SPK-2001",
        status: "confirmed",
        roomType: "Deluxe Room",
        totalPrice: 9000, // 3 nights x 3000
        firstNightRate: 3000,
        numNights: 3,
        reservationPosition: 1,
        cancellationPolicySnapshot: nightSnapshot
      };
      const room2 = {
        id: "b2",
        bookingRef: "SPK-2002",
        status: "confirmed",
        roomType: "Superior Room",
        totalPrice: 6000, // 3 nights x 2000
        firstNightRate: 2000,
        numNights: 3,
        reservationPosition: 2,
        cancellationPolicySnapshot: nightSnapshot
      };
      const preview = evaluateCancelPreview({
        scope: "reservation",
        now: new Date("2026-12-19T14:00:00+08:00"),
        lookedUpBooking: room1,
        reservation: { id: "r1", reservationRef: "RES-2000", totalPrice: 15000 },
        cancellableChildren: [room1, room2],
        reservationNetCollected: 15000,
        allocationSubtotal: 15000
      });
      expect(preview.retainedAmount).toBe(5000); // 3000 + 2000
      expect(preview.policyRefund).toBe(10000); // 15000 - 5000
    });

    it("caps 2-night penalty at subtotal for a 1-night stay", () => {
      const twoNightSnap = createCancellationPolicySnapshot({
        websiteContent: {
          cancellationCutoffHours: 72,
          cancellationRefundPctBefore: 100,
          cancellationPenaltyMode: "nights",
          cancellationPenaltyNightsAfter: 2
        },
        hotelConfig: { checkInTime: "14:00" },
        checkInDateKey: "2026-12-20"
      });
      const booking = {
        id: "b1",
        bookingRef: "SPK-1004",
        status: "confirmed",
        roomType: "Standard Room",
        totalPrice: 2500,
        firstNightRate: 2500,
        numNights: 1,
        reservationPosition: 1,
        cancellationPolicySnapshot: twoNightSnap
      };
      const preview = evaluateCancelPreview({
        scope: "room",
        now: new Date("2026-12-19T14:00:00+08:00"),
        lookedUpBooking: booking,
        reservation: null,
        cancellableChildren: [booking],
        reservationNetCollected: 2500,
        allocationSubtotal: 2500
      });
      expect(preview.retainedAmount).toBe(2500);
      expect(preview.policyRefund).toBe(0);
    });
  });

  describe("Server & UI contract pins", () => {
    it("blocks non-staff cancel requests with 403 GUEST_CANCELLATION_DISABLED when toggle is off", () => {
      const bookingsSrc = fs.readFileSync(
        path.join(ROOT, "guest-app/server/handlers/bookings.ts"),
        "utf8"
      );
      expect(bookingsSrc).toContain("GUEST_CANCELLATION_DISABLED");
      expect(bookingsSrc).toContain("normalizeGuestCancellationEnabled(liveHotelConfig.guestCancellationEnabled)");
      expect(bookingsSrc).toContain("resolveRetroactiveCancellationSnapshot");
      expect(bookingsSrc).toContain("sendStaffGuestCancellationTrigger");
    });

    it("projects guestCancellationEnabled in publicHotelConfig and hides cancel button when off", () => {
      const publicConfigSrc = fs.readFileSync(
        path.join(ROOT, "guest-app/server/lib/publicHotelConfig.ts"),
        "utf8"
      );
      expect(publicConfigSrc).toContain("guestCancellationEnabled: normalizeGuestCancellationEnabled");

      const lookupSrc = fs.readFileSync(
        path.join(ROOT, "guest-app/src/pages/BookingLookupPage.tsx"),
        "utf8"
      );
      expect(lookupSrc).toContain("canCancel && guestCancellationEnabled");
      expect(lookupSrc).toContain("canCancelReservation && guestCancellationEnabled");
    });
  });
});
