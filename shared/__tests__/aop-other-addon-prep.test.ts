// Per AOP-06 (Add-On Advance Prep, decision #348): behavioral unit tests
// for the pure lookahead selector, normalization helper, and Zod schema.

import { describe, expect, it } from "vitest";
import {
  selectUpcomingAddOnPrepItems,
  normalizeOtherAddOnPrepMap,
  OtherAddOnPrepUpdateSchema,
  type AddOnPrepBookingLike
} from "@spark-inn/shared";

const makeSelection = (overrides: Partial<any> = {}) => ({
  addOnId: "airport-transfer",
  nameSnapshot: "Airport Transfer",
  priceSnapshot: 500,
  quantity: 2,
  unitSnapshot: "per-person" as const,
  cutoffHoursBeforeCheckInSnapshot: 24,
  addedAt: "2026-12-10T00:00:00.000Z",
  addedBy: "guest",
  lastModifiedAt: "2026-12-10T00:00:00.000Z",
  lastModifiedBy: "guest",
  removedAt: null,
  removedBy: null,
  overrideCutoff: false,
  overrideReason: null,
  ...overrides
});

describe("AOP-01 — selectUpcomingAddOnPrepItems", () => {
  const bookings: AddOnPrepBookingLike[] = [
    {
      id: "bk-confirmed-1",
      bookingRef: "SI-1001",
      guestName: "Ana Reyes",
      roomNumber: "205",
      status: "confirmed",
      hasAnyOtherAddOns: true,
      otherAddOnSelections: {
        "2026-12-16": [makeSelection()],
        "2026-12-17": [makeSelection({ addOnId: "cake", nameSnapshot: "Birthday Cake", quantity: 1 })],
        "2026-12-19": [makeSelection({ addOnId: "tour", nameSnapshot: "Countryside Tour", quantity: 2 })],
        "2026-12-21": [makeSelection({ addOnId: "scooter", nameSnapshot: "Scooter Rental", quantity: 1 })],
        "2026-12-15": [makeSelection({ addOnId: "past", nameSnapshot: "Past Transfer", quantity: 1 })]
      },
      otherAddOnPrep: {
        "2026-12-16-airport-transfer": {
          status: "arranged",
          note: "Flight PR2773, Driver Ben",
          updatedAt: "2026-12-15T10:00:00.000Z",
          updatedBy: "staff-1",
          updatedByName: "Maria"
        }
      }
    },
    {
      id: "bk-checkedin-2",
      bookingRef: "SI-1002",
      guestName: "Ben Cruz",
      roomNumber: "102",
      status: "checked-in",
      hasAnyOtherAddOns: true,
      otherAddOnSelections: {
        "2026-12-16": [
          makeSelection({ addOnId: "seaport", nameSnapshot: "Seaport Transfer", quantity: 1 }),
          makeSelection({ addOnId: "removed-item", nameSnapshot: "Removed Item", removedAt: "2026-12-15T00:00:00.000Z" }),
          makeSelection({ addOnId: "zero-item", nameSnapshot: "Zero Qty", quantity: 0 })
        ]
      },
      otherAddOnServed: {
        "2026-12-16-seaport": { servedAt: "2026-12-16T08:00:00.000Z", servedBy: "staff-2" }
      }
    },
    {
      id: "bk-pending-3",
      bookingRef: "SI-1003",
      guestName: "Unpaid Guest",
      roomNumber: "101",
      status: "pending",
      hasAnyOtherAddOns: true,
      otherAddOnSelections: {
        "2026-12-16": [makeSelection()]
      }
    },
    {
      id: "bk-cancelled-4",
      bookingRef: "SI-1004",
      guestName: "Cancelled Guest",
      roomNumber: "103",
      status: "cancelled",
      hasAnyOtherAddOns: true,
      otherAddOnSelections: {
        "2026-12-16": [makeSelection()]
      }
    }
  ];

  it("includes only confirmed & checked-in bookings and active selections within [today, today + windowDays]", () => {
    const items = selectUpcomingAddOnPrepItems(bookings, "2026-12-16", 3);
    expect(items.map((i) => `${i.serviceDate}:${i.roomNumber}:${i.addOnId}`)).toEqual([
      "2026-12-16:102:seaport",
      "2026-12-16:205:airport-transfer",
      "2026-12-17:205:cake",
      "2026-12-19:205:tour"
    ]);
  });

  it("assigns urgency buckets today, tomorrow, and upcoming", () => {
    const items = selectUpcomingAddOnPrepItems(bookings, "2026-12-16", 7);
    const byId = Object.fromEntries(items.map((i) => [i.addOnId, i.bucket]));
    expect(byId["seaport"]).toBe("today");
    expect(byId["airport-transfer"]).toBe("today");
    expect(byId["cake"]).toBe("tomorrow");
    expect(byId["tour"]).toBe("upcoming");
    expect(byId["scooter"]).toBe("upcoming");
  });

  it("supports Today-only (windowDays = 0)", () => {
    const items = selectUpcomingAddOnPrepItems(bookings, "2026-12-16", 0);
    expect(items.every((i) => i.serviceDate === "2026-12-16")).toBe(true);
    expect(items.length).toBe(2);
  });

  it("resolves prep status from otherAddOnPrep, falling back to 'done' when otherAddOnServed is present", () => {
    const items = selectUpcomingAddOnPrepItems(bookings, "2026-12-16", 3);
    const byKey = Object.fromEntries(items.map((i) => [i.selectionKey, i]));
    expect(byKey["2026-12-16-airport-transfer"].status).toBe("arranged");
    expect(byKey["2026-12-16-airport-transfer"].note).toBe("Flight PR2773, Driver Ben");
    expect(byKey["2026-12-16-airport-transfer"].updatedByName).toBe("Maria");
    expect(byKey["2026-12-16-seaport"].status).toBe("done");
    expect(byKey["2026-12-17-cake"].status).toBe("pending");
  });
});

describe("AOP-01 — normalizeOtherAddOnPrepMap & OtherAddOnPrepUpdateSchema", () => {
  it("normalizes Firestore Timestamp-like updatedAt and invalid statuses safely", () => {
    const normalized = normalizeOtherAddOnPrepMap({
      "2026-12-16-airport-transfer": {
        status: "arranged",
        note: "  Driver: Ben  ",
        updatedAt: { toDate: () => new Date("2026-12-16T05:00:00.000Z") },
        updatedBy: "u1",
        updatedByName: "Maria"
      },
      "2026-12-17-cake": {
        status: "unknown-state",
        note: "   ",
        updatedAt: null,
        updatedBy: "u2",
        updatedByName: "Ana"
      }
    });
    expect(normalized["2026-12-16-airport-transfer"]).toEqual({
      status: "arranged",
      note: "Driver: Ben",
      updatedAt: "2026-12-16T05:00:00.000Z",
      updatedBy: "u1",
      updatedByName: "Maria"
    });
    expect(normalized["2026-12-17-cake"].status).toBe("pending");
    expect(normalized["2026-12-17-cake"].note).toBeNull();
  });

  it("validates OtherAddOnPrepUpdateSchema and enforces 300-char note cap", () => {
    const ok = OtherAddOnPrepUpdateSchema.safeParse({
      bookingId: "booking-123456",
      selectionKey: "2026-12-16-airport-transfer",
      status: "arranged",
      note: "  ETA 2:15 PM  "
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.note).toBe("ETA 2:15 PM");
    }

    const emptyNote = OtherAddOnPrepUpdateSchema.safeParse({
      bookingId: "booking-123456",
      selectionKey: "2026-12-16-airport-transfer",
      status: "pending",
      note: "   "
    });
    expect(emptyNote.success).toBe(true);
    if (emptyNote.success) {
      expect(emptyNote.data.note).toBeNull();
    }

    const tooLong = OtherAddOnPrepUpdateSchema.safeParse({
      bookingId: "booking-123456",
      selectionKey: "2026-12-16-airport-transfer",
      status: "arranged",
      note: "x".repeat(301)
    });
    expect(tooLong.success).toBe(false);
  });
});
