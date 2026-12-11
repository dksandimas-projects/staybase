import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Staff Spark Essentials Orders (Dec 2026)", () => {
  const storeHandlerSrc = readFileSync(
    resolve(__dirname, "../../server/handlers/store.ts"),
    "utf8"
  );

  it("supports staff walk-in non-booking orders with roomId/roomNumber sentinels and bookingId: null", () => {
    expect(storeHandlerSrc).toMatch(/const isStaffWalkIn = isStaffRequest && body\.isWalkIn === true;/);
    expect(storeHandlerSrc).toMatch(/const roomId = isStaffWalkIn \? "walk-in" : String\(body\.roomId\)\.trim\(\);/);
    expect(storeHandlerSrc).toMatch(/const roomNumber = isStaffWalkIn \? "WALK-IN" : String\(body\.roomNumber\)\.trim\(\);/);
    expect(storeHandlerSrc).toMatch(/if \(isStaffWalkIn\) \{\s*bookingId = null;/);
  });

  it("rejects add-to-bill on walk-in store orders with 400", () => {
    expect(storeHandlerSrc).toMatch(
      /if \(isStaffWalkIn && body\.paymentMethod === "add-to-bill"\) \{\s*return res\.status\(400\)\.json\(/
    );
  });

  it("allows explicit staff booking-linked store orders for any non-cancelled stay on the matching room", () => {
    expect(storeHandlerSrc).toMatch(/else if \(requestedBookingId\)/);
    expect(storeHandlerSrc).toMatch(/if \(stayRoom !== roomNumber \|\| stayStatus === "cancelled"\) \{\s*throw new Error\("NO_ACTIVE_BOOKING"\);/);
  });

  it("bypasses online payment proof upload for staff-authenticated counter orders", () => {
    expect(storeHandlerSrc).toMatch(
      /if \(!isStaffRequest && isOnlinePaymentMethod && !paymentProofPath && !paymentProofUrl\)/
    );
  });

  it("stamps handledBy and notes on staff-created orders", () => {
    expect(storeHandlerSrc).toMatch(/handledBy:\s*isStaffRequest \? String\(req\.staff\?\.uid \|\| ""\) : ""/);
    expect(storeHandlerSrc).toMatch(/notes:\s*staffNotes/);
  });
});
