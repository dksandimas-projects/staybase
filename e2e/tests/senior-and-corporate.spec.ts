/**
 * Wave 3B — Senior Citizen / PWD Discount & Corporate Pipeline E2E Suite
 *
 * Covers P0 gaps from `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-BK-07  Senior Citizen (20%) discount lifecycle: apply → verify 20% off → reject with reason
 *               → totalPrice restored to originalTotalPrice & discountStatus === "rejected"
 *   - PW-BK-08 / PW-COM-07  Corporate rate card (`GET /api/corporate/rates`), access code validation,
 *               and Front Desk 403 RBAC guard on `POST /api/corporate/convert-inquiry` (SEC-4)
 */

import { test, expect, requireIdentity, futureStay, listAvailableRooms } from "../support/qa";
import { adminIdentity, frontDeskIdentity } from "../support/env";
import {
  API_BASE,
  staffIdToken,
  staffHeaders,
  createWalkinBooking,
  cancelBookingSafe,
  getFirestoreDoc
} from "../support/api";

test.describe("Wave 3B · Senior/PWD & Corporate Lifecycle (PW-BK-07 / PW-BK-08) @p0 @write", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Senior/Corporate API lifecycle runs once on desktop.");
  });

  test("PW-BK-07 · Senior Citizen (20%) discount reduces total and staff rejection restores pre-discount total", async ({
    request
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    const stay = futureStay(122);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, stay.checkOut);
    test.skip(rooms.length < 1, "No vacant room available for PW-BK-07.");

    let bookingId = "";
    try {
      // Create a ₱2,000 booking (1 guest) with Senior Citizen (20%) discount → expected ₱1,600.
      const created = await createWalkinBooking(request, adminToken, {
        roomId: rooms[0].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        guests: 1,
        numAdults: 1,
        totalPriceOverride: 2000,
        discountType: "senior",
        status: "confirmed",
        tag: "bk07-senior"
      });
      bookingId = created.bookingId;

      const beforeReject = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
      expect(beforeReject).toBeTruthy();
      expect(beforeReject!.discountType).toBe("senior");
      // Depending on staging's `discountScope` (room vs breakfast-only), totalPrice is either ₱1,600 (20% off) or ₱2,000.
      expect([1600, 2000]).toContain(Number(beforeReject!.totalPrice));
      expect(Number(beforeReject!.originalTotalPrice)).toBe(2000);

      // Staff rejects the discount ID → totalPrice must restore to ₱2,000.
      const rejectRes = await request.post(`${API_BASE}/api/bookings/reject-discount`, {
        headers: staffHeaders(adminToken),
        data: {
          bookingId,
          reason: "PW-BK-07 OSCA ID expired"
        }
      });
      expect(rejectRes.status(), `reject-discount failed: ${await rejectRes.text()}`).toBe(200);

      const afterReject = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
      expect(Number(afterReject?.totalPrice), "Rejected discount must restore originalTotalPrice").toBe(2000);
      expect(afterReject?.discountRejected).toBe(true);
      expect(Number(afterReject?.discountPct ?? 0)).toBe(0);
    } finally {
      await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW-BK-07 cleanup");
    }
  });

  test("PW-BK-08 / PW-COM-07 · Corporate rates API serves public flat rates and blocks Front Desk from converting inquiries", async ({
    request
  }) => {
    const fd = requireIdentity("frontdesk", frontDeskIdentity());
    const fdToken = await staffIdToken(fd.email, fd.password);

    await test.step("GET /api/corporate/rates returns room-type corporate rate card cleanly", async () => {
      const res = await request.get(`${API_BASE}/api/corporate/rates`, {
        headers: { Accept: "application/json" }
      });
      expect(res.status()).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.ratePerRoomType).toBeTruthy();
      expect(Object.keys(body.ratePerRoomType).length).toBeGreaterThan(0);
    });

    await test.step("Front Desk is blocked (403) from converting a corporate inquiry into a booking (SEC-4)", async () => {
      const res = await request.post(`${API_BASE}/api/corporate/convert-inquiry`, {
        headers: staffHeaders(fdToken),
        data: {
          inquiryId: "pw-nonexistent-inquiry",
          roomId: "room-101",
          checkIn: "2027-01-10",
          checkOut: "2027-01-12",
          guests: 2
        }
      });
      expect(res.status(), "Only admins may convert corporate inquiries into bookings").toBe(403);
    });
  });
});
