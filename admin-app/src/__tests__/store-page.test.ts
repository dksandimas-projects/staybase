import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { visibleNavItemsForRole } from "../components/Sidebar";

const appSrc = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
const sidebarSrc = readFileSync(resolve(__dirname, "../components/Sidebar.tsx"), "utf8");
const layoutSrc = readFileSync(resolve(__dirname, "../components/AdminLayout.tsx"), "utf8");
const storePageSrc = readFileSync(resolve(__dirname, "../pages/StorePage.tsx"), "utf8");
const settingsSrc = readFileSync(resolve(__dirname, "../pages/SettingsPage.tsx"), "utf8");
const bookingsSrc = readFileSync(resolve(__dirname, "../pages/BookingsPage.tsx"), "utf8");
const dashboardSrc = readFileSync(resolve(__dirname, "../pages/DashboardPage.tsx"), "utf8");
const intercomPanelSrc = readFileSync(resolve(__dirname, "../components/IntercomChatPanel.tsx"), "utf8");
const orderCardSrc = readFileSync(resolve(__dirname, "../components/StoreOrderMessageCard.tsx"), "utf8");

describe("Unified Store page (/store — Orders + Inventory)", () => {
  it("routes /store to StorePage and allows both Admin and Front Desk access", () => {
    expect(appSrc).toMatch(/import \{ StorePage \} from "\.\/pages\/StorePage"/);
    expect(appSrc).toMatch(/<Route path="\/store" element=\{<StorePage \/>\} \/>/);
    expect(layoutSrc).not.toMatch(/restrictedPaths\s*=\s*\[[^\]]*"\/store"/);
    expect(visibleNavItemsForRole("admin").map((i) => i.to)).toContain("/store");
    expect(visibleNavItemsForRole("front-desk").map((i) => i.to)).toContain("/store");
  });

  it("renders a Store nav item in Sidebar with a live pending-orders badge", () => {
    expect(sidebarSrc).toMatch(/label:\s*"Store",\s*to:\s*"\/store"/);
    expect(sidebarSrc).toContain('data-testid="sidebar-store-orders-badge"');
    expect(sidebarSrc).toMatch(/activeStoreOrderCount/);
  });

  it("exposes Orders and Inventory tabs with Admin-only Store Settings link", () => {
    expect(storePageSrc).toContain('data-testid="tab-store-orders"');
    expect(storePageSrc).toContain('data-testid="tab-store-inventory"');
    expect(storePageSrc).toContain('data-testid="store-orders-tab-badge"');
    expect(storePageSrc).toContain('data-testid="store-settings-link"');
    expect(storePageSrc).toContain('navigate("/settings?tab=store")');
    expect(storePageSrc).toContain('data-testid="new-store-order-btn"');
    expect(storePageSrc).toContain('data-testid="add-store-item-btn"');
  });

  it("keeps Store Settings config in SettingsPage and links to /store?tab=inventory", () => {
    expect(settingsSrc).toContain('data-testid="settings-manage-store-inventory-link"');
    expect(settingsSrc).toContain('navigate("/store?tab=inventory")');
    expect(settingsSrc).toContain("Activate In-room Mini Bar Web Catalog");
    expect(settingsSrc).toContain("Low Stock Threshold Reminder Alert");
    expect(settingsSrc).not.toContain('aria-label="Search store catalog"');
  });

  it("redirects legacy /bookings?tab=store links to /store and updates deep links", () => {
    expect(bookingsSrc).toMatch(/if \(tab !== "store" && !orderId && !orderRef\) return;/);
    expect(bookingsSrc).toMatch(/navigate\(qs \? `\/store\?\$\{qs\}` : "\/store", \{ replace: true \}\)/);
    expect(dashboardSrc).toContain('navigate("/store?tab=inventory")');
    expect(dashboardSrc).not.toContain('/bookings?tab=store');
    expect(intercomPanelSrc).toContain('/store?orderRef=');
    expect(orderCardSrc).toContain('`/store${orderRef ? `?orderRef=');
  });
});
