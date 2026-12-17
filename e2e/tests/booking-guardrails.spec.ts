/**
 * Wave 3 — Concurrency, In-Flow Holds, Date-Range & Timezone Guardrails E2E Suite
 *
 * Covers isolated high-priority guardrails from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-BK-10   Double-booking concurrency race (2 simultaneous writes for the same room)
 *   - PW-BK-03   Inverted / 0-night date range rejection (`DR-01`)
 *   - PW-RES-01  In-flow booking hold start/read contract & malformed ID rejection
 *   - PW-OPS-01  Foreign browser timezone (`America/New_York`) renders hotel dates cleanly
 *
 * Uses `@example.invalid` guest emails (0 Resend credits) and cleans up winning
 * bookings in `finally`.
 */

import { randomUUID } from "node:crypto";
import { test, expect, requireIdentity, futureStay, testRunId } from "../support/qa";
import { ENV_CONFIG, adminIdentity } from "../support/env";
import { adminIdToken } from "../support/guest-write";

const API_BASE = ENV_CONFIG.guestBaseUrl.replace(/\/$/, "");

function randomBookingId(prefix: string): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = prefix;
  for (let i = 0; i < 14; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

async function pickAvailableRoomId(
  request: any,
  checkIn: string,
  checkOut: string
): Promise<string | null> {
  const res = await request.get(
    `${API_BASE}/api/rooms/availability?checkIn=${checkIn}&checkOut=${checkOut}`
  );
  if (res.status() !== 200) return null;
  const json = await res.json();
  const rooms: any[] = json?.data?.availableRooms ?? json?.availableRooms ?? [];
  if (!rooms.length) return null;
  return String(rooms[0].id || rooms[0].roomId);
}

async function cancelBookingSafe(request: any, idToken: string, bookingId: string) {
  await request
    .post(`${API_BASE}/api/bookings/cancel`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      data: {
        bookingId,
        reason: "Playwright Wave 3 Concurrency QA cleanup",
        scope: "room"
      }
    })
    .catch(() => undefined);
}

test.describe("Wave 3 · Concurrency, Holds & Guardrails (PW-BK / PW-RES / PW-OPS)", () => {
  test("PW-BK-10 · two simultaneous writes for the same room produce exactly 1 winner and 1 conflict", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Concurrency race runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);

    const stay = futureStay(110);
    const roomId = await pickAvailableRoomId(request, stay.checkIn, stay.checkOut);
    test.skip(!roomId, "No vacant room available for concurrency race probe.");

    const idA = randomBookingId("pwRaceA");
    const idB = randomBookingId("pwRaceB");

    const buildPayload = (bookingId: string, label: string) => ({
      bookingId,
      roomId,
      checkIn: stay.checkIn,
      checkOut: stay.checkOut,
      guests: 2,
      numAdults: 2,
      numChildren: 0,
      guestDetails: {
        firstName: "QA",
        lastName: `Race ${label}`,
        email: `qa.playwright+race-${label.toLowerCase()}@example.invalid`,
        phone: "09170000030"
      },
      paymentMethod: "pay-at-hotel",
      source: "walk-in",
      status: "confirmed",
      ...(testRunId ? { testRunId } : {})
    });

    const winners: string[] = [];
    try {
      const [resA, resB] = await Promise.all([
        request.post(`${API_BASE}/api/bookings/create-walkin`, {
          headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
          data: buildPayload(idA, "A")
        }),
        request.post(`${API_BASE}/api/bookings/create-walkin`, {
          headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
          data: buildPayload(idB, "B")
        })
      ]);

      if (resA.status() === 200) winners.push(idA);
      if (resB.status() === 200) winners.push(idB);

      const statuses = [resA.status(), resB.status()].sort((a, b) => a - b);
      expect(
        winners.length,
        `Firestore transaction must allow exactly 1 winner (got statuses ${statuses.join(", ")})`
      ).toBe(1);
      expect(statuses[1], "losing concurrent request must return 4xx conflict").toBeGreaterThanOrEqual(
        400
      );
    } finally {
      for (const winnerId of winners) {
        await cancelBookingSafe(request, idToken, winnerId);
      }
    }
  });

  test("PW-BK-03 · server rejects inverted (0-night) checkIn >= checkOut dates (DR-01)", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Validation check runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);

    const stay = futureStay(115);
    const res = await request.post(`${API_BASE}/api/bookings/create-walkin`, {
      headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
      data: {
        bookingId: randomBookingId("pwInv"),
        roomId: "room-probe-101",
        checkIn: stay.checkOut,
        checkOut: stay.checkIn, // Inverted!
        guests: 2,
        guestDetails: {
          firstName: "QA",
          lastName: "Inverted Dates",
          email: "qa.playwright+inverted@example.invalid",
          phone: "09170000031"
        },
        paymentMethod: "pay-at-hotel",
        source: "walk-in",
        status: "confirmed"
      }
    });

    expect(res.status(), "inverted checkIn/checkOut must be rejected with 400").toBe(400);
  });

  test("PW-RES-01 · in-flow hold API rejects malformed holdId and accepts valid UUIDv4 start + read", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Hold API contract runs once on desktop.");
    const stay = futureStay(120);

    await test.step("Rejects malformed holdId", async () => {
      const badRes = await request.post(`${API_BASE}/api/holds/start`, {
        headers: { "Content-Type": "application/json" },
        data: {
          holdId: "not-a-valid-uuid",
          reservationId: randomUUID(),
          roomType: "standard",
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          numNights: 1
        }
      });
      expect(badRes.status()).toBe(400);
    });

    await test.step("Accepts valid UUIDv4 hold start and allows read-back", async () => {
      const holdId = randomUUID();
      const startRes = await request.post(`${API_BASE}/api/holds/start`, {
        headers: { "Content-Type": "application/json" },
        data: {
          holdId,
          reservationId: randomUUID(),
          roomType: "standard",
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          numNights: 1
        }
      });
      expect([200, 201]).toContain(startRes.status());

      const readRes = await request.get(
        `${API_BASE}/api/holds/read?holdId=${encodeURIComponent(holdId)}`
      );
      expect(readRes.status()).toBe(200);
    });
  });

  test("PW-OPS-01 · foreign browser timezone (America/New_York) renders /book cleanly without date crashes", async ({
    browser
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Foreign timezone probe runs once on desktop.");
    const context = await browser.newContext({
      baseURL: ENV_CONFIG.guestBaseUrl,
      timezoneId: "America/New_York",
      viewport: { width: 1440, height: 900 }
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));

    try {
      const stay = futureStay(35);
      await page.goto(`/book?checkIn=${stay.checkIn}&checkOut=${stay.checkOut}&guests=2`, {
        waitUntil: "domcontentloaded"
      });
      await expect(page.locator("body")).toContainText(/room|check-in|select|guest/i, {
        timeout: 25_000
      });
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
