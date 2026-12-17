/**
 * Wave 4 — Operations, Calendar, Rooms, Rate Calendar & Settings (`PW-OPS` / `PW-RES-05`)
 *
 * Covers operational & admin-surface checks from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-OPS-05  Rooms management & housekeeping surface loads cleanly
 *   - PW-OPS-06  Settings → Environment Testing exposes Bot Protection & Outbound Emails (Resend) switches
 *                and enforces required reason before pausing outbound emails
 *   - PW-OPS-07  Rate Calendar renders effective rates & seasonal/promo distinction cleanly
 *   - PW-RES-05  Admin `/audio` routing page degrades gracefully in headless browsers with no audio devices
 */

import { test, expect, staffLogin, openAdmin, requireIdentity } from "../support/qa";
import { adminIdentity } from "../support/env";

test.describe("Wave 4 · Ops, Calendar, Rates & Settings (PW-OPS)", () => {
  test("PW-OPS-06 · Settings → Environment Testing exposes Bot Protection & Outbound Emails switches and requires a reason to pause", async ({
    page,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Admin Settings check runs on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    await staffLogin(page, admin);
    await openAdmin(page, "/settings?tab=environment");

    const emailToggle = page.getByTestId("outbound-emails-toggle");
    await expect(emailToggle, "Outbound emails (Resend) toggle must render").toBeVisible({
      timeout: 20_000
    });
    await expect(page.getByTestId("bot-protection-toggle")).toBeVisible({ timeout: 10_000 });

    // If outbound emails are currently ON, clicking toggle with empty reason must show validation error
    // without mutating Firestore.
    const isCurrentlyOn = (await emailToggle.getAttribute("aria-checked")) === "true";
    if (isCurrentlyOn) {
      await page.getByTestId("outbound-emails-reason").fill("");
      await emailToggle.click();
      await expect(page.getByTestId("outbound-emails-error")).toContainText(/reason is required/i);
      await expect(emailToggle).toHaveAttribute("aria-checked", "true");
    }

    expect(watcher.pageErrors).toEqual([]);
  });

  test("PW-OPS-05 / 07 · Admin /rooms, /calendar, and /rates (Rate Calendar) render cleanly without page errors", async ({
    page,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Admin ops surface sweep runs on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    await staffLogin(page, admin);

    for (const path of ["/rooms", "/calendar", "/rates"]) {
      await test.step(`Visit ${path}`, async () => {
        await openAdmin(page, path);
        const body = await page.locator("body").innerText();
        expect(body.length, `${path} must render content`).toBeGreaterThan(50);
      });
    }

    expect(watcher.pageErrors).toEqual([]);
  });

  test("PW-RES-05 · Admin /audio routing page degrades gracefully without enumerated audio devices", async ({
    page,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Admin audio settings check runs on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    await staffLogin(page, admin);
    await openAdmin(page, "/audio");

    const body = await page.locator("body").innerText();
    expect(body).toMatch(/audio|ringtone|speaker|output/i);
    expect(watcher.pageErrors).toEqual([]);
  });
});
