import { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Package,
  ShoppingBag,
  Truck,
  XCircle
} from "lucide-react";
import {
  getOrderStatusMeta,
  getOrderStatusStepIndex,
  ORDER_STEPS,
  type GuestActiveOrder,
  type GuestOrderStatus
} from "../utils/storeOrderStatus";

interface ChatOrderTrackerBarProps {
  orders: GuestActiveOrder[];
  roomNumber: string;
  onSelectOrder: (orderId: string) => void;
}

function getStatusIcon(status: GuestOrderStatus) {
  if (status === "delivered") return CheckCircle2;
  if (status === "cancelled") return XCircle;
  if (status === "out-for-delivery") return Truck;
  if (status === "confirmed") return Package;
  return Clock;
}

function MiniProgressSegments({ status }: { status: GuestOrderStatus }) {
  if (status === "cancelled") return null;
  const activeIdx = getOrderStatusStepIndex(status);
  const fillClass = status === "delivered" ? "bg-emerald-600" : "bg-primary";

  return (
    <div className="mt-1.5 grid grid-cols-4 gap-1" aria-hidden="true">
      {ORDER_STEPS.map((step, idx) => (
        <div
          key={step.key}
          className={`h-1 rounded-full transition-colors duration-300 ${
            idx <= activeIdx ? fillClass : "bg-gray-200"
          }`}
        />
      ))}
    </div>
  );
}

export function ChatOrderTrackerBar({
  orders,
  roomNumber,
  onSelectOrder
}: ChatOrderTrackerBarProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  if (orders.length === 0) return null;

  const isInProgress = (status: GuestOrderStatus) =>
    status === "placed" || status === "confirmed" || status === "out-for-delivery";

  const sortedOrders = [...orders].sort((a, b) => {
    const aActive = isInProgress(a.status) ? 0 : 1;
    const bActive = isInProgress(b.status) ? 0 : 1;
    return aActive - bActive;
  });

  const activeCount = sortedOrders.filter((o) => isInProgress(o.status)).length;

  // Single order: slim pinned bar
  if (sortedOrders.length === 1) {
    const order = sortedOrders[0];
    const meta = getOrderStatusMeta(order.status, roomNumber, order.estimatedDelivery);
    const Icon = getStatusIcon(order.status);
    const iconColor =
      order.status === "delivered"
        ? "text-emerald-600"
        : order.status === "cancelled"
          ? "text-red-600"
          : "text-primary";

    return (
      <div
        data-testid="chat-order-tracker-bar"
        className="shrink-0 border-b border-gray-200 bg-white px-3.5 py-2.5 shadow-sm z-10"
      >
        <button
          type="button"
          onClick={() => onSelectOrder(order.orderId)}
          className="w-full text-left group"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Icon size={15} className={`shrink-0 ${iconColor}`} aria-hidden="true" />
              <span className="font-mono text-xs font-bold text-gray-900 truncate">
                {order.orderRef}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${meta.badgeClass}`}
              >
                {meta.badgeLabel}
              </span>
              <ChevronRight
                size={14}
                className="text-gray-400 group-hover:text-primary transition"
                aria-hidden="true"
              />
            </div>
          </div>
          <MiniProgressSegments status={order.status} />
        </button>
      </div>
    );
  }

  // Multiple orders: collapsible compact tracker bar
  const headline = activeCount > 0
    ? `${activeCount} Active Order${activeCount === 1 ? "" : "s"}`
    : `${sortedOrders.length} Recent Orders`;

  return (
    <div
      data-testid="chat-order-tracker-bar"
      className="shrink-0 border-b border-gray-200 bg-white shadow-sm z-10"
    >
      <button
        type="button"
        onClick={() => setIsExpanded((prev) => !prev)}
        aria-expanded={isExpanded}
        className="flex w-full min-h-[44px] items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-gray-50 transition"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary-light text-primary-dark">
            <ShoppingBag size={14} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-bold text-gray-900 truncate">{headline}</p>
            <p className="text-[10px] text-gray-500 truncate">
              {sortedOrders.length} order{sortedOrders.length === 1 ? "" : "s"} · Tap to track live status
            </p>
          </div>
        </div>

        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary-dark shrink-0">
          {isExpanded ? "Hide" : "View"}
          <ChevronDown
            size={14}
            className={`transition-transform duration-150 ${isExpanded ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </span>
      </button>

      {isExpanded && (
        <div className="max-h-48 overflow-y-auto border-t border-gray-100 divide-y divide-gray-100 bg-gray-50/50">
          {sortedOrders.map((order) => {
            const meta = getOrderStatusMeta(order.status, roomNumber, order.estimatedDelivery);
            const Icon = getStatusIcon(order.status);
            const iconColor =
              order.status === "delivered"
                ? "text-emerald-600"
                : order.status === "cancelled"
                  ? "text-red-600"
                  : "text-primary";

            return (
              <button
                key={order.orderId}
                type="button"
                onClick={() => onSelectOrder(order.orderId)}
                className="w-full px-3.5 py-2.5 text-left hover:bg-white transition group"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon size={14} className={`shrink-0 ${iconColor}`} aria-hidden="true" />
                    <span className="font-mono text-xs font-bold text-gray-900 truncate">
                      {order.orderRef}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${meta.badgeClass}`}
                    >
                      {meta.badgeLabel}
                    </span>
                    <ChevronRight
                      size={13}
                      className="text-gray-400 group-hover:text-primary transition"
                      aria-hidden="true"
                    />
                  </div>
                </div>
                <MiniProgressSegments status={order.status} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
