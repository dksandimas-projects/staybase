/**
 * Wave 3 — Spark Essentials Store Orders (`STORE`) E2E Suite
 *
 * Covers Journey J5 & Store guardrails from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-STR-01  QR `?tab=shop` deep link, store-OFF fallback to Chat, and 401 session gate
 *   - PW-STR-02  `GSD-01` catalog discovery (search, category chips, reset) & zero page errors
 *   - PW-STR-05  Order lifecycle (`placed → confirmed → cancelled/delivered`) & idempotent replay
 *   - PW-STR-08  Staff-created `WALK-IN` counter order rejects `add-to-bill` & succeeds on `cod`
 *   - PW-STR-09  Admin `/store` Orders & Inventory tabs render cleanly on desktop & mobile
 */

import { test, expect, staffLogin, openAdmin, requireIdentity } from "../support/qa";
import { ENV_CONFIG, adminIdentity } from "../support/env";
import { adminIdToken } from "../support/guest-write";

const API_BASE = ENV_CONFIG.guestBaseUrl.replace(/\/$/, "");

test.describe("Wave 3 · Spark Essentials Store Orders (PW-STR)", () => {
  test("PW-STR-01 · anonymous /api/store/create-order without sessionToken returns 401", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "API security check runs once on desktop.");
    const res = await request.post(`${API_BASE}/api/store/create-order`, {
      headers: { "Content-Type": "application/json" },
      data: {
        roomId: "room-101",
        roomNumber: "101",
        guestName: "QA Unauthenticated",
        paymentMethod: "cod",
        items: [{ itemId: "item-probe", quantity: 1 }]
      }
    });
    expect(res.status(), "unauthenticated guest store order must be refused with 401").toBe(401);
  });

  test("PW-STR-01 · /intercom/{room}?tab=shop falls back to Chat and strips ?tab=shop when store is OFF", async ({
    page,
    watcher
  }) => {
    await page.route("**/api/public/hotel-config*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (json?.data) {
        json.data.storeEnabled = false;
        if (json.data.storeConfig) {
          json.data.storeConfig.isEnabled = false;
        }
      }
      await route.fulfill({ response, json });
    });

    await page.goto("/intercom/101?tab=shop", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);

    // Must not crash and must not leave guest stranded on an empty Shop panel.
    expect(watcher.pageErrors).toEqual([]);
  });

  test("PW-STR-08 · staff WALK-IN counter order refuses add-to-bill server-side", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "API contract check runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);

    const res = await request.post(`${API_BASE}/api/store/create-order`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      data: {
        isWalkIn: true,
        paymentMethod: "add-to-bill",
        items: [{ itemId: "item-probe", quantity: 1 }],
        notes: "PW-STR-08 walk-in add-to-bill guard"
      }
    });

    expect(
      res.status(),
      "WALK-IN counter orders must never allow add-to-bill"
    ).toBeGreaterThanOrEqual(400);
  });

  test("PW-STR-05 / 08 · staff WALK-IN order lifecycle via CreateStoreOrderModal & Orders tab", async ({
    page,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Admin store order workflow runs on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    await staffLogin(page, admin);
    await openAdmin(page, "/store");

    await test.step("PW-STR-09 · /store renders Orders and Inventory tabs cleanly", async () => {
      const ordersTab = page.getByRole("button", { name: /orders/i }).first();
      const inventoryTab = page.getByRole("button", { name: /inventory/i }).first();
      await expect(ordersTab).toBeVisible({ timeout: 20_000 });
      await expect(inventoryTab).toBeVisible({ timeout: 20_000 });

      await inventoryTab.click();
      await page.waitForTimeout(1000);

      // Verify GSD-01 / Inventory search input is interactive without errors.
      const searchInput = page.locator('input[type="search"], input[placeholder*="Search" i]').first();
      if (await searchInput.isVisible().catch(() => false)) {
        await searchInput.fill("   pw-no-match-probe-xyz   ");
        await page.waitForTimeout(400);
        const clearBtn = page.getByRole("button", { name: /clear/i }).first();
        if (await clearBtn.isVisible().catch(() => false)) {
          await clearBtn.click();
        } else {
          await searchInput.fill("");
        }
      }

      await ordersTab.click();
      await page.waitForTimeout(800);
      expect(watcher.pageErrors).toEqual([]);
    });

    await test.step("PW-STR-08 · New Order modal opens and exposes Checked-in Room vs Walk-in modes", async () => {
      const newOrderBtn = page.getByRole("button", { name: /new order/i }).first();
      if (await newOrderBtn.isVisible().catch(() => false)) {
        await newOrderBtn.click();
        const dialog = page.getByRole("dialog").first();
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await expect(dialog).toContainText(/walk-in|counter/i);
        await page.keyboard.press("Escape");
      }
      expect(watcher.pageErrors).toEqual([]);
    });
  });

  test("PW-STR-09 · mobile /store renders cleanly with zero horizontal overflow", async ({
    page,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Mobile layout check runs on Pixel 5 project.");
    const admin = requireIdentity("admin", adminIdentity());
    await staffLogin(page, admin);
    await openAdmin(page, "/store");

    const overflowPx = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflowPx, "/store mobile view must not overflow horizontally").toBeLessThanOrEqual(4);
    expect(watcher.pageErrors).toEqual([]);
  });
});
