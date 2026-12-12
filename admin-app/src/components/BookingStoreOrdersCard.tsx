import { useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ExternalLink, Loader2, Plus, Receipt, ShoppingBag } from "lucide-react";
import type { Booking, StoreOrder } from "../context/AdminContext";
import { formatPrice } from "../utils/format";
import { cn } from "../utils/cn";

interface BookingStoreOrdersCardProps {
  booking: Booking;
  orders: StoreOrder[];
  onOpenOrder: (order: StoreOrder) => void;
  onBillOrder: (orderId: string) => Promise<void>;
  onNewOrder: () => void;
  /** Optional map of bookingId -> roomNumber for MRB Reservation Folio mode (renders a Room chip per order). */
  roomNumberByBookingId?: Record<string, string>;
}

const ORDER_STATUS_BADGE: Record<StoreOrder["status"], string> = {
  placed: "bg-amber-50 text-amber-800 ring-amber-200",
  confirmed: "bg-blue-50 text-blue-700 ring-blue-200",
  "out-for-delivery": "bg-indigo-50 text-indigo-700 ring-indigo-200",
  delivered: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  cancelled: "bg-gray-100 text-gray-500 ring-gray-200"
};

export function BookingStoreOrdersCard({
  booking,
  orders,
  onOpenOrder,
  onBillOrder,
  onNewOrder,
  roomNumberByBookingId
}: BookingStoreOrdersCardProps) {
  const canPlaceOrder = booking.status !== "cancelled";
  const inProgressOrders = orders.filter(
    (o) => o.status === "placed" || o.status === "confirmed" || o.status === "out-for-delivery"
  );
  const unbilledRoomBillOrders = orders.filter(
    (o) => o.paymentMethod === "add-to-bill" && o.status === "delivered" && !o.isBilled
  );
  const unbilledTotal = unbilledRoomBillOrders.reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);
  const needsAttention = inProgressOrders.length > 0 || unbilledRoomBillOrders.length > 0;

  const [isExpanded, setIsExpanded] = useState(true);
  const [billingOrderId, setBillingOrderId] = useState<string | null>(null);

  useEffect(() => {
    setIsExpanded(true);
  }, [booking.id]);

  if (orders.length === 0 && !canPlaceOrder) {
    return null;
  }

  const handleBill = async (orderId: string) => {
    setBillingOrderId(orderId);
    try {
      await onBillOrder(orderId);
    } finally {
      setBillingOrderId(null);
    }
  };

  return (
    <section
      data-testid="booking-store-orders-card"
      className={cn(
        "overflow-hidden rounded-card border",
        needsAttention ? "border-amber-200 bg-amber-50/40" : "border-gray-200 bg-white"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <button
          type="button"
          data-testid="booking-store-orders-toggle"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded((prev) => !prev)}
          className="flex min-h-[44px] min-w-0 flex-1 flex-wrap items-center gap-2 text-left"
        >
          <ShoppingBag size={14} className="shrink-0 text-primary" aria-hidden="true" />
          <span className="text-xs font-bold text-gray-900">Spark Essentials</span>
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold text-gray-700">
            {orders.length} {orders.length === 1 ? "order" : "orders"}
          </span>
          {unbilledRoomBillOrders.length > 0 && (
            <span
              data-testid="booking-store-unbilled-badge"
              className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900"
            >
              <AlertTriangle size={11} aria-hidden="true" />
              {unbilledRoomBillOrders.length} unbilled ({formatPrice(unbilledTotal)})
            </span>
          )}
          {inProgressOrders.length > 0 && (
            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700">
              {inProgressOrders.length} in progress
            </span>
          )}
          <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-bold text-gray-600">
            {isExpanded ? "Collapse" : "View"}
            <ChevronDown
              size={14}
              aria-hidden="true"
              className={cn("transition-transform duration-150", isExpanded && "rotate-180")}
            />
          </span>
        </button>

        {canPlaceOrder && (
          <button
            type="button"
            data-testid="booking-drawer-new-store-order-btn"
            onClick={onNewOrder}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg bg-primary px-3 text-[11px] font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
          >
            <Plus size={13} aria-hidden="true" />
            New Order
          </button>
        )}
      </div>

      {isExpanded && (
        <div className="border-t border-gray-200/80 bg-white p-4">
          {orders.length === 0 ? (
            <p className="text-xs text-gray-500">
              No Spark Essentials orders linked to this booking yet. Click <strong>New Order</strong> to record a front-desk or in-room purchase.
            </p>
          ) : (
            <div className="divide-y divide-gray-100">
              {orders.map((order) => {
                const canBillNow = order.paymentMethod === "add-to-bill"
                  && order.status === "delivered"
                  && !order.isBilled;
                const itemsPreview = order.items
                  .map((i) => `${i.name} ×${i.quantity}`)
                  .join(", ");

                return (
                  <div
                    key={order.id}
                    className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-mono font-bold text-gray-900">{order.orderRef}</span>
                        {roomNumberByBookingId && order.bookingId && roomNumberByBookingId[order.bookingId] && (
                          <span
                            data-testid={`booking-store-room-badge-${order.orderRef}`}
                            className="rounded bg-primary-light px-1.5 py-0.5 text-[10px] font-bold text-primary-dark"
                          >
                            Room {roomNumberByBookingId[order.bookingId]}
                          </span>
                        )}
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-bold capitalize ring-1 ring-inset",
                            ORDER_STATUS_BADGE[order.status] || "bg-gray-100 text-gray-600 ring-gray-200"
                          )}
                        >
                          {order.status.replace(/-/g, " ")}
                        </span>
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-gray-600">
                          {order.paymentMethod === "add-to-bill" ? "Room Bill" : order.paymentMethod}
                        </span>
                        {order.paymentMethod === "add-to-bill" && order.isBilled && (
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                            ✓ Billed
                          </span>
                        )}
                      </div>
                      <p className="truncate text-[11px] text-gray-600" title={itemsPreview}>
                        {itemsPreview}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-xs font-bold text-gray-900">
                        {formatPrice(order.totalAmount)}
                      </span>
                      {canBillNow && (
                        <button
                          type="button"
                          data-testid={`booking-store-bill-btn-${order.orderRef}`}
                          disabled={billingOrderId === order.id}
                          onClick={() => void handleBill(order.id)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-amber-600 px-2.5 text-[11px] font-bold text-white transition hover:bg-amber-700 disabled:opacity-60"
                        >
                          {billingOrderId === order.id ? (
                            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <Receipt size={12} aria-hidden="true" />
                          )}
                          Bill to Folio
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid={`booking-store-open-btn-${order.orderRef}`}
                        onClick={() => onOpenOrder(order)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-gray-250 bg-white px-2.5 text-[11px] font-semibold text-gray-700 transition hover:border-primary hover:text-primary"
                      >
                        Details
                        <ExternalLink size={11} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
