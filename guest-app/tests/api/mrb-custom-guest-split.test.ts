import { describe, it, expect } from "vitest";
import { validateCustomRoomSplit } from "../../src/utils/bookingRoomCart";

const deluxeType = {
  value: "deluxe",
  label: "Deluxe Room",
  maxCapacity: 2,
  maxChildren: 2,
  maxExtraBeds: 2,
  maxTotalGuests: 5
};

const standardType = {
  value: "standard",
  label: "Standard Room",
  maxCapacity: 2,
  maxChildren: 1,
  maxExtraBeds: 0,
  maxTotalGuests: null
};

describe("MRB Option A: validateCustomRoomSplit", () => {
  it("accepts a valid split within base capacity", () => {
    const res = validateCustomRoomSplit({ numAdults: 2, numChildren: 2, extraBedCount: 0 }, deluxeType);
    expect(res.valid).toBe(true);
    expect(res.error).toBeNull();
    expect(res.requiredExtraBeds).toBe(0);
  });

  it("rejects a room with 0 adults", () => {
    const res = validateCustomRoomSplit({ numAdults: 0, numChildren: 2, extraBedCount: 0 }, deluxeType);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/at least 1 adult/i);
  });

  it("accepts overflow within maxExtraBeds and maxTotalGuests (3A + 2C = 5 with 1 extra person)", () => {
    const res = validateCustomRoomSplit({ numAdults: 3, numChildren: 2, extraBedCount: 1 }, deluxeType);
    expect(res.valid).toBe(true);
    expect(res.requiredExtraBeds).toBe(1);
  });

  it("rejects when required extra persons are not selected", () => {
    const res = validateCustomRoomSplit({ numAdults: 3, numChildren: 2, extraBedCount: 0 }, deluxeType);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Select at least 1 extra person/i);
  });

  it("rejects when total guests exceed maxTotalGuests even if extra beds would cover overflow", () => {
    const res = validateCustomRoomSplit({ numAdults: 3, numChildren: 3, extraBedCount: 2 }, deluxeType);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/maximum of 5 total guests/i);
  });

  it("rejects overflow on a room type with 0 extra beds allowed", () => {
    const res = validateCustomRoomSplit({ numAdults: 3, numChildren: 0, extraBedCount: 0 }, standardType);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/allows at most 0/i);
  });
});
