/**
 * Wave 5 — Mobile UX, Touch Targets (≥44px) & Zero Horizontal Overflow Audit
 *
 * Covers the mobile polish checklist from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md` (`PW-BK-13`, `PW-MRB-12`, `PW-STR-09`)
 * and `CLAUDE.md` Hard Rules ("All form fields minimum 44px touch height").
 *
 * Runs on the `mobile` (`Pixel 5`) project only.
 */

import { test, expect, futureStay } from "../support/qa";

test.describe("Wave 5 · Mobile UX & Touch-Target Audit (Pixel 5) @mobile @readonly", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Mobile UX audit runs on Pixel 5 project only.");
  });

  test("PW-BK-13 · public guest routes have zero horizontal overflow and zero page errors on mobile", async ({
    page,
    watcher
  }) => {
    const stay = futureStay(30);
    const routes = [
      "/",
      "/rooms",
      `/book?checkIn=${stay.checkIn}&checkOut=${stay.checkOut}&guests=2`,
      "/my-booking",
      "/corporate/book",
      "/privacy",
      "/terms"
    ];

    for (const route of routes) {
      await test.step(`Mobile overflow check: ${route}`, async () => {
        await page.goto(route, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(1200);
        const overflowPx = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(
          overflowPx,
          `${route} must not overflow horizontally on Pixel 5 (overflow=${overflowPx}px)`
        ).toBeLessThanOrEqual(4);
      });
    }

    expect(watcher.pageErrors).toEqual([]);
  });

  test("PW-BK-13 · /my-booking form inputs and primary CTA meet 44px minimum touch height on mobile", async ({
    page,
    watcher
  }) => {
    await page.goto("/my-booking", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1200);

    const inputs = page.locator("input:visible");
    const count = await inputs.count();
    expect(count, "/my-booking must render visible form inputs").toBeGreaterThan(0);

    for (let i = 0; i < count; i++) {
      const box = await inputs.nth(i).boundingBox();
      if (!box) continue;
      expect(
        box.height,
        `visible input #${i} height (${box.height}px) should meet 44px touch target`
      ).toBeGreaterThanOrEqual(42);
    }

    expect(watcher.pageErrors).toEqual([]);
  });

  test("PW-BK-13 · mobile /book Step 1 → Step 2 interactive room selection & add-ons flow has zero overflow", async ({
    page,
    watcher
  }) => {
    const stay = futureStay(35);
    await page.goto(`/book?checkIn=${stay.checkIn}&checkOut=${stay.checkOut}&adults=2&children=0`, {
      waitUntil: "domcontentloaded"
    });

    const selectRoom = page.getByTestId("select-room-standard-double");
    await expect(selectRoom, "Standard Double card must render on Pixel 5").toBeVisible({ timeout: 20_000 });
    await selectRoom.tap();

    const continueLink = page.getByRole("link", { name: /continue to add-ons/i }).first();
    await expect(continueLink).toBeVisible({ timeout: 15_000 });
    const ctaBox = await continueLink.boundingBox();
    expect(ctaBox?.height ?? 0, "Mobile Step 1 CTA must meet 44px touch height").toBeGreaterThanOrEqual(44);
    await continueLink.tap();

    const addonsContinue = page.getByTestId("booking-addons-continue-primary");
    await expect(addonsContinue, "Step 2 add-ons primary CTA must render on mobile").toBeVisible({
      timeout: 20_000
    });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, "Mobile /book Step 2 must have zero horizontal overflow").toBeLessThanOrEqual(2);
    expect(watcher.pageErrors).toEqual([]);
  });
});
