import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  getOrderStatusMeta,
  getOrderStatusStepIndex
} from "../utils/storeOrderStatus";

const activeOrderWidgetSource = readFileSync(
  resolve(__dirname, "../components/ActiveOrderWidget.tsx"),
  "utf8"
);
const orderSuccessModalSource = readFileSync(
  resolve(__dirname, "../components/OrderSuccessModal.tsx"),
  "utf8"
);
const intercomPageSource = readFileSync(
  resolve(__dirname, "../pages/IntercomPage.tsx"),
  "utf8"
);

describe("ActiveOrderWidget — status metadata & stepper", () => {
  it("maps every order status to its expected stepper index", () => {
    expect(getOrderStatusStepIndex("placed")).toBe(0);
    expect(getOrderStatusStepIndex("confirmed")).toBe(1);
    expect(getOrderStatusStepIndex("out-for-delivery")).toBe(2);
    expect(getOrderStatusStepIndex("delivered")).toBe(3);
    expect(getOrderStatusStepIndex("cancelled")).toBe(-1);
  });

  it("formats status badges cleanly without raw hyphenated or lowercase strings", () => {
    expect(getOrderStatusMeta("placed", "103", "15-20 mins").badgeLabel).toBe("Order Placed");
    expect(getOrderStatusMeta("confirmed", "103", "15-20 mins").badgeLabel).toBe("Confirmed");
    expect(getOrderStatusMeta("out-for-delivery", "103", "15-20 mins").badgeLabel).toBe("On the Way");
    expect(getOrderStatusMeta("delivered", "103", "15-20 mins").badgeLabel).toBe("Delivered");
    expect(getOrderStatusMeta("cancelled", "103", "15-20 mins").badgeLabel).toBe("Cancelled");
  });

  it("replaces the ETA message with a completion message once delivered", () => {
    const deliveredMeta = getOrderStatusMeta("delivered", "103", "15-20 mins");
    expect(deliveredMeta.eyebrow).toBe("Delivered to Room 103");
    expect(deliveredMeta.message).toContain("Delivered to Room 103");
    expect(deliveredMeta.message).not.toContain("15-20 mins");
  });

  it("aligns the progress track to circle centers and separates labels into their own row", () => {
    expect(activeOrderWidgetSource).toMatch(/left-\[12\.5%\] right-\[12\.5%\]/);
    expect(activeOrderWidgetSource).toMatch(/grid grid-cols-4 items-center/);
    expect(activeOrderWidgetSource).toMatch(/mt-2 grid grid-cols-4 text-center/);
  });

  it("renders a dismiss button for terminal states and cancel only for placed", () => {
    expect(activeOrderWidgetSource).toMatch(/aria-label="Dismiss order card"/);
    expect(activeOrderWidgetSource).toMatch(/order\.status === "placed"/);
  });

  it("includes shrink-0 so overflow-hidden never collapses inside the flex-col shop container", () => {
    expect(activeOrderWidgetSource).toMatch(/shrink-0 overflow-hidden rounded-card/);
  });
});

describe("OrderSuccessModal — confirmation modal contract", () => {
  it("uses the guest app Modal primitive rather than a hand-rolled overlay", () => {
    expect(orderSuccessModalSource).toMatch(/import \{ Modal \} from "\.\/Modal"/);
    expect(orderSuccessModalSource).toMatch(/<Modal title="Order Submitted"/);
  });

  it("displays order reference, ETA, itemized summary, and Track My Order CTA", () => {
    expect(orderSuccessModalSource).toContain("Order placed!");
    expect(orderSuccessModalSource).toContain("order.orderRef");
    expect(orderSuccessModalSource).toContain("order.estimatedDelivery");
    expect(orderSuccessModalSource).toContain("Track My Order");
  });
});

describe("IntercomPage — Spark Essentials order modal & widget wiring", () => {
  it("renders ActiveOrderWidget and OrderSuccessModal", () => {
    expect(intercomPageSource).toMatch(/<ActiveOrderWidget/);
    expect(intercomPageSource).toMatch(/<OrderSuccessModal/);
    expect(intercomPageSource).toMatch(/setShowOrderSuccessModal\(true\)/);
  });

  it("uses inline error feedback instead of native alert() on missing payment proof", () => {
    expect(intercomPageSource).not.toMatch(/alert\("Please upload your payment confirmation screenshot\."\)/);
  });

  it("renders ChatOrderTrackerBar, supports multiple active orders, and syncs live orderStatus from chat messages", () => {
    expect(intercomPageSource).toMatch(/<ChatOrderTrackerBar/);
    expect(intercomPageSource).toMatch(/activeOrders\.length > 1/);
    expect(intercomPageSource).toMatch(/latestStatusByRef/);
    expect(intercomPageSource).toMatch(/isOrderStatusUpdate/);
  });
});

describe("Server store handlers — real-time intercom status push", () => {
  const storeHandlerSource = readFileSync(
    resolve(__dirname, "../../server/handlers/store.ts"),
    "utf8"
  );

  it("pushes live status updates into intercomSessions on confirm, dispatch, deliver, and cancel", () => {
    expect(storeHandlerSource).toMatch(/async function pushStoreOrderStatusToIntercom/);
    expect(storeHandlerSource).toMatch(/isOrderStatusUpdate:\s*true/);
    const callCount = (storeHandlerSource.match(/await pushStoreOrderStatusToIntercom\(/g) || []).length;
    expect(callCount).toBeGreaterThanOrEqual(3);
  });
});
