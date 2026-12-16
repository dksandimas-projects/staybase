// Per AOP-06 (Add-On Advance Prep, decision #348): server handler contract
// tests for `POST /api/bookings/addons/prep-update`, `mark-served` bidirectional
// sync, API router registration, and `addon-prep` Notification Center triggers.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const prepUpdateSrc = readFileSync(
  resolve(__dirname, "../../server/handlers/addons-prep-update.ts"),
  "utf8"
);
const markServedSrc = readFileSync(
  resolve(__dirname, "../../server/handlers/addons-mark-served.ts"),
  "utf8"
);
const manageSaveSrc = readFileSync(
  resolve(__dirname, "../../server/handlers/addons-manage-save.ts"),
  "utf8"
);
const bookingsSrc = readFileSync(
  resolve(__dirname, "../../server/handlers/bookings.ts"),
  "utf8"
);
const apiRouterSrc = readFileSync(
  resolve(__dirname, "../../server/apiRouter.ts"),
  "utf8"
);

describe("AOP-02 — POST /api/bookings/addons/prep-update & mark-served sync", () => {
  it("registers POST /api/bookings/addons/prep-update in apiRouter with staff auth and rate limit", () => {
    expect(apiRouterSrc).toMatch(/handleUpdateOtherAddOnPrep/);
    expect(apiRouterSrc).toMatch(/pathSegments\[2\] === "prep-update"/);
    expect(apiRouterSrc).toMatch(/bookings-addons-prep-update:\$\{ip\}/);
  });

  it("enforces read-only booking guard, FOL-03 transaction, and bidirectional otherAddOnServed sync", () => {
    expect(prepUpdateSrc).toMatch(/OtherAddOnPrepUpdateSchema\.safeParse/);
    expect(prepUpdateSrc).toMatch(/isOtherAddOnBookingMutable\(liveBooking\.status\)/);
    expect(prepUpdateSrc).toMatch(/OTHER_ADD_ON_READ_ONLY_ERROR/);
    expect(prepUpdateSrc).toMatch(/if \(status === "done"\)/);
    expect(prepUpdateSrc).toMatch(/delete liveServed\[selectionKey\]/);
    expect(prepUpdateSrc).toMatch(/action:\s*"prep-update"/);
    expect(prepUpdateSrc).toMatch(/stageServerAuditRow/);
  });

  it("keeps mark-served synced with otherAddOnPrep.status = 'done' while preserving note", () => {
    expect(markServedSrc).toMatch(/prepSnapshot\[key\]\s*=\s*\{/);
    expect(markServedSrc).toMatch(/status:\s*"done"/);
    expect(markServedSrc).toMatch(/note:\s*prepSnapshot\[key\]\?\.note\s*\?\?\s*null/);
    expect(markServedSrc).toMatch(/otherAddOnPrep:\s*prepSnapshot/);
  });
});

describe("AOP-03 — Notification Center addon-prep triggers", () => {
  it("emits addon-prep notification on booking creation when hasAnyOtherAddOns is true", () => {
    expect(bookingsSrc).toMatch(/type:\s*"addon-prep"/);
    expect(bookingsSrc).toMatch(/Add-on to prep —/);
  });

  it("emits addon-prep notification on guest add-on update and escalates arranged removals", () => {
    expect(manageSaveSrc).toMatch(/type:\s*"addon-prep"/);
    expect(manageSaveSrc).toMatch(/Arranged add-on removed —/);
    expect(manageSaveSrc).toMatch(/livePrep\[op\.selectionKey\]\?\.status === "arranged"/);
  });

  it("emits urgent addon-prep notification when a cancelled booking has an arranged add-on", () => {
    expect(bookingsSrc).toMatch(/Arranged add-on cancelled —/);
  });
});
