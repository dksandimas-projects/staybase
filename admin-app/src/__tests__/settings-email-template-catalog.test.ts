import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EMAIL_TRIGGER_ACTIONS } from "@spark-inn/shared";

const settingsSrc = readFileSync(resolve(__dirname, "../pages/SettingsPage.tsx"), "utf8");
const bookingEmailActionsSrc = readFileSync(resolve(__dirname, "../components/BookingEmailActions.tsx"), "utf8");
const emailHandlerSrc = readFileSync(resolve(__dirname, "../../../guest-app/server/handlers/email.ts"), "utf8");
const sharedCatalogSrc = readFileSync(resolve(__dirname, "../../../shared/utils/emailTriggers.ts"), "utf8");

describe("Settings email-template catalog", () => {
  it("lists every shared email trigger in the catalog and preview handler", () => {
    expect(EMAIL_TRIGGER_ACTIONS.length).toBe(25);
    for (const template of EMAIL_TRIGGER_ACTIONS) {
      expect(sharedCatalogSrc, `missing shared catalog entry for ${template}`).toContain(`action: "${template}"`);
      expect(emailHandlerSrc, `missing preview handler for ${template}`).toContain(`case "${template}"`);
    }
  });

  it("the removed store-order templates are NOT in the catalog", () => {
    // Per CNE-01 (2026-11-19): `store-order-placed` /
    // `store-order-confirmed` / `store-order-out-for-delivery`
    // were removed — the client cut the guest's store-order
    // notifications.
    for (const template of [
      "store-order-placed",
      "store-order-confirmed",
      "store-order-out-for-delivery"
    ]) {
      expect(sharedCatalogSrc, `expected ${template} to be removed from the catalog`).not.toContain(`action: "${template}"`);
      expect(emailHandlerSrc, `expected ${template} to be removed from the preview handler`).not.toContain(`case "${template}"`);
    }
  });

  it("groups the expanded catalog, keeps preview controls touch accessible, and wires toggles + locks", () => {
    expect(settingsSrc).toContain("EMAIL_TRIGGER_GROUPS");
    expect(settingsSrc).toContain("handleEmailTriggerToggle");
    expect(settingsSrc).toContain("handleToggleAllOptionalEmails");
    expect(settingsSrc).toContain("Disable all optional emails");
    expect(settingsSrc).toContain('role="switch"');
    expect(settingsSrc).toContain("Required");
    expect(settingsSrc).toContain('targetId: "emailTriggers"');
    expect(settingsSrc).toMatch(/h-11 w-11[\s\S]{0,500}aria-label=\{`Preview/);
    expect(bookingEmailActionsSrc).toContain("Auto off");
  });
});
