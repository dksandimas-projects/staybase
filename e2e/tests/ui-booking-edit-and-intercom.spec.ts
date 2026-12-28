/**
 * Browser-Driven UI Wiring & Real-Time `onSnapshot` E2E Suite
 *
 * Proves that React modals, form submissions, and live Firestore `onSnapshot`
 * listeners work end-to-end (catching UI-to-API drift that API-only tests miss):
 *   - UI-BE-01  Admin opens real `BookingEditModal` from drawer (`Actions & Emails`),
 *               updates Guest Name + Rate Override + Reason, submits, and sees
 *               live drawer & Firestore update.
 *   - UI-IC-01  Checked-in guest verifies last name on `/intercom/{roomNumber}`,
 *               sends a live chat message → Admin sees it in `/intercom` via
 *               real-time `onSnapshot` → Admin replies → Guest receives reply
 *               live without reloading.
 */

import { test, expect, staffLogin, openAdmin, requireIdentity, futureStay, listAvailableRooms } from "../support/qa";
import { adminIdentity, ENV_CONFIG } from "../support/env";
import {
  staffIdToken,
  createWalkinBooking,
  cancelBookingSafe,
  getFirestoreDoc,
  randomId
} from "../support/api";

test.describe("Browser UI Wiring & Real-Time Intercom Round-Trip @p0 @write", () => {
  test("UI-BE-01 · Admin BookingEditModal submits live guest-name & rate-override edit and reconciles drawer + Firestore", async ({
    page,
    request,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Admin BookingEditModal UI test runs on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    const stay = futureStay(152);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, stay.checkOut);
    test.skip(rooms.length < 1, "No vacant room available for UI-BE-01.");

    let bookingId = "";
    try {
      const created = await createWalkinBooking(request, adminToken, {
        roomId: rooms[0].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        totalPriceOverride: 2100,
        status: "confirmed",
        tag: "uibe01"
      });
      bookingId = created.bookingId;

      await staffLogin(page, admin);
      await openAdmin(page, `/bookings?bookingId=${encodeURIComponent(bookingId)}`);

      // Switch to the Actions & Emails drawer tab so `edit-booking-button` is visible.
      const actionsTab = page.getByRole("tab", { name: /actions/i }).or(page.getByRole("button", { name: /actions\s*&\s*emails/i })).first();
      await expect(actionsTab, "Actions & Emails drawer tab must be visible").toBeVisible({ timeout: 25_000 });
      await actionsTab.click();

      const editBtn = page.getByTestId("edit-booking-button");
      await expect(editBtn, "Edit Booking / Override Rate button must be visible in Actions tab").toBeVisible({
        timeout: 15_000
      });
      await editBtn.click();

      const modalForm = page.locator("#booking-edit-modal-form");
      await expect(modalForm, "BookingEditModal form must open").toBeVisible({ timeout: 15_000 });

      await modalForm.getByLabel("Guest Name").fill("QA Modal Edited");
      await modalForm.getByLabel(/Room Total \/ Rate Override/i).fill("2650");
      await modalForm.getByLabel(/Reason for Edit/i).fill("PW UI-BE-01 live modal verification");

      const applyBtn = page.getByRole("button", { name: /^Apply Edit$/i });
      await expect(applyBtn).toBeEnabled({ timeout: 10_000 });

      const editResponsePromise = page.waitForResponse(
        (r) => r.url().includes("/api/bookings/edit-request") && r.request().method() === "POST",
        { timeout: 30_000 }
      );
      await applyBtn.click();
      const editRes = await editResponsePromise;
      expect(editRes.status(), `BookingEditModal POST failed: ${await editRes.text()}`).toBe(200);

      // Modal closes on success and drawer reflects the live updated values.
      await expect(modalForm).toBeHidden({ timeout: 15_000 });
      await expect(page.locator("body")).toContainText("QA Modal Edited", { timeout: 15_000 });

      const updatedDoc = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
      expect(updatedDoc?.guestName).toBe("QA Modal Edited");
      expect(Number(updatedDoc?.totalPrice)).toBe(2650);
      expect(watcher.pageErrors).toEqual([]);
    } finally {
      if (bookingId) await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW UI-BE-01 cleanup");
    }
  });

  test("UI-IC-01 · Guest Intercom chat and Admin Inbox exchange real-time messages without page reload", async ({
    browser,
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Dual-context Intercom round-trip runs on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    // Checked-in stay covering today so Intercom recognizes the room as actively occupied.
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const rooms = await listAvailableRooms(request, adminToken, today, tomorrow);
    test.skip(rooms.length < 1, "No vacant room available today for UI-IC-01 checked-in Intercom test.");

    const room = rooms[0];
    const guestLastName = "IntercomQA";
    const uniqueToken = randomId("ping", 6);
    const guestMsg = `PW guest ping ${uniqueToken}`;
    const staffReply = `PW desk pong ${uniqueToken}`;

    let bookingId = "";
    const guestContext = await browser.newContext({ baseURL: ENV_CONFIG.guestBaseUrl, serviceWorkers: "block" });
    const adminContext = await browser.newContext({ baseURL: ENV_CONFIG.adminBaseUrl, serviceWorkers: "block" });
    const guestPage = await guestContext.newPage();
    const adminPage = await adminContext.newPage();

    try {
      const created = await createWalkinBooking(request, adminToken, {
        roomId: room.id,
        checkIn: today,
        checkOut: tomorrow,
        status: "checked-in",
        tag: "uiic01",
        extraBody: {
          guestDetails: {
            firstName: "QA",
            lastName: guestLastName,
            email: `qa.playwright+uiic01-${uniqueToken.toLowerCase()}@example.invalid`,
            phone: "09170000088"
          }
        }
      });
      bookingId = created.bookingId;

      // 1. Guest opens /intercom/{roomNumber}, verifies last name, and sends a message.
      await test.step("Guest verifies last name on /intercom and sends live message", async () => {
        await guestPage.goto(`/intercom/${encodeURIComponent(room.roomNumber)}`, {
          waitUntil: "domcontentloaded"
        });

        const lastNameInput = guestPage.getByPlaceholder("e.g. Santos");
        await expect(lastNameInput, "Guest verification prompt must render for occupied room").toBeVisible({
          timeout: 25_000
        });
        await lastNameInput.fill(guestLastName);
        await guestPage.getByRole("button", { name: /verify|continue|start/i }).first().click();

        // Wait for the verification modal to dismiss before typing into the chat input.
        await expect(lastNameInput, "Guest verification prompt must close after verifying").toBeHidden({
          timeout: 25_000
        });

        const chatInput = guestPage.getByPlaceholder("Type your request here...");
        await expect(chatInput, "Chat input must appear after guest verification").toBeVisible({
          timeout: 15_000
        });
        await chatInput.fill(guestMsg);
        await chatInput.press("Enter");
        await expect(guestPage.locator("body")).toContainText(guestMsg, { timeout: 20_000 });
      });

      // 2. Admin opens /intercom, selects the room, verifies guest message arrived, and sends reply.
      await test.step("Admin sees guest message live in /intercom and replies", async () => {
        await staffLogin(adminPage, admin);
        await openAdmin(adminPage, "/intercom");

        const roomThreadBtn = adminPage.getByRole("button", { name: new RegExp(`Room\\s*${room.roomNumber}\\b`, "i") }).first();
        await expect(roomThreadBtn, `Room ${room.roomNumber} must appear in Admin Intercom Inbox`).toBeVisible({
          timeout: 25_000
        });
        await roomThreadBtn.click();

        await expect(adminPage.locator("body")).toContainText(guestMsg, { timeout: 20_000 });

        const replyInput = adminPage.getByPlaceholder(new RegExp(`Type reply statement to Room ${room.roomNumber}`, "i"));
        await expect(replyInput).toBeVisible({ timeout: 15_000 });
        await replyInput.fill(staffReply);
        await adminPage.getByRole("button", { name: /^Send$/i }).click();
        await expect(adminPage.locator("body")).toContainText(staffReply, { timeout: 15_000 });
      });

      // 3. Guest receives staff reply in real time WITHOUT reloading the page.
      await test.step("Guest receives staff reply live via onSnapshot (no reload)", async () => {
        await expect(guestPage.locator("body")).toContainText(staffReply, { timeout: 20_000 });
      });
    } finally {
      await guestContext.close().catch(() => undefined);
      await adminContext.close().catch(() => undefined);
      if (bookingId) await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW UI-IC-01 cleanup");
    }
  });
});
