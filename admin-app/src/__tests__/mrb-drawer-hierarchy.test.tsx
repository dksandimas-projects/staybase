import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Booking } from "../context/AdminContext";
import { MrbReservationHeader } from "../components/MrbReservationHeader";
import { MrbReservationFolioBlock } from "../components/MrbReservationFolioBlock";
import { MrbFolioRoomBreakdown } from "../components/MrbFolioRoomBreakdown";
import { MrbRoomsSection } from "../components/MrbRoomsSection";

// BookingProvenanceLine reads staff names from AdminContext — provide a minimal stub.
vi.mock("../context/AdminContext", () => ({
  useAdmin: () => ({
    staff: [{ uid: "staff-1", displayName: "Maria Desk", email: "maria@sparkinn.test", role: "front-desk" }]
  })
}));

const bookingsPageSrc = readFileSync(
  resolve(__dirname, "../pages/BookingsPage.tsx"),
  "utf8"
);

function makeRoom(overrides: Partial<Booking> = {}): Booking {
  return {
    id: "bk-1",
    bookingRef: "BK-101",
    reservationId: "res-1",
    reservationRef: "RES-2026-001",
    reservationPosition: 1,
    reservationRoomCount: 2,
    guestName: "Juan Dela Cruz",
    guestEmail: "juan@example.com",
    guestPhone: "+639171234567",
    roomId: "room-101",
    roomNumber: "101",
    roomType: "standard",
    checkIn: "2026-12-15",
    checkOut: "2026-12-17",
    numNights: 2,
    numGuests: 2,
    numAdults: 2,
    numChildren: 0,
    extraBedCount: 0,
    totalPrice: 4000,
    otherAddOnTotal: 500,
    status: "confirmed",
    source: "online",
    paymentMethod: "gcash",
    pointsRedeemed: 0,
    pointsRedeemedValue: 0,
    ...overrides
  } as Booking;
}

describe("MRB-16 — Stacked Multi-Room Drawer components (render tests)", () => {
  it("MrbReservationHeader renders booker contact, room count, divergent dates, and compact guest requests strip", () => {
    const room1 = makeRoom({ id: "bk-1", roomNumber: "101", checkIn: "2026-12-15", checkOut: "2026-12-17" });
    const room2 = makeRoom({ id: "bk-2", roomNumber: "102", checkIn: "2026-12-15", checkOut: "2026-12-19", status: "cancelled" });

    const html = renderToStaticMarkup(
      <MrbReservationHeader
        reservationRef="RES-2026-001"
        rooms={[room1, room2]}
        reservationHeader={{
          id: "res-1",
          reservationRef: "RES-2026-001",
          checkIn: "2026-12-15",
          checkOut: "2026-12-17",
          actualDateRange: {
            earliestCheckIn: "2026-12-15",
            latestCheckOut: "2026-12-19",
            isDivergent: true
          },
          expectedArrivalTime: "15:00",
          additionalPreferences: ["quiet-room"],
          additionalRequest: "Near elevator please"
        } as any}
        bookingPreferencesCatalog={[{ value: "quiet-room", label: "Quiet room" }]}
      />
    );

    expect(html).toContain("Juan Dela Cruz");
    expect(html).toContain("2 rooms");
    expect(html).toContain("1 cancelled");
    expect(html).toContain("mailto:juan@example.com");
    expect(html).toContain("reservation-strip-actual-range");
    expect(html).toContain("varies by room");
    expect(html).toContain("mrb-reservation-requests-strip");
    expect(html).toContain("ETA 15:00");
    expect(html).toContain("Quiet room");
    expect(html).toContain("Near elevator please");
  });

  it("MrbReservationFolioBlock shows group money bar when collapsed and 3 reservation tabs when expanded", () => {
    const collapsedHtml = renderToStaticMarkup(
      <MrbReservationFolioBlock
        roomCount={3}
        reservationTotal={12000}
        reservationPaid={6000}
        reservationBalance={6000}
        needsPaymentReview={true}
        expanded={false}
        onToggleExpanded={() => undefined}
        activeTab="folio"
        onTabChange={() => undefined}
      >
        <div>Folio Body</div>
      </MrbReservationFolioBlock>
    );

    expect(collapsedHtml).toContain("Reservation Folio");
    expect(collapsedHtml).toContain("All 3 rooms");
    expect(collapsedHtml).toContain("Proof pending");
    expect(collapsedHtml).toContain("reservation-strip-money");
    expect(collapsedHtml).toContain("Expand");
    expect(collapsedHtml).not.toContain("Folio Body");

    const expandedHtml = renderToStaticMarkup(
      <MrbReservationFolioBlock
        roomCount={3}
        reservationTotal={12000}
        reservationPaid={12000}
        reservationBalance={0}
        needsPaymentReview={false}
        expanded={true}
        onToggleExpanded={() => undefined}
        activeTab="folio"
        onTabChange={() => undefined}
      >
        <div>Folio Body</div>
      </MrbReservationFolioBlock>
    );

    expect(expandedHtml).toContain("Collapse");
    expect(expandedHtml).toContain("Folio Body");
    expect(expandedHtml).toContain("History");
    expect(expandedHtml).toContain("Group Actions &amp; Emails");
    expect(expandedHtml).toContain("Settled");
  });

  it("MrbFolioRoomBreakdown reconciles active room subtotals and mutes cancelled rooms", () => {
    const room1 = makeRoom({ id: "bk-1", roomNumber: "101", totalPrice: 4000, otherAddOnTotal: 500, status: "confirmed" });
    const room2 = makeRoom({ id: "bk-2", roomNumber: "102", totalPrice: 5000, otherAddOnTotal: 0, status: "cancelled" });

    const html = renderToStaticMarkup(
      <MrbFolioRoomBreakdown
        rooms={[room1, room2]}
        reschedulableStatuses={["payment-confirmed", "confirmed", "checked-in"]}
        onApplyDiscount={() => undefined}
        onReverifyDiscount={() => undefined}
        renderRateBreakdown={() => <div>Nightly rate</div>}
      />
    );

    expect(html).toContain("Per-room breakdown");
    expect(html).toContain("1 active");
    expect(html).toContain("4,500");
    expect(html).toContain("Room 101");
    expect(html).toContain("Room 102");
    expect(html).toContain("Cancelled");
    expect(html).toContain("line-through");
  });

  it("MrbRoomsSection renders room tabs, room-only subtotal (never group total), and 5 room sub-tabs", () => {
    const room1 = makeRoom({ id: "bk-1", roomNumber: "101", totalPrice: 4000, otherAddOnTotal: 500 });
    const room2 = makeRoom({ id: "bk-2", roomNumber: "102", totalPrice: 6000, otherAddOnTotal: 0, status: "cancelled" });

    const html = renderToStaticMarkup(
      <MrbRoomsSection
        rooms={[room1, room2]}
        selectedRoom={room1}
        onSelectRoom={() => undefined}
        activeTab="check-in"
        onTabChange={() => undefined}
      >
        <div>Room 101 Check-in Panel</div>
      </MrbRoomsSection>
    );

    expect(html).toContain("Rooms (2)");
    expect(html).toContain('data-testid="mrb-room-pill-101"');
    expect(html).toContain('data-testid="mrb-room-pill-102"');
    expect(html).toContain('data-testid="mrb-room-subtotal"');
    expect(html).toContain("Room subtotal");
    expect(html).toContain("4,500");
    expect(html).not.toContain("10,500");
    expect(html).toContain("Overview");
    expect(html).toContain("Check-in");
    expect(html).toContain("Breakfast");
    expect(html).toContain("Other Add-Ons");
    expect(html).toContain("Room Actions");
    expect(html).toContain("Room 101 Check-in Panel");
  });
});

describe("MRB-16 — BookingsPage integration contracts", () => {
  it("gates the stacked MRB layout strictly on `selectedReservationContext` so N=1 stays untouched", () => {
    expect(bookingsPageSrc).toMatch(/\{!selectedReservationContext && \(\s*<div>\s*<BookingDrawerWorkspaceHeader/);
    expect(bookingsPageSrc).toMatch(/<MrbReservationHeader/);
    expect(bookingsPageSrc).toMatch(/<MrbReservationFolioBlock/);
    expect(bookingsPageSrc).toMatch(/<MrbFolioRoomBreakdown/);
    expect(bookingsPageSrc).toMatch(/<MrbRoomsSection/);
  });

  it("locks cancellation scope per surface (Cancel all N rooms in Group Actions, Cancel Room X in Room Actions)", () => {
    expect(bookingsPageSrc).toMatch(/data-testid="mrb-cancel-all-rooms-btn"/);
    expect(bookingsPageSrc).toMatch(/onConfirm=\{\(reason\) => void handleCancelBooking\(reason, "reservation"\)\}/);
    expect(bookingsPageSrc).toMatch(/Cancel Room \$\{selectedBooking\.roomNumber\}/);
  });

  it("provides one-click IDG jump links from MRB Folio to the affected room's Check-in tab", () => {
    expect(bookingsPageSrc).toMatch(/data-testid="mrb-idg-jump-banner"/);
    expect(bookingsPageSrc).toMatch(/setIsMrbFolioExpanded\(false\);\s*setMrbRoomTab\("check-in"\);/);
  });
});
