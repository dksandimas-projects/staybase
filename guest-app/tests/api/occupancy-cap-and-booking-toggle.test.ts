import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  applyRoomTypeDefaults,
  checkRoomTotalOccupancy,
  DEFAULT_ONLINE_BOOKING_DISABLED_MESSAGE,
  deriveRoomTypeCapacityFit,
  normalizeCorporateBookingEnabled,
  normalizeMaxTotalGuests,
  normalizeOnlineBookingDisabledMessage,
  normalizeOnlineBookingEnabled,
  requiredExtraBedsFor,
  resolveOnlineBookingDisabledMessage
} from "@spark-inn/shared";
import { buildPublicHotelConfig } from "../../server/lib/publicHotelConfig";
import { rebalanceGuestDistribution } from "../../src/utils/bookingRoomCart";

describe("Addendum No. 1 (#2): Per-Room Max Total Occupancy Cap", () => {
  it("normalizes maxTotalGuests (blank/0/invalid -> null, positive -> floored integer)", () => {
    expect(normalizeMaxTotalGuests(undefined)).toBeNull();
    expect(normalizeMaxTotalGuests(null)).toBeNull();
    expect(normalizeMaxTotalGuests("")).toBeNull();
    expect(normalizeMaxTotalGuests(0)).toBeNull();
    expect(normalizeMaxTotalGuests(-2)).toBeNull();
    expect(normalizeMaxTotalGuests("abc")).toBeNull();
    expect(normalizeMaxTotalGuests(5)).toBe(5);
    expect(normalizeMaxTotalGuests("5")).toBe(5);
    expect(normalizeMaxTotalGuests(5.9)).toBe(5);
  });

  it("enforces hard total cap alongside existing extra-bed overflow math (Deluxe = 2A + 2C + 3 extra, max 5 total)", () => {
    const deluxe = applyRoomTypeDefaults({
      value: "deluxe",
      label: "Deluxe Room",
      maxCapacity: 2,
      maxChildren: 2,
      maxExtraBeds: 3,
      maxTotalGuests: 5
    });
    expect(deluxe.maxTotalGuests).toBe(5);

    // 2 adults + 2 children = 4 total -> fits without extra bed
    expect(checkRoomTotalOccupancy({ numAdults: 2, numChildren: 2, maxTotalGuests: deluxe.maxTotalGuests }).exceedsTotalCap).toBe(false);
    expect(requiredExtraBedsFor({ numAdults: 2, numChildren: 2, maxCapacity: 2, maxChildren: 2 }).requiredExtraBeds).toBe(0);
    expect(deriveRoomTypeCapacityFit({ type: deluxe, numAdults: 2, numChildren: 2, currentCartCount: 1 }).state).toBe("tight");

    // 2 adults + 3 children = 5 total -> 3rd child overflows into 1 extra bed, within hard cap of 5
    expect(checkRoomTotalOccupancy({ numAdults: 2, numChildren: 3, maxTotalGuests: deluxe.maxTotalGuests }).exceedsTotalCap).toBe(false);
    expect(requiredExtraBedsFor({ numAdults: 2, numChildren: 3, maxCapacity: 2, maxChildren: 2 }).requiredExtraBeds).toBe(1);
    const fitFive = deriveRoomTypeCapacityFit({ type: deluxe, numAdults: 2, numChildren: 3, currentCartCount: 1 });
    expect(fitFive.state).toBe("tight");
    expect(fitFive.extraBedsNeeded).toBe(1);

    // 3 adults + 3 children = 6 total -> overflow is 2 (<= 3 extra beds), BUT exceeds hard cap of 5!
    const sixCheck = checkRoomTotalOccupancy({ numAdults: 3, numChildren: 3, maxTotalGuests: deluxe.maxTotalGuests });
    expect(sixCheck.exceedsTotalCap).toBe(true);
    expect(sixCheck.totalGuests).toBe(6);
    expect(sixCheck.maxTotalGuests).toBe(5);

    const fitSix = deriveRoomTypeCapacityFit({ type: deluxe, numAdults: 3, numChildren: 3, currentCartCount: 1 });
    expect(fitSix.state).toBe("doesnt-fit");
    expect(fitSix.roomsNeeded).toBe(2);
  });

  it("caps guest distribution per room in rebalanceGuestDistribution when maxTotalGuests is set", () => {
    const result = rebalanceGuestDistribution(
      [{ bookingId: "b1", roomType: "deluxe", rateChoice: "room-only", numAdults: 0, numChildren: 0, extraBedCount: 3 }],
      [{ value: "deluxe", maxCapacity: 2, maxChildren: 2, maxExtraBeds: 3, maxTotalGuests: 5 }],
      3,
      3
    );
    expect(result.rooms[0].numAdults + result.rooms[0].numChildren).toBe(5);
    expect(result.unassignedAdults + result.unassignedChildren).toBe(1);
  });

  it("projects maxTotalGuests in buildPublicHotelConfig", () => {
    const projected = buildPublicHotelConfig({
      roomTypes: [
        { value: "deluxe", label: "Deluxe", maxCapacity: 2, maxChildren: 2, maxExtraBeds: 3, maxTotalGuests: 5, pricePerNight: 3000 },
        { value: "standard", label: "Standard", maxCapacity: 2, maxChildren: 1, pricePerNight: 2000 }
      ]
    });
    expect(projected.roomTypes[0].maxTotalGuests).toBe(5);
    expect(projected.roomTypes[1].maxTotalGuests).toBeNull();
  });
});

describe("Addendum No. 1 (#13): Separate Public & Corporate Online Booking Toggles", () => {
  it("fails OPEN by default and only disables on explicit false", () => {
    expect(normalizeOnlineBookingEnabled(undefined)).toBe(true);
    expect(normalizeOnlineBookingEnabled(null)).toBe(true);
    expect(normalizeOnlineBookingEnabled("")).toBe(true);
    expect(normalizeOnlineBookingEnabled(true)).toBe(true);
    expect(normalizeOnlineBookingEnabled("true")).toBe(true);
    expect(normalizeOnlineBookingEnabled(false)).toBe(false);
    expect(normalizeOnlineBookingEnabled("false")).toBe(false);
    expect(normalizeOnlineBookingEnabled("FALSE")).toBe(false);

    expect(normalizeCorporateBookingEnabled(undefined)).toBe(true);
    expect(normalizeCorporateBookingEnabled(false)).toBe(false);
    expect(normalizeCorporateBookingEnabled("false")).toBe(false);
  });

  it("normalizes and resolves disabled notice message with fallback", () => {
    expect(normalizeOnlineBookingDisabledMessage(undefined)).toBe("");
    expect(normalizeOnlineBookingDisabledMessage("   ")).toBe("");
    expect(resolveOnlineBookingDisabledMessage("")).toBe(DEFAULT_ONLINE_BOOKING_DISABLED_MESSAGE);
    expect(resolveOnlineBookingDisabledMessage("  Closed for system upgrade  ")).toBe("Closed for system upgrade");
  });

  it("projects separate public & corporate booking toggles in buildPublicHotelConfig", () => {
    const defaultProj = buildPublicHotelConfig({});
    expect(defaultProj.onlineBookingEnabled).toBe(true);
    expect(defaultProj.corporateBookingEnabled).toBe(true);
    expect(defaultProj.onlineBookingDisabledMessage).toBe("");

    const publicOffOnly = buildPublicHotelConfig({
      onlineBookingEnabled: false,
      corporateBookingEnabled: true,
      onlineBookingDisabledMessage: "Public booking paused for maintenance."
    });
    expect(publicOffOnly.onlineBookingEnabled).toBe(false);
    expect(publicOffOnly.corporateBookingEnabled).toBe(true);
    expect(publicOffOnly.onlineBookingDisabledMessage).toBe("Public booking paused for maintenance.");

    const corpOffOnly = buildPublicHotelConfig({
      onlineBookingEnabled: true,
      corporateBookingEnabled: false
    });
    expect(corpOffOnly.onlineBookingEnabled).toBe(true);
    expect(corpOffOnly.corporateBookingEnabled).toBe(false);
  });

  it("pins server 503 ONLINE_BOOKING_DISABLED guard and total occupancy enforcement in bookings.ts", () => {
    const bookingsSource = fs.readFileSync(
      path.resolve(__dirname, "../../server/handlers/bookings.ts"),
      "utf8"
    );
    expect(bookingsSource).toContain('code: "ONLINE_BOOKING_DISABLED"');
    expect(bookingsSource).toContain("res.status(503).json");
    expect(bookingsSource).toContain("checkRoomTotalOccupancy");
  });

  it("pins AdminContext MRB-15-10 hydration for maxTotalGuests and online booking switches", () => {
    const adminContextSource = fs.readFileSync(
      path.resolve(__dirname, "../../../admin-app/src/context/AdminContext.tsx"),
      "utf8"
    );
    expect(adminContextSource).toContain("maxTotalGuests: normalizeMaxTotalGuests(t.maxTotalGuests)");
    expect(adminContextSource).toContain("onlineBookingEnabled: normalizeOnlineBookingEnabled");
    expect(adminContextSource).toContain("corporateBookingEnabled: normalizeCorporateBookingEnabled");
  });

  it("pins guest useRoomTypes hydration for maxTotalGuests", () => {
    const useRoomTypesSource = fs.readFileSync(
      path.resolve(__dirname, "../../src/hooks/useRoomTypes.ts"),
      "utf8"
    );
    expect(useRoomTypesSource).toContain("maxTotalGuests: entry.maxTotalGuests");
  });

  it("pins SettingsPage instant-persisting toggles for public & corporate online booking", () => {
    const settingsSource = fs.readFileSync(
      path.resolve(__dirname, "../../../admin-app/src/pages/SettingsPage.tsx"),
      "utf8"
    );
    expect(settingsSource).toContain('handleOnlineBookingSwitchToggle("public", !onlineBookingEnabled)');
    expect(settingsSource).toContain('handleOnlineBookingSwitchToggle("corporate", !corporateBookingEnabled)');
    expect(settingsSource).toContain('name="maxTotalGuests"');
  });
});
