// Per PRM-12 (Promotions Phase 2): admin-app pins for Phase 2 promotion
// form controls, AdminContext persistence, and Reports Promo Revenue Attribution.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const managerSrc = readFileSync(
  resolve(__dirname, "../components/PromotionsManagerSection.tsx"),
  "utf8"
);
const contextSrc = readFileSync(
  resolve(__dirname, "../context/AdminContext.tsx"),
  "utf8"
);
const reportsSrc = readFileSync(
  resolve(__dirname, "../pages/ReportsPage.tsx"),
  "utf8"
);

describe("PRM-12 — Admin Promotions Phase 2 UI & Reports Attribution", () => {
  it("exposes applicationMode, minNights, applicableDaysOfWeek, blackoutDates, usageCap, and link copy in PromotionsManagerSection", () => {
    expect(managerSrc).toMatch(/promo-application-mode-select/);
    expect(managerSrc).toMatch(/promo-min-nights-input/);
    expect(managerSrc).toMatch(/promo-usage-cap-input/);
    expect(managerSrc).toMatch(/promo-weekday-/);
    expect(managerSrc).toMatch(/promo-blackout-date-input/);
    expect(managerSrc).toMatch(/\?promo=\$\{encodeURIComponent\(promo\.slug\)\}/);
  });

  it("persists Phase 2 fields in AdminContext createPromotion & updatePromotion", () => {
    expect(contextSrc).toMatch(/minNights:/);
    expect(contextSrc).toMatch(/applicableDaysOfWeek:/);
    expect(contextSrc).toMatch(/blackoutDates:/);
    expect(contextSrc).toMatch(/usageCap:/);
    expect(contextSrc).toMatch(/usageCount:\s*0/);
  });

  it("renders Promo Revenue Attribution sub-tab in ReportsPage", () => {
    expect(reportsSrc).toMatch(/computePromotionRevenueAttribution/);
    expect(reportsSrc).toMatch(/"charges",\s*"promotions"/);
    expect(reportsSrc).toMatch(/sales-promotions-subtab/);
    expect(reportsSrc).toMatch(/Promo Room Revenue/);
    expect(reportsSrc).toMatch(/Total Promo Savings/);
  });
});
