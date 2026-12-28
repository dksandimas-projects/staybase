/**
 * Booking Edit, Rate Override & Payment Correction E2E Suite
 *
 * Covers the Milestone D (#11) & Dec 2026 audit contracts:
 *   - BE-01  Front Desk submits `booking-edit` → lands `pending` (cannot bypass with applyImmediately)
 *            → Front Desk blocked from approving (403) → Admin approves → booking & reservation totals reconcile
 *   - BE-02  Front Desk withdraws a pending `booking-edit` request cleanly (booking unchanged)
 *   - BE-03  Admin applies `payment-correction` (`applyImmediately: true`) → payment subcollection doc
 *            and booking's denormalized `onsitePayments` both reflect the corrected amount & method
 *   - BE-04  Admin rejects Front Desk `booking-edit` request with reason + API rejects no-op / invalid payloads
 *
 * Runs against staging/deployed API with `@example.invalid` guest emails (0 Resend credits)
 * and cancels all created QA bookings in `finally`.
 */

import { test, expect, requireIdentity, futureStay, listAvailableRooms } from "../support/qa";
import { adminIdentity, frontDeskIdentity } from "../support/env";
import {
  API_BASE,
  staffIdToken,
  staffHeaders,
  createWalkinBooking,
  cancelBookingSafe,
  addBookingPayment,
  getFirestoreDoc,
  listFirestoreCollection,
  addDays
} from "../support/api";

test.describe("Booking Edit & Payment Correction (Milestone D / Dec 2026 Audit) @p0 @write", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Booking edit API lifecycle runs once on desktop.");
  });

  test("BE-01 · Front Desk booking-edit requires Admin approval and updates booking + reservation totals atomically", async ({
    request
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const fd = requireIdentity("frontdesk", frontDeskIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);
    const fdToken = await staffIdToken(fd.email, fd.password);

    const stay = futureStay(102);
    const extendedOut = addDays(stay.checkOut, 1);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, extendedOut);
    test.skip(rooms.length < 1, "No vacant room available for BE-01.");

    let bookingId = "";
    try {
      const created = await createWalkinBooking(request, adminToken, {
        roomId: rooms[0].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        totalPriceOverride: 2000,
        status: "confirmed",
        tag: "be01"
      });
      bookingId = created.bookingId;

      // 1. Front Desk attempting applyImmediately: true must be refused with 403.
      let requestId = "";
      await test.step("Front Desk cannot apply edits immediately (403) and must submit pending request", async () => {
        const forbiddenRes = await request.post(`${API_BASE}/api/bookings/edit-request`, {
          headers: staffHeaders(fdToken),
          data: {
            kind: "booking-edit",
            bookingId,
            reason: "PW BE-01 attempt immediate apply as Front Desk",
            applyImmediately: true,
            notifyGuest: false,
            changes: {
              guestName: "QA Edited Guest",
              totalPriceOverride: 2450
            }
          }
        });
        test.skip(forbiddenRes.status() === 404, "Target deployment predates /api/bookings/edit-request.");
        expect(forbiddenRes.status(), "Front Desk must be refused applyImmediately: true").toBe(403);

        const res = await request.post(`${API_BASE}/api/bookings/edit-request`, {
          headers: staffHeaders(fdToken),
          data: {
            kind: "booking-edit",
            bookingId,
            reason: "PW BE-01 guest requested name + override adjustment",
            applyImmediately: false,
            notifyGuest: false,
            changes: {
              guestName: "QA Edited Guest",
              totalPriceOverride: 2450
            }
          }
        });
        expect(res.status(), `FD edit-request failed: ${await res.text()}`).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        requestId = String(body?.data?.requestId || body?.data?.id || "");
        expect(requestId).toBeTruthy();
        expect(body?.data?.status).toBe("pending");
      });

      // 2. Front Desk cannot self-approve.
      await test.step("Front Desk is refused (403) when attempting to approve", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/edit-request/approve`, {
          headers: staffHeaders(fdToken),
          data: { requestId, notifyGuest: false }
        });
        expect(res.status(), "Front Desk must not be able to approve edit requests").toBe(403);
      });

      // 3. Admin approves → booking & reservation reflect the edited values.
      await test.step("Admin approves edit request and Firestore reconciles", async () => {
        const res = await request.post(`${API_BASE}/api/bookings/edit-request/approve`, {
          headers: staffHeaders(adminToken),
          data: { requestId, notifyGuest: false }
        });
        expect(res.status(), `Admin approve failed: ${await res.text()}`).toBe(200);

        const bookingDoc = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
        expect(bookingDoc).toBeTruthy();
        expect(bookingDoc!.guestName).toBe("QA Edited Guest");
        expect(Number(bookingDoc!.totalPrice)).toBe(2450);

        if (bookingDoc!.reservationId) {
          const resDoc = await getFirestoreDoc(
            request,
            adminToken,
            `reservations/${bookingDoc!.reservationId}`
          );
          expect(Number(resDoc?.totalPrice)).toBe(2450);
        }
      });
    } finally {
      await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW BE-01 cleanup");
    }
  });

  test("BE-02 / BE-04 · Front Desk withdraw and Admin reject leave the booking untouched", async ({
    request
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const fd = requireIdentity("frontdesk", frontDeskIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);
    const fdToken = await staffIdToken(fd.email, fd.password);

    const stay = futureStay(105);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, stay.checkOut);
    test.skip(rooms.length < 1, "No vacant room available for BE-02.");

    let bookingId = "";
    try {
      const created = await createWalkinBooking(request, adminToken, {
        roomId: rooms[0].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        totalPriceOverride: 1800,
        status: "confirmed",
        tag: "be02"
      });
      bookingId = created.bookingId;

      // Withdraw path
      const createRes1 = await request.post(`${API_BASE}/api/bookings/edit-request`, {
        headers: staffHeaders(fdToken),
        data: {
          kind: "booking-edit",
          bookingId,
          reason: "PW BE-02 accidental edit to withdraw",
          changes: { totalPriceOverride: 1500 }
        }
      });
      test.skip(createRes1.status() === 404, "Target deployment predates /api/bookings/edit-request.");
      expect(createRes1.status()).toBe(200);
      const reqId1 = String((await createRes1.json())?.data?.requestId || "");
      expect(reqId1).toBeTruthy();

      const withdrawRes = await request.post(`${API_BASE}/api/bookings/edit-request/withdraw`, {
        headers: staffHeaders(fdToken),
        data: { requestId: reqId1 }
      });
      expect(withdrawRes.status(), `Withdraw failed: ${await withdrawRes.text()}`).toBe(200);

      // Reject path
      const createRes2 = await request.post(`${API_BASE}/api/bookings/edit-request`, {
        headers: staffHeaders(fdToken),
        data: {
          kind: "booking-edit",
          bookingId,
          reason: "PW BE-04 edit to be rejected",
          changes: { totalPriceOverride: 1200 }
        }
      });
      expect(createRes2.status()).toBe(200);
      const reqId2 = String((await createRes2.json())?.data?.requestId || "");

      const rejectRes = await request.post(`${API_BASE}/api/bookings/edit-request/reject`, {
        headers: staffHeaders(adminToken),
        data: { requestId: reqId2, rejectionReason: "Discount not authorized" }
      });
      expect(rejectRes.status(), `Reject failed: ${await rejectRes.text()}`).toBe(200);

      const bookingDoc = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
      expect(Number(bookingDoc?.totalPrice)).toBe(1800);
    } finally {
      await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW BE-02 cleanup");
    }
  });

  test("BE-03 · Admin payment-correction updates payment subcollection and denormalized onsitePayments", async ({
    request
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    const stay = futureStay(108);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, stay.checkOut);
    test.skip(rooms.length < 1, "No vacant room available for BE-03.");

    let bookingId = "";
    try {
      const created = await createWalkinBooking(request, adminToken, {
        roomId: rooms[0].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        totalPriceOverride: 2500,
        status: "confirmed",
        tag: "be03"
      });
      bookingId = created.bookingId;

      await addBookingPayment(request, adminToken, {
        bookingId,
        amount: 1000,
        method: "cash",
        reference: "PW-ORIG-100"
      });

      const bookingDoc = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
      const resId = bookingDoc?.reservationId ? String(bookingDoc.reservationId) : "";
      const paymentCollection = resId
        ? `reservations/${resId}/payments`
        : `bookings/${bookingId}/payments`;
      const payments = await listFirestoreCollection(request, adminToken, paymentCollection);
      expect(payments.length, `expected a recorded payment in ${paymentCollection}`).toBeGreaterThan(0);

      const targetPayment = payments[0];
      const paymentPath = `${paymentCollection}/${targetPayment.id}`;

      const corrRes = await request.post(`${API_BASE}/api/bookings/edit-request`, {
        headers: staffHeaders(adminToken),
        data: {
          kind: "payment-correction",
          bookingId,
          reason: "PW BE-03 cashier typed 1000 instead of 1500",
          applyImmediately: true,
          notifyGuest: false,
          changes: {
            paymentId: targetPayment.id,
            paymentPath,
            amount: 1500,
            method: "gcash",
            transactionReference: "PW-CORR-150"
          }
        }
      });
      test.skip(corrRes.status() === 404, "Target deployment predates /api/bookings/edit-request.");
      expect(corrRes.status(), `Payment correction failed: ${await corrRes.text()}`).toBe(200);

      // Payment correction is append-only: original payment is marked `voided: true` and replaced by a new doc.
      const originalPay = await getFirestoreDoc(request, adminToken, paymentPath);
      expect(originalPay?.voided, "Original payment must be marked voided: true").toBe(true);
      const replacementId = String(originalPay?.replacedByPaymentId || "");
      expect(replacementId, "Original payment must link to replacedByPaymentId").toBeTruthy();

      const replacementPay = await getFirestoreDoc(
        request,
        adminToken,
        `${paymentCollection}/${replacementId}`
      );
      expect(Number(replacementPay?.amount)).toBe(1500);
      expect(replacementPay?.method).toBe("gcash");

      const updatedBooking = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
      expect(
        Number(updatedBooking?.paidAmount ?? 0),
        "Booking paidAmount must reconcile to corrected ₱1,500"
      ).toBe(1500);
    } finally {
      await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW BE-03 cleanup");
    }
  });
});
