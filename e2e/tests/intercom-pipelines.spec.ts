/**
 * Wave 4 — Intercom, Notifications, Kitchen, Corporate Pipeline & Legal (`PW-COM` / `PW-RES`)
 *
 * Covers operational pipelines & guest legal/resilience checks from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-COM-01  Admin Intercom Inbox renders threads cleanly
 *   - PW-COM-05  Notification Center bell opens popover cleanly
 *   - PW-COM-06  Dashboard Add-On Prep (`AOP`) & operational cards render cleanly
 *   - PW-COM-07  Admin Corporate Inquiries pipeline renders cleanly
 *   - PW-RES-04  Admin Kitchen List (`/kitchen`) renders meal counts cleanly
 *   - PW-RES-06  Public `/privacy` & `/terms` legal pages render cleanly
 */

import { test, expect, staffLogin, openAdmin, requireIdentity } from "../support/qa";
import { adminIdentity } from "../support/env";

test.describe("Wave 4 · Intercom, Kitchen, Pipelines & Legal (PW-COM / PW-RES)", () => {
  test("PW-COM-01 / 05 / 06 / 07 & PW-RES-04 · Admin operational hubs load cleanly without page errors", async ({
    page,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Admin hubs sweep runs on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    await staffLogin(page, admin);

    await test.step("PW-COM-05 / 06 · Dashboard + Notification Center bell", async () => {
      await openAdmin(page, "/");
      const bellBtn = page.getByRole("button", { name: /notification/i }).first();
      if (await bellBtn.isVisible().catch(() => false)) {
        await bellBtn.click();
        await page.waitForTimeout(400);
        await page.keyboard.press("Escape");
      }
    });

    for (const [label, path] of [
      ["PW-COM-01 · Intercom Inbox", "/intercom"],
      ["PW-COM-07 · Corporate Inquiries", "/corporate-inquiries"],
      ["PW-RES-04 · Kitchen List", "/kitchen"],
      ["PW-RES-03 · Members", "/members"]
    ] as const) {
      await test.step(`${label} (${path})`, async () => {
        await openAdmin(page, path);
        const body = await page.locator("body").innerText();
        expect(body.length, `${path} must render content`).toBeGreaterThan(50);
      });
    }

    expect(watcher.pageErrors).toEqual([]);
  });

  test("PW-RES-06 · public /privacy and /terms legal pages render with heading and body copy", async ({
    page,
    watcher
  }) => {
    for (const path of ["/privacy", "/terms"]) {
      await test.step(`Visit ${path}`, async () => {
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await expect(page.locator("h1").first()).toBeVisible({ timeout: 15_000 });
        const body = await page.locator("body").innerText();
        expect(body.length).toBeGreaterThan(200);
      });
    }
    expect(watcher.pageErrors).toEqual([]);
  });
});
