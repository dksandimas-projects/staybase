import { beforeEach, describe, expect, test, vi } from "vitest";

const { mockBookings, mockRooms, mockSettings, mockCounters, mockGuests, mockWrites, sendBookingTrigger } = vi.hoisted(() => {
  const mockWrites: Array<{ type: string; path: string; data: any }> = [];
  return {
    mockBookings: {} as Record<string, any>,
    mockRooms: {} as Record<string, any>,
    mockSettings: {} as Record<string, any>,
    mockCounters: {} as Record<string, any>,
    // Per ATR-09: the server resolves a staff member's display name
    // from `guests/{uid}` (the same document the admin app reads).
    mockGuests: {} as Record<string, any>,
    mockWrites,
    sendBookingTrigger: vi.fn().mockResolvedValue(undefined)
  };
});

vi.mock("../../server/handlers/email", () => ({
  sendBookingTrigger,
  sendCorporateInquiryTrigger: vi.fn().mockResolvedValue(undefined)
}));

vi.mock("../../server/lib/firebase-admin", () => {
  const docRef = (path: string) => {
    const segments = path.split("/");
    const coll = segments[0];
    const docId = segments[1] || "";
    return {
      path,
      id: docId,
      get: async () => {
        let store: Record<string, any> = {};
        if (coll === "bookings") store = mockBookings;
        else if (coll === "rooms") store = mockRooms;
        else if (coll === "settings") store = mockSettings;
        else if (coll === "counters") store = mockCounters;
        else if (coll === "guests") store = mockGuests;
        const data = store[docId];
        return data
          ? { exists: true, id: docId, data: () => data }
          : { exists: false };
      },
      update: async (data: any) => {
        if (coll === "bookings" && mockBookings[docId]) {
          Object.assign(mockBookings[docId], data);
        }
        mockWrites.push({ type: "update", path, data });
      },
      set: async (data: any) => {
        if (coll === "bookings" && mockBookings[docId]) {
          Object.assign(mockBookings[docId], data);
        }
        mockWrites.push({ type: "set", path, data });
      }
    };
  };

  const collectionChain = (collName: string): any => {
    const chain: any = {
      _coll: collName,
      doc: (docId?: string) => docRef(`${collName}/${docId || "auto_id"}`),
      where: function () { return this; },
      limit: function () { return this; },
      get: async function () {
        if (collName === "bookings") {
          const docs = Object.entries(mockBookings).map(([id, data]) => ({
            id,
            data: () => data
          }));
          return { empty: docs.length === 0, docs };
        }
        return { empty: true, docs: [] };
      }
    };
    return chain;
  };

  return {
    adminDb: {
      collection: vi.fn().mockImplementation((collName: string) => collectionChain(collName)),
      runTransaction: vi.fn().mockImplementation(async (callback: any) => {
        await callback({
          get: vi.fn().mockImplementation(async (ref: any) => {
            if (ref && typeof ref.get === "function") return ref.get();
            if (ref && ref._coll) return ref.get();
            return { exists: false };
          }),
          set: vi.fn().mockImplementation((ref: any, data: any) => {
            if (ref.path && ref.path.startsWith("bookings/")) {
              const docId = ref.path.split("/").pop();
              if (docId) {
                mockBookings[docId] = { ...(mockBookings[docId] || {}), ...data };
              }
            }
            mockWrites.push({ type: "set", path: ref.path, data });
          }),
          update: vi.fn().mockImplementation((ref: any, data: any) => {
            if (ref.path && ref.path.startsWith("bookings/")) {
              const docId = ref.path.split("/").pop();
              if (docId) {
                mockBookings[docId] = { ...(mockBookings[docId] || {}), ...data };
              }
            }
            mockWrites.push({ type: "update", path: ref.path, data });
          })
        });
      })
    },
    adminAuth: {}
  };
});

import { handleConfirmBooking, handleCreateWalkin, handleMarkPaymentConfirmed } from "../../server/handlers/bookings";

const mockResponse = () => {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
};

describe("/api/bookings/confirm", () => {
  beforeEach(() => {
    Object.keys(mockBookings).forEach((k) => delete mockBookings[k]);
    Object.keys(mockRooms).forEach((k) => delete mockRooms[k]);
    Object.keys(mockSettings).forEach((k) => delete mockSettings[k]);
    Object.keys(mockCounters).forEach((k) => delete mockCounters[k]);
    mockWrites.length = 0;
    sendBookingTrigger.mockClear();
  });

  test("confirms a pending booking, flips status, and fires booking-confirmed email", async () => {
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-001",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "pending",
      totalPrice: 5000
    };

    const res = mockResponse();
    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "frontdesk@sparkinn.com", role: "front-desk" },
        body: { bookingId: "booking_1" }
      },
      res
    );

    expect(mockWrites).toContainEqual({
      type: "update",
      path: "bookings/booking_1",
      data: expect.objectContaining({
        status: "confirmed",
        confirmedBy: "staff_1"
      })
    });
    expect(sendBookingTrigger).toHaveBeenCalledTimes(1);
    expect(sendBookingTrigger).toHaveBeenCalledWith(
      "booking-confirmed",
      expect.objectContaining({ guestEmail: "maria@example.test" })
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { status: "confirmed", emailQueued: true }
    });
  });

  test("confirms a payment-uploaded booking", async () => {
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-002",
      guestName: "Juan Dela Cruz",
      guestEmail: "juan@example.test",
      status: "payment-uploaded",
      totalPrice: 4500
    };

    const res = mockResponse();
    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com", role: "front-desk" },
        body: { bookingId: "booking_1" }
      },
      res
    );

    expect(sendBookingTrigger).toHaveBeenCalledWith("booking-confirmed", expect.anything());
    expect(mockWrites.find((w) => w.path === "bookings/booking_1" && (w.data as any).status === "confirmed")).toBeDefined();
  });

  test("confirms a payment-confirmed booking offered by the admin drawer", async () => {
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-003",
      guestName: "Paid Guest",
      guestEmail: "paid@example.test",
      status: "payment-confirmed",
      totalPrice: 5000
    };

    const res = mockResponse();
    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com", role: "front-desk" },
        body: { bookingId: "booking_1" }
      },
      res
    );

    expect(mockBookings["booking_1"].status).toBe("confirmed");
    expect(sendBookingTrigger).toHaveBeenCalledWith(
      "booking-confirmed",
      expect.objectContaining({ status: "confirmed" })
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test("rejects confirmation of a checked-in booking", async () => {
    mockBookings["booking_1"] = { status: "checked-in" };
    const res = mockResponse();

    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com" },
        body: { bookingId: "booking_1" }
      },
      res
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(sendBookingTrigger).not.toHaveBeenCalled();
  });

  test("rejects confirmation of a cancelled booking", async () => {
    mockBookings["booking_1"] = { status: "cancelled" };
    const res = mockResponse();

    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com" },
        body: { bookingId: "booking_1" }
      },
      res
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(sendBookingTrigger).not.toHaveBeenCalled();
  });

  test("returns 404 when booking does not exist", async () => {
    const res = mockResponse();

    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com" },
        body: { bookingId: "missing" }
      },
      res
    );

    expect(res.status).toHaveBeenCalledWith(404);
    expect(sendBookingTrigger).not.toHaveBeenCalled();
  });

  test("rejects missing bookingId", async () => {
    const res = mockResponse();

    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com" },
        body: {}
      },
      res
    );

    expect(res.status).toHaveBeenCalledWith(400);
  });

  // Per #11 (operator-reported 2026-08-20): when the
  // booking-confirmed email fails to send, the
  // response carries `emailQueued: false` so the
  // desk's confirm-booking UI can branch on the
  // email state. The DLQ write inside `sendEmail`
  // (per #11) is the durable record; this is the
  // synchronous desk-facing surface.
  test("returns emailQueued: false when sendBookingTrigger throws (Resend failure)", async () => {
    // Pre-populate the booking mock — the
    // pre-existing test at line 128 does the same.
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-001",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "pending",
      totalPrice: 5000
    };
    sendBookingTrigger.mockRejectedValueOnce(new Error("Resend API timeout"));
    const res = mockResponse();
    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com" },
        body: { bookingId: "booking_1" }
      },
      res
    );

    // The booking IS confirmed (the failure is on
    // the email, not the confirmation). The
    // response shape is the post-#11 contract.
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { status: "confirmed", emailQueued: false }
    });
  });

  test("confirms all confirmable sibling rooms in an MRB when scope is reservation", async () => {
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-010",
      reservationId: "res_mrb_1",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "payment-confirmed",
      totalPrice: 5000
    };
    mockBookings["booking_2"] = {
      bookingRef: "SI-20260615-011",
      reservationId: "res_mrb_1",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "payment-confirmed",
      totalPrice: 5000
    };
    mockBookings["booking_3"] = {
      bookingRef: "SI-20260615-012",
      reservationId: "res_mrb_1",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "cancelled",
      totalPrice: 5000
    };

    const res = mockResponse();
    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com", role: "front-desk" },
        body: { bookingId: "booking_1", scope: "reservation" }
      },
      res
    );

    expect(mockBookings["booking_1"].status).toBe("confirmed");
    expect(mockBookings["booking_2"].status).toBe("confirmed");
    expect(mockBookings["booking_3"].status).toBe("cancelled");
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { status: "confirmed", emailQueued: true, siblingConfirmedCount: 1 }
    });
  });

  test("confirms only the target room in an MRB when scope is room (default)", async () => {
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-010",
      reservationId: "res_mrb_1",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "payment-confirmed",
      totalPrice: 5000
    };
    mockBookings["booking_2"] = {
      bookingRef: "SI-20260615-011",
      reservationId: "res_mrb_1",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "payment-confirmed",
      totalPrice: 5000
    };

    const res = mockResponse();
    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com", role: "front-desk" },
        body: { bookingId: "booking_1", scope: "room" }
      },
      res
    );

    expect(mockBookings["booking_1"].status).toBe("confirmed");
    expect(mockBookings["booking_2"].status).toBe("payment-confirmed");
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { status: "confirmed", emailQueued: true }
    });
  });

  test("confirms remaining payment-confirmed sibling rooms even when target room is already confirmed", async () => {
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-010",
      reservationId: "res_mrb_1",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "confirmed",
      totalPrice: 5000
    };
    mockBookings["booking_2"] = {
      bookingRef: "SI-20260615-011",
      reservationId: "res_mrb_1",
      guestName: "Maria Santos",
      guestEmail: "maria@example.test",
      status: "payment-confirmed",
      totalPrice: 5000
    };

    const res = mockResponse();
    await handleConfirmBooking(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "staff@sparkinn.com", role: "front-desk" },
        body: { bookingId: "booking_1", scope: "reservation" }
      },
      res
    );

    expect(mockBookings["booking_1"].status).toBe("confirmed");
    expect(mockBookings["booking_2"].status).toBe("confirmed");
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { status: "confirmed", emailQueued: true, siblingConfirmedCount: 1 }
    });
  });
});

describe("/api/bookings/mark-payment-confirmed", () => {
  beforeEach(() => {
    Object.keys(mockBookings).forEach((k) => delete mockBookings[k]);
    Object.keys(mockGuests).forEach((k) => delete mockGuests[k]);
    mockWrites.length = 0;
    sendBookingTrigger.mockClear();
  });

  test("moves payment-uploaded to payment-confirmed and sends the email once", async () => {
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-004",
      guestEmail: "paid@example.test",
      status: "payment-uploaded",
      totalPrice: 5000
    };
    const res = mockResponse();

    await handleMarkPaymentConfirmed({
      staff: { uid: "staff_1", role: "front-desk" },
      body: { bookingId: "booking_1" }
    }, res);

    expect(mockBookings["booking_1"]).toMatchObject({
      status: "payment-confirmed",
      handledBy: "staff_1"
    });
    expect(sendBookingTrigger).toHaveBeenCalledWith(
      "payment-confirmed",
      expect.objectContaining({ status: "payment-confirmed" })
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test("is idempotent when payment is already confirmed", async () => {
    mockBookings["booking_1"] = { status: "payment-confirmed" };
    const res = mockResponse();

    await handleMarkPaymentConfirmed({
      staff: { uid: "staff_1", role: "front-desk" },
      body: { bookingId: "booking_1" }
    }, res);

    expect(sendBookingTrigger).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { status: "payment-confirmed", alreadyConfirmed: true }
    });
  });

  test("rejects payment confirmation from any other state", async () => {
    mockBookings["booking_1"] = { status: "pending" };
    const res = mockResponse();

    await handleMarkPaymentConfirmed({
      staff: { uid: "staff_1", role: "front-desk" },
      body: { bookingId: "booking_1" }
    }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(sendBookingTrigger).not.toHaveBeenCalled();
  });

  // Per ATR-09 (2026-11-21): the desk's Activity history showed a bare
  // "Staff" on the "Payment verified" row because `handledBy` — the
  // only staff stamp on the document — is OVERWRITTEN by every later
  // staff action. The verifier gets its OWN write-once stamp, written
  // in the same write as `paymentConfirmedAt`.
  test("stamps the VERIFIER alongside `paymentConfirmedAt` (ATR-09)", async () => {
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-005",
      status: "payment-uploaded",
      totalPrice: 5000
    };
    mockGuests["staff_1"] = { fullName: "Juan Dela Cruz", role: "front-desk" };
    const res = mockResponse();

    await handleMarkPaymentConfirmed({
      staff: { uid: "staff_1", email: "juan@sparkinn.com", role: "front-desk" },
      body: { bookingId: "booking_1" }
    }, res);

    expect(mockBookings["booking_1"]).toMatchObject({
      status: "payment-confirmed",
      handledBy: "staff_1",
      paymentConfirmedBy: "staff_1",
      paymentConfirmedByName: "Juan Dela Cruz"
    });
    // The stamp travels with the transition — the booking document
    // carries BOTH the moment and the member who verified it.
    expect(mockBookings["booking_1"].paymentConfirmedAt).toBeTruthy();
  });

  test("keeps the FIRST verifier's stamp when the payment is already confirmed", async () => {
    // The stamp is write-once: the handler returns early when the
    // payment is already confirmed, so the member who verified the
    // money is never silently replaced by whoever touched the booking
    // next.
    mockBookings["booking_1"] = {
      bookingRef: "SI-20260615-006",
      status: "payment-confirmed",
      totalPrice: 5000,
      paymentConfirmedBy: "uid-maria",
      paymentConfirmedByName: "Maria Santos"
    };
    mockGuests["staff_1"] = { fullName: "Juan Dela Cruz", role: "front-desk" };
    const res = mockResponse();

    await handleMarkPaymentConfirmed({
      staff: { uid: "staff_1", email: "juan@sparkinn.com", role: "front-desk" },
      body: { bookingId: "booking_1" }
    }, res);

    expect(mockBookings["booking_1"].paymentConfirmedBy).toBe("uid-maria");
    expect(mockBookings["booking_1"].paymentConfirmedByName).toBe("Maria Santos");
  });
});

describe("walk-in booking creation booking-confirmed trigger", () => {
  beforeEach(() => {
    Object.keys(mockBookings).forEach((k) => delete mockBookings[k]);
    Object.keys(mockRooms).forEach((k) => delete mockRooms[k]);
    Object.keys(mockSettings).forEach((k) => delete mockSettings[k]);
    Object.keys(mockCounters).forEach((k) => delete mockCounters[k]);
    mockWrites.length = 0;
    sendBookingTrigger.mockClear();

    mockRooms["room_101"] = {
      isActive: true,
      status: "available",
      type: "standard-double",
      maxCapacity: 4,
      pricePerNight: 2000,
      weekendRate: 2500,
      name: "Room 101 — Standard Double",
      roomNumber: "101"
    };
    mockSettings["breakfastConfig"] = {
      isEnabled: false,
      ratePerPersonPerNight: 0
    };
    // Per BF-02 (booking-flow audit 2026-06-26): the walkin
    // handler reads pricing + max capacity from the room type
    // entry in settings/hotelConfig.roomTypes[], not from the
    // individual room document (per W3.6/W3.7).
    mockSettings["hotelConfig"] = {
      roomTypes: [
        {
          value: "standard-double",
          label: "Standard Double",
          shortLabel: "Std Double",
          imageUrls: [],
          bedDefinition: "1 double bed",
          description: "Simple comfort.",
          amenities: ["WiFi", "AC"],
          maxCapacity: 4,
          pricePerNight: 2000,
          weekendRate: 2500,
          corporateRate: 1800
        }
      ]
    };
  });

  const baseWalkinBody = {
    bookingId: "walkin00001",
    roomId: "room_101",
    checkIn: "2026-06-16",
    checkOut: "2026-06-18",
    guests: 2,
    guestDetails: {
      firstName: "Maria",
      lastName: "Santos",
      email: "maria@example.test",
      phone: "09171234567",
      consent: true
    },
    paymentMethod: "pay-at-hotel"
  };

  test("fires booking-confirmed when walk-in status is confirmed", async () => {
    const res = mockResponse();

    await handleCreateWalkin(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "frontdesk@sparkinn.com" },
        body: { ...baseWalkinBody, status: "confirmed" }
      },
      res
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(sendBookingTrigger).toHaveBeenCalledTimes(1);
    expect(sendBookingTrigger).toHaveBeenCalledWith(
      "booking-confirmed",
      expect.objectContaining({ guestEmail: "maria@example.test" })
    );
  });

  test("fires booking-confirmed when status is omitted (default confirmed)", async () => {
    const res = mockResponse();

    await handleCreateWalkin(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "frontdesk@sparkinn.com" },
        body: { ...baseWalkinBody }
      },
      res
    );

    expect(sendBookingTrigger).toHaveBeenCalledWith("booking-confirmed", expect.anything());
  });

  test("does not fire booking-confirmed when walk-in status is checked-in", async () => {
    const res = mockResponse();

    await handleCreateWalkin(
      {
        method: "POST",
        staff: { uid: "staff_1", email: "frontdesk@sparkinn.com" },
        body: { ...baseWalkinBody, status: "checked-in" }
      },
      res
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(sendBookingTrigger).not.toHaveBeenCalled();
  });
});
