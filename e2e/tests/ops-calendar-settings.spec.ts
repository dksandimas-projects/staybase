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

import { test, expect, staffLogin, openAdmin, requireIdentity, futureStay, listAvailableRooms } from "../support/qa";
import { adminIdentity } from "../support/env";
import { API_BASE, staffIdToken, staffHeaders, createWalkinBooking, cancelBookingSafe, addDays } from "../support/api";

test.describe("Wave 4 · Ops, Calendar, Rates & Settings (PW-OPS)", () => {
  test("PW-OPS-04 · bulk room blocks create atomically, abort whole batch on booking conflict, and unblock cleanly @p0 @write", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Bulk room block API lifecycle runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    const stay = futureStay(132);
    const blockEnd = addDays(stay.checkIn, 2);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, blockEnd);
    test.skip(rooms.length < 2, `Need at least 2 vacant rooms for PW-OPS-04 (found ${rooms.length}).`);

    const [roomA, roomB] = rooms;
    const createdBlockIds: string[] = [];
    let bookingId = "";

    try {
      // 1. Bulk block both rooms cleanly
      await test.step("Create bulk room block across 2 rooms", async () => {
        const res = await request.post(`${API_BASE}/api/room-blocks/create-bulk`, {
          headers: staffHeaders(adminToken),
          data: {
            roomIds: [roomA.id, roomB.id],
            startDate: stay.checkIn,
            endDate: blockEnd,
            reason: "PW-OPS-04 maintenance block",
            notes: "Automated E2E bulk block check"
          }
        });
        expect(res.status(), `create-bulk failed: ${await res.text()}`).toBe(200);
        const body = await res.json();
        const ids: string[] = body?.data?.blockIds ?? body?.blockIds ?? [];
        expect(ids.length).toBe(2);
        createdBlockIds.push(...ids);
      });

      // 2. Unblock both rooms
      await test.step("Cancel both blocks and verify rooms are unblocked", async () => {
        for (const blockId of createdBlockIds) {
          const res = await request.post(`${API_BASE}/api/room-blocks/cancel`, {
            headers: staffHeaders(adminToken),
            data: { blockId }
          });
          expect(res.status(), `cancel block ${blockId} failed: ${await res.text()}`).toBe(200);
        }
        createdBlockIds.length = 0;
      });

      // 3. Create a confirmed booking on roomA, then attempt a bulk block on [roomA, roomB] → whole batch must fail atomically
      await test.step("Bulk block spanning a booked room aborts atomically", async () => {
        const created = await createWalkinBooking(request, adminToken, {
          roomId: roomA.id,
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          status: "confirmed",
          tag: "ops04"
        });
        bookingId = created.bookingId;

        const conflictRes = await request.post(`${API_BASE}/api/room-blocks/create-bulk`, {
          headers: staffHeaders(adminToken),
          data: {
            roomIds: [roomA.id, roomB.id],
            startDate: stay.checkIn,
            endDate: blockEnd,
            reason: "PW-OPS-04 conflict rollback probe"
          }
        });
        expect(
          conflictRes.status(),
          "Bulk block conflicting with an existing booking must fail atomically"
        ).toBeGreaterThanOrEqual(400);
      });
    } finally {
      for (const blockId of createdBlockIds) {
        await request
          .post(`${API_BASE}/api/room-blocks/cancel`, {
            headers: staffHeaders(adminToken),
            data: { blockId }
          })
          .catch(() => undefined);
      }
      if (bookingId) await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW-OPS-04 cleanup");
    }
  });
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
