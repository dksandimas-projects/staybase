import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatMemberSince, normalizeMemberSince } from "../utils/memberSince";

const srcRoot = resolve(__dirname, "..");

function read(path: string) {
  return readFileSync(resolve(srcRoot, path), "utf8");
}

describe("ProfilePage memberSince Timestamp normalization", () => {
  describe("normalizeMemberSince", () => {
    it("converts a Firestore Timestamp ({ seconds, nanoseconds, toDate }) to an ISO string", () => {
      const fixture = {
        seconds: 1764633600, // 2025-12-02T00:00:00.000Z
        nanoseconds: 0,
        toDate() {
          return new Date(this.seconds * 1000 + this.nanoseconds / 1_000_000);
        }
      };
      expect(normalizeMemberSince(fixture)).toBe("2025-12-02T00:00:00.000Z");
    });

    it("converts serialized Timestamp objects ({ seconds, nanoseconds } or { _seconds, _nanoseconds })", () => {
      expect(normalizeMemberSince({ seconds: 1764633600, nanoseconds: 0 })).toBe(
        "2025-12-02T00:00:00.000Z"
      );
      expect(normalizeMemberSince({ _seconds: 1764633600, _nanoseconds: 0 })).toBe(
        "2025-12-02T00:00:00.000Z"
      );
    });

    it("converts a valid Date instance and rejects an invalid Date", () => {
      expect(normalizeMemberSince(new Date("2026-03-15T00:00:00.000Z"))).toBe(
        "2026-03-15T00:00:00.000Z"
      );
      expect(normalizeMemberSince(new Date("not-a-date"))).toBe("");
    });

    it("preserves legacy ISO or date strings unchanged", () => {
      expect(normalizeMemberSince("2026-01-15")).toBe("2026-01-15");
      expect(normalizeMemberSince("2026-01-15T12:00:00.000Z")).toBe(
        "2026-01-15T12:00:00.000Z"
      );
    });

    it("returns an empty string for null, undefined, or empty values", () => {
      expect(normalizeMemberSince(null)).toBe("");
      expect(normalizeMemberSince(undefined)).toBe("");
      expect(normalizeMemberSince("")).toBe("");
    });
  });

  describe("formatMemberSince", () => {
    it("formats a Firestore Timestamp without producing Invalid Date", () => {
      const fixture = {
        seconds: 1764633600, // 2025-12-02T00:00:00.000Z
        nanoseconds: 0,
        toDate() {
          return new Date(this.seconds * 1000 + this.nanoseconds / 1_000_000);
        }
      };
      const formatted = formatMemberSince(fixture, "en-PH");
      expect(formatted).not.toContain("Invalid Date");
      expect(formatted).toContain("2025");
    });

    it("formats an ISO string into month and year", () => {
      const formatted = formatMemberSince("2026-06-15T00:00:00.000Z", "en-PH");
      expect(formatted).toBe("Jun 2026");
    });

    it("falls back to an em dash for missing or unparseable values", () => {
      expect(formatMemberSince("", "en-PH")).toBe("—");
      expect(formatMemberSince(null, "en-PH")).toBe("—");
      expect(formatMemberSince("not-a-real-date", "en-PH")).toBe("—");
    });
  });

  describe("source-text pins", () => {
    it("GuestAuthContext normalizes memberSince in both onSnapshot and refreshMemberProfile", () => {
      const authCtx = read("context/GuestAuthContext.tsx");
      const matches = authCtx.match(/memberSince:\s*normalizeMemberSince\(data\.memberSince\)/g) ?? [];
      expect(matches.length).toBe(2);
      expect(authCtx).not.toMatch(/memberSince:\s*data\.memberSince\s*\|\|\s*""/);
    });

    it("ProfilePage renders memberSince through formatMemberSince instead of raw new Date()", () => {
      const profile = read("pages/ProfilePage.tsx");
      expect(profile).toContain("formatMemberSince(memberProfile.memberSince, config.locale)");
      expect(profile).not.toContain("new Date(memberProfile.memberSince)");
    });
  });
});
