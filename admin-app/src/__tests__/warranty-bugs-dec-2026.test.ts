import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Warranty Bug Fixes (Dec 2026) — Admin App", () => {
  describe("Bug #5 — IntercomInboxPage checked-in visibility", () => {
    const inboxSrc = readFileSync(
      resolve(__dirname, "../pages/IntercomInboxPage.tsx"),
      "utf8"
    );

    it("tracks checkedInBookingByRoom from bookings and includes checked-in rooms in allThreadRooms", () => {
      expect(inboxSrc).toMatch(/const checkedInBookingByRoom = useMemo/);
      expect(inboxSrc).toMatch(/booking\.status === "checked-in" && booking\.roomNumber/);
      expect(inboxSrc).toMatch(/checkedInBookingByRoom\.has\(room\.roomNumber\)/);
    });

    it("keeps a room with a new checked-in stay in Active even if a previous stay thread was resolved", () => {
      expect(inboxSrc).toMatch(/isResolvedForCurrentStay/);
      expect(inboxSrc).toMatch(/thread\.currentStayId === activeStayId/);
    });
  });

  describe("Bug #10 — Room unblock flow & calendar block cleanup", () => {
    const contextSrc = readFileSync(
      resolve(__dirname, "../context/AdminContext.tsx"),
      "utf8"
    );
    const roomsPageSrc = readFileSync(
      resolve(__dirname, "../pages/RoomsPage.tsx"),
      "utf8"
    );

    it("AdminContext.updateRoomConfig clears blockedFrom/blockedTo via deleteField() when unblocking and returns success/error", () => {
      expect(contextSrc).toMatch(/const isClearingBlock =/);
      expect(contextSrc).toMatch(/dataToUpdate\.blockedFrom = deleteField\(\)/);
      expect(contextSrc).toMatch(/dataToUpdate\.blockedTo = deleteField\(\)/);
      expect(contextSrc).toMatch(/return \{ success: true \};/);
    });

    it("AdminContext.unblockRoom clears room-level block AND cancels active roomBlocks for that room", () => {
      expect(contextSrc).toMatch(/const unblockRoom = async \(/);
      expect(contextSrc).toMatch(/roomBlocks\.filter\(\s*\(b\) => b\.roomId === roomId && b\.status !== "cancelled"/);
      expect(contextSrc).toMatch(/await cancelRoomBlock\(block\.id\)/);
    });

    it("RoomsPage awaits updateRoomConfig, exposes one-click Unblock on cards & drawer, and confirms calendar block cancellation", () => {
      expect(roomsPageSrc).toMatch(/const result = await updateRoomConfig\(/);
      expect(roomsPageSrc).toMatch(/data-testid=\{`unblock-room-\$\{room\.roomNumber\}`\}/);
      expect(roomsPageSrc).toMatch(/data-testid="drawer-unblock-room-btn"/);
      expect(roomsPageSrc).toMatch(/data-testid="confirm-unblock-room-btn"/);
      expect(roomsPageSrc).toMatch(/active calendar date-range block/);
    });
  });
});
