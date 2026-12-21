/**
 * Online Guest Booking Flows (`/book` Steps 1–5) E2E Suite
 *
 * Covers real guest-facing online booking journeys from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-BK-01  Single-room online booking (Pay at Hotel) → confirmation ref → `/my-booking` lookup
 *   - PW-MRB-01 2-room online Multi-Room Booking (MRB) → confirmation ref → Admin `MRB-16` stacked drawer
 *
 * Requires staging `botProtectionMode: "disabled"` (guarded by `requireBotGateOff()`).
 * Uses `@example.invalid` guest emails (0 Resend credits) and cancels created
 * bookings in `finally` so staging room inventory is always restored.
 */

import { writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, staffLogin, openAdmin, requireIdentity } from "../support/qa";
import { ENV_CONFIG, adminIdentity } from "../support/env";
import { requireBotGateOff } from "../support/bot-mode";
import { adminIdToken, createBookingViaBrowser, pickFreeStay } from "../support/guest-write";

const API_BASE = ENV_CONFIG.guestBaseUrl.replace(/\/$/, "");

/** Minimal valid 1×1 PNG written to OS tmpdir for GCash payment proof uploads. */
function ensureDummyProofPng(): string {
  const filePath = join(tmpdir(), "pw-qa-dummy-proof.png");
  if (!existsSync(filePath)) {
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=";
    writeFileSync(filePath, Buffer.from(pngBase64, "base64"));
  }
  return filePath;
}

async function cancelBookingById(
  request: any,
  idToken: string,
  bookingId: string,
  scope: "room" | "reservation" = "reservation"
) {
  if (!bookingId) return;
  await request
    .post(`${API_BASE}/api/bookings/cancel`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      data: {
        bookingId,
        reason: "Playwright online-booking QA cleanup",
        scope
      }
    })
    .catch(() => undefined);
}

test.describe("Online Guest Bookings (/book Steps 1–5)", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Online booking write flows run once on desktop.");
    await requireBotGateOff(API_BASE, "online guest booking flows");
  });

  test("PW-BK-01 · guest completes 5-step online single-room booking (GCash proof) and finds it on /my-booking", async ({
    page,
    request,
    watcher
  }) => {
    const admin = adminIdentity();
    const idToken = admin ? await adminIdToken(admin.email, admin.password) : null;
    const stay = await pickFreeStay(130);
    const guestEmail = "qa.playwright+online-single@example.invalid";
    const proofFile = ensureDummyProofPng();

    let createdBookingId = "";
    try {
      const result = await test.step("Walk /book Steps 1–5 and submit online booking", async () => {
        return createBookingViaBrowser(page, {
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          paymentMethod: "gcash",
          proofFile,
          email: guestEmail,
          firstName: "QA",
          lastName: "Online Single"
        });
      });

      expect(result.createStatus).toBe(200);
      expect(result.bookingRef).toMatch(/^SI-/);
      expect(result.reservationRef).toBeTruthy();
      createdBookingId = String(result.createBody?.data?.bookingId || "");

      await test.step("Verify booking is retrievable on /my-booking with ref + email", async () => {
        await page.goto("/my-booking", { waitUntil: "domcontentloaded" });
        const refInput = page.locator('input[placeholder*="SI-" i], input[name*="ref" i]').first();
        const emailInput = page.locator('input[type="email"]').first();
        await expect(refInput).toBeVisible({ timeout: 15_000 });
        await refInput.fill(result.bookingRef);
        await emailInput.fill(guestEmail);
        await page.getByRole("button", { name: /find|look up|search/i }).first().click();

        await expect(page.locator("body")).toContainText(result.bookingRef, { timeout: 20_000 });
      });

      expect(watcher.pageErrors).toEqual([]);
    } finally {
      if (createdBookingId && idToken) {
        await cancelBookingById(request, idToken, createdBookingId, "room");
      }
    }
  });

  test("PW-MRB-01 · guest completes 5-step online 2-room MRB and Admin MRB-16 drawer renders group folio", async ({
    page,
    request,
    watcher
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);
    const stay = await pickFreeStay(140);
    const guestEmail = "qa.playwright+online-mrb@example.invalid";

    let createdBookingId = "";
    let reservationRef = "";

    try {
      await test.step("Step 1 · select 2 rooms (Standard Double + Standard Twin) for 4 adults", async () => {
        await page.goto(
          `/book?checkIn=${stay.checkIn}&checkOut=${stay.checkOut}&adults=4&children=0`,
          { waitUntil: "domcontentloaded" }
        );
        const stdDouble = page.getByTestId("select-room-standard-double");
        const stdTwin = page.getByTestId("select-room-standard-twin");
        await expect(stdDouble, "Standard Double card must be visible").toBeVisible({ timeout: 25_000 });
        await expect(stdTwin, "Standard Twin card must be visible").toBeVisible({ timeout: 25_000 });

        await stdDouble.click();
        await page.waitForTimeout(400);
        await stdTwin.click();
        await page.waitForTimeout(600);

        await page.getByRole("link", { name: /continue to add-ons/i }).first().click();
        await page.waitForTimeout(1000);
      });

      await test.step("Steps 2–5 · continue add-ons, fill guest details + consent, place Pay-at-Hotel MRB", async () => {
        const toGuestDetails = page.getByTestId("booking-addons-continue-primary");
        await expect(toGuestDetails).toBeVisible({ timeout: 20_000 });
        await toGuestDetails.click();
        await page.waitForTimeout(1200);

        await expect(page.locator('input[name="firstName"]')).toBeVisible({ timeout: 20_000 });
        await page.locator('input[name="firstName"]').fill("QA");
        await page.locator('input[name="lastName"]').fill("Online MRB");
        await page.locator('input[name="email"]').fill(guestEmail);
        await page.locator('input[name="phone"]').fill("09171234568");

        const consent = page.locator("#consentStep2");
        for (let i = 0; i < 6; i++) {
          if (await consent.isChecked()) break;
          await consent.click({ force: true }).catch(() => {});
          await page.waitForTimeout(300);
        }
        await expect(consent).toBeChecked({ timeout: 10_000 });

        await page.getByRole("link", { name: /continue to review/i }).first().click();
        await page.waitForTimeout(1500);

        await page.locator('input[name="paymentProofFile"]').setInputFiles(ensureDummyProofPng());
        await expect(page.getByText(/receipt upload failed/i)).toHaveCount(0, { timeout: 30_000 });
        await page.waitForTimeout(1500);

        const confirm = page.getByRole("button", { name: /place booking/i });
        await expect(confirm).toBeEnabled({ timeout: 20_000 });

        const responsePromise = page.waitForResponse(
          (r) => r.url().includes("/api/bookings/create") && r.request().method() === "POST",
          { timeout: 45_000 }
        );
        await confirm.click();
        const response = await responsePromise;
        expect(response.status(), `online MRB create failed: ${await response.text()}`).toBe(200);
        const body: any = await response.json();
        createdBookingId = String(body?.data?.bookingId || "");

        await expect(page.getByTestId("booking-reference")).toBeVisible({ timeout: 30_000 });
        reservationRef = (await page.locator("#booking-reference-value").innerText()).trim();
        expect(reservationRef).toBeTruthy();
      });

      await test.step("Verify online MRB renders in Admin MRB-16 stacked drawer", async () => {
        await staffLogin(page, admin);
        await openAdmin(page, `/bookings?reservationRef=${encodeURIComponent(reservationRef)}`);
        const drawer = page.getByRole("dialog").first();
        await expect(drawer).toBeVisible({ timeout: 25_000 });
        await expect(drawer.getByTestId("reservation-strip-money")).toBeVisible({ timeout: 15_000 });
        await expect(drawer).toContainText(/2 rooms/i);
      });

      expect(watcher.pageErrors).toEqual([]);
    } finally {
      if (createdBookingId) {
        await cancelBookingById(request, idToken, createdBookingId, "reservation");
      }
    }
  });
});
