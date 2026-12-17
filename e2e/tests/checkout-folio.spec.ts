/**
 * Wave 2 — Check-Out & Folio Settlement (`CLS-01` / `UCO`) E2E Suite
 *
 * Covers Check-Out & Unpaid Checkout guardrails from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-CHK-01  Zero-balance check-out via unified `ConfirmStatusModal` (`CLS-01`)
 *   - PW-CHK-02  Unpaid check-out (`UCO`) below threshold (`≤ ₱5,000`) requires reason
 *   - PW-CHK-03  Unpaid check-out (`UCO`) above threshold (`> ₱5,000`): Front Desk blocked, Admin allowed
 *
 * Uses `@example.invalid` guest emails (0 Resend credits) and cancels any
 * unfinished booking in `finally` to keep inventory clean.
 */

import { test, expect, staffLogin, openAdmin, requireIdentity, futureStay, testRunId } from "../support/qa";
import { ENV_CONFIG, adminIdentity, frontDeskIdentity } from "../support/env";
import { adminIdToken } from "../support/guest-write";

const API_BASE = ENV_CONFIG.guestBaseUrl.replace(/\/$/, "");

function randomId(prefix: string): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = prefix;
  for (let i = 0; i < 14; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

async function pickAvailableRoomId(
  request: any,
  checkIn: string,
  checkOut: string
): Promise<string | null> {
  const res = await request.get(
    `${API_BASE}/api/rooms/availability?checkIn=${checkIn}&checkOut=${checkOut}`
  );
  if (res.status() !== 200) return null;
  const json = await res.json();
  const rooms: any[] = json?.data?.availableRooms ?? json?.availableRooms ?? [];
  if (!rooms.length) return null;
  return String(rooms[0].id || rooms[0].roomId);
}

async function createCheckedInQaBooking(
  request: any,
  idToken: string,
  opts: { bookingId: string; roomId: string; checkIn: string; checkOut: string; totalPriceOverride: number; tag: string }
) {
  const res = await request.post(`${API_BASE}/api/bookings/create-walkin`, {
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json"
    },
    data: {
      bookingId: opts.bookingId,
      roomId: opts.roomId,
      checkIn: opts.checkIn,
      checkOut: opts.checkOut,
      guests: 2,
      numAdults: 2,
      numChildren: 0,
      guestDetails: {
        firstName: "QA",
        lastName: `Checkout ${opts.tag}`,
        email: `qa.playwright+checkout-${opts.tag}@example.invalid`,
        phone: "09170000020"
      },
      paymentMethod: "pay-at-hotel",
      source: "walk-in",
      status: "checked-in",
      totalPriceOverride: opts.totalPriceOverride,
      ...(testRunId ? { testRunId } : {})
    }
  });
  expect(res.status(), `create checked-in QA booking failed: ${await res.text()}`).toBe(200);
  return res.json();
}

async function cancelBookingSafe(request: any, idToken: string, bookingId: string) {
  await request
    .post(`${API_BASE}/api/bookings/cancel`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      data: {
        bookingId,
        reason: "Playwright Wave 2 Checkout QA cleanup",
        scope: "room"
      }
    })
    .catch(() => undefined);
}

test.describe("Wave 2 · Check-Out & Folio Settlement (PW-CHK)", () => {
  test("PW-CHK-01 · zero-balance check-out opens unified CLS-01 modal with 'Folio fully paid' and completes cleanly", async ({
    page,
    request,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Checkout write flow runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);

    const stay = futureStay(85);
    const roomId = await pickAvailableRoomId(request, stay.checkIn, stay.checkOut);
    test.skip(!roomId, "No vacant room available for zero-balance checkout probe.");

    const bookingId = randomId("pwChkZ");
    let checkedOut = false;

    try {
      await test.step("Create checked-in ₱1,200 booking and settle full balance via add-payment", async () => {
        await createCheckedInQaBooking(request, idToken, {
          bookingId,
          roomId: roomId!,
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          totalPriceOverride: 1200,
          tag: "zero"
        });

        const payRes = await request.post(`${API_BASE}/api/bookings/add-payment`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId,
            paymentId: randomId("pwPay"),
            amount: 1200,
            method: "cash",
            note: "PW-CHK-01 exact settlement"
          }
        });
        expect(payRes.status(), `add-payment failed: ${await payRes.text()}`).toBe(200);
      });

      await test.step("Open drawer, click check-out CTA, verify CLS-01 green callout, and confirm", async () => {
        await staffLogin(page, admin);
        await openAdmin(page, `/bookings?bookingId=${encodeURIComponent(bookingId)}`);

        const drawer = page.getByRole("dialog").first();
        await expect(drawer).toBeVisible({ timeout: 25_000 });

        const checkOutBtn = drawer
          .getByRole("button", { name: /review folio & check out|check out/i })
          .first();
        await expect(checkOutBtn).toBeVisible({ timeout: 15_000 });
        await checkOutBtn.click();

        await expect(page.getByText(/folio fully paid/i).first()).toBeVisible({ timeout: 15_000 });
        const confirmBtn = page.getByRole("button", { name: /complete check-out/i }).first();
        await expect(confirmBtn).toBeVisible({ timeout: 10_000 });
        await confirmBtn.click();

        await expect(drawer.getByText(/checked out|checked-out/i).first()).toBeVisible({
          timeout: 20_000
        });
        checkedOut = true;
        expect(watcher.pageErrors).toEqual([]);
      });
    } finally {
      if (!checkedOut) {
        await cancelBookingSafe(request, idToken, bookingId);
      }
    }
  });

  test("PW-CHK-02 · unpaid checkout below threshold (≤ ₱5,000) rejects blank reason and succeeds with reason", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "API checkout write runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await adminIdToken(admin.email, admin.password);
    const fd = frontDeskIdentity();
    const actorToken = fd ? await adminIdToken(fd.email, fd.password) : adminToken;

    const stay = futureStay(90);
    const roomId = await pickAvailableRoomId(request, stay.checkIn, stay.checkOut);
    test.skip(!roomId, "No vacant room available for UCO below-threshold probe.");

    const bookingId = randomId("pwChkLo");
    let checkedOut = false;

    try {
      await createCheckedInQaBooking(request, adminToken, {
        bookingId,
        roomId: roomId!,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        totalPriceOverride: 2000,
        tag: "uco-low"
      });

      await test.step("Rejects unpaid checkout with missing reason", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/checkout`, {
          headers: {
            Authorization: `Bearer ${actorToken}`,
            "Content-Type": "application/json"
          },
          data: { bookingId }
        });
        expect(res.status(), "unpaid checkout without reason must be rejected").toBe(400);
      });

      await test.step("Succeeds when valid unpaidCheckoutReason is supplied", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/checkout`, {
          headers: {
            Authorization: `Bearer ${actorToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId,
            unpaidCheckoutReason: "PW-CHK-02 corporate bill-back below threshold"
          }
        });
        expect(res.status(), `unpaid checkout below threshold failed: ${await res.text()}`).toBe(
          200
        );
        checkedOut = true;
      });
    } finally {
      if (!checkedOut) {
        await cancelBookingSafe(request, adminToken, bookingId);
      }
    }
  });

  test("PW-CHK-03 · unpaid checkout above threshold (> ₱5,000) blocks Front Desk and allows Admin", async ({
    request
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "UCO RBAC write runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await adminIdToken(admin.email, admin.password);
    const fd = frontDeskIdentity();

    const stay = futureStay(95);
    const roomId = await pickAvailableRoomId(request, stay.checkIn, stay.checkOut);
    test.skip(!roomId, "No vacant room available for UCO above-threshold probe.");

    const bookingId = randomId("pwChkHi");
    let checkedOut = false;

    try {
      await createCheckedInQaBooking(request, adminToken, {
        bookingId,
        roomId: roomId!,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        totalPriceOverride: 7500,
        tag: "uco-high"
      });

      if (fd) {
        await test.step("Front Desk is blocked from unpaid checkout above ₱5,000 threshold", async () => {
          const fdToken = await adminIdToken(fd.email, fd.password);
          const res = await request.post(`${API_BASE}/api/bookings/checkout`, {
            headers: {
              Authorization: `Bearer ${fdToken}`,
              "Content-Type": "application/json"
            },
            data: {
              bookingId,
              unpaidCheckoutReason: "PW-CHK-03 Front Desk attempt above threshold"
            }
          });
          expect(
            res.status(),
            "Front Desk must be forbidden from unpaid checkout above approval threshold"
          ).toBe(403);
        });
      }

      await test.step("Admin succeeds on unpaid checkout above ₱5,000 with reason", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/checkout`, {
          headers: {
            Authorization: `Bearer ${adminToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId,
            unpaidCheckoutReason: "PW-CHK-03 Admin approved high-balance checkout"
          }
        });
        expect(res.status(), `Admin high-balance checkout failed: ${await res.text()}`).toBe(200);
        checkedOut = true;
      });
    } finally {
      if (!checkedOut) {
        await cancelBookingSafe(request, adminToken, bookingId);
      }
    }
  });
});
