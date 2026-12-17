// Per PRM-10 & PRM-11 (Promotions Phase 2): server & guest-app contract pins
// for `?promo=<slug>` link_only projection, no-store cache control, and
// transactional `usageCap`/`usageCount` enforcement.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const publicConfigHandlerSrc = readFileSync(
  resolve(__dirname, "../../server/handlers/public-config.ts"),
  "utf8"
);
const publicConfigLibSrc = readFileSync(
  resolve(__dirname, "../../server/lib/publicHotelConfig.ts"),
  "utf8"
);
const bookingsSrc = readFileSync(
  resolve(__dirname, "../../server/handlers/bookings.ts"),
  "utf8"
);
const bookingPageSrc = readFileSync(
  resolve(__dirname, "../../src/pages/BookingPage.tsx"),
  "utf8"
);
const publicConfigHookSrc = readFileSync(
  resolve(__dirname, "../../src/hooks/usePublicHotelConfig.ts"),
  "utf8"
);

describe("PRM-10 — link_only (?promo=<slug>) projection & guest booking flow", () => {
  it("reads req.query.promo and sets Cache-Control: no-store for promo-scoped requests", () => {
    expect(publicConfigHandlerSrc).toMatch(/req\.query\?\.promo/);
    expect(publicConfigHandlerSrc).toMatch(/"no-store"/);
  });

  it("projects link_only promotions only when slug matches and filters exhausted usageCap", () => {
    expect(publicConfigLibSrc).toMatch(/promo\.applicationMode === "link_only"/);
    expect(publicConfigLibSrc).toMatch(/isPromotionUsageAvailable\(promo\)/);
  });

  it("reads ?promo= in BookingPage, bypasses shared hotel-config cache, and submits promoSlug", () => {
    expect(publicConfigHookSrc).toMatch(/\?promo=\$\{encodeURIComponent/);
    expect(bookingPageSrc).toMatch(/searchParams\.get\("promo"\)/);
    expect(bookingPageSrc).toMatch(/promoSlug/);
  });
});

describe("PRM-11 — transactional usageCap & usageCount in bookings.ts", () => {
  it("accepts promoSlug in createBookingSchema and enforces isPromotionUsageAvailable", () => {
    expect(bookingsSrc).toMatch(/promoSlug:\s*z\.string\(\)/);
    expect(bookingsSrc).toMatch(/isPromotionUsageAvailable\(p\)/);
    expect(bookingsSrc).toMatch(/isPromotionUsageAvailable\(parsedPromo\)/);
  });

  it("increments promotion usageCount transactionally on create and walk-in", () => {
    expect(bookingsSrc).toMatch(/nextUsageCount/);
    expect(bookingsSrc).toMatch(/nextWalkinPromoUsage/);
    expect(bookingsSrc).toMatch(/adminDb\.collection\("promotions"\)\.doc\(appliedPromoDoc\.id\)/);
    expect(bookingsSrc).toMatch(/adminDb\.collection\("promotions"\)\.doc\(selectedWalkinPromo\.id\)/);
  });

  it("releases promotion usageCount on cancellation and hold expiry, and preserves locked rate on reschedule", () => {
    const voucherReleaseSrc = readFileSync(
      resolve(__dirname, "../../server/lib/voucherRelease.ts"),
      "utf8"
    );
    const holdExpirySrc = readFileSync(
      resolve(__dirname, "../../server/handlers/hold-expiry.ts"),
      "utf8"
    );
    const storageRulesSrc = readFileSync(
      resolve(__dirname, "../../../firebase/storage.rules"),
      "utf8"
    );

    expect(voucherReleaseSrc).toMatch(/export async function readPromotionReleases/);
    expect(voucherReleaseSrc).toMatch(/export function applyPromotionReleases/);
    expect(holdExpirySrc).toMatch(/readPromotionReleases/);
    expect(holdExpirySrc).toMatch(/applyPromotionReleases/);
    expect(bookingsSrc).toMatch(/readPromotionReleases/);
    expect(bookingsSrc).toMatch(/applyPromotionReleases/);
    // Reschedule clears usageCap so locked promo rate is preserved within stay window
    expect(bookingsSrc).toMatch(/usageCap:\s*null/);
    // Storage rules restrict promo posters to raster image MIME allowlist
    expect(storageRulesSrc).not.toMatch(/contentType\.matches\('image\/\.\*'\)/);
  });
});
