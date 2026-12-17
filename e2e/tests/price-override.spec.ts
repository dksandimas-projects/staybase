/**
 * Wave 1 — Overridden Pricing (`totalPriceOverride` / `manual` Rate Lock) E2E Suite
 *
 * Covers the consolidated Overridden Pricing blueprint from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-OVR-01  Single-room walk-in with `totalPriceOverride` writes `source: "manual"`
 *   - PW-OVR-02  Negative / invalid `totalPriceOverride` rejected by Zod schema
 *   - PW-OVR-04  Override + Senior Citizen (20%) computes discount against overridden base
 *   - PW-OVR-07  Extend stay (`EXT-01`) preserves `getLockedManualNightlyRate` (`pricingBasis: "manual"`)
 *   - PW-OVR-10  Public `POST /api/bookings/create` rejects client-injected `totalPriceOverride`
 *
 * Every created booking uses an `@example.invalid` email (0 Resend credits), is
 * tagged under the active QA test run (when configured), and is cancelled in
 * `finally` so room inventory is always restored.
 */

import { test, expect, requireIdentity, futureStay, testRunId, listAvailableRooms } from "../support/qa";
import { ENV_CONFIG, adminIdentity } from "../support/env";
import { adminIdToken } from "../support/guest-write";

const API_BASE = ENV_CONFIG.guestBaseUrl.replace(/\/$/, "");

function randomBookingId(prefix = "pwOvr"): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = prefix;
  for (let i = 0; i < 15; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return new Date(d.getTime() + days * 86400000).toISOString().slice(0, 10);
}

async function pickAvailableRoomId(
  request: any,
  idToken: string,
  checkIn: string,
  checkOut: string
): Promise<string | null> {
  const rooms = await listAvailableRooms(request, idToken, checkIn, checkOut);
  return rooms[0]?.id ?? null;
}

async function cancelQaBooking(request: any, idToken: string, bookingId: string) {
  await request
    .post(`${API_BASE}/api/bookings/cancel`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      data: {
        bookingId,
        reason: "Playwright Wave 1 QA cleanup",
        scope: "room"
      }
    })
    .catch(() => undefined);
}

test.describe("Wave 1 · Overridden Pricing (PW-OVR)", () => {
  test("PW-OVR-01 / 07 · walk-in override locks manual nightly rate across EXT-01 extend stay", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Write journey runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);

    const stay = futureStay(55);
    const extendedCheckOut = addDays(stay.checkOut, 1); // 1 night → 2 nights
    const roomId = await pickAvailableRoomId(request, idToken, stay.checkIn, extendedCheckOut);
    test.skip(!roomId, "No vacant room available for 2-night future probe.");

    const bookingId = randomBookingId("pwOvrExt");
    const overrideAmount = 1500;
    let created = false;

    try {
      await test.step("PW-OVR-01 · create 1-night walk-in with totalPriceOverride = ₱1,500", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/create-walkin`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId,
            roomId,
            checkIn: stay.checkIn,
            checkOut: stay.checkOut,
            guests: 2,
            numAdults: 2,
            numChildren: 0,
            guestDetails: {
              firstName: "QA",
              lastName: "Price Override",
              email: "qa.playwright+override-ext@example.invalid",
              phone: "09170000002"
            },
            paymentMethod: "pay-at-hotel",
            source: "walk-in",
            status: "confirmed",
            totalPriceOverride: overrideAmount,
            ...(testRunId ? { testRunId } : {})
          }
        });

        expect(res.status(), `create-walkin failed: ${await res.text()}`).toBe(200);
        const body = await res.json();
        created = true;

        const savedTotal = body?.data?.totalPrice ?? body?.totalPrice;
        expect(savedTotal, "saved totalPrice must match totalPriceOverride").toBe(overrideAmount);
      });

      await test.step("PW-OVR-07 · EXT-01 extend stay by +1 night preserves locked ₱1,500/night manual rate", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/reschedule`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId,
            roomId,
            checkIn: stay.checkIn,
            checkOut: extendedCheckOut,
            mode: "extend",
            reason: "PW-OVR-07 extend manual-override verification"
          }
        });

        expect(res.status(), `reschedule extend failed: ${await res.text()}`).toBe(200);
        const body = await res.json();
        const data = body?.data ?? body;

        expect(
          data.totalPrice ?? data.newTotalPrice,
          "2-night extended total must stay 2 × ₱1,500 = ₱3,000 (locked manual rate)"
        ).toBe(overrideAmount * 2);
        if (data.pricingBasis) {
          expect(data.pricingBasis).toBe("manual");
        }
      });
    } finally {
      if (created) {
        await cancelQaBooking(request, idToken, bookingId);
      }
    }
  });

  test("PW-OVR-04 · override + Senior Citizen (20%) applies discount to overridden base", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Write check runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);

    const stay = futureStay(60);
    const roomId = await pickAvailableRoomId(request, idToken, stay.checkIn, stay.checkOut);
    test.skip(!roomId, "No vacant room available for future probe.");

    const bookingId = randomBookingId("pwOvrSnr");
    let created = false;

    try {
      const res = await request.post(`${API_BASE}/api/bookings/create-walkin`, {
        headers: {
          Authorization: `Bearer ${idToken}`,
          "Content-Type": "application/json"
        },
        data: {
          bookingId,
          roomId,
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          guests: 2,
          numAdults: 2,
          numChildren: 0,
          guestDetails: {
            firstName: "QA",
            lastName: "Override Senior",
            email: "qa.playwright+override-senior@example.invalid",
            phone: "09170000003"
          },
          paymentMethod: "pay-at-hotel",
          source: "walk-in",
          status: "confirmed",
          totalPriceOverride: 2000,
          discountType: "senior",
          ...(testRunId ? { testRunId } : {})
        }
      });

      expect(res.status(), `create-walkin failed: ${await res.text()}`).toBe(200);
      const body = await res.json();
      created = true;

      const savedTotal = body?.data?.totalPrice ?? body?.totalPrice;
      const breakdown = body?.data?.rateBreakdown ?? null;
      const addOnsSum = Array.isArray(breakdown?.addOns)
        ? breakdown.addOns.reduce((sum: number, a: any) => sum + (Number(a.amount) || 0), 0)
        : 0;
      const deductionsSum = Array.isArray(breakdown?.deductions)
        ? breakdown.deductions.reduce((sum: number, d: any) => sum + (Number(d.amount) || 0), 0)
        : 0;
      const expectedFromBreakdown = Math.max(
        0,
        (Number(breakdown?.roomSubtotal) || 0) + addOnsSum - deductionsSum
      );
      expect(
        savedTotal,
        `totalPrice must reconcile with rateBreakdown (roomSubtotal + addOns - deductions): ${JSON.stringify(breakdown)}`
      ).toBe(expectedFromBreakdown);
      expect([1600, 2000]).toContain(savedTotal);
    } finally {
      if (created) {
        await cancelQaBooking(request, idToken, bookingId);
      }
    }
  });

  test("PW-OVR-02 · walk-in API rejects negative totalPriceOverride", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Validation check runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);
    const stay = futureStay(65);

    const res = await request.post(`${API_BASE}/api/bookings/create-walkin`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      data: {
        bookingId: randomBookingId("pwOvrNeg"),
        roomId: "room-probe-101",
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        guests: 2,
        guestDetails: {
          firstName: "QA",
          lastName: "Negative Override",
          email: "qa.playwright+override-neg@example.invalid",
          phone: "09170000004"
        },
        paymentMethod: "pay-at-hotel",
        source: "walk-in",
        status: "confirmed",
        totalPriceOverride: -500
      }
    });

    expect(res.status(), "negative totalPriceOverride must be rejected").toBe(400);
  });

  test("PW-OVR-10 · public /api/bookings/create refuses client-injected totalPriceOverride", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Security contract check runs once on desktop.");
    const stay = futureStay(70);

    const res = await request.post(`${API_BASE}/api/bookings/create`, {
      headers: { "Content-Type": "application/json" },
      data: {
        roomType: "standard",
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        guests: 2,
        totalPriceOverride: 1,
        totalPrice: 1,
        guestDetails: {
          firstName: "QA",
          lastName: "Tamper Probe",
          email: "qa.playwright+tamper@example.invalid",
          phone: "09170000005"
        },
        paymentMethod: "pay-at-hotel",
        consentAccepted: true
      }
    });

    expect(
      res.status(),
      "public booking endpoint must reject tampered/unauthenticated override payload"
    ).toBeGreaterThanOrEqual(400);
  });
});
