import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildBookingsCsv,
  buildStoreOrdersCsv,
  getNextStoreOrderAction
} from "../utils/bookingsExport";

describe("Bookings & Store Orders UX Improvements", () => {
  describe("bookingsExport helpers", () => {
    it("buildBookingsCsv includes guest breakdown columns and neutralizes CSV formula injection", () => {
      const csv = buildBookingsCsv([
        {
          id: "b1",
          bookingRef: "SI-20261211-00001",
          guestName: "=CMD('calc')",
          roomNumber: "202",
          roomType: "deluxe",
          checkIn: "2026-12-20",
          checkOut: "2026-12-22",
          numNights: 2,
          numAdults: 2,
          numChildren: 1,
          extraBedCount: 1,
          numGuests: 4,
          status: "confirmed",
          totalPrice: 5500,
          source: "online"
        } as any
      ]);

      const lines = csv.split("\n");
      expect(lines[0]).toContain("Adults,Children,Extra Persons,Total Guests");
      expect(lines[1]).toContain("'=CMD('calc')");
      expect(lines[1]).toContain(",2,1,1,4,confirmed,5500,online");
    });

    it("buildStoreOrdersCsv formats items cleanly", () => {
      const csv = buildStoreOrdersCsv([
        {
          id: "o1",
          orderRef: "SO-001",
          roomNumber: "101",
          guestName: "Maria, Santos",
          items: [
            { name: "Bottled Water", quantity: 2 },
            { name: "Chips", quantity: 1 }
          ],
          totalAmount: 180,
          paymentMethod: "cash",
          status: "pending"
        } as any
      ]);

      const lines = csv.split("\n");
      expect(lines[0]).toBe("Order Ref,Room,Guest Name,Items,Total (PHP),Payment Method,Status");
      expect(lines[1]).toBe('SO-001,101,"Maria, Santos",Bottled Water x2; Chips x1,180,cash,pending');
    });

    it("getNextStoreOrderAction returns the right progression and null on terminal states", () => {
      expect(getNextStoreOrderAction("placed")).toEqual({ nextStatus: "confirmed", label: "Confirm" });
      expect(getNextStoreOrderAction("confirmed")).toEqual({ nextStatus: "out-for-delivery", label: "Send Out" });
      expect(getNextStoreOrderAction("out-for-delivery")).toEqual({ nextStatus: "delivered", label: "Mark Delivered" });
      expect(getNextStoreOrderAction("delivered")).toBeNull();
      expect(getNextStoreOrderAction("cancelled")).toBeNull();
    });
  });

  describe("BookingsPage & StorePage UX wiring", () => {
    const src = readFileSync(resolve(__dirname, "../pages/BookingsPage.tsx"), "utf8");
    const storeSrc = readFileSync(resolve(__dirname, "../pages/StorePage.tsx"), "utf8");

    it("uses 44px main tabs with a live pending count badge on StorePage", () => {
      expect(storeSrc).toMatch(/data-testid="tab-store-orders"/);
      expect(storeSrc).toMatch(/data-testid="tab-store-inventory"/);
      expect(storeSrc).toMatch(/data-testid="store-orders-tab-badge"/);
    });

    it("renders Export CSV, Print, Pagination, Store Order quick-advance, Room-to-Booking jump, collapsible early check-in banner, and shared Spark Essentials order entry points", () => {
      expect(src).toMatch(/data-testid="export-filtered-csv-btn"/);
      expect(src).toMatch(/data-testid="print-list-btn"/);
      expect(src).toMatch(/data-testid="table-pagination"/);
      expect(storeSrc).toMatch(/data-testid=\{`store-quick-advance-\$\{row\.orderRef\}`\}/);
      expect(storeSrc).toMatch(/data-testid=\{`store-jump-booking-\$\{row\.orderRef\}`\}/);
      expect(src).toMatch(/data-testid="early-checkin-resolved-banner"/);
      expect(src).toMatch(/data-testid="expand-early-checkin-btn"/);
      expect(src).toMatch(/aria-expanded=\{isExpanded\}/);
      expect(src).toMatch(/handleToggleEarlyCheckIn/);
      expect(storeSrc).toMatch(/data-testid="new-store-order-btn"/);
      expect(src).toMatch(/<BookingStoreOrdersCard/);
      expect(src).toMatch(/<CreateStoreOrderModal/);
      expect(storeSrc).toMatch(/<CreateStoreOrderModal/);
    });
  });

  describe("BookingDrawerWorkspace polish", () => {
    const drawerSrc = readFileSync(resolve(__dirname, "../components/BookingDrawerWorkspace.tsx"), "utf8");

    it("includes copyable booking ref, clickable mailto/tel, merged Payment & Folio card, Actions & Emails tab, collapsible special requests editor, compact readiness bar, and tab badges", () => {
      expect(drawerSrc).toMatch(/data-testid="copy-booking-ref-btn"/);
      expect(drawerSrc).toMatch(/href=\{`mailto:\$\{booking\.guestEmail\}`\}/);
      expect(drawerSrc).toMatch(/href=\{`tel:\$\{String\(booking\.guestPhone/);
      expect(drawerSrc).toMatch(/data-testid="booking-payment-summary-card"/);
      expect(drawerSrc).toMatch(/desktopLabel:\s*"Actions & Emails"/);
      expect(drawerSrc).toMatch(/data-testid="special-requests-editor-toggle"/);
      expect(drawerSrc).toMatch(/data-testid="checkin-readiness-optional-toggle"/);
      expect(drawerSrc).toMatch(/aria-expanded=\{isExpanded\}/);
      expect(drawerSrc).toMatch(/data-testid="tab-badge-folio"/);
      expect(drawerSrc).toMatch(/data-testid="tab-badge-breakfast"/);
      expect(drawerSrc).toMatch(/data-testid="tab-badge-checkin"/);
    });
  });

  describe("Re-verify Discount ID & Compact MRB Strip", () => {
    const src = readFileSync(resolve(__dirname, "../pages/BookingsPage.tsx"), "utf8");

    it("shows uploaded discount ID photo preview and staff display name in Re-verify ID confirmation", () => {
      expect(src).toMatch(/data-testid="reverify-discount-id-preview"/);
      expect(src).toMatch(/data-testid="reverify-discount-no-id"/);
      expect(src).toMatch(/staffNameFor\(staffNameMap,\s*selectedBooking\.discountRejectedBy,\s*"Staff"\)/);
    });

    it("uses status-dot room pills in the MRB rooms section", () => {
      const mrbRoomsSrc = readFileSync(resolve(__dirname, "../components/MrbRoomsSection.tsx"), "utf8");
      expect(mrbRoomsSrc).toMatch(/rooms\.map\(\(sibling\) => \{/);
      expect(mrbRoomsSrc).toMatch(/const dotColor =/);
    });
  });

  describe("Staff Spark Essentials Order Modal & Folio Card", () => {
    const modalSrc = readFileSync(resolve(__dirname, "../components/CreateStoreOrderModal.tsx"), "utf8");
    const cardSrc = readFileSync(resolve(__dirname, "../components/BookingStoreOrdersCard.tsx"), "utf8");

    it("restricts Spark Essentials tab orders to checked-in stays while allowing non-cancelled bookings from the booking drawer", () => {
      expect(modalSrc).toMatch(/\.filter\(\(b\) => b\.status === "checked-in"\)/);
      expect(cardSrc).toMatch(/const canPlaceOrder = booking\.status !== "cancelled";/);
    });

    it("supports walk-in non-booking mode and disallows add-to-bill on walk-ins", () => {
      expect(modalSrc).toMatch(/const \[orderMode, setOrderMode\] = useState<"room" \| "walkin">\("room"\);/);
      expect(modalSrc).toMatch(/source\.filter\(\(m\) => m\.method !== "add-to-bill"\)/);
      expect(modalSrc).toMatch(/isWalkIn/);
    });

    it("uses configured store payment methods prop instead of a hardcoded list", () => {
      expect(modalSrc).toMatch(/paymentMethods:\s*Array<\{\s*method:\s*string;\s*label:\s*string\s*\}>/);
      expect(modalSrc).toMatch(/const source = paymentMethods\.length > 0 \? paymentMethods : fallback;/);
    });

    it("renders unbilled room-bill badge and New Order CTA in BookingStoreOrdersCard", () => {
      expect(cardSrc).toMatch(/data-testid="booking-store-orders-card"/);
      expect(cardSrc).toMatch(/data-testid="booking-store-unbilled-badge"/);
      expect(cardSrc).toMatch(/data-testid="booking-drawer-new-store-order-btn"/);
    });
  });
});
