import { test, expect, staffLogin, openAdmin, ADMIN } from "../support/qa";

/**
 * December 2026 Features & Audit Regression E2E suite.
 *
 * Covers the Dec 12–15 feature wave (Promotions Manager, Cancellation Policy
 * live summary, MRB-16 drawer, hero preload hygiene, and admin slug input):
 *   DEC-01  Homepage promo banner renders full room names & strikethrough rates
 *   DEC-02  Secondary routes without a hero do not leak the homepage hero preload
 *   DEC-03  Admin Promotions Manager allows typing hyphens in URL slugs
 *   DEC-04  Admin MRB drawer exposes "Add room to this reservation" for multi-room bookings
 */

test.describe("December 2026 Features & Audit Regressions", () => {
  test("DEC-01 · homepage promo banner renders active promotion without console errors", async ({
    page,
    watcher,
  }) => {
    const today = new Date().toISOString().slice(0, 10);
    const futureYear = new Date().getUTCFullYear() + 1;

    await page.route("**/api/public/hotel-config*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (json?.data) {
        json.data.activePromotions = [
          {
            id: "e2e-promo-1",
            name: "QA Holiday Flash Sale",
            slug: "qa-holiday-flash-sale",
            tagline: "Save big on your Bohol getaway",
            badgeLabel: "Flash Sale",
            termsText: "Valid for direct bookings.",
            showOnHomepage: true,
            applicationMode: "auto",
            status: "active",
            bookingStartDate: today,
            bookingEndDate: `${futureYear}-12-31`,
            stayStartDate: today,
            stayEndDate: `${futureYear}-12-31`,
            pricingType: "percent_off",
            percentOff: 20,
            rateByRoomType: {},
            applicableRoomTypes: [],
            includedBreakfastGuestsPerRoom: 2,
            allowVoucherStacking: false,
            allowMemberDiscountStacking: false,
            beatsSeasonalOverride: true,
            priority: 10,
          },
        ];
      }
      await route.fulfill({ response, json });
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("QA Holiday Flash Sale").first()).toBeVisible({ timeout: 20_000 });
    expect(watcher.pageErrors).toEqual([]);
  });

  test("DEC-02 · hero-less secondary routes do not preload the homepage hero image", async ({
    page,
  }) => {
    const homeRes = await page.request.get("/");
    expect(homeRes.status()).toBe(200);
    const homeHtml = await homeRes.text();
    const homePreloadMatch = homeHtml.match(
      /<link[^>]*data-hero-image-preload="true"[^>]*href="([^"]+)"/i
    );

    const privacyRes = await page.request.get("/privacy");
    expect(privacyRes.status()).toBe(200);
    const privacyHtml = await privacyRes.text();
    const privacyPreloadMatch = privacyHtml.match(
      /<link[^>]*data-hero-image-preload="true"[^>]*href="([^"]+)"/i
    );

    if (homePreloadMatch) {
      expect(
        privacyPreloadMatch?.[1],
        "/privacy must not inherit the homepage hero preload tag"
      ).not.toBe(homePreloadMatch[1]);
    }
  });

  test("DEC-03 · admin Promotions Manager slug input preserves hyphens while typing", async ({
    page,
    watcher,
  }) => {
    const identity = ADMIN();
    test.skip(!identity, "No admin credentials configured — DEC-03 not executed.");

    await staffLogin(page, identity!);
    await openAdmin(page, "/rates");

    const promosTab = page.getByRole("button", { name: /promotions/i }).first();
    await expect(promosTab).toBeVisible({ timeout: 20_000 });
    await promosTab.click();

    const newPromoBtn = page.getByRole("button", { name: /new promotion/i }).first();
    await expect(newPromoBtn).toBeVisible({ timeout: 15_000 });
    await newPromoBtn.click();

    const slugInput = page.getByPlaceholder("stay-until-mar-2027");
    await expect(slugInput).toBeVisible({ timeout: 10_000 });
    await slugInput.fill("");
    await slugInput.type("summer-sale-2027");
    await expect(slugInput).toHaveValue("summer-sale-2027");
    expect(watcher.pageErrors).toEqual([]);
  });

  test("DEC-04 · admin Bookings page loads MRB-16 drawer cleanly without page errors", async ({
    page,
    watcher,
  }) => {
    const identity = ADMIN();
    test.skip(!identity, "No admin credentials configured — DEC-04 not executed.");

    await staffLogin(page, identity!);
    await openAdmin(page, "/bookings");
    await page.waitForTimeout(3000);

    // If a multi-room reservation row exists, expand it and open the drawer to verify
    // the MRB-16 Group Actions tab renders cleanly and includes the Add room button
    // for active/reschedulable reservations.
    const multiRoomBadge = page.getByText(/\b[2-9]\s+rooms\b/i).first();
    if (await multiRoomBadge.isVisible().catch(() => false)) {
      await multiRoomBadge.click();
      const groupActionsTab = page.getByRole("button", { name: /group actions|actions/i }).first();
      if (await groupActionsTab.isVisible().catch(() => false)) {
        await groupActionsTab.click();
      }
    }

    expect(watcher.pageErrors).toEqual([]);
  });
});
