import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const settingsSrc = readFileSync(
  resolve(__dirname, "../pages/SettingsPage.tsx"),
  "utf8"
);

describe("SettingsPage save & switch UX consistency", () => {
  it("defines a shared LiveSaveBadge and renders it on instant-saving sections", () => {
    expect(settingsSrc).toContain("function LiveSaveBadge(");
    expect(settingsSrc).toContain('data-testid="live-save-badge"');
    const badgeUsages = settingsSrc.match(/<LiveSaveBadge\b/g) ?? [];
    // Branding (Hero Photos + Logo Overrides), SEO image, Add-Ons, Store,
    // Email triggers, Intercom switches, Cancellation switch, Environment Bot Protection,
    // Booking & Holds Online Booking Availability.
    expect(badgeUsages.length).toBeGreaterThanOrEqual(9);
  });

  it("persists the In-Room Store master switch immediately on click (matching Intercom & Add-Ons)", () => {
    expect(settingsSrc).toContain("const handleStoreEnabledToggle = async (next: boolean) =>");
    expect(settingsSrc).toContain('updateSettings("storeConfig", { isEnabled: next })');
    expect(settingsSrc).toContain('data-testid="store-enabled-toggle"');
    expect(settingsSrc).toContain("onClick={() => void handleStoreEnabledToggle(!storeEnabled)}");
    // handleSaveStore no longer overwrites isEnabled when saving lowStockThreshold.
    const saveStoreIdx = settingsSrc.indexOf("const handleSaveStore = async");
    expect(saveStoreIdx).toBeGreaterThan(-1);
    const saveStoreBody = settingsSrc.slice(saveStoreIdx, saveStoreIdx + 260);
    expect(saveStoreBody).not.toContain("isEnabled:");
  });

  it("keeps Legal Terms of Service in its own form with SaveActionFooter, separate from handleSaveLegal", () => {
    const legalStart = settingsSrc.indexOf('{activeTab === "legal" && (');
    const legalEnd = settingsSrc.indexOf('{activeTab === "cancellation" && (');
    expect(legalStart).toBeGreaterThan(-1);
    expect(legalEnd).toBeGreaterThan(legalStart);
    const legalTab = settingsSrc.slice(legalStart, legalEnd);

    // Must not claim "Changes take effect immediately" on a form-save tab.
    expect(legalTab).not.toContain("Changes take effect immediately.");
    // Terms form and Privacy/House Rules form are separate <form> blocks.
    expect(legalTab).toMatch(/onSubmit=\{\(e\) => \{ e\.preventDefault\(\); void handleSaveTerms\(\); \}\}/);
    expect(legalTab).toMatch(/onSubmit=\{\(e\) => \{ e\.preventDefault\(\); void handleSaveLegal\(\); \}\}/);
    expect(legalTab).toContain('label="Save Terms (bumps version)"');
    expect(legalTab).toContain('label="Save Privacy Policy & House Rules"');
    // Terms save button uses SaveActionFooter (44px touch target + status), not a bare py-1.5 button.
    expect(legalTab).not.toContain("py-1.5 text-xs font-semibold");
  });

  it("keeps Intercom instant switches outside the handleSaveIntercom <form>", () => {
    const intercomStart = settingsSrc.indexOf('{activeTab === "intercom" && (');
    const intercomEnd = settingsSrc.indexOf('{activeTab === "legal" && (');
    const intercomTab = settingsSrc.slice(intercomStart, intercomEnd);

    const switchesIdx = intercomTab.indexOf("In-Room Service Switches");
    const formIdx = intercomTab.indexOf("handleSaveIntercom");
    expect(switchesIdx).toBeGreaterThan(-1);
    expect(formIdx).toBeGreaterThan(switchesIdx);
  });

  it("keeps Branding asset uploaders outside the Hero Copy <form>", () => {
    const brandingStart = settingsSrc.indexOf('{activeTab === "branding" && (');
    const brandingEnd = settingsSrc.indexOf('{activeTab === "website" && (');
    const brandingTab = settingsSrc.slice(brandingStart, brandingEnd);

    const heroPhotosIdx = brandingTab.indexOf("Hero Photos");
    const formStartIdx = brandingTab.indexOf("onSubmit={handleSaveBranding}");
    const logoOverridesIdx = brandingTab.indexOf("Logo Overrides");
    const saveFooterIdx = brandingTab.indexOf('label="Save Hero Copy"');

    expect(heroPhotosIdx).toBeGreaterThan(-1);
    expect(formStartIdx).toBeGreaterThan(heroPhotosIdx);
    expect(saveFooterIdx).toBeGreaterThan(formStartIdx);
    expect(logoOverridesIdx).toBeGreaterThan(saveFooterIdx);
  });

  it("upgrades Booking & Holds Maintenance Notice to its own form with SaveActionFooter", () => {
    const holdsStart = settingsSrc.indexOf('{activeTab === "holds" && (');
    const holdsTab = settingsSrc.slice(holdsStart, holdsStart + 7500);

    expect(holdsTab).toContain("handleSaveOnlineBookingDisabledMessage");
    expect(holdsTab).toContain('label="Save Notice"');
    expect(holdsTab).toContain('status={getSaveStatus("bookingNotice")}');
  });

  it("tracks dirty form state and guards tab switches with a Modal instead of native confirm()", () => {
    expect(settingsSrc).toContain('data-testid="unsaved-changes-indicator"');
    expect(settingsSrc).toContain("const [dirtySections, setDirtySections]");
    expect(settingsSrc).toContain("const [pendingTabSwitch, setPendingTabSwitch]");
    expect(settingsSrc).toContain('data-testid="confirm-discard-tab-switch"');
    expect(settingsSrc).not.toMatch(/\bwindow\.confirm\(/);
  });

  it("wraps every settings form + its Save button in a bordered card without a floating border-t divider", () => {
    const footerStart = settingsSrc.indexOf("function SaveActionFooter(");
    expect(footerStart).toBeGreaterThan(-1);
    const footerBody = settingsSrc.slice(footerStart, footerStart + 1200);
    expect(footerBody).not.toContain("border-t border-gray-150");

    for (const handler of [
      "handleSaveHotel",
      "handleSaveBranding",
      "handleSaveWebsiteContent",
      "handleSaveSeoDraft",
      "handleSaveRewards",
      "handleSaveBreakfast",
      "handleSaveStore",
      "handleSaveIntercom",
      "handleSaveTerms",
      "handleSaveLegal",
      "handleSaveCancellation",
      "handleSaveDiscounts",
      "handleSaveVat",
      "handleSaveOnlineBookingDisabledMessage",
      "handleSaveHolds"
    ]) {
      const pattern = new RegExp(`<form[\\s\\S]{0,220}${handler}[\\s\\S]{0,220}rounded-xl border border-gray-200`);
      expect(settingsSrc, `Expected bordered card on form for ${handler}`).toMatch(pattern);
    }
  });

  it("fires a toast notification on every instant-save toggle and marks dirty on form-bound toggles", () => {
    expect(settingsSrc).toContain('toast.success(next ? "Other Add-Ons enabled" : "Other Add-Ons disabled")');
    expect(settingsSrc).toContain('toast.success("Bot protection enabled")');
    expect(settingsSrc).toContain('toast.success("Bot protection disabled"');
    expect(settingsSrc).toContain('next ? "Guest chat enabled" : "Guest chat disabled"');
    expect(settingsSrc).toContain('next ? "Voice calls enabled" : "Voice calls disabled"');
    expect(settingsSrc).toContain('toast.success(`${row.name || "Add-on"} ${next ? "enabled" : "disabled"}`)');
    expect(settingsSrc).toContain('toast.success(`${target.label} ${next ? "enabled" : "disabled"} for Booking`)');
    expect(settingsSrc).toContain('toast.success(`${target.label} ${next ? "shown on" : "hidden from"} ${surfaceLabel}`)');

    // Form-bound toggles mark their parent form dirty so "Unsaved changes" appears immediately.
    expect(settingsSrc).toMatch(/setSparkRewardsEnabled\(!sparkRewardsEnabled\);\s*markSectionDirty\("website"\);/);
    expect(settingsSrc).toMatch(/setPointsEnabled\(!pointsEnabled\);\s*markSectionDirty\("rewards"\);/);
    expect(settingsSrc).toMatch(/setBreakfastEnabled\(!breakfastEnabled\);\s*markSectionDirty\("breakfast"\);/);
  });

  it("uses Modals for adding Room Types and creating Staff Accounts (matching other CRUD tabs)", () => {
    expect(settingsSrc).toContain('data-testid="open-add-room-type-modal"');
    expect(settingsSrc).toContain('title="Add New Room Classification"');
    expect(settingsSrc).toContain('id="add-room-type-form"');
    expect(settingsSrc).toContain('data-testid="open-create-staff-modal"');
    expect(settingsSrc).toContain('title="Create Staff Account"');
    expect(settingsSrc).toContain('id="create-staff-form"');
  });
});
