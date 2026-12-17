import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const dashboardSrc = readFileSync(
  resolve(__dirname, "../pages/DashboardPage.tsx"),
  "utf8"
);

describe("Dashboard feature-toggle visibility gates", () => {
  it("hides Upcoming Add-Ons widget when otherAddOnsEnabled is false and no prep items remain", () => {
    expect(dashboardSrc).toContain(
      "hotelConfig?.otherAddOnsEnabled !== false || hasUpcomingAddOnPrepItems"
    );
    expect(dashboardSrc).toMatch(
      /\{showUpcomingAddOnsWidget && \([\s\S]*?<UpcomingAddOnPrepWidget/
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

  it("hides Active Guest Chats when intercomChatEnabled is false and no active threads remain", () => {
    expect(dashboardSrc).toContain(
      "hotelConfig?.intercomChatEnabled !== false || activeIntercomThreads.length > 0"
    );
    expect(dashboardSrc).toMatch(
      /\{showGuestChatsWidget && \([\s\S]*?data-testid="dashboard-guest-chats-rail"/
    );
  });

  it("gates remaining Store surfaces (KPI card, low-stock rail, Recent Store Orders tab) on storeConfig.isEnabled", () => {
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
    expect(dashboardSrc).toMatch(/\{showLowStockRail && \(\(\) => \{/);
    expect(dashboardSrc).toMatch(
      /\{showRecentStoreTab && \([\s\S]*?data-testid="dashboard-recent-store-tab"/
    );
  });
});
