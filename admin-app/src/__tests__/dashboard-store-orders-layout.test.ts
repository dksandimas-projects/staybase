import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const dashboardSrc = readFileSync(resolve(__dirname, "../pages/DashboardPage.tsx"), "utf8");
const statsCardSrc = readFileSync(resolve(__dirname, "../components/StatsCard.tsx"), "utf8");

describe("Dashboard homepage redesign & Store Orders integration", () => {
  it("renders a unified 2x2 KPI widget in the right rail so shift ops and action queues sit above the fold", () => {
    expect(statsCardSrc).toMatch(/variant\?:\s*"default"\s*\|\s*"compact"/);
    expect(dashboardSrc).toContain('data-testid="dashboard-kpi-strip"');
    expect(dashboardSrc).toContain('grid grid-cols-2 gap-px');
    expect(dashboardSrc).toContain('data-testid="dashboard-store-sales-card"');
  });

  it("stacks Band 2 into two dedicated columns with Store Orders on the left and exceptions on the right", () => {
    expect(dashboardSrc).toContain('data-testid="dashboard-store-orders-widget"');
    expect(dashboardSrc).toContain('data-testid="dashboard-new-store-order-btn"');
    expect(dashboardSrc).toContain('data-testid="dashboard-new-booking-btn"');
    expect(dashboardSrc).toContain('/bookings?newBooking=1');
    expect(dashboardSrc).toMatch(/handleQuickAdvanceStoreOrder/);
    expect(dashboardSrc).toMatch(/CreateStoreOrderModal/);
    expect(dashboardSrc).toMatch(/StoreOrderPaymentConfirmModal/);
    expect(dashboardSrc).toMatch(/xl:grid-cols-\[minmax\(0,1\.25fr\)_minmax\(320px,0\.75fr\)\]/);
  });

  it("merges Active Store Orders and Low Stock Alerts into a tabbed Store card on the left and keeps Active Guest Chats in the continuous right rail", () => {
    expect(dashboardSrc).toContain('data-testid="dashboard-guest-chats-rail"');
    expect(dashboardSrc).toContain('data-testid="dashboard-store-tab-orders"');
    expect(dashboardSrc).toContain('data-testid="dashboard-store-tab-low-stock"');
    expect(dashboardSrc).toContain('data-testid="dashboard-low-stock-panel"');
    expect(dashboardSrc).not.toContain('data-testid="dashboard-low-stock-rail"');
    expect(dashboardSrc).toMatch(/xl:grid-cols-\[minmax\(0,1\.25fr\)_minmax\(320px,0\.75fr\)\]/);
  });

  it("provides a tabbed Recent Activity section for Bookings and Store Orders", () => {
    expect(dashboardSrc).toContain('data-testid="dashboard-recent-store-tab"');
    expect(dashboardSrc).toContain('data-testid="dashboard-recent-store-list"');
    expect(dashboardSrc).toMatch(/\/store\?orderId=/);
  });
});
