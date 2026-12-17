import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ratesPageSrc = readFileSync(
  resolve(__dirname, "../pages/RatesPage.tsx"),
  "utf8"
);

describe("RatesPage — 4-tab Option A layout", () => {
  it("defines the four tab IDs and URL-synced activeTab state", () => {
    expect(ratesPageSrc).toMatch(/type\s+RatesTabId\s*=\s*"calendar"\s*\|\s*"base"\s*\|\s*"promos"\s*\|\s*"corporate"/);
    expect(ratesPageSrc).toMatch(/useSearchParams\(\)/);
    expect(ratesPageSrc).toMatch(/searchParams\.get\("tab"\)/);
    expect(ratesPageSrc).toMatch(/setSearchParams\(params,\s*\{\s*replace:\s*true\s*\}\)/);
  });

  it("renders an accessible tablist with all four tabs", () => {
    expect(ratesPageSrc).toMatch(/role="tablist"/);
    expect(ratesPageSrc).toMatch(/aria-label="Rates configuration sections"/);
    expect(ratesPageSrc).toMatch(/id:\s*"calendar",\s*label:\s*"Rate Calendar & Overrides"/);
    expect(ratesPageSrc).toMatch(/id:\s*"base",\s*label:\s*"Base Rates & Fees"/);
    expect(ratesPageSrc).toMatch(/id:\s*"promos",\s*label:\s*"Promotions & Vouchers"/);
    expect(ratesPageSrc).toMatch(/id:\s*"corporate",\s*label:\s*"Corporate Rates"/);
  });

  it("groups related sections inside their respective tab panels", () => {
    expect(ratesPageSrc).toMatch(/id="rates-panel-calendar"[\s\S]*?Rate Calendar[\s\S]*?Seasonal Rate Overrides/);
    expect(ratesPageSrc).toMatch(/id="rates-panel-base"[\s\S]*?Tariff Rates Configurator[\s\S]*?Breakfast & Discounts Config/);
    expect(ratesPageSrc).toMatch(/id="rates-panel-promos"[\s\S]*?<PromotionsManagerSection \/>[\s\S]*?Vouchers & Promo Codes/);
    expect(ratesPageSrc).toMatch(/id="rates-panel-corporate"[\s\S]*?Corporate Negotiated Rates/);
  });

  it("keeps the payment methods deep link in the header instead of an inline card", () => {
    expect(ratesPageSrc).not.toMatch(/Booking Payment Methods/);
    expect(ratesPageSrc).toMatch(/<header[\s\S]*?href="\/settings\?tab=payment"[\s\S]*?<\/header>/);
  });
});
