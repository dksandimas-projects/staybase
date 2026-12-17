import { describe, expect, it } from "vitest";
import {
  EMAIL_TRIGGER_ACTIONS,
  EMAIL_TRIGGER_GROUPS,
  LOCKED_EMAIL_TRIGGERS,
  REQUIRED_EMAIL_TRIGGERS,
  areAllEmailTriggersDisabled,
  areAllOptionalEmailTriggersDisabled,
  countActiveEmailTriggers,
  countOptionalEmailTriggers,
  isEmailTriggerEnabled,
  isLockedEmailTrigger,
  isRequiredEmailTrigger,
  normalizeEmailTriggersMap,
  setAllEmailTriggers,
  setAllOptionalEmailTriggers
} from "../utils/emailTriggers";

describe("emailTriggers shared catalog & helpers", () => {
  it("contains all 25 unique email trigger actions across 4 groups", () => {
    expect(EMAIL_TRIGGER_GROUPS).toHaveLength(4);
    expect(EMAIL_TRIGGER_ACTIONS).toHaveLength(25);
    expect(new Set(EMAIL_TRIGGER_ACTIONS).size).toBe(25);
  });

  it("marks booking-confirmed and spark-rewards-email-verification as required but toggleable", () => {
    expect(REQUIRED_EMAIL_TRIGGERS.has("booking-confirmed")).toBe(true);
    expect(REQUIRED_EMAIL_TRIGGERS.has("spark-rewards-email-verification")).toBe(true);
    expect(isRequiredEmailTrigger("booking-confirmed")).toBe(true);
    expect(isRequiredEmailTrigger("spark-rewards-email-verification")).toBe(true);
    expect(isRequiredEmailTrigger("booking-submitted")).toBe(false);

    expect(LOCKED_EMAIL_TRIGGERS.size).toBe(0);
    expect(isLockedEmailTrigger("booking-confirmed")).toBe(false);
    expect(isLockedEmailTrigger("spark-rewards-email-verification")).toBe(false);
  });

  it("fails open when triggers map or key is absent", () => {
    expect(isEmailTriggerEnabled(null, "booking-submitted")).toBe(true);
    expect(isEmailTriggerEnabled(undefined, "checkin-reminder")).toBe(true);
    expect(isEmailTriggerEnabled({}, "staff-new-booking")).toBe(true);
    expect(isEmailTriggerEnabled({}, "booking-confirmed")).toBe(true);
    expect(isEmailTriggerEnabled({}, "spark-rewards-email-verification")).toBe(true);
  });

  it("disables any trigger (including required ones for testing) on explicit false or 'false'", () => {
    expect(isEmailTriggerEnabled({ "booking-submitted": false }, "booking-submitted")).toBe(false);
    expect(isEmailTriggerEnabled({ "booking-submitted": "false" }, "booking-submitted")).toBe(false);
    expect(isEmailTriggerEnabled({ "booking-submitted": true }, "booking-submitted")).toBe(true);
    expect(isEmailTriggerEnabled({ "booking-submitted": "true" }, "booking-submitted")).toBe(true);
    expect(isEmailTriggerEnabled({ "booking-confirmed": false }, "booking-confirmed")).toBe(false);
    expect(isEmailTriggerEnabled({ "spark-rewards-email-verification": "false" }, "spark-rewards-email-verification")).toBe(false);
  });

  it("normalizes maps and counts active triggers accurately", () => {
    const normalized = normalizeEmailTriggersMap({
      "booking-submitted": false,
      "booking-confirmed": false,
      "staff-new-booking": false
    });
    expect(normalized["booking-submitted"]).toBe(false);
    expect(normalized["staff-new-booking"]).toBe(false);
    expect(normalized["booking-confirmed"]).toBe(false);
    expect(countActiveEmailTriggers(normalized)).toEqual({ active: 22, total: 25 });
  });

  it("bulk-disables all optional triggers while preserving required triggers", () => {
    const disabledMap = setAllOptionalEmailTriggers(false);
    expect(areAllOptionalEmailTriggersDisabled(disabledMap)).toBe(true);
    expect(countOptionalEmailTriggers(disabledMap)).toEqual({ active: 0, total: 23, required: 2 });
    expect(countActiveEmailTriggers(disabledMap)).toEqual({ active: 2, total: 25 });
    for (const action of EMAIL_TRIGGER_ACTIONS) {
      expect(disabledMap[action]).toBe(REQUIRED_EMAIL_TRIGGERS.has(action));
    }

    // Preserves individually disabled required trigger when bulk-toggling optional triggers
    const withRequiredOff = setAllOptionalEmailTriggers(false, { "booking-confirmed": false });
    expect(withRequiredOff["booking-confirmed"]).toBe(false);
    expect(withRequiredOff["spark-rewards-email-verification"]).toBe(true);
    expect(countActiveEmailTriggers(withRequiredOff)).toEqual({ active: 1, total: 25 });
  });

  it("bulk-enables all optional triggers and detects partial/enabled states", () => {
    const enabledMap = setAllOptionalEmailTriggers(true);
    expect(areAllOptionalEmailTriggersDisabled(enabledMap)).toBe(false);
    expect(countOptionalEmailTriggers(enabledMap)).toEqual({ active: 23, total: 23, required: 2 });
    expect(countActiveEmailTriggers(enabledMap)).toEqual({ active: 25, total: 25 });

    const oneEnabled = { ...setAllOptionalEmailTriggers(false), "booking-submitted": true };
    expect(areAllOptionalEmailTriggersDisabled(oneEnabled)).toBe(false);
    expect(countOptionalEmailTriggers(oneEnabled)).toEqual({ active: 1, total: 23, required: 2 });
  });

  it("bulk-disables and bulk-enables all 25 triggers including required templates", () => {
    const allOff = setAllEmailTriggers(false);
    expect(areAllEmailTriggersDisabled(allOff)).toBe(true);
    expect(countActiveEmailTriggers(allOff)).toEqual({ active: 0, total: 25 });
    for (const action of EMAIL_TRIGGER_ACTIONS) {
      expect(allOff[action]).toBe(false);
    }

    const allOn = setAllEmailTriggers(true);
    expect(areAllEmailTriggersDisabled(allOn)).toBe(false);
    expect(countActiveEmailTriggers(allOn)).toEqual({ active: 25, total: 25 });
    for (const action of EMAIL_TRIGGER_ACTIONS) {
      expect(allOn[action]).toBe(true);
    }

    const oneOn = { ...allOff, "booking-confirmed": true };
    expect(areAllEmailTriggersDisabled(oneOn)).toBe(false);
    expect(countActiveEmailTriggers(oneOn)).toEqual({ active: 1, total: 25 });
  });
});
