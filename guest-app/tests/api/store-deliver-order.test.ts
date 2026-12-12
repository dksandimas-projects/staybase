import { beforeEach, describe, expect, test, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  order: null as Record<string, any> | null,
  hotelConfig: {
    paymentMethods: [
      { method: "cod", label: "Cash on Delivery", isEnabled: true, showInStore: true, requireReferenceNumber: false },
      { method: "add-to-bill", label: "Room Bill", isEnabled: true, showInStore: true, requireReferenceNumber: false },
      { method: "gcash", label: "GCash", isEnabled: true, showInStore: true, requireReferenceNumber: true },
      { method: "maya", label: "Maya", isEnabled: true, showInStore: true, requireReferenceNumber: false }
    ]
  } as Record<string, any>,
  writes: [] as Array<{ type: "set" | "update"; path: string; data: Record<string, any> }>
}));

vi.mock("../../server/lib/firebase-admin", () => {
  const createDocRef = (path: string): any => ({
    path,
    id: path.split("/").at(-1),
    collection: (name: string) => ({
      doc: (id: string) => createDocRef(`${path}/${name}/${id}`)
    })
  });

  return {
    adminDb: {
      collection: (name: string) => ({
        doc: (id: string) => createDocRef(`${name}/${id}`)
      }),
      runTransaction: vi.fn(async (callback) => callback({
        get: vi.fn(async (ref: any) => {
          if (ref?.path === "settings/hotelConfig") {
            return {
              exists: true,
              data: () => mockState.hotelConfig
            };
          }
          return {
            exists: !!mockState.order,
            data: () => mockState.order
          };
        }),
        set: vi.fn((ref, data) => mockState.writes.push({ type: "set", path: ref.path, data })),
        update: vi.fn((ref, data) => mockState.writes.push({ type: "update", path: ref.path, data }))
      }))
    }
  };
});

import { handleDeliverStoreOrder } from "../../server/handlers/store";

function mockResponse() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe("handleDeliverStoreOrder", () => {
  beforeEach(() => {
    mockState.order = {
      orderRef: "SO-20260713-00001",
      bookingId: "booking-1",
      roomNumber: "202",
      guestName: "Test Guest",
      totalAmount: 450,
      paymentMethod: "cod",
      status: "out-for-delivery"
    };
    mockState.writes = [];
    vi.clearAllMocks();
  });

  test("rejects COD delivery without payment confirmation and sufficient cash received", async () => {
    const res = mockResponse();

    await handleDeliverStoreOrder(
      { method: "POST", body: { orderId: "order-1" }, staff: { uid: "staff-1" } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockState.writes).toEqual([]);
  });

  test("atomically delivers a COD order, calculates change, and records deterministic cash tender", async () => {
    const req = {
      method: "POST",
      body: { orderId: "order-1", paymentConfirmed: true, amountReceived: 500 },
      staff: { uid: "staff-1" }
    };
    const res = mockResponse();

    await handleDeliverStoreOrder(req, res);

    expect(mockState.writes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "update",
        path: "storeOrders/order-1",
        data: expect.objectContaining({
          status: "delivered",
          handledBy: "staff-1",
          cashAmountReceived: 500,
          cashChangeAmount: 50
        })
      }),
      expect.objectContaining({
        type: "set",
        path: "storeOrders/order-1/payments/delivery-tender",
        data: expect.objectContaining({
          type: "payment",
          amount: 450,
          amountReceived: 500,
          changeAmount: 50,
          method: "cash",
          source: "store-order",
          sourceId: "order-1",
          orderRef: "SO-20260713-00001",
          recordedBy: "staff-1"
        })
      })
    ]));
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test("requires a payment reference number for online methods with requireReferenceNumber enabled", async () => {
    mockState.order!.paymentMethod = "gcash";
    const missingRefRes = mockResponse();

    await handleDeliverStoreOrder(
      { method: "POST", body: { orderId: "order-1" }, staff: { uid: "staff-1" } },
      missingRefRes
    );
    expect(missingRefRes.status).toHaveBeenCalledWith(400);

    const okRes = mockResponse();
    await handleDeliverStoreOrder(
      {
        method: "POST",
        body: { orderId: "order-1", paymentReferenceNumber: "GCASH-998877" },
        staff: { uid: "staff-1" }
      },
      okRes
    );

    const tender = mockState.writes.find((write) => write.type === "set");
    expect(okRes.status).toHaveBeenCalledWith(200);
    expect(tender?.data.method).toBe("gcash");
    expect(tender?.data.transactionReference).toBe("GCASH-998877");
  });

  test("delivers online methods with requireReferenceNumber disabled without a reference", async () => {
    mockState.order!.paymentMethod = "maya";
    const res = mockResponse();

    await handleDeliverStoreOrder(
      { method: "POST", body: { orderId: "order-1" }, staff: { uid: "staff-1" } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(200);
    const tender = mockState.writes.find((write) => write.type === "set");
    expect(tender?.data.method).toBe("maya");
  });

  test("automatically bills Add to Bill orders to the room folio upon delivery", async () => {
    mockState.order!.paymentMethod = "add-to-bill";
    const res = mockResponse();

    await handleDeliverStoreOrder(
      { method: "POST", body: { orderId: "order-1" }, staff: { uid: "staff-1" } },
      res
    );

    expect(mockState.writes).toHaveLength(1);
    expect(mockState.writes[0].type).toBe("update");
    expect(mockState.writes[0].data).toEqual(expect.objectContaining({
      status: "delivered",
      isBilled: true,
      billedAt: expect.any(Date)
    }));
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { orderId: "order-1", status: "delivered", tenderRecorded: false, isBilled: true }
    });
  });

  test("is idempotent when the order is already delivered", async () => {
    mockState.order!.status = "delivered";
    const res = mockResponse();

    await handleDeliverStoreOrder(
      { method: "POST", body: { orderId: "order-1" }, staff: { uid: "staff-1" } },
      res
    );

    expect(mockState.writes).toEqual([]);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test("rejects an order that is not out for delivery", async () => {
    mockState.order!.status = "confirmed";
    const res = mockResponse();

    await handleDeliverStoreOrder(
      { method: "POST", body: { orderId: "order-1" }, staff: { uid: "staff-1" } },
      res
    );

    expect(mockState.writes).toEqual([]);
    expect(res.status).toHaveBeenCalledWith(409);
  });
});
