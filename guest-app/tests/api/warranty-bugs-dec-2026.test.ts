import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const mockRoomDocs = new Map<string, { id: string; data: Record<string, any>; ref: { update: ReturnType<typeof vi.fn> } }>();
const mockBookingDocs: Array<{ id: string; data: () => Record<string, any> }> = [];
const mockIntercomSets: Array<{ id: string; data: Record<string, any> }> = [];

vi.mock("../../server/lib/firebase-admin", () => ({
  adminDb: {
    collection: (name: string) => {
      if (name === "rooms") {
        return {
          doc: (id: string) => ({
            get: async () => {
              const entry = mockRoomDocs.get(id);
              return entry
                ? { exists: true, id: entry.id, data: () => entry.data, ref: entry.ref }
                : { exists: false, id, data: () => undefined };
            }
          }),
          where: (field: string, _op: string, value: any) => ({
            limit: () => ({
              get: async () => {
                const matches = Array.from(mockRoomDocs.values())
                  .filter((r) => r.data[field] === value)
                  .map((r) => ({ exists: true, id: r.id, data: () => r.data, ref: r.ref }));
                return { empty: matches.length === 0, docs: matches };
              }
            })
          })
        };
      }
      if (name === "bookings") {
        return {
          where: (field1: string, _op1: string, val1: any) => ({
            where: (field2: string, _op2: string, val2: any) => ({
              limit: () => ({
                get: async () => {
                  const matches = mockBookingDocs.filter((b) => {
                    const d = b.data();
                    return d[field1] === val1 && d[field2] === val2;
                  });
                  return { empty: matches.length === 0, docs: matches };
                }
              })
            })
          })
        };
      }
      if (name === "intercoms") {
        return {
          doc: (id: string) => ({
            get: async () => ({ exists: false, data: () => ({}) }),
            set: async (data: Record<string, any>) => {
              mockIntercomSets.push({ id, data });
            }
          })
        };
      }
      return { doc: () => ({ get: async () => ({ exists: false, data: () => ({}) }) }) };
    }
  }
}));

import { handleIntercomRoomStatus, handleVerifyIntercomGuest } from "../../server/handlers/intercom";

function createRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

describe("Warranty Bug Fixes (Dec 2026) — Guest & API", () => {
  beforeEach(() => {
    mockRoomDocs.clear();
    mockBookingDocs.length = 0;
    mockIntercomSets.length = 0;
  });

  describe("Bug #5 — Intercom intermittent unavailable/invalid fix", () => {
    it("handleIntercomRoomStatus reports occupied=true and self-heals drifted rooms.status when a checked-in booking exists", async () => {
      const updateSpy = vi.fn().mockResolvedValue(undefined);
      mockRoomDocs.set("room-101", {
        id: "room-101",
        data: { roomNumber: "101", status: "available", qrToken: "tok-101" },
        ref: { update: updateSpy }
      });
      mockBookingDocs.push({
        id: "bk-101",
        data: () => ({
          roomNumber: "101",
          status: "checked-in",
          bookingRef: "SI-20261211-00001",
          guestName: "Juan Dela Cruz",
          guestDetails: { firstName: "Juan", lastName: "Dela Cruz" }
        })
      });

      const res = createRes();
      await handleIntercomRoomStatus({ method: "GET", query: { roomId: "tok-101" } }, res);

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        success: true,
        data: { valid: true, roomNumber: "101", occupied: true }
      });
      expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ status: "occupied" }));
    });

    it("handleIntercomRoomStatus returns valid=false for unknown roomId without leaking PII", async () => {
      const res = createRes();
      await handleIntercomRoomStatus({ method: "GET", query: { roomId: "nonexistent" } }, res);

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        success: true,
        data: { valid: false, roomNumber: "", occupied: false }
      });
    });

    it("handleVerifyIntercomGuest explicitly sets resolved: false on intercoms/{roomNumber}", async () => {
      mockBookingDocs.push({
        id: "bk-102",
        data: () => ({
          roomNumber: "102",
          status: "checked-in",
          bookingRef: "SI-20261211-00002",
          guestName: "Maria Santos",
          guestDetails: { firstName: "Maria", lastName: "Santos" }
        })
      });

      const res = createRes();
      await handleVerifyIntercomGuest(
        { method: "POST", body: { roomNumber: "102", lastName: "Santos" } },
        res
      );

      expect(res.statusCode).toBe(200);
      expect(res.body?.success).toBe(true);
      expect(mockIntercomSets).toContainEqual(
        expect.objectContaining({
          id: "102",
          data: expect.objectContaining({ resolved: false, currentStayId: "bk-102" })
        })
      );
    });

    it("handleCheckinBooking re-opens intercoms/{roomNumber} with resolved: false after all reads (FOL-03)", () => {
      const bookingsSrc = readFileSync(resolve(__dirname, "../../server/handlers/bookings.ts"), "utf8");
      const match = bookingsSrc.match(/export async function handleCheckinBooking[\s\S]*?export async function handleCheckoutBooking/);
      expect(match).toBeTruthy();
      const body = match![0];
      expect(body).toMatch(/adminDb\.collection\("intercoms"\)\.doc\(checkinRoomNumber\)/);
      expect(body).toMatch(/resolved:\s*false/);
    });

    it("IntercomPage isolates fetchPublicHotelConfig errors and falls back to /api/intercom/room-status", () => {
      const intercomSrc = readFileSync(resolve(__dirname, "../../src/pages/IntercomPage.tsx"), "utf8");
      expect(intercomSrc).toMatch(/\/api\/intercom\/room-status\?roomId=/);
      expect(intercomSrc).toMatch(/try\s*\{\s*publicConfig = await fetchPublicHotelConfig\(\);\s*\}\s*catch/);
    });
  });

  describe("Bug #3 — Photo carousel slow-load fix", () => {
    it("RoomsPage renders loading indicator, error retry state, keyed image remount, adjacent preloading, and 44px nav buttons", () => {
      const roomsSrc = readFileSync(resolve(__dirname, "../../src/pages/RoomsPage.tsx"), "utf8");
      expect(roomsSrc).toMatch(/data-testid="carousel-loading-indicator"/);
      expect(roomsSrc).toMatch(/data-testid="carousel-error-state"/);
      expect(roomsSrc).toMatch(/data-testid="carousel-counter"/);
      expect(roomsSrc).toMatch(/key=\{`\$\{selectedPhoto\}-\$\{photoRetryNonce\}`\}/);
      expect(roomsSrc).toMatch(/onLoad=\{\(\) => setPhotoLoadState\("loaded"\)\}/);
      expect(roomsSrc).toMatch(/onError=\{\(\) => setPhotoLoadState\("error"\)\}/);
      expect(roomsSrc).toMatch(/new Image\(\)/);
      expect(roomsSrc).toMatch(/h-11 w-11/);
    });
  });
});
