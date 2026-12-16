// Per AOP-06 (Add-On Advance Prep, decision #348): admin-app source-text
// pins for Dashboard widget, Booking Drawer parity, AdminContext mutation,
// and NotificationBell `addon-prep` routing.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const widgetSrc = readFileSync(
  resolve(__dirname, "../components/UpcomingAddOnPrepWidget.tsx"),
  "utf8"
);
const dashboardSrc = readFileSync(
  resolve(__dirname, "../pages/DashboardPage.tsx"),
  "utf8"
);
const drawerSrc = readFileSync(
  resolve(__dirname, "../components/BookingDrawerWorkspace.tsx"),
  "utf8"
);
const bellSrc = readFileSync(
  resolve(__dirname, "../components/NotificationBell.tsx"),
  "utf8"
);
const contextSrc = readFileSync(
  resolve(__dirname, "../context/AdminContext.tsx"),
  "utf8"
);

describe("AOP-04 / AOP-05 — Admin UI & Notification Center", () => {
  it("mounts UpcomingAddOnPrepWidget in DashboardPage", () => {
    expect(dashboardSrc).toMatch(/UpcomingAddOnPrepWidget/);
    expect(widgetSrc).toMatch(/selectUpcomingAddOnPrepItems/);
    expect(widgetSrc).toMatch(/Next 3 Days/);
    expect(widgetSrc).toMatch(/Next 7 Days/);
    expect(widgetSrc).toMatch(/updateOtherAddOnPrep/);
  });

  it("surfaces 3-state prep controls and logistics note in BookingDrawerOtherAddOnsTab", () => {
    expect(drawerSrc).toMatch(/updateOtherAddOnPrep/);
    expect(drawerSrc).toMatch(/booking-drawer-addons-prep-/);
    expect(drawerSrc).toMatch(/booking-drawer-addons-note-input-/);
  });

  it("registers addon-prep icon, label, and deep-link in NotificationBell", () => {
    expect(bellSrc).toMatch(/"addon-prep":\s*\{[^}]*label:\s*"Add-On Prep"/);
    expect(bellSrc).toMatch(/n\.type === "addon-prep"/);
    expect(bellSrc).toMatch(/&tab=addons/);
  });

  it("wires updateOtherAddOnPrep to /api/bookings/addons/prep-update with rollback", () => {
    expect(contextSrc).toMatch(/\/api\/bookings\/addons\/prep-update/);
    expect(contextSrc).toMatch(/rollback\(\)/);
  });
});
