/**
 * Wave 3C — Spark Essentials Store Order Lifecycle, Stock Symmetry & Folio Integration (`PW-STR` / `PW-CHK`)
 *
 * Covers P0 store-to-folio scenarios from `plan/project/PLAYWRIGHT-MASTER-TEST-PLAN.md`:
 *   - PW-STR-03  Order placement (`add-to-bill`) linked to an active `checked-in` booking
 *   - PW-STR-05  Stock does NOT decrement on `placed` → decrements atomically on `confirm`
 *                → restores ONCE on `cancel` (idempotent, never double-restores)
 *   - PW-STR-07  `deliver-order` marks `add-to-bill` order delivered and links cleanly to the booking folio
 *
 * Seeds an isolated temporary `storeItems/pw-e2e-*` doc (`stock: 5`) and a checked-in
 * QA booking, and deletes/cancels everything in `finally`.
 */

import { test, expect, requireIdentity, futureStay, listAvailableRooms } from "../support/qa";
import { adminIdentity } from "../support/env";
import {
  API_BASE,
  staffIdToken,
  staffHeaders,
  createWalkinBooking,
  cancelBookingSafe,
  getFirestoreDoc,
  setFirestoreDoc,
  deleteFirestoreDocSafe,
  randomId
} from "../support/api";

test.describe("Wave 3C · Store Order Stock Symmetry & Folio Billing (PW-STR-05 / 07) @p0 @write", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Store stock/folio API lifecycle runs once on desktop.");
  });

  test("PW-STR-03 / 05 / 07 · stock stays unchanged on placed, decrements on confirm, restores once on cancel, and delivers add-to-bill", async ({
    request
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    const stay = futureStay(126);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, stay.checkOut);
    test.skip(rooms.length < 1, "No vacant room available for PW-STR-05/07.");

    const room = rooms[0];
    const itemId = randomId("pwItem", 8);
    let bookingId = "";
    const createdOrderIds: string[] = [];

    try {
      // Seed isolated store item (stock: 5, price: ₱150) + checked-in booking
      await setFirestoreDoc(request, adminToken, `storeItems/${itemId}`, {
        id: itemId,
        name: `PW Bottled Water ${itemId.slice(-4)}`,
        category: "Beverages",
        price: 150,
        stock: 5,
        lowStockThreshold: 2,
        isActive: true,
        sortOrder: 999
      });

      const created = await createWalkinBooking(request, adminToken, {
        roomId: room.id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        totalPriceOverride: 1000,
        status: "checked-in",
        tag: "str-folio"
      });
      bookingId = created.bookingId;

      // Order 1: add-to-bill, qty 2 (₱300) → placed → confirm (stock 5 → 3) → deliver
      let order1Id = "";
      let order1Ref = "";
      await test.step("Place add-to-bill store order (qty 2) — stock must remain 5 while placed", async () => {
        const res = await request.post(`${API_BASE}/api/store/create-order`, {
          headers: staffHeaders(adminToken),
          data: {
            roomId: room.id,
            roomNumber: room.roomNumber,
            bookingId,
            guestName: "QA Store Folio",
            paymentMethod: "add-to-bill",
            items: [{ itemId, quantity: 2 }],
            notes: "PW-STR-05/07 order 1"
          }
        });
        expect(res.status(), `create-order 1 failed: ${await res.text()}`).toBe(200);
        const body = await res.json();
        order1Id = String(body?.data?.orderId || body?.data?.id || "");
        order1Ref = String(body?.data?.orderRef || "");
        expect(order1Id).toBeTruthy();
        createdOrderIds.push(order1Id);

        const itemDoc = await getFirestoreDoc(request, adminToken, `storeItems/${itemId}`);
        expect(Number(itemDoc?.stock), "Stock must NOT decrement on placed").toBe(5);
      });

      await test.step("Confirm Order 1 — stock decrements atomically from 5 to 3", async () => {
        const res = await request.post(`${API_BASE}/api/store/confirm-order`, {
          headers: staffHeaders(adminToken),
          data: {
            orderId: order1Id,
            roomNumber: room.roomNumber,
            orderRef: order1Ref
          }
        });
        expect(res.status(), `confirm-order 1 failed: ${await res.text()}`).toBe(200);

        const itemDoc = await getFirestoreDoc(request, adminToken, `storeItems/${itemId}`);
        expect(Number(itemDoc?.stock), "Stock must decrement to 3 on confirm").toBe(3);
      });

      await test.step("Advance Order 1 to out-for-delivery, then deliver — status becomes delivered", async () => {
        const ofdRes = await request.post(`${API_BASE}/api/store/update-order-status`, {
          headers: staffHeaders(adminToken),
          data: { orderId: order1Id, status: "out-for-delivery" }
        });
        expect(ofdRes.status(), `update-order-status (out-for-delivery) failed: ${await ofdRes.text()}`).toBe(200);

        const res = await request.post(`${API_BASE}/api/store/deliver-order`, {
          headers: staffHeaders(adminToken),
          data: { orderId: order1Id }
        });
        expect(res.status(), `deliver-order 1 failed: ${await res.text()}`).toBe(200);

        const orderDoc = await getFirestoreDoc(request, adminToken, `storeOrders/${order1Id}`);
        expect(orderDoc?.status).toBe("delivered");
        expect(orderDoc?.paymentMethod).toBe("add-to-bill");
        expect(orderDoc?.bookingId).toBe(bookingId);
      });

      // Order 2: cod, qty 1 → confirm (stock 3 → 2) → cancel (stock 2 → 3) → replay cancel (stays 3)
      await test.step("Confirm then cancel Order 2 — stock restores ONCE (idempotent)", async () => {
        const res2 = await request.post(`${API_BASE}/api/store/create-order`, {
          headers: staffHeaders(adminToken),
          data: {
            roomId: room.id,
            roomNumber: room.roomNumber,
            bookingId,
            guestName: "QA Store Cancel",
            paymentMethod: "cod",
            items: [{ itemId, quantity: 1 }],
            notes: "PW-STR-05 order 2 cancel symmetry"
          }
        });
        expect(res2.status(), `create-order 2 failed: ${await res2.text()}`).toBe(200);
        const body2 = await res2.json();
        const order2Id = String(body2?.data?.orderId || body2?.data?.id || "");
        const order2Ref = String(body2?.data?.orderRef || "");
        createdOrderIds.push(order2Id);

        const conf2 = await request.post(`${API_BASE}/api/store/confirm-order`, {
          headers: staffHeaders(adminToken),
          data: { orderId: order2Id, roomNumber: room.roomNumber, orderRef: order2Ref }
        });
        expect(conf2.status()).toBe(200);
        expect(Number((await getFirestoreDoc(request, adminToken, `storeItems/${itemId}`))?.stock)).toBe(2);

        // Guest cancel endpoint must refuse once confirmed (409).
        const guestCancelBlocked = await request.post(`${API_BASE}/api/store/cancel-order`, {
          headers: staffHeaders(adminToken),
          data: {
            orderId: order2Id,
            roomNumber: room.roomNumber,
            orderRef: order2Ref,
            reason: "PW-STR-05 guest cancel after confirm must be refused"
          }
        });
        expect(guestCancelBlocked.status(), "Guest cancel after confirm must return 409").toBe(409);

        // Staff cancels confirmed order via update-order-status → stock restores ONCE from 2 to 3.
        const cancel2 = await request.post(`${API_BASE}/api/store/update-order-status`, {
          headers: staffHeaders(adminToken),
          data: {
            orderId: order2Id,
            status: "cancelled",
            cancellationReason: "PW-STR-05 staff cancel restore test"
          }
        });
        expect(cancel2.status(), `staff cancel order 2 failed: ${await cancel2.text()}`).toBe(200);
        expect(Number((await getFirestoreDoc(request, adminToken, `storeItems/${itemId}`))?.stock)).toBe(3);

        // Second staff cancel replay must never double-restore stock to 4.
        await request
          .post(`${API_BASE}/api/store/update-order-status`, {
            headers: staffHeaders(adminToken),
            data: {
              orderId: order2Id,
              status: "cancelled",
              cancellationReason: "PW-STR-05 replay"
            }
          })
          .catch(() => undefined);
        expect(
          Number((await getFirestoreDoc(request, adminToken, `storeItems/${itemId}`))?.stock),
          "Replayed cancel must never double-restore stock"
        ).toBe(3);
      });
    } finally {
      if (bookingId) await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW-STR cleanup");
      for (const oid of createdOrderIds) {
        await deleteFirestoreDocSafe(request, adminToken, `storeOrders/${oid}`);
      }
      await deleteFirestoreDocSafe(request, adminToken, `storeItems/${itemId}`);
    }
  });
});
