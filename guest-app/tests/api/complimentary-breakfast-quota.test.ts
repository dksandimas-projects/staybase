import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  applyComplimentaryBreakfastQuota,
  applyRoomTypeDefaults,
  normalizeBreakfastConfig,
  normalizeIncludedBreakfastGuestsPerRoom,
  normalizeRoomTypeIncludedBreakfastOverride,
  recomputeBreakfastTotal,
  resolveIncludedBreakfastQuota
} from "@spark-inn/shared";
import { validateBreakfastSelections } from "../../server/lib/breakfast-selections";

const ROOT = path.resolve(__dirname, "../../..");

describe("Addendum #6: Configurable Complimentary Breakfast Quota", () => {
  describe("Normalizers & quota resolution", () => {
    it("normalizes hotel default quota (0..20, default 0)", () => {
      expect(normalizeIncludedBreakfastGuestsPerRoom(undefined)).toBe(0);
      expect(normalizeIncludedBreakfastGuestsPerRoom(-3)).toBe(0);
      expect(normalizeIncludedBreakfastGuestsPerRoom(0)).toBe(0);
      expect(normalizeIncludedBreakfastGuestsPerRoom(2)).toBe(2);
      expect(normalizeIncludedBreakfastGuestsPerRoom(2.9)).toBe(2);
      expect(normalizeIncludedBreakfastGuestsPerRoom(99)).toBe(20);
    });

    it("normalizes room-type override (null = inherit, 0 = explicit disable)", () => {
      expect(normalizeRoomTypeIncludedBreakfastOverride(undefined)).toBeNull();
      expect(normalizeRoomTypeIncludedBreakfastOverride(null)).toBeNull();
      expect(normalizeRoomTypeIncludedBreakfastOverride("")).toBeNull();
      expect(normalizeRoomTypeIncludedBreakfastOverride(0)).toBe(0);
      expect(normalizeRoomTypeIncludedBreakfastOverride("0")).toBe(0);
      expect(normalizeRoomTypeIncludedBreakfastOverride(3)).toBe(3);
      expect(normalizeRoomTypeIncludedBreakfastOverride(50)).toBe(20);
    });

    it("resolves effective quota with room-type override winning over hotel default (including explicit 0)", () => {
      expect(resolveIncludedBreakfastQuota(null, 2)).toBe(2);
      expect(resolveIncludedBreakfastQuota(undefined, 2)).toBe(2);
      expect(resolveIncludedBreakfastQuota(0, 2)).toBe(0);
      expect(resolveIncludedBreakfastQuota(4, 2)).toBe(4);
      expect(resolveIncludedBreakfastQuota(null, 0)).toBe(0);
    });

    it("surfaces defaultIncludedBreakfastGuestsPerRoom through normalizeBreakfastConfig and includedBreakfastGuestsPerRoom through applyRoomTypeDefaults", () => {
      const cfg = normalizeBreakfastConfig({
        isEnabled: true,
        cutoffsEnabled: true,
        cutoffTime: "20:00",
        cutoffTimezone: "Asia/Manila",
        defaultIncludedBreakfastGuestsPerRoom: 2,
        meals: []
      });
      expect(cfg.defaultIncludedBreakfastGuestsPerRoom).toBe(2);

      const rt = applyRoomTypeDefaults({
        value: "Deluxe",
        label: "Deluxe Room",
        maxCapacity: 2,
        includedBreakfastGuestsPerRoom: 3
      });
      expect(rt.includedBreakfastGuestsPerRoom).toBe(3);
    });
  });

  describe("applyComplimentaryBreakfastQuota slot allocation engine", () => {
    it("prices first N ordered meals per morning at ₱0 regardless of meal or guest slot, and charges extras at catalog price", () => {
      const raw = {
        "2026-12-20-adult-2": { mealId: "m1", mealName: "Tapsilog", price: 280, removedAt: null },
        "2026-12-20-child-1": { mealId: "m2", mealName: "Pancakes", price: 220, removedAt: null },
        "2026-12-20-extra-1": { mealId: "m3", mealName: "Longsilog", price: 260, removedAt: null },
        "2026-12-21-adult-1": { mealId: "m1", mealName: "Tapsilog", price: 280, removedAt: null }
      };
      const priced = applyComplimentaryBreakfastQuota(raw, 2);

      // Day 1: 3 ordered -> adult-2 & child-1 are complimentary (₱0), extra-1 pays ₱260
      expect(priced["2026-12-20-adult-2"].price).toBe(0);
      expect(priced["2026-12-20-adult-2"].isComplimentary).toBe(true);
      expect(priced["2026-12-20-adult-2"].originalPrice).toBe(280);

      expect(priced["2026-12-20-child-1"].price).toBe(0);
      expect(priced["2026-12-20-child-1"].isComplimentary).toBe(true);
      expect(priced["2026-12-20-child-1"].originalPrice).toBe(220);

      expect(priced["2026-12-20-extra-1"].price).toBe(260);
      expect(priced["2026-12-20-extra-1"].isComplimentary).toBe(false);
      expect(priced["2026-12-20-extra-1"].originalPrice).toBe(260);

      // Day 2: 1 ordered -> complimentary (₱0)
      expect(priced["2026-12-21-adult-1"].price).toBe(0);
      expect(priced["2026-12-21-adult-1"].isComplimentary).toBe(true);

      expect(recomputeBreakfastTotal(priced as any)).toBe(260);
    });

    it("does not count removed entries toward the morning quota (removing a complimentary meal yields ₱0)", () => {
      const raw = {
        "2026-12-20-adult-1": { mealId: "m1", mealName: "Tapsilog", price: 0, originalPrice: 280, isComplimentary: true, removedAt: "2026-12-19T01:00:00Z" },
        "2026-12-20-adult-2": { mealId: "m2", mealName: "Longsilog", price: 260, removedAt: null },
        "2026-12-20-child-1": { mealId: "m3", mealName: "Tocilog", price: 250, removedAt: null }
      };
      const priced = applyComplimentaryBreakfastQuota(raw, 2);
      // Both active meals fit inside quota 2
      expect(priced["2026-12-20-adult-2"].price).toBe(0);
      expect(priced["2026-12-20-adult-2"].isComplimentary).toBe(true);
      expect(priced["2026-12-20-child-1"].price).toBe(0);
      expect(priced["2026-12-20-child-1"].isComplimentary).toBe(true);
      expect(recomputeBreakfastTotal(priced as any)).toBe(0);
    });

    it("enforces quota authoritatively inside validateBreakfastSelections", () => {
      const res = validateBreakfastSelections({
        selections: {
          "2026-12-20-adult-1": { mealId: "m1", mealName: "Tapsilog", price: 999 },
          "2026-12-20-adult-2": { mealId: "m2", mealName: "Longsilog", price: 999 },
          "2026-12-20-adult-3": { mealId: "m1", mealName: "Tapsilog", price: 0 }
        },
        breakfastConfig: {
          isEnabled: true,
          cutoffsEnabled: false,
          cutoffTime: "20:00",
          cutoffTimezone: "Asia/Manila",
          frontDeskOverrideEnabled: true,
          servedGraceMinutes: 15,
          defaultMealInstructions: "",
          defaultIncludedBreakfastGuestsPerRoom: 2,
          meals: [
            { id: "m1", name: "Tapsilog", description: "", price: 280, displayOrder: 1, isActive: true },
            { id: "m2", name: "Longsilog", description: "", price: 260, displayOrder: 2, isActive: true }
          ],
          updatedAt: "",
          updatedBy: ""
        },
        now: new Date("2026-12-18T10:00:00+08:00"),
        includedQuotaPerMorning: 2
      });
      expect(res).not.toBeNull();
      expect(res!.entries["2026-12-20-adult-1"].price).toBe(0);
      expect(res!.entries["2026-12-20-adult-1"].isComplimentary).toBe(true);
      expect(res!.entries["2026-12-20-adult-2"].price).toBe(0);
      expect(res!.entries["2026-12-20-adult-2"].isComplimentary).toBe(true);
      // 3rd meal ignores tampered client price 0 and charges live catalog 280!
      expect(res!.entries["2026-12-20-adult-3"].price).toBe(280);
      expect(res!.entries["2026-12-20-adult-3"].isComplimentary).toBe(false);
      expect(res!.total).toBe(280);
    });
  });

  describe("Server & UI contract pins", () => {
    it("wires includedQuotaPerMorning in bookings.ts, breakfast-manage.ts, and breakfast-staff-update.ts", () => {
      const bookingsSrc = fs.readFileSync(path.join(ROOT, "guest-app/server/handlers/bookings.ts"), "utf8");
      expect(bookingsSrc).toContain("includedQuotaPerMorning: includedBreakfastQuotaPerMorning");
      expect(bookingsSrc).toContain("includedQuotaPerMorning: walkinIncludedBreakfastQuotaPerMorning");

      const manageSrc = fs.readFileSync(path.join(ROOT, "guest-app/server/handlers/breakfast-manage.ts"), "utf8");
      expect(manageSrc).toContain("includedBreakfastQuota");
      expect(manageSrc).toContain("applyComplimentaryBreakfastQuota");

      const staffSrc = fs.readFileSync(path.join(ROOT, "guest-app/server/handlers/breakfast-staff-update.ts"), "utf8");
      expect(staffSrc).toContain("applyComplimentaryBreakfastQuota");
    });

    it("surfaces Included (₱0) badge in BookingPage.tsx and ManageBreakfastPage.tsx", () => {
      const bookingPageSrc = fs.readFileSync(path.join(ROOT, "guest-app/src/pages/BookingPage.tsx"), "utf8");
      expect(bookingPageSrc).toContain("complimentary-breakfast-banner");
      expect(bookingPageSrc).toContain("Included (₱0)");

      const managePageSrc = fs.readFileSync(path.join(ROOT, "guest-app/src/pages/ManageBreakfastPage.tsx"), "utf8");
      expect(managePageSrc).toContain("Included (₱0)");
    });
  });
});
