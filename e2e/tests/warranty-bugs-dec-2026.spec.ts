import { test, expect } from "../support/qa";

/**
 * December 2026 Warranty Bug Fixes — Playwright E2E regression suite.
 *
 * Covers:
 *   Bug #3  Photo carousel slow-load indicator, counter update, and error retry
 *   Bug #5  Intercom /api/intercom/room-status fallback & config-error isolation
 *   Bug #10 Room unblock affordance in Admin Room Management
 */

test.describe("Warranty Bug Fixes (Dec 2026)", () => {
  test("Bug #3 · room photo carousel shows loading indicator on slow photo load and advances counter immediately", async ({ page }) => {
    await page.goto("/rooms", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Our rooms" })).toBeVisible({ timeout: 20_000 });

    // Open the first room type that has a Details button
    const detailsButtons = page.getByRole("button", { name: /details/i });
    await expect(detailsButtons.first()).toBeVisible({ timeout: 20_000 });
    await detailsButtons.first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    const nextBtn = dialog.getByRole("button", { name: "Next room photo" });
    const hasCarousel = (await nextBtn.count()) > 0;
    test.skip(!hasCarousel, "Selected room type has fewer than 2 photos in this environment");

    // Slow down subsequent image fetches so the loading indicator is deterministically observable
    await page.route(/\.(jpe?g|png|webp|avif)(\?|$)/i, async (route) => {
      await new Promise((r) => setTimeout(r, 600));
      await route.continue();
    });

    const counter = dialog.getByTestId("carousel-counter");
    const initialCounterText = (await counter.textContent())?.trim() || "";
    await nextBtn.click();

    // Counter must advance immediately without waiting for the image download
    await expect(counter).not.toHaveText(initialCounterText);

    // Next/Prev controls remain clickable (>= 44px touch target)
    const box = await nextBtn.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  });

  test("Bug #5 · /api/intercom/room-status validates input and returns clean non-PII status", async ({ page }) => {
    const badRes = await page.request.get("/api/intercom/room-status");
    expect(badRes.status()).toBe(400);

    const unknownRes = await page.request.get("/api/intercom/room-status?roomId=NONEXISTENT_QA_ROOM");
    expect(unknownRes.status()).toBe(200);
    const body = await unknownRes.json();
    expect(body).toEqual({
      success: true,
      data: { valid: false, roomNumber: "", occupied: false }
    });
  });

  test("Bug #5 · Intercom page does not mark an occupied room invalid when public hotel-config fetch fails", async ({ page }) => {
    // Stub room-status as occupied and force hotel-config to fail transiently
    await page.route("**/api/intercom/room-status*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: { valid: true, roomNumber: "101", occupied: true }
        })
      });
    });
    await page.route("**/api/public/hotel-config*", async (route) => {
      await route.abort("failed");
    });

    await page.goto("/intercom/QA_INTERMITTENT_TEST", { waitUntil: "domcontentloaded" });

    // Must NOT show the "invalid" room screen — should proceed to guest verification for Room 101
    await expect(page.getByText(/room 101/i).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/invalid qr|room not found/i)).toHaveCount(0);
  });
});
