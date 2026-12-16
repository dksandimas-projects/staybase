// QA-2026-10-23 §3.11 — the front desk was shown the SAME
// navigation as the admin (`Dashboard | Bookings | Calendar | Rooms |
// Rates | Reports | Kitchen List | Corporate | Intercom | QR |
// Members | Settings`), and every admin-only destination in that
// list answers "ACCESS DENIED — administrative clearance required"
// for the front-desk role.
//
// The route guard was always correct; the nav was the bug. These
// guards pin the role filter (unit) and its wiring (source text),
// and pin that the guard in `AdminLayout` is untouched.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { visibleNavItemsForRole, visibleNavSectionsForRole } from "../components/Sidebar";

const sidebar = readFileSync(resolve(__dirname, "../components/Sidebar.tsx"), "utf8");
const layout = readFileSync(resolve(__dirname, "../components/AdminLayout.tsx"), "utf8");
const bottomTabBar = readFileSync(resolve(__dirname, "../components/BottomTabBar.tsx"), "utf8");

const pathsOf = (items: { to: string }[]) => items.map((item) => item.to);

const ADMIN_PATHS = [
  "/",
  "/bookings",
  "/calendar",
  "/intercom",
  "/store",
  "/kitchen-list",
  "/rooms",
  "/rates",
  "/qr",
  "/corporate",
  "/members",
  "/reports",
  "/settings"
];

describe("QA-2026-10-23 §3.11 — the admin nav is role-filtered", () => {
  it("keeps the full navigation for admin (unchanged)", () => {
    expect(pathsOf(visibleNavItemsForRole("admin"))).toEqual(ADMIN_PATHS);
  });

  it("omits the admin-only destinations for front-desk staff", () => {
    const frontDeskPaths = pathsOf(visibleNavItemsForRole("front-desk"));
    expect(frontDeskPaths).not.toContain("/rates");
    expect(frontDeskPaths).not.toContain("/members");
    expect(frontDeskPaths).not.toContain("/settings");
    // Everything else the desk can actually use stays.
    expect(frontDeskPaths).toEqual([
      "/",
      "/bookings",
      "/calendar",
      "/intercom",
      "/store",
      "/kitchen-list",
      "/rooms",
      "/qr",
      "/corporate",
      "/reports"
    ]);
  });

  it("groups navigation into balanced sections and omits empty admin-only sections for front-desk", () => {
    const adminSections = visibleNavSectionsForRole("admin");
    expect(adminSections.map((s) => s.id)).toEqual(["operations", "property", "business", "admin"]);
    expect(adminSections.map((s) => s.items.length)).toEqual([6, 3, 3, 1]);

    const frontDeskSections = visibleNavSectionsForRole("front-desk");
    expect(frontDeskSections.map((s) => s.id)).toEqual(["operations", "property", "business"]);
    expect(frontDeskSections.map((s) => s.items.length)).toEqual([6, 2, 2]);
  });

  it("uses distinct icons for Bookings and Calendar", () => {
    const adminItems = visibleNavItemsForRole("admin");
    const bookings = adminItems.find((item) => item.to === "/bookings");
    const calendar = adminItems.find((item) => item.to === "/calendar");
    expect(bookings?.icon).toBeDefined();
    expect(calendar?.icon).toBeDefined();
    expect(bookings?.icon).not.toBe(calendar?.icon);
  });

  it("treats a signed-out / unknown role as the least-privileged nav", () => {
    expect(pathsOf(visibleNavItemsForRole(null))).not.toContain("/settings");
    expect(pathsOf(visibleNavItemsForRole(undefined))).not.toContain("/settings");
  });

  it("reads the staff role from the admin context", () => {
    expect(sidebar).toMatch(/const\s*\{\s*intercoms,\s*storeOrders,\s*currentUser\s*\}\s*=\s*useAdmin\(\)/);
    expect(sidebar).toMatch(/visibleNavSectionsForRole\(currentUser\?\.role\)/);
    // The nav must render the filtered sections, not the raw list.
    expect(sidebar).toMatch(/sections=\{visibleNavSections\}/);
    expect(sidebar).toMatch(/\{mainSections\.map\(\(section/);
  });

  it("filters exactly the destinations the route guard refuses", () => {
    // The nav filter and the route guard must name the same paths —
    // otherwise the nav advertises a dead end (or hides a page the
    // guard allows).
    const guardMatch = layout.match(/const restrictedPaths = \[([^\]]+)\]/);
    expect(guardMatch, "expected AdminLayout's restrictedPaths list").toBeTruthy();
    const guardPaths = [...guardMatch![1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);

    const navMatch = sidebar.match(/const ADMIN_ONLY_NAV_PATHS = \[([^\]]+)\]/);
    expect(navMatch, "expected Sidebar's ADMIN_ONLY_NAV_PATHS list").toBeTruthy();
    const navPaths = [...navMatch![1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);

    expect(navPaths.sort()).toEqual([...guardPaths].sort());
    expect(navPaths.sort()).toEqual(["/members", "/rates", "/settings"]);
  });

  it("leaves the route guard itself untouched", () => {
    expect(layout).toMatch(/const isPathRestricted = restrictedPaths\.includes\(normalizedPath\)/);
    expect(layout).toMatch(/const isUserRestricted = currentUser\.role !== "admin"/);
    expect(layout).toMatch(/isPathRestricted && isUserRestricted/);
  });

  it("does not offer the admin-only Settings tab in the mobile bottom bar", () => {
    expect(bottomTabBar).toMatch(
      /const lastTab = variant === "settings" && isAdmin \? SETTINGS_TAB : ALERTS_TAB;/
    );
    expect(bottomTabBar).toMatch(/const isAdmin = currentUser\?\.role === "admin"/);
  });
});
