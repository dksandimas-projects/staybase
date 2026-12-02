import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const useRoomTypesSrc = readFileSync(
  resolve(__dirname, "../hooks/useRoomTypes.ts"),
  "utf8"
);
const roomsPageSrc = readFileSync(
  resolve(__dirname, "../pages/RoomsPage.tsx"),
  "utf8"
);
const corporateStaysPageSrc = readFileSync(
  resolve(__dirname, "../pages/CorporateStaysPage.tsx"),
  "utf8"
);

describe("Rooms page missing-cards race condition", () => {
  it("derives roomTypes synchronously via useMemo (no useState + useEffect lag behind loading)", () => {
    // Regression: mirroring `config` into `useState(DEFAULT_ROOM_TYPES)` via
    // `useEffect` left a render frame where `loading === false` while
    // `roomTypes` still held `DEFAULT_ROOM_TYPES`, stranding newly-keyed live
    // room types (like Superior / Deluxe) at opacity: 0.
    expect(useRoomTypesSrc).toMatch(/const roomTypes = useMemo/);
    expect(useRoomTypesSrc).not.toMatch(/useState<RoomTypeEntry\[\]>/);
    expect(useRoomTypesSrc).not.toMatch(/\buseEffect\s*\(/);
  });

  it("animates the /rooms grid with animate='visible' instead of whileInView + once: true", () => {
    expect(roomsPageSrc).toMatch(/animate:\s*"visible"/);
    expect(roomsPageSrc).not.toMatch(/whileInView:\s*"visible"/);
  });

  it("keys the CorporateStaysPage accommodationTypes stagger grid on loaded type values", () => {
    expect(corporateStaysPageSrc).toMatch(
      /key=\{accommodationTypes\.map\(\(t\) => t\.value\)\.join\(","\)\}/
    );
  });
});
