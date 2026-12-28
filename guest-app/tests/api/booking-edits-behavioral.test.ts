/**
 * Behavioral Booking Edit, Rate Override & Payment Correction tests using the
 * reusable FOL-03-enforcing in-memory Firestore harness.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";
import { createMockRes } from "./_helpers/inMemoryFirestore";

const { mockSendBookingTrigger, mockBuildReservationEmailView } = vi.hoisted(() => ({
  mockSendBookingTrigger: vi.fn().mockResolvedValue({ success: true }),
  mockBuildReservationEmailView: vi.fn((res: any, children: any[]) => ({
    reservationRef: res.reservationRef,
    guestEmail: res.leadGuestEmail || children[0]?.guestEmail || "",
    guestName: res.leadGuestName || children[0]?.guestName || "",
  })),
}));

vi.mock("../../server/lib/firebase-admin", async () => {
  const { createInMemoryFirestore } = await import("./_helpers/inMemoryFirestore");
  const db = createInMemoryFirestore();
  return {
    adminDb: db,
    adminAuth: { verifyIdToken: vi.fn() },
  };
});

vi.mock("../../server/lib/staffNames", () => ({
  resolveStaffDisplayName: vi.fn().mockResolvedValue("Maria Admin"),
}));

vi.mock("../../server/handlers/email", () => ({
  sendBookingTrigger: (...args: any[]) => mockSendBookingTrigger(...args),
  buildReservationEmailView: (res: any, children: any[]) =>
    mockBuildReservationEmailView(res, children),
}));

import { adminDb } from "../../server/lib/firebase-admin";
import {
  handleCreateBookingEditRequest,
  handleApproveBookingEditRequest,
  handleRejectBookingEditRequest,
} from "../../server/handlers/booking-edits";

const mockDb = adminDb as any;

const ADMIN_STAFF = { uid: "admin-1", role: "admin", email: "admin@sparkinn.test" };
const FD_STAFF = { uid: "fd-1", role: "front-desk", email: "fd@sparkinn.test" };

function baseHotelConfig(overrides: Record<string, any> = {}) {
  return {
    timezone: "Asia/Manila",
    maxStayNights: 30,
    extraBedInventory: 2,
    roomTypes: [
      {
        value: "deluxe",
        label: "Deluxe Room",
        pricePerNight: 2500,
        weekendRate: 2800,
        maxCapacity: 2,
        maxChildren: 2,
        maxExtraBeds: 2,
        maxTotalGuests: 5,
      },
    ],
    ...overrides,
  };
}

function seedFlat(entries: Record<string, Record<string, any>>) {
  for (const [path, data] of Object.entries(entries)) {
    mockDb._store.set(path, data);
  }
}

function seedStandardScenario() {
  seedFlat({
    "settings/hotelConfig": baseHotelConfig(),
    "rooms/room-101": {
      id: "room-101",
      roomNumber: "101",
      type: "deluxe",
      isActive: true,
      status: "available",
    },
    "rooms/room-102": {
      id: "room-102",
      roomNumber: "102",
      type: "deluxe",
      isActive: true,
      status: "available",
    },
    "reservations/res-1": {
      id: "res-1",
      reservationRef: "R-20261228-00001",
      leadGuestName: "Jane Doe",
      leadGuestEmail: "jane@example.com",
      leadGuestPhone: "09171111111",
      checkIn: Timestamp.fromDate(new Date("2026-12-28T00:00:00.000Z")),
      checkOut: Timestamp.fromDate(new Date("2026-12-30T00:00:00.000Z")),
      totalPrice: 10000,
      subtotal: 10000,
      originalSubtotal: 10000,
    },
    "bookings/bk-1": {
      id: "bk-1",
      bookingRef: "SI-20261228-00001",
      reservationId: "res-1",
      reservationRef: "R-20261228-00001",
      reservationPosition: 1,
      status: "confirmed",
      roomId: "room-101",
      roomNumber: "101",
      roomType: "deluxe",
      guestName: "Jane Doe",
      guestEmail: "jane@example.com",
      guestPhone: "09171111111",
      guestDetails: {
        firstName: "Jane",
        lastName: "Doe",
        email: "jane@example.com",
        phone: "09171111111",
      },
      checkIn: Timestamp.fromDate(new Date("2026-12-28T00:00:00.000Z")),
      checkOut: Timestamp.fromDate(new Date("2026-12-30T00:00:00.000Z")),
      numNights: 2,
      numAdults: 2,
      numChildren: 0,
      extraBedCount: 0,
      numGuests: 2,
      ratePerNight: 2500,
      totalPrice: 5000,
      originalTotalPrice: 5000,
      paidAmount: 5000,
      breakfastSelections: {},
      breakfastTotal: 0,
      hasAnyBreakfast: false,
      otherAddOnSelections: {},
      otherAddOnTotal: 0,
      hasAnyOtherAddOns: false,
      revenueAllocation: {
        roomNet: 5000,
        breakfastNet: 0,
        addOnNet: 0,
        deductionNet: 0,
        totalNet: 5000,
      },
    },
    "bookings/bk-2": {
      id: "bk-2",
      bookingRef: "SI-20261228-00002",
      reservationId: "res-1",
      reservationRef: "R-20261228-00001",
      reservationPosition: 2,
      status: "checked-out",
      roomId: "room-102",
      roomNumber: "102",
      roomType: "deluxe",
      guestName: "Bob Smith",
      guestEmail: "bob@example.com",
      guestPhone: "09172222222",
      checkIn: Timestamp.fromDate(new Date("2026-12-28T00:00:00.000Z")),
      checkOut: Timestamp.fromDate(new Date("2026-12-30T00:00:00.000Z")),
      numNights: 2,
      numAdults: 2,
      numChildren: 0,
      extraBedCount: 0,
      numGuests: 2,
      ratePerNight: 2500,
      totalPrice: 5000,
      originalTotalPrice: 5000,
      paidAmount: 5000,
      revenueAllocation: {
        roomNet: 5000,
        breakfastNet: 0,
        addOnNet: 0,
        deductionNet: 0,
        totalNet: 5000,
      },
    },
  });
}

describe("Booking Edits Behavioral Suite (in-memory Firestore + FOL-03)", () => {
  beforeEach(() => {
    mockDb._clear();
    mockSendBookingTrigger.mockClear();
    mockBuildReservationEmailView.mockClear();
  });

  it("rejects no-op booking edits and no-op payment corrections", async () => {
    seedStandardScenario();
    mockDb._store.set("reservations/res-1/payments/pay-1", {
      id: "pay-1",
      bookingId: "bk-1",
      amount: 5000,
      method: "gcash",
      transactionReference: "GC-100",
      voided: false,
    });

    const editRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Unchanged edit",
          applyImmediately: true,
          changes: { guestPhone: "09171111111" },
        },
      },
      editRes
    );
    expect(editRes.statusCode).toBe(400);
    expect(editRes.body.error).toMatch(/No fields were changed/i);

    const payRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "payment-correction",
          bookingId: "bk-1",
          reason: "Unchanged payment",
          applyImmediately: true,
          changes: {
            paymentId: "pay-1",
            paymentPath: "reservations/res-1/payments/pay-1",
            amount: 5000,
            method: "gcash",
            transactionReference: "GC-100",
          },
        },
      },
      payRes
    );
    expect(payRes.statusCode).toBe(400);
    expect(payRes.body.error).toMatch(/No payment fields were changed/i);
  });

  it("preserves concurrent date/price edits when approving a phone-only request and logs only changedFields", async () => {
    seedStandardScenario();

    const createRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: FD_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Fix phone typo",
          applyImmediately: false,
          changes: { guestPhone: "09179999999" },
        },
      },
      createRes
    );
    expect(createRes.statusCode).toBe(200);
    const requestId = createRes.body.data.requestId;

    // Concurrent reschedule & price update happens before admin approves
    const live = mockDb._getDoc("bookings/bk-1")!;
    mockDb._store.set("bookings/bk-1", {
      ...live,
      checkIn: Timestamp.fromDate(new Date("2027-01-05T00:00:00.000Z")),
      checkOut: Timestamp.fromDate(new Date("2027-01-08T00:00:00.000Z")),
      numNights: 3,
      totalPrice: 7500,
    });

    const approveRes = createMockRes();
    await handleApproveBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: { requestId, notifyGuest: false },
      },
      approveRes
    );
    expect(approveRes.statusCode).toBe(200);

    const updated = mockDb._getDoc("bookings/bk-1")!;
    expect(updated.guestPhone).toBe("09179999999");
    expect(updated.totalPrice).toBe(7500);
    expect(updated.checkIn.toDate().toISOString().slice(0, 10)).toBe("2027-01-05");
    expect(updated.checkOut.toDate().toISOString().slice(0, 10)).toBe("2027-01-08");

    const auditDocs = mockDb._listCollection("auditLogs");
    expect(auditDocs).toHaveLength(1);
    expect(auditDocs[0].data.action).toBe("bookings.edit-approved");
    expect(auditDocs[0].data.changedFields).toEqual(["guestPhone"]);
  });

  it("lowercases guestEmail, syncs guestDetails & reservation leadGuest*, and emails the NEW address", async () => {
    seedStandardScenario();

    const res = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Fix name and email typo",
          applyImmediately: true,
          notifyGuest: true,
          changes: {
            guestName: "Maria Clara Reyes",
            guestEmail: "MARIA.REYES@Example.COM",
            guestPhone: "09180000000",
          },
        },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.data.emailQueued).toBe(true);

    const bk = mockDb._getDoc("bookings/bk-1")!;
    expect(bk.guestEmail).toBe("maria.reyes@example.com");
    expect(bk.guestDetails).toEqual({
      firstName: "Maria Clara",
      lastName: "Reyes",
      email: "maria.reyes@example.com",
      phone: "09180000000",
    });

    const header = mockDb._getDoc("reservations/res-1")!;
    expect(header.leadGuestName).toBe("Maria Clara Reyes");
    expect(header.leadGuestEmail).toBe("maria.reyes@example.com");
    expect(header.leadGuestPhone).toBe("09180000000");

    expect(mockSendBookingTrigger).toHaveBeenCalledTimes(1);
    expect(mockSendBookingTrigger.mock.calls[0][1].guestEmail).toBe("maria.reyes@example.com");
  });

  it("rebuilds rateBreakdown, ratePerNight, originalTotalPrice, revenueAllocation, and reservation aggregates on rate override", async () => {
    seedStandardScenario();

    const res = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Manager goodwill discount",
          applyImmediately: true,
          changes: { totalPriceOverride: 4000 },
        },
      },
      res
    );
    expect(res.statusCode).toBe(200);

    const bk = mockDb._getDoc("bookings/bk-1")!;
    expect(bk.totalPrice).toBe(4000);
    expect(bk.ratePerNight).toBe(2000);
    expect(bk.originalTotalPrice).toBe(4000);
    expect(bk.rateBreakdown.roomSubtotal).toBe(4000);
    expect(bk.rateBreakdown.roomLines[0].source).toBe("manual");
    expect(bk.rateBreakdown.finalTotal).toBe(4000);
    expect(bk.revenueAllocation).toEqual({
      roomNet: 4000,
      breakfastNet: 0,
      addOnNet: 0,
      deductionNet: 0,
      totalNet: 4000,
    });

    const header = mockDb._getDoc("reservations/res-1")!;
    expect(header.totalPrice).toBe(9000);
    expect(header.subtotal).toBe(9000);
    expect(header.originalSubtotal).toBe(9000);
    expect(header.aggregateRevenueAllocation.roomNet).toBe(9000);
    expect(header.aggregateRevenueAllocation.totalNet).toBe(9000);
  });

  it("redates breakfasts & add-ons, opens paid refund liabilities via ledger fallback, keeps complimentary hasAnyBreakfast, and drops unpaid meal charges", async () => {
    seedFlat({
      "settings/hotelConfig": baseHotelConfig(),
      "rooms/room-101": {
        id: "room-101",
        roomNumber: "101",
        type: "deluxe",
        isActive: true,
        status: "available",
      },
      "bookings/bk-legacy": {
        id: "bk-legacy",
        bookingRef: "SI-20261228-00099",
        reservationId: null,
        status: "confirmed",
        roomId: "room-101",
        roomNumber: "101",
        roomType: "deluxe",
        guestName: "Alex Rivera",
        guestEmail: "alex@example.com",
        guestPhone: "09173333333",
        checkIn: Timestamp.fromDate(new Date("2027-01-10T00:00:00.000Z")),
        checkOut: Timestamp.fromDate(new Date("2027-01-12T00:00:00.000Z")),
        numNights: 2,
        numAdults: 2,
        numChildren: 0,
        extraBedCount: 0,
        numGuests: 2,
        ratePerNight: 2500,
        totalPrice: 5300,
        originalTotalPrice: 5300,
        // paidAmount intentionally omitted to test ledger fallback!
        breakfastSelections: {
          "2027-01-10-guest-0": {
            mealId: "m-free",
            mealName: "Free Silog",
            price: 0,
            removedAt: null,
          },
          "2027-01-11-guest-0": {
            mealId: "m-paid",
            mealName: "Paid Breakfast",
            price: 300,
            removedAt: null,
          },
        },
        breakfastTotal: 300,
        hasAnyBreakfast: true,
        otherAddOnSelections: {
          "2027-01-11": [
            {
              addOnId: "transfer",
              nameSnapshot: "Airport Transfer",
              priceSnapshot: 500,
              quantity: 1,
              removedAt: null,
            },
          ],
        },
        otherAddOnTotal: 500,
        hasAnyOtherAddOns: true,
      },
      "bookings/bk-legacy/payments/p-1": {
        id: "p-1",
        amount: 5800,
        method: "gcash",
        voided: false,
      },
    });

    const res = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-legacy",
          reason: "Shorten stay by 1 night",
          applyImmediately: true,
          changes: { checkOut: "2027-01-11" },
        },
      },
      res
    );
    expect(res.statusCode).toBe(200);

    const bk = mockDb._getDoc("bookings/bk-legacy")!;
    expect(bk.breakfastTotal).toBe(0);
    // Complimentary (₱0) meal on 2027-01-10 still survives!
    expect(bk.hasAnyBreakfast).toBe(true);
    // Unpaid/dropped breakfast charge automatically subtracted from totalPrice
    expect(bk.totalPrice).toBe(5000);
    expect(bk.otherAddOnTotal).toBe(0);

    expect(mockDb._listCollection("bookings/bk-legacy/breakfastAudit").length).toBe(1);
    expect(mockDb._listCollection("bookings/bk-legacy/otherAddOnAudit").length).toBe(1);
    expect(mockDb._listCollection("bookings/bk-legacy/refunds").length).toBe(2);
  });

  it("enforces blocked room, staff holds, lingering check-ins, occupancy caps, and retires expired pending holds", async () => {
    seedStandardScenario();

    // Blocked room
    mockDb._store.set("rooms/room-102", {
      id: "room-102",
      roomNumber: "102",
      type: "deluxe",
      isActive: true,
      status: "blocked",
      blockedFrom: Timestamp.fromDate(new Date("2026-12-27T00:00:00.000Z")),
      blockedTo: Timestamp.fromDate(new Date("2026-12-31T00:00:00.000Z")),
    });
    const blockedRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Try blocked room",
          applyImmediately: true,
          changes: { roomId: "room-102" },
        },
      },
      blockedRes
    );
    expect(blockedRes.statusCode).toBe(409);

    // Unblock room-102 and add active staffInventoryHold
    mockDb._store.set("rooms/room-102", {
      id: "room-102",
      roomNumber: "102",
      type: "deluxe",
      isActive: true,
      status: "available",
    });
    mockDb._store.set("staffInventoryHolds/hold-1", {
      id: "hold-1",
      roomIds: ["room-102"],
      status: "active",
      expiresAt: Timestamp.fromDate(new Date(Date.now() + 60 * 60_000)),
      startDate: Timestamp.fromDate(new Date("2026-12-28T00:00:00.000Z")),
      endDate: Timestamp.fromDate(new Date("2026-12-30T00:00:00.000Z")),
    });
    const holdRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Try held room",
          applyImmediately: true,
          changes: { roomId: "room-102" },
        },
      },
      holdRes
    );
    expect(holdRes.statusCode).toBe(409);

    // Occupancy cap exceeding maxTotalGuests (5)
    const capRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Too many guests",
          applyImmediately: true,
          changes: { numAdults: 4, numChildren: 2, extraBedCount: 2 },
        },
      },
      capRes
    );
    expect(capRes.statusCode).toBe(400);

    // Expired pending hold should NOT block — it gets retired
    mockDb._store.set("staffInventoryHolds/hold-1", {
      id: "hold-1",
      roomIds: ["room-102"],
      status: "released",
      expiresAt: Timestamp.fromDate(new Date(Date.now() - 60_000)),
      startDate: Timestamp.fromDate(new Date("2026-12-28T00:00:00.000Z")),
      endDate: Timestamp.fromDate(new Date("2026-12-30T00:00:00.000Z")),
    });
    mockDb._store.set("bookings/bk-expired", {
      id: "bk-expired",
      roomId: "room-102",
      status: "pending",
      holdExpiresAt: Timestamp.fromDate(new Date(Date.now() - 3_600_000)),
      checkIn: Timestamp.fromDate(new Date("2026-12-28T00:00:00.000Z")),
      checkOut: Timestamp.fromDate(new Date("2026-12-30T00:00:00.000Z")),
    });
    const moveRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Move past expired hold",
          applyImmediately: true,
          changes: { roomId: "room-102" },
        },
      },
      moveRes
    );
    expect(moveRes.statusCode).toBe(200);
    expect(mockDb._getDoc("bookings/bk-expired")?.status).toBe("cancelled");
    expect(mockDb._getDoc("bookings/bk-expired")?.cancellationSource).toBe("system");
  });

  it("guards MRB payment corrections against duplicates, checked-out attributed rooms, duplicate history, and missing paidAmount", async () => {
    seedStandardScenario();
    // Make bk-2 checked-in so staff can open bk-2, while bk-1 is active
    mockDb._store.set("bookings/bk-2", { ...mockDb._getDoc("bookings/bk-2")!, status: "checked-in" });
    // Payment attributed to bk-1 with no paidAmount on bk-1 (legacy)
    const bk1 = mockDb._getDoc("bookings/bk-1")!;
    delete bk1.paidAmount;
    mockDb._store.set("bookings/bk-1", bk1);
    mockDb._store.set("reservations/res-1/payments/pay-1", {
      id: "pay-1",
      bookingId: "bk-1",
      amount: 5000,
      method: "gcash",
      transactionReference: "GC-1",
      voided: false,
    });

    // Submit pending correction from bk-2 for payment attributed to bk-1
    const firstReq = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: FD_STAFF,
        body: {
          kind: "payment-correction",
          bookingId: "bk-2",
          reason: "Wrong amount",
          applyImmediately: false,
          changes: {
            paymentId: "pay-1",
            paymentPath: "reservations/res-1/payments/pay-1",
            amount: 4000,
            method: "gcash",
            transactionReference: "GC-1",
          },
        },
      },
      firstReq
    );
    expect(firstReq.statusCode).toBe(200);

    // Attempting second pending correction on SAME paymentPath from bk-2 must 409
    const dupReq = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: FD_STAFF,
        body: {
          kind: "payment-correction",
          bookingId: "bk-2",
          reason: "Duplicate correction",
          applyImmediately: false,
          changes: {
            paymentId: "pay-1",
            paymentPath: "reservations/res-1/payments/pay-1",
            amount: 3500,
            method: "gcash",
            transactionReference: "GC-1",
          },
        },
      },
      dupReq
    );
    expect(dupReq.statusCode).toBe(409);

    // Approve: must update ONLY bk-1's editHistory and seed bk-1.paidAmount = 5000 - 1000 = 4000
    const approveRes = createMockRes();
    await handleApproveBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: { requestId: firstReq.body.data.requestId },
      },
      approveRes
    );
    expect(approveRes.statusCode).toBe(200);

    const updatedBk1 = mockDb._getDoc("bookings/bk-1")!;
    const updatedBk2 = mockDb._getDoc("bookings/bk-2")!;
    expect(updatedBk1.paidAmount).toBe(4000);
    const bk1History = Array.isArray(updatedBk1.editHistory)
      ? updatedBk1.editHistory
      : updatedBk1.editHistory?.elements || [];
    const bk2History = Array.isArray(updatedBk2.editHistory)
      ? updatedBk2.editHistory
      : updatedBk2.editHistory?.elements || [];
    expect(bk1History).toHaveLength(1);
    expect(bk2History).toHaveLength(0);

    // Payment attributed to checked-out room must be rejected
    mockDb._store.set("bookings/bk-2", { ...updatedBk2, status: "checked-out" });
    mockDb._store.set("reservations/res-1/payments/pay-2", {
      id: "pay-2",
      bookingId: "bk-2",
      amount: 5000,
      method: "cash",
      voided: false,
    });
    const closedAttrRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          kind: "payment-correction",
          bookingId: "bk-1",
          reason: "Try editing checked-out room payment",
          applyImmediately: true,
          changes: {
            paymentId: "pay-2",
            paymentPath: "reservations/res-1/payments/pay-2",
            amount: 4500,
            method: "cash",
          },
        },
      },
      closedAttrRes
    );
    expect(closedAttrRes.statusCode).toBe(400);
  });

  it("writes a bookings.edit-rejected auditLog row when rejecting a pending request", async () => {
    seedStandardScenario();

    const createRes = createMockRes();
    await handleCreateBookingEditRequest(
      {
        staff: FD_STAFF,
        body: {
          kind: "booking-edit",
          bookingId: "bk-1",
          reason: "Request lower rate",
          applyImmediately: false,
          changes: { totalPriceOverride: 3000 },
        },
      },
      createRes
    );
    expect(createRes.statusCode).toBe(200);

    const rejectRes = createMockRes();
    await handleRejectBookingEditRequest(
      {
        staff: ADMIN_STAFF,
        body: {
          requestId: createRes.body.data.requestId,
          rejectionReason: "No manager approval attached",
        },
      },
      rejectRes
    );
    expect(rejectRes.statusCode).toBe(200);

    const auditDocs = mockDb._listCollection("auditLogs");
    expect(auditDocs).toHaveLength(1);
    expect(auditDocs[0].data.action).toBe("bookings.edit-rejected");
    expect(auditDocs[0].data.reason).toBe("No manager approval attached");
  });
});
