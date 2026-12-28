import { describe, it, expect } from "vitest";
import {
  AUDIT_ACTIONS,
  BookingEditChangesSchema,
  CreateBookingEditRequestSchema,
  ApproveBookingEditRequestSchema,
  RejectBookingEditRequestSchema,
  WithdrawBookingEditRequestSchema,
  getLatestPaymentReference,
  sumLedgerEntryAmounts,
  sumCollectedPayments,
  onsitePaymentEvent,
  editHistoryEvents,
  bookingEditRequestEvents,
  formatBookingEditDiffSummary,
} from "../index";

describe("Milestone D (#11) — Booking Edit & Payment Correction", () => {
  it("validates booking-edit and payment-correction payloads strictly", () => {
    const validEdit = CreateBookingEditRequestSchema.safeParse({
      kind: "booking-edit",
      bookingId: "bk-1",
      reason: "Guest extended check-out",
      changes: {
        checkOut: "2026-12-20",
        totalPriceOverride: 4500,
      },
    });
    expect(validEdit.success).toBe(true);

    const missingReason = CreateBookingEditRequestSchema.safeParse({
      kind: "booking-edit",
      bookingId: "bk-1",
      reason: "   ",
      changes: { guestName: "Jane" },
    });
    expect(missingReason.success).toBe(false);

    const validPayment = CreateBookingEditRequestSchema.safeParse({
      kind: "payment-correction",
      bookingId: "bk-1",
      reason: "Miskeyed GCash amount",
      changes: {
        paymentId: "pay-1",
        paymentPath: "reservations/res-1/payments/pay-1",
        amount: 2500,
        method: "gcash",
        transactionReference: "GC12345",
      },
    });
    expect(validPayment.success).toBe(true);

    const badPaymentPath = CreateBookingEditRequestSchema.safeParse({
      kind: "payment-correction",
      bookingId: "bk-1",
      reason: "Wrong path",
      changes: {
        paymentId: "pay-1",
        paymentPath: "storeOrders/ord-1/payments/pay-1",
        amount: 2500,
        method: "gcash",
      },
    });
    expect(badPaymentPath.success).toBe(false);

    expect(
      ApproveBookingEditRequestSchema.safeParse({ requestId: "req-1", notifyGuest: true }).success
    ).toBe(true);
    expect(
      RejectBookingEditRequestSchema.safeParse({ requestId: "req-1", rejectionReason: "No proof" }).success
    ).toBe(true);
    expect(WithdrawBookingEditRequestSchema.safeParse({ requestId: "req-1" }).success).toBe(true);
  });

  it("excludes voided payments from sumLedgerEntryAmounts and sumCollectedPayments", () => {
    const entries = [
      { amount: 1500, voided: true, type: "payment" },
      { amount: 2000, voided: false, type: "payment" },
      { amount: -500, status: "paid", type: "refund" },
    ];
    expect(sumLedgerEntryAmounts(entries)).toBe(1500);
    expect(sumCollectedPayments(entries)).toBe(1500);
  });

  it("renders voided payments distinctly and emits editHistoryEvents", () => {
    const voidedEvent = onsitePaymentEvent(
      {
        id: "pay-1",
        amount: 1500,
        method: "gcash",
        recordedAt: "2026-12-10T10:00:00.000Z",
        voided: true,
        voidedBy: "admin-uid",
        voidReason: "Miskeyed amount",
      },
      "pay-1"
    );
    expect(voidedEvent?.kind).toBe("payment-voided");
    expect(voidedEvent?.summary).toBe("Voided payment");
    expect(voidedEvent?.reason).toBe("Miskeyed amount");

    const edits = editHistoryEvents({
      editHistory: [
        {
          requestId: "req-1",
          kind: "booking-edit",
          reason: "Rate override",
          priceDelta: -500,
          summary: "Total: ₱3,000 → ₱2,500",
          approvedBy: "admin-uid",
          approvedByName: "Manager",
          approvedAt: "2026-12-11T12:00:00.000Z",
        },
        {
          requestId: "req-2",
          kind: "payment-correction",
          reason: "Wrong method",
          priceDelta: 0,
          summary: "₱2,500 (cash) → ₱2,500 (gcash)",
          approvedBy: "admin-uid",
          approvedByName: "Manager",
          approvedAt: "2026-12-11T13:00:00.000Z",
        },
      ],
    });
    expect(edits).toHaveLength(2);
    expect(edits[0].kind).toBe("booking-edited");
    expect(edits[1].kind).toBe("payment-corrected");

    expect(
      formatBookingEditDiffSummary(
        { guestEmail: "a@b.com", numAdults: 2, numChildren: 0, extraBedCount: 0 },
        { guestEmail: "c@d.com", numAdults: 2, numChildren: 1, extraBedCount: 0 }
      )
    ).toBe("Email: c@d.com · Guests: 2A/1C/0EB");

    const rejectedEvents = bookingEditRequestEvents({
      id: "req-3",
      kind: "booking-edit",
      status: "rejected",
      reason: "Wrong rate",
      rejectionReason: "Not approved",
      priceDelta: -200,
      before: { totalPrice: 2000 },
      after: { totalPrice: 1800 },
      requestedBy: "fd-uid",
      requestedByName: "Front Desk",
      requestedAt: "2026-12-12T10:00:00.000Z",
      resolvedBy: "admin-uid",
      resolvedByName: "Admin",
      resolvedAt: "2026-12-12T10:05:00.000Z",
    });
    expect(rejectedEvents.map((e) => e.kind)).toEqual([
      "booking-edit-requested",
      "booking-edit-rejected",
    ]);

    const dedupedApproved = bookingEditRequestEvents(
      {
        id: "req-1",
        kind: "booking-edit",
        status: "approved",
        reason: "Rate override",
        priceDelta: -500,
        before: { totalPrice: 3000 },
        after: { totalPrice: 2500 },
        requestedBy: "fd-uid",
        requestedByName: "Front Desk",
        requestedAt: "2026-12-11T11:55:00.000Z",
        resolvedBy: "admin-uid",
        resolvedByName: "Manager",
        resolvedAt: "2026-12-11T12:00:00.000Z",
      },
      { skipApprovedIfInHistoryIds: new Set(["req-1"]) }
    );
    expect(dedupedApproved.map((e) => e.kind)).toEqual(["booking-edit-requested"]);
  });

  it("rejects invalid calendar dates, empty changes, and lowercases guestEmail", () => {
    expect(BookingEditChangesSchema.safeParse({}).success).toBe(false);
    expect(BookingEditChangesSchema.safeParse({ checkIn: "2026-02-31" }).success).toBe(false);
    expect(BookingEditChangesSchema.safeParse({ checkOut: "2026-04-31" }).success).toBe(false);

    const parsedEmail = BookingEditChangesSchema.safeParse({
      guestEmail: "  Jane.Doe@Example.COM ",
    });
    expect(parsedEmail.success).toBe(true);
    if (parsedEmail.success) {
      expect(parsedEmail.data.guestEmail).toBe("jane.doe@example.com");
    }
  });

  it("skips voided payments in getLatestPaymentReference", () => {
    expect(
      getLatestPaymentReference({
        onsitePayments: [
          { transactionReference: "ACTIVE-REF", voided: false },
          { transactionReference: "VOIDED-REF", voided: true },
        ],
      })
    ).toBe("ACTIVE-REF");

    expect(
      getLatestPaymentReference({
        onsitePayments: [
          { transactionReference: "VOIDED-REF", voided: true },
          { transactionReference: null, voided: false },
        ],
      })
    ).toBeNull();
  });

  it("includes bookings.edit-rejected in AUDIT_ACTIONS", () => {
    expect(AUDIT_ACTIONS).toContain("bookings.edit-rejected");
  });
});
