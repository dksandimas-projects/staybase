/**
 * Browser-Driven `/reports` Financial Reconciliation E2E Suite
 *
 * Closes the critical `AdminContext` `onSnapshot` hydration & MRB non-inflation
 * blind spot:
 *   - Seeds an isolated future date window (+145 days) with:
 *       1) A 2-room MRB (`totalPriceOverride: 4000`, paid ₱4,000) — must count
 *          as **₱4,000** revenue, NEVER ₱8,000 (N×-inflated).
 *       2) A cancelled booking (`totalPriceOverride: 1500`, retained ₱1,000) —
 *          must be **excluded** from room revenue.
 *   - Opens `/reports` in a real Admin browser, selects the exact Custom date
 *     range, and asserts the rendered `Total Revenue` KPI reconciles to ₱4,000
 *     with zero page errors.
 *
 * Uses `@example.invalid` guest emails (0 Resend credits) and cancels all
 * seeded bookings in `finally`.
 */

import { test, expect, staffLogin, openAdmin, requireIdentity, futureStay, listAvailableRooms } from "../support/qa";
import { adminIdentity } from "../support/env";
import {
  staffIdToken,
  createWalkinBooking,
  addBookingPayment,
  cancelBookingSafe
} from "../support/api";

function parsePesoValue(text: string): number {
  const m = text.replace(/,/g, "").match(/₱\s*(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : NaN;
}

test.describe("Reports Browser Financial Reconciliation (MRB Non-Inflation + Hydration) @p0 @write", () => {
  test("RPT-E2E-01 · /reports renders exact +₱4,000 revenue delta for 2-room MRB without N×-inflation and excludes cancelled booking", async ({
    page,
    request,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Reports reconciliation runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    // Pick a far-future 1-night window.
    const stay = futureStay(148);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, stay.checkOut);
    test.skip(rooms.length < 3, `Need at least 3 vacant rooms for RPT-E2E-01 (found ${rooms.length}).`);

    const [room1, room2, room3] = rooms;
    let mrbLeadId = "";
    let cancelledId = "";

    const readTotalRevenue = async (): Promise<number> => {
      const card = page
        .locator("div", { has: page.locator("span", { hasText: /^Total Revenue$/i }) })
        .filter({ hasText: /₱/ })
        .last();
      await expect(card).toBeVisible({ timeout: 20_000 });
      return parsePesoValue(await card.innerText());
    };

    try {
      // 1. Open /reports first and capture baseline Total Revenue for this exact date window.
      let baselineRevenue = 0;
      await test.step("Open /reports and capture baseline Total Revenue for target window", async () => {
        await staffLogin(page, admin);
        await openAdmin(page, "/reports");

        const customBtn = page.getByRole("button", { name: "Custom", exact: true });
        await expect(customBtn).toBeVisible({ timeout: 20_000 });
        await customBtn.click();

        await page.getByLabel("Start date").fill(stay.checkIn);
        await page.getByLabel("End date").fill(stay.checkOut);
        // Wait for Firestore snapshot hydration to settle
        await expect
          .poll(async () => Number.isFinite(await readTotalRevenue()), { timeout: 15_000 })
          .toBe(true);
        baselineRevenue = await readTotalRevenue();
      });

      // 2. Seed 2-room MRB (₱4,000 paid) + 1 cancelled booking (₱1,000 retained) with testRunId: "live"
      //    so /reports includes them in live revenue (and finally cancels them cleanly).
      await test.step("Seed 2-room MRB (₱4,000 paid) + 1 cancelled booking (₱1,000 retained)", async () => {
        const mrb = await createWalkinBooking(request, adminToken, {
          roomId: room1.id,
          rooms: [
            { roomId: room1.id, numAdults: 2, numChildren: 0, extraBedCount: 0 },
            { roomId: room2.id, numAdults: 2, numChildren: 0, extraBedCount: 0 }
          ],
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          guests: 4,
          numAdults: 4,
          numChildren: 0,
          totalPriceOverride: 4000,
          status: "confirmed",
          tag: "rpt-mrb",
          extraBody: { testRunId: "live" }
        });
        mrbLeadId = mrb.bookingId;

        await addBookingPayment(request, adminToken, {
          bookingId: mrbLeadId,
          amount: 4000,
          method: "cash",
          reference: "PW-RPT-MRB-4000"
        });

        const toCancel = await createWalkinBooking(request, adminToken, {
          roomId: room3.id,
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          totalPriceOverride: 1500,
          status: "confirmed",
          tag: "rpt-cancel",
          extraBody: { testRunId: "live" }
        });
        cancelledId = toCancel.bookingId;

        await addBookingPayment(request, adminToken, {
          bookingId: cancelledId,
          amount: 1000,
          method: "cash",
          reference: "PW-RPT-CAN-1000"
        });

        await cancelBookingSafe(request, adminToken, cancelledId, "reservation", "PW RPT-E2E-01 cancel exclusion test");
      });

      // 3. Assert live onSnapshot update on /reports equals baseline + ₱4,000 (no N×-inflation, cancelled excluded).
      await test.step("Verify /reports updates live via onSnapshot to baseline + ₱4,000", async () => {
        const expected = baselineRevenue + 4000;
        await expect
          .poll(async () => await readTotalRevenue(), {
            timeout: 25_000,
            message: `Total Revenue must equal baseline (${baselineRevenue}) + ₱4,000 = ₱${expected} (no 2× MRB inflation, cancelled excluded)`
          })
          .toBe(expected);

        expect(watcher.pageErrors).toEqual([]);
      });
    } finally {
      if (mrbLeadId) await cancelBookingSafe(request, adminToken, mrbLeadId, "reservation", "PW RPT-E2E-01 cleanup");
    }
  });
});
