import { describe, expect, it } from "vitest";
import {
  EMAIL_TRIGGER_ACTIONS,
  EMAIL_TRIGGER_GROUPS,
  LOCKED_EMAIL_TRIGGERS,
  countActiveEmailTriggers,
  isEmailTriggerEnabled,
  isLockedEmailTrigger,
  normalizeEmailTriggersMap
} from "../utils/emailTriggers";

describe("emailTriggers shared catalog & helpers", () => {
  it("contains all 25 unique email trigger actions across 4 groups", () => {
    expect(EMAIL_TRIGGER_GROUPS).toHaveLength(4);
    expect(EMAIL_TRIGGER_ACTIONS).toHaveLength(25);
    expect(new Set(EMAIL_TRIGGER_ACTIONS).size).toBe(25);
  });

  it("locks booking-confirmed and spark-rewards-email-verification", () => {
    expect(LOCKED_EMAIL_TRIGGERS.has("booking-confirmed")).toBe(true);
    expect(LOCKED_EMAIL_TRIGGERS.has("spark-rewards-email-verification")).toBe(true);
    expect(isLockedEmailTrigger("booking-confirmed")).toBe(true);
    expect(isLockedEmailTrigger("spark-rewards-email-verification")).toBe(true);
    expect(isLockedEmailTrigger("booking-submitted")).toBe(false);
  });

  it("fails open when triggers map or key is absent", () => {
    expect(isEmailTriggerEnabled(null, "booking-submitted")).toBe(true);
    expect(isEmailTriggerEnabled(undefined, "checkin-reminder")).toBe(true);
    expect(isEmailTriggerEnabled({}, "staff-new-booking")).toBe(true);
  });

  it("disables unlocked triggers only on explicit false or 'false'", () => {
    expect(isEmailTriggerEnabled({ "booking-submitted": false }, "booking-submitted")).toBe(false);
    expect(isEmailTriggerEnabled({ "booking-submitted": "false" }, "booking-submitted")).toBe(false);
    expect(isEmailTriggerEnabled({ "booking-submitted": true }, "booking-submitted")).toBe(true);
    expect(isEmailTriggerEnabled({ "booking-submitted": "true" }, "booking-submitted")).toBe(true);
  });

  it("never disables locked triggers even when false is stored", () => {
    const map = {
      "booking-confirmed": false,
      "spark-rewards-email-verification": "false"
    };
    expect(isEmailTriggerEnabled(map, "booking-confirmed")).toBe(true);
    expect(isEmailTriggerEnabled(map, "spark-rewards-email-verification")).toBe(true);
  });

  it("normalizes maps and counts active triggers accurately", () => {
    const normalized = normalizeEmailTriggersMap({
      "booking-submitted": false,
      "booking-confirmed": false,
      "staff-new-booking": false
    });
    expect(normalized["booking-submitted"]).toBe(false);
    expect(normalized["staff-new-booking"]).toBe(false);
    expect(normalized["booking-confirmed"]).toBe(true);
    expect(countActiveEmailTriggers(normalized)).toEqual({ active: 23, total: 25 });
  });
});
