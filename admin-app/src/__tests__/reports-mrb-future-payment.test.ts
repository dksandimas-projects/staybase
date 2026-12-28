import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("ReportsPage MRB future-confirmed payment attribution", () => {
  it("counts reservation-scoped payments (`p.sourceId === b.reservationId`) for non-lead MRB rooms", () => {
    const src = readFileSync(
      resolve(__dirname, "../pages/ReportsPage.tsx"),
      "utf8"
    );
    const blockStart = src.indexOf("// 3. Exclude future confirmed bookings that have no payments recorded");
    expect(blockStart).toBeGreaterThan(-1);
    const block = src.slice(blockStart, blockStart + 900);
    expect(block).toContain("p.bookingId === b.id");
    expect(block).toContain("p.sourceId === b.reservationId");
    expect(block).toContain("p.bookingId === b.reservationId");
  });
});
