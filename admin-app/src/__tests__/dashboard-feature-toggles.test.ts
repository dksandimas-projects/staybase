import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const dashboardSrc = readFileSync(
  resolve(__dirname, "../pages/DashboardPage.tsx"),
  "utf8"
);

describe("Dashboard feature-toggle visibility gates", () => {
  it("hides Upcoming Add-Ons tab when otherAddOnsEnabled is false and no prep items remain", () => {
    expect(dashboardSrc).toContain(
      "hotelConfig?.otherAddOnsEnabled !== false || hasUpcomingAddOnPrepItems"
    );
    expect(dashboardSrc).toMatch(
      /activeDeskTab === "addons" && showUpcomingAddOnsWidget && \([\s\S]*?<UpcomingAddOnPrepWidget/
    );
  });

  it("hides Today's Breakfast Prep and collapses Band 2 to 2 columns when breakfastConfig.isEnabled is false and no items remain today", () => {
    expect(dashboardSrc).toContain(
      "breakfastConfig?.isEnabled !== false || todaysBreakfastItems.length > 0"
    );
    expect(dashboardSrc).toContain(
      'showBreakfastPrepWidget ? "grid gap-4 lg:grid-cols-3" : "grid gap-4 lg:grid-cols-2"'
    );
    expect(dashboardSrc).toMatch(
      /\{showBreakfastPrepWidget && \([\s\S]*?today's breakfast prep/
    );
  });

  it("hides Active Guest Chats tab when intercomChatEnabled is false and no active threads remain", () => {
    expect(dashboardSrc).toContain(
      "hotelConfig?.intercomChatEnabled !== false || activeIntercomThreads.length > 0"
    );
    expect(dashboardSrc).toMatch(
      /activeDeskTab === "chats" && showGuestChatsWidget && \([\s\S]*?data-testid="dashboard-guest-chats-rail"/
    );
  });

  it("renders a tabbed Desk Queue with an emphasized overdue warning and smart default tab", () => {
    expect(dashboardSrc).toContain('data-testid="dashboard-desk-queue"');
    expect(dashboardSrc).toContain('data-testid="desk-queue-urgent-summary"');
    expect(dashboardSrc).toContain("desk-queue-tab-${tab.id}");
    expect(dashboardSrc).toContain('setSelectedDeskTab("early-checkin")');
  });

  it("gates remaining Store surfaces (KPI card, Low Stock tab, Recent Store Orders tab) on storeConfig.isEnabled", () => {
    expect(dashboardSrc).toContain(
      "storeConfig?.isEnabled !== false || activeStoreOrders.length > 0 || monthlyStoreRevenue > 0"
    );
    expect(dashboardSrc).toContain(
      "storeConfig?.isEnabled !== false && lowStockStoreItems.length > 0"
    );
    expect(dashboardSrc).toContain(
      "storeConfig?.isEnabled !== false || recentStoreOrders.length > 0"
    );
    expect(dashboardSrc).toMatch(
      /\{showStoreSalesCard && \([\s\S]*?data-testid="dashboard-store-sales-card"/
    );
    expect(dashboardSrc).toMatch(
      /activeStoreTab === "low-stock" && showLowStockTab \? \([\s\S]*?data-testid="dashboard-low-stock-panel"/
    );
    expect(dashboardSrc).toMatch(
      /\{showRecentStoreTab && \([\s\S]*?data-testid="dashboard-recent-store-tab"/
    );
  });
});
