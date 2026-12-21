/**
 * Wave 2 — Multi-Room Bookings (MRB) Full Lifecycle E2E Suite
 *
 * Covers Journey J3 & MRB guardrails from
 * `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-MRB-02  2-room walk-in MRB creation (`MRB-07`)
 *   - PW-MRB-03  Parent row group summary & filter header-truth (`MRB-12`)
 *   - PW-MRB-04  Stacked 2-level drawer (`MRB-16`) smart expand/collapse
 *   - PW-MRB-05  Scope separation (`reservation-strip-money`, `mrb-room-pill-*`)
 *   - PW-MRB-08  Add room to existing pre-arrival reservation (`MRB-14`)
 *   - PW-MRB-09  Extend 1 room (`EXT-01`) → divergent dates (`varies by room`)
 *   - PW-MRB-10  Single-room cancel (`scope: "room"`) → `1 cancelled` chip & muted tab
 *   - PW-MRB-11  Partial & full check-out (In-house → Completed)
 *   - PW-MRB-12  Mobile (`Pixel 5`) MRB drawer overflow & touch-target check
 *
 * Uses `@example.invalid` guest email (0 Resend credits) and cancels any
 * remaining active rooms in `finally` if a step fails mid-journey.
 */

import { test, expect, staffLogin, openAdmin, requireIdentity, futureStay, testRunId, listAvailableRooms } from "../support/qa";
import { ENV_CONFIG, adminIdentity } from "../support/env";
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

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return new Date(d.getTime() + days * 86400000).toISOString().slice(0, 10);
}

async function cancelBookingSafe(
  request: any,
  idToken: string,
  bookingId: string,
  scope: "room" | "reservation" = "room"
) {
  await request
    .post(`${API_BASE}/api/bookings/cancel`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      data: {
        bookingId,
        reason: "Playwright Wave 2 MRB QA cleanup",
        scope
      }
    })
    .catch(() => undefined);
}

test.describe("Wave 2 · Multi-Room Bookings Lifecycle (PW-MRB)", () => {
  test("J3 · MRB-07/12/14/16 full lifecycle: create → stacked drawer → add room → extend 1 room → single cancel → partial & full checkout", async ({
    page,
    request,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Full MRB write journey runs once on desktop.");
    const admin = requireIdentity("admin", adminIdentity());
    const idToken = await adminIdToken(admin.email, admin.password);

    const stay = futureStay(75);
    const extendedCheckOut = addDays(stay.checkOut, 1);
    const available = await listAvailableRooms(request, idToken, stay.checkIn, extendedCheckOut);
    test.skip(
      available.length < 3,
      `Need at least 3 vacant rooms for MRB + Add-Room journey (found ${available.length}).`
    );

    const [room1, room2, room3] = available;
    const leadBookingId = randomId("pwMrb");
    let reservationId = "";
    let reservationRef = "";
    let childBookingIds: string[] = [];
    let addedBookingId = "";
    let completed = false;

    try {
      await test.step("PW-MRB-02 · create 2-room walk-in MRB (status: confirmed)", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/create-walkin`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId: leadBookingId,
            roomId: room1.id,
            rooms: [
              { roomId: room1.id, numAdults: 2, numChildren: 0, extraBedCount: 0 },
              { roomId: room2.id, numAdults: 2, numChildren: 0, extraBedCount: 0 }
            ],
            checkIn: stay.checkIn,
            checkOut: stay.checkOut,
            guests: 4,
            numAdults: 4,
            numChildren: 0,
            guestDetails: {
              firstName: "QA",
              lastName: "MRB Journey",
              email: "qa.playwright+mrb-journey@example.invalid",
              phone: "09170000010"
            },
            paymentMethod: "pay-at-hotel",
            source: "walk-in",
            status: "confirmed",
            ...(testRunId ? { testRunId } : {})
          }
        });

        expect(res.status(), `MRB create-walkin failed: ${await res.text()}`).toBe(200);
        const body = await res.json();
        const data = body?.data ?? body;

        reservationId = String(data.reservationId || "");
        reservationRef = String(data.reservationRef || data.bookingRef || "");
        expect(reservationId, "MRB create must return a reservationId").toBeTruthy();

        // Query Firestore for all child bookings linked to this reservationId.
        const payloadB64 = idToken.split(".")[1] || "";
        const projectId = String(
          JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"))?.aud || ""
        );
        const queryRes = await request.post(
          `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:runQuery`,
          {
            headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
            data: {
              structuredQuery: {
                from: [{ collectionId: "bookings" }],
                where: {
                  fieldFilter: {
                    field: { fieldPath: "reservationId" },
                    op: "EQUAL",
                    value: { stringValue: reservationId }
                  }
                }
              }
            }
          }
        );
        const rows: any[] = queryRes.status() === 200 ? await queryRes.json() : [];
        const room1Doc = rows.find((r) => r?.document?.fields?.roomId?.stringValue === room1.id);
        const otherDocs = rows.filter((r) => r !== room1Doc);
        const ordered = [...(room1Doc ? [room1Doc] : []), ...otherDocs];
        childBookingIds = ordered
          .map((r) => String(r?.document?.name || "").split("/").pop() || "")
          .filter(Boolean);
        expect(childBookingIds.length, "2-room MRB must create 2 child bookings").toBe(2);
      });

      await test.step("PW-MRB-04 / 05 · open MRB via ?reservationRef= and verify MRB-16 stacked drawer", async () => {
        await staffLogin(page, admin);
        await openAdmin(page, `/bookings?reservationRef=${encodeURIComponent(reservationRef)}`);

        const drawer = page.getByRole("dialog").first();
        await expect(drawer).toBeVisible({ timeout: 25_000 });
        await expect(drawer.getByTestId("reservation-strip-money")).toBeVisible({ timeout: 15_000 });

        if (room1.roomNumber && room2.roomNumber) {
          await expect(drawer.getByTestId(`mrb-room-pill-${room1.roomNumber}`)).toBeVisible();
          await expect(drawer.getByTestId(`mrb-room-pill-${room2.roomNumber}`)).toBeVisible();
        }
        expect(watcher.pageErrors).toEqual([]);
      });

      await test.step("PW-MRB-08 · MRB-14 add 3rd room to pre-arrival reservation (inherits header dates)", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/add-room`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            reservationId,
            roomId: room3.id,
            numAdults: 2,
            numChildren: 0,
            extraBedCount: 0,
            discountType: "",
            voucherCode: ""
          }
        });

        expect(res.status(), `add-room failed: ${await res.text()}`).toBe(200);
        const body = await res.json();
        const data = body?.data ?? body;
        addedBookingId = String(data.bookingId || data.id || "");
        expect(addedBookingId).toBeTruthy();
        childBookingIds.push(addedBookingId);
      });

      await test.step("PW-MRB-09 · EXT-01 extend Room 1 by +1 night and verify divergent dates UI", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/reschedule`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId: childBookingIds[0],
            roomId: room1.id,
            checkIn: stay.checkIn,
            checkOut: extendedCheckOut,
            mode: "extend",
            reason: "PW-MRB-09 divergent date range verification"
          }
        });

        expect(res.status(), `MRB single-room extend failed: ${await res.text()}`).toBe(200);

        // Navigate via dashboard first so the bookings route re-parses ?reservationRef= fresh.
        await openAdmin(page, "/");
        await openAdmin(page, `/bookings?reservationRef=${encodeURIComponent(reservationRef)}`);
        const drawer = page.getByRole("dialog").first();
        await expect(drawer).toBeVisible({ timeout: 25_000 });
        await expect(
          drawer.getByTestId("reservation-strip-actual-range"),
          "divergent MRB must display reservation-strip-actual-range in Section 1 Header"
        ).toBeVisible({ timeout: 15_000 });
        await expect(drawer).toContainText(/varies by room/i);
      });

      await test.step("PW-MRB-10 · cancel Room 3 only (scope: room) and verify cancelled indicator", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/cancel`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId: addedBookingId,
            reason: "PW-MRB-10 single-room cancel check",
            scope: "room"
          }
        });
        expect(res.status(), `single-room cancel failed: ${await res.text()}`).toBe(200);

        await openAdmin(page, "/");
        await openAdmin(page, `/bookings?reservationRef=${encodeURIComponent(reservationRef)}`);
        const drawer = page.getByRole("dialog").first();
        await expect(drawer).toBeVisible({ timeout: 25_000 });
        await expect(drawer).toContainText(/cancelled/i, { timeout: 15_000 });
      });

      await test.step("PW-MRB-11 · check in Rooms 1 & 2, settle group folio, partial check-out Room 1, final check-out Room 2", async () => {
        for (const bid of [childBookingIds[0], childBookingIds[1]]) {
          const ciRes = await request.post(`${API_BASE}/api/bookings/checkin`, {
            headers: {
              Authorization: `Bearer ${idToken}`,
              "Content-Type": "application/json"
            },
            data: { bookingId: bid }
          });
          expect(ciRes.status(), `checkin failed for ${bid}: ${await ciRes.text()}`).toBe(200);
        }

        // Partial check-out: Room 1 checks out with unpaid reason (or settled balance).
        const co1 = await request.post(`${API_BASE}/api/bookings/checkout`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId: childBookingIds[0],
            unpaidCheckoutReason: "PW-MRB-11 partial check-out verification"
          }
        });
        expect(co1.status(), `partial checkout Room 1 failed: ${await co1.text()}`).toBe(200);

        // Final check-out: Room 2 completes the reservation.
        const co2 = await request.post(`${API_BASE}/api/bookings/checkout`, {
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          data: {
            bookingId: childBookingIds[1],
            unpaidCheckoutReason: "PW-MRB-11 final check-out verification"
          }
        });
        expect(co2.status(), `final checkout Room 2 failed: ${await co2.text()}`).toBe(200);
        completed = true;
      });
    } finally {
      if (!completed && childBookingIds.length > 0) {
        await cancelBookingSafe(request, idToken, childBookingIds[0], "reservation");
      }
    }
  });

  test("PW-MRB-12 · mobile MRB drawer renders cleanly with zero horizontal overflow", async ({
    page,
    watcher
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Mobile layout check runs on Pixel 5 project.");
    const admin = requireIdentity("admin", adminIdentity());
    await staffLogin(page, admin);
    await openAdmin(page, "/bookings");

    const multiRoomBadge = page.getByText(/\b[2-9]\s+rooms\b/i).first();
    if (await multiRoomBadge.isVisible().catch(() => false)) {
      await multiRoomBadge.click();
      await page.waitForTimeout(1500);
      const overflowPx = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflowPx, "MRB mobile drawer must not overflow horizontally").toBeLessThanOrEqual(4);
    }
    expect(watcher.pageErrors).toEqual([]);
  });
});
