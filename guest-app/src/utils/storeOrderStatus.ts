export type GuestOrderStatus =
  | "placed"
  | "confirmed"
  | "out-for-delivery"
  | "delivered"
  | "cancelled";

export interface GuestOrderLineItem {
  item: {
    id: string;
    name: string;
    price: number;
  };
  quantity: number;
}

export interface GuestActiveOrder {
  orderId: string;
  orderRef: string;
  items: GuestOrderLineItem[];
  totalAmount: number;
  paymentMethod: string;
  paymentMethodKey?: string;
  status: GuestOrderStatus;
  estimatedDelivery: string;
}

export const ORDER_STEPS = [
  { key: "placed", label: "Placed" },
  { key: "confirmed", label: "Confirmed" },
  { key: "out-for-delivery", label: "On Way" },
  { key: "delivered", label: "Delivered" }
] as const;

export function getOrderStatusStepIndex(status: GuestOrderStatus): number {
  if (status === "placed") return 0;
  if (status === "confirmed") return 1;
  if (status === "out-for-delivery") return 2;
  if (status === "delivered") return 3;
  return -1;
}

export function getOrderStatusMeta(
  status: GuestOrderStatus,
  roomNumber: string,
  estimatedDelivery: string
) {
  const roomLabel = roomNumber ? `Room ${roomNumber}` : "your room";

  switch (status) {
    case "placed":
      return {
        eyebrow: "Active In-Room Delivery",
        badgeLabel: "Order Placed",
        badgeClass: "bg-blue-50 text-blue-700 ring-blue-600/15",
        cardClass: "bg-white border-primary/25 shadow-sm",
        accentBarClass: "bg-primary",
        bannerClass: "bg-primary-light/50 text-gray-800 border-primary/15",
        message: `Order received — waiting for front desk confirmation · Est. ${estimatedDelivery}`
      };
    case "confirmed":
      return {
        eyebrow: "Active In-Room Delivery",
        badgeLabel: "Confirmed",
        badgeClass: "bg-primary-light text-primary-dark ring-primary/20",
        cardClass: "bg-white border-primary/25 shadow-sm",
        accentBarClass: "bg-primary",
        bannerClass: "bg-primary-light/50 text-gray-800 border-primary/15",
        message: `Front desk is preparing your order · Est. ${estimatedDelivery}`
      };
    case "out-for-delivery":
      return {
        eyebrow: "Active In-Room Delivery",
        badgeLabel: "On the Way",
        badgeClass: "bg-amber-50 text-amber-800 ring-amber-600/20",
        cardClass: "bg-white border-primary/30 shadow-sm",
        accentBarClass: "bg-primary",
        bannerClass: "bg-amber-50/80 text-amber-950 border-amber-200/80",
        message: `Your order is on the way to ${roomLabel} now.`
      };
    case "delivered":
      return {
        eyebrow: `Delivered to ${roomLabel}`,
        badgeLabel: "Delivered",
        badgeClass: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
        cardClass: "bg-emerald-50/35 border-emerald-200 shadow-sm",
        accentBarClass: "bg-emerald-600",
        bannerClass: "bg-white/90 text-emerald-900 border-emerald-200/80",
        message: `Delivered to ${roomLabel}. Enjoy your items!`
      };
    case "cancelled":
      return {
        eyebrow: "In-Room Delivery",
        badgeLabel: "Cancelled",
        badgeClass: "bg-red-50 text-red-700 ring-red-600/15",
        cardClass: "bg-red-50/30 border-red-200 shadow-sm",
        accentBarClass: "bg-red-500",
        bannerClass: "bg-white/90 text-red-800 border-red-200/80",
        message: "This order was cancelled. Your room bill has been adjusted if applicable."
      };
  }
}
