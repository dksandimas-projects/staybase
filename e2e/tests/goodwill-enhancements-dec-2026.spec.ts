import { test, expect } from "../support/qa";

/**
 * December 2026 Complimentary Enhancements & Marketing Bonuses — Playwright E2E suite.
 *
 * Covers:
 *   Item #8   Booking page room photo renders in landscape aspect ratio on desktop
 *   Item #9   Messenger icon renders beside Facebook in Footer & Contact Us when configured
 *   Bonus A   Social Share Readiness (og:image points to /og-image.png)
 *   Bonus B   AI Search Readiness (/llms.txt serves 200 OK with Spark Inn Bohol details)
 */

test.describe("Complimentary Enhancements & Marketing Bonuses (Dec 2026) @readonly", () => {
  test("Item #8 · booking page room photos render in landscape layout on desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/book", { waitUntil: "domcontentloaded" });

    const photoBox = page.getByTestId("booking-room-photo").first();
    await expect(photoBox).toBeVisible({ timeout: 20_000 });
    const box = await photoBox.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.width, "Booking room photo container must be wider than it is tall (landscape)").toBeGreaterThan(box!.height);
  });

  test("Item #9 · Messenger icon appears beside Facebook in Footer and Contact Us when configured", async ({ page }) => {
    await page.route("**/api/public/hotel-config*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (json?.data) {
        json.data.facebookUrl = json.data.facebookUrl || "https://www.facebook.com/sparkinnbohol";
        json.data.messengerUrl = "https://m.me/sparkinnbohol";
      }
      await route.fulfill({ response, json });
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const footerMessenger = page.getByTestId("footer-messenger-link");
    await expect(footerMessenger).toBeVisible({ timeout: 15_000 });
    await expect(footerMessenger).toHaveAttribute("href", "https://m.me/sparkinnbohol");

    await page.goto("/contact", { waitUntil: "domcontentloaded" });
    const contactMessenger = page.getByTestId("contact-messenger-link");
    await expect(contactMessenger).toBeVisible({ timeout: 15_000 });
    await expect(contactMessenger).toHaveAttribute("href", "https://m.me/sparkinnbohol");
  });

  test("Bonus A · Open Graph meta tags point to /og-image.png", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const ogImage = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(ogImage).toContain("/og-image.png");
  });

  test("Bonus B · /llms.txt is publicly reachable with Spark Inn Bohol details", async ({ page }) => {
    const res = await page.request.get("/llms.txt");
    expect(res.status()).toBe(200);
    const text = await res.text();
    expect(text).toContain("Spark Inn Bohol");
    expect(text).toContain("https://www.sparkinnbohol.com/book");
  });
});
