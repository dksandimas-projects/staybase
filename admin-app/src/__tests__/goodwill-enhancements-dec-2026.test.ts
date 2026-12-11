import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Complimentary Enhancements (Dec 2026) — Admin App", () => {
  describe("Item #7 — Booking Drawer guest breakdown (Adults, Children, Extra Person)", () => {
    const contextSrc = readFileSync(resolve(__dirname, "../context/AdminContext.tsx"), "utf8");
    const workspaceSrc = readFileSync(resolve(__dirname, "../components/BookingDrawerWorkspace.tsx"), "utf8");
    const bookingsPageSrc = readFileSync(resolve(__dirname, "../pages/BookingsPage.tsx"), "utf8");

    it("AdminContext bookings mapper hydrates numAdults, numChildren, and extraBedCount (FOL-02)", () => {
      expect(contextSrc).toMatch(/numGuests:\s*data\.numGuests \|\| 0,\s*\n\s*numAdults:/);
      expect(contextSrc).toMatch(/numChildren:\s*typeof data\.numChildren === "number"/);
      expect(contextSrc).toMatch(/extraBedCount:\s*typeof data\.extraBedCount === "number"/);
    });

    it("BookingDrawerWorkspace renders compact header breakdown and exports 3-column BookingGuestBreakdownCard", () => {
      expect(workspaceSrc).toMatch(/data-testid="drawer-header-guest-breakdown"/);
      expect(workspaceSrc).toMatch(/export function BookingGuestBreakdownCard/);
      expect(workspaceSrc).toMatch(/data-testid="booking-guest-breakdown-card"/);
      expect(workspaceSrc).toMatch(/data-testid="breakdown-adults"/);
      expect(workspaceSrc).toMatch(/data-testid="breakdown-children"/);
      expect(workspaceSrc).toMatch(/data-testid="breakdown-extra"/);
    });

    it("BookingsPage renders BookingGuestBreakdownCard inside the Overview tab", () => {
      expect(bookingsPageSrc).toMatch(/<BookingGuestBreakdownCard booking=\{selectedBooking\} \/>/);
    });
  });

  describe("Items #9 & #12 — Admin Settings Messenger URL and Email Reply-To", () => {
    const settingsSrc = readFileSync(resolve(__dirname, "../pages/SettingsPage.tsx"), "utf8");

    it("exposes settings-messenger-url and settings-reply-to-email inputs and persists both to hotelConfig", () => {
      expect(settingsSrc).toMatch(/data-testid="settings-messenger-url"/);
      expect(settingsSrc).toMatch(/data-testid="settings-reply-to-email"/);
      expect(settingsSrc).toMatch(/replyToEmail:\s*replyToEmail\.trim\(\)/);
      expect(settingsSrc).toMatch(/messengerUrl:\s*messengerUrl\.trim\(\)/);
    });
  });
});
