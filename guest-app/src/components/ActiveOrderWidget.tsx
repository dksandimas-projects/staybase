import { useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  Package,
  Truck,
  X,
  XCircle
} from "lucide-react";
import { formatPrice } from "../utils/format";
import {
  getOrderStatusMeta,
  getOrderStatusStepIndex,
  ORDER_STEPS,
  type GuestActiveOrder,
  type GuestOrderLineItem,
  type GuestOrderStatus
} from "../utils/storeOrderStatus";

export type { GuestActiveOrder, GuestOrderLineItem, GuestOrderStatus };

interface ActiveOrderWidgetProps {
  order: GuestActiveOrder;
  roomNumber: string;
  isCancelling?: boolean;
  onCancelOrder?: () => void;
  onDismiss: () => void;
}

export function ActiveOrderWidget({
  order,
  roomNumber,
  isCancelling = false,
  onCancelOrder,
  onDismiss
}: ActiveOrderWidgetProps) {
  const [showItems, setShowItems] = useState(false);

  const meta = getOrderStatusMeta(order.status, roomNumber, order.estimatedDelivery);
  const activeStepIdx = getOrderStatusStepIndex(order.status);
  const isDelivered = order.status === "delivered";
  const isCancelled = order.status === "cancelled";
  const isTerminal = isDelivered || isCancelled;
  const totalItemCount = order.items.reduce((sum, entry) => sum + entry.quantity, 0);

  const StatusIcon = (() => {
    if (order.status === "delivered") return CheckCircle2;
    if (order.status === "cancelled") return XCircle;
    if (order.status === "out-for-delivery") return Truck;
    if (order.status === "confirmed") return Package;
    return Clock;
  })();

  const statusIconColor = isDelivered
    ? "text-emerald-600"
    : isCancelled
      ? "text-red-600"
      : "text-primary";

  const progressFillColor = isDelivered ? "bg-emerald-600" : "bg-primary";
  const progressWidthPct = activeStepIdx >= 0 ? (activeStepIdx / (ORDER_STEPS.length - 1)) * 100 : 0;

  return (
    <section
      aria-label="In-room order status"
      data-testid="active-order-widget"
      className={`shrink-0 overflow-hidden rounded-card border transition-colors ${meta.cardClass}`}
    >
      {/* Top status accent strip */}
      <div className={`h-1 w-full ${meta.accentBarClass}`} />

      <div className="p-4 space-y-4">
        {/* Header row: eyebrow + ref on left, status pill + optional dismiss on right */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className={`text-[10px] font-bold uppercase tracking-wider ${
              isDelivered ? "text-emerald-700" : isCancelled ? "text-red-700" : "text-primary-dark"
            }`}>
              {meta.eyebrow}
            </p>
            <h3 className="mt-0.5 truncate font-mono text-sm font-bold text-gray-950">
              {order.orderRef}
            </h3>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${meta.badgeClass}`}
            >
              {meta.badgeLabel}
            </span>
            {isTerminal && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss order card"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700 transition"
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* 4-step progress tracker (hidden when cancelled) */}
        {!isCancelled && (
          <div className="pt-1">
            {/* Track + circles row: line is vertically centered ONLY on the 28px circles
                and inset by 12.5% on each side so it starts/ends at circle centers */}
            <div className="relative grid grid-cols-4 items-center">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-[12.5%] right-[12.5%] h-1 -translate-y-1/2 rounded-full bg-gray-200"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-[12.5%] right-[12.5%] h-1 -translate-y-1/2 overflow-hidden rounded-full"
              >
                <div
                  className={`h-full rounded-full transition-all duration-500 ${progressFillColor}`}
                  style={{ width: `${progressWidthPct}%` }}
                />
              </div>

              {ORDER_STEPS.map((step, idx) => {
                const isDone = idx <= activeStepIdx;
                const isCurrent = idx === activeStepIdx && !isDelivered;

                return (
                  <div key={step.key} className="relative z-10 flex justify-center">
                    <div
                      className={`flex h-7 w-7 items-center justify-center rounded-full border-2 text-[11px] font-bold transition ${
                        isDone
                          ? isDelivered
                            ? "border-emerald-600 bg-emerald-600 text-white"
                            : "border-primary bg-primary text-white"
                          : "border-gray-200 bg-white text-gray-400"
                      } ${isCurrent ? "ring-4 ring-primary/20" : ""}`}
                    >
                      {isDone ? <Check size={13} strokeWidth={2.75} aria-hidden="true" /> : idx + 1}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Labels row separated from circles so vertical alignment never drifts */}
            <div className="mt-2 grid grid-cols-4 text-center">
              {ORDER_STEPS.map((step, idx) => {
                const isDone = idx <= activeStepIdx;
                return (
                  <span
                    key={step.key}
                    className={`text-[10px] leading-tight ${
                      isDone ? "font-semibold text-gray-900" : "font-medium text-gray-400"
                    }`}
                  >
                    {step.label}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Contextual status banner */}
        <div className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs leading-relaxed ${meta.bannerClass}`}>
          <StatusIcon size={16} className={`mt-0.5 shrink-0 ${statusIconColor}`} aria-hidden="true" />
          <p className="font-medium">{meta.message}</p>
        </div>

        {/* Compact expandable order summary */}
        {order.items.length > 0 && (
          <div className="border-t border-gray-200/70 pt-3">
            <button
              type="button"
              onClick={() => setShowItems((prev) => !prev)}
              aria-expanded={showItems}
              className="flex w-full min-h-[36px] items-center justify-between gap-2 rounded-lg px-1 text-left text-xs transition hover:bg-black/[0.02]"
            >
              <span className="font-medium text-gray-600 truncate">
                {totalItemCount} item{totalItemCount === 1 ? "" : "s"} ·{" "}
                <span className="font-bold text-gray-900">{formatPrice(order.totalAmount)}</span>
                {" · "}
                {order.paymentMethod}
              </span>
              <span className="inline-flex items-center gap-1 shrink-0 text-[11px] font-semibold text-primary-dark">
                {showItems ? "Hide" : "Details"}
                {showItems ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
              </span>
            </button>

            {showItems && (
              <ul className="mt-2 space-y-1.5 rounded-lg bg-gray-50/90 p-2.5 text-xs border border-gray-100">
                {order.items.map(({ item, quantity }) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 text-gray-700">
                    <span className="truncate">
                      <span className="font-semibold text-gray-900">{quantity}×</span> {item.name}
                    </span>
                    <span className="shrink-0 font-semibold text-gray-900">
                      {formatPrice(item.price * quantity)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Footer actions */}
        {order.status === "placed" && onCancelOrder && (
          <div className="flex justify-end pt-0.5">
            <button
              type="button"
              onClick={onCancelOrder}
              disabled={isCancelling}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isCancelling ? (
                <>
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  Cancelling...
                </>
              ) : (
                "Cancel Order"
              )}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
