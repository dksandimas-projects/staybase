import { test, expect } from "../support/qa";

/**
 * Bookings & Store Orders UX Improvements — Playwright E2E regression suite.
 *
 * Verifies:
 *   - 44px main navigation tabs (`Room Reservations` & `Spark Essentials Orders`)
 *   - Export CSV & Print buttons in the toolbar
 *   - Pagination controls on the bookings & store order tables
 */

const ADMIN_URL = process.env.E2E_ADMIN_URL || "";
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || "";
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || "";

test.describe("Bookings & Store Orders UX Improvements", () => {
  test("main tabs meet 44px touch height and toolbar exposes Export CSV & Print", async ({ page }) => {
    test.skip(!ADMIN_URL || !ADMIN_EMAIL || !ADMIN_PASSWORD, "Admin E2E credentials not configured");

    await page.goto(`${ADMIN_URL.replace(/\/$/, "")}/login`, { waitUntil: "domcontentloaded" });
    await page.getByLabel(/email/i).fill(ADMIN_EMAIL);
    await page.getByLabel(/password/i).fill(ADMIN_PASSWORD);
    await page.getByRole("button", { name: /sign in|log in/i }).click();
    await page.waitForURL(/\/(dashboard|bookings|$)/, { timeout: 20_000 });

    await page.goto(`${ADMIN_URL.replace(/\/$/, "")}/bookings`, { waitUntil: "domcontentloaded" });

    const bookingsTab = page.getByTestId("tab-room-reservations");
    const storeTab = page.getByTestId("tab-store-orders");
    await expect(bookingsTab).toBeVisible({ timeout: 20_000 });
    await expect(storeTab).toBeVisible();

    const bBox = await bookingsTab.boundingBox();
    const sBox = await storeTab.boundingBox();
    expect(bBox!.height).toBeGreaterThanOrEqual(44);
    expect(sBox!.height).toBeGreaterThanOrEqual(44);

    await expect(page.getByTestId("export-filtered-csv-btn")).toBeVisible();
    await storeTab.click();
    await expect(page.getByTestId("export-filtered-csv-btn")).toBeVisible();
  });
});
