import { CheckCircle2, Clock, MessageSquare, Receipt } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { Modal } from "./Modal";
import { PrimaryButton } from "./PrimaryButton";
import { GhostButton } from "./GhostButton";
import { formatPrice } from "../utils/format";
import type { GuestActiveOrder } from "./ActiveOrderWidget";

interface OrderSuccessModalProps {
  order: GuestActiveOrder | null;
  roomNumber: string;
  open: boolean;
  showChatAction?: boolean;
  onTrackOrder: () => void;
  onViewInChat?: () => void;
  onClose: () => void;
}

export function OrderSuccessModal({
  order,
  roomNumber,
  open,
  showChatAction = false,
  onTrackOrder,
  onViewInChat,
  onClose
}: OrderSuccessModalProps) {
  const shouldReduceMotion = useReducedMotion();

  if (!order) return null;

  const roomLabel = roomNumber ? `Room ${roomNumber}` : "your room";
  const paymentNote =
    order.paymentMethodKey === "add-to-bill"
      ? "Added to your room bill — settled at checkout."
      : order.paymentMethodKey === "cod"
        ? "Pay cash when your items arrive at your room."
        : "Payment proof received — the front desk will confirm shortly.";

  return (
    <Modal title="Order Submitted" open={open} onClose={onClose} size="md">
      <div data-testid="order-success-modal" className="space-y-5">
        {/* Celebratory confirmation header */}
        <div className="text-center space-y-2 pt-1">
          <motion.div
            initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
            animate={shouldReduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
            transition={{ duration: 0.35, ease: [0.25, 0.1, 0.25, 1] }}
            className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 ring-8 ring-emerald-50/60"
          >
            <CheckCircle2 size={30} strokeWidth={2.25} aria-hidden="true" />
          </motion.div>

          <h3 className="font-heading text-2xl lowercase tracking-tight text-gray-950 pt-1">
            Order placed!
          </h3>
          <p className="text-sm text-gray-600 leading-relaxed max-w-xs mx-auto">
            We&apos;ve sent your order to the front desk for delivery to{" "}
            <span className="font-semibold text-gray-900">{roomLabel}</span>.
          </p>
        </div>

        {/* Reference + ETA badges */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-gray-500">
              <Receipt size={12} aria-hidden="true" />
              Order Ref
            </div>
            <p className="mt-1 truncate font-mono text-xs font-bold text-gray-950">
              {order.orderRef}
            </p>
          </div>
          <div className="rounded-lg border border-primary/20 bg-primary-light/40 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-primary-dark">
              <Clock size={12} aria-hidden="true" />
              Est. Delivery
            </div>
            <p className="mt-1 text-xs font-bold text-gray-950">
              {order.estimatedDelivery}
            </p>
          </div>
        </div>

        {/* Itemized receipt summary */}
        <div className="rounded-card border border-gray-200 bg-white divide-y divide-gray-100">
          <ul className="max-h-40 overflow-y-auto px-3.5 py-2.5 space-y-2">
            {order.items.map(({ item, quantity }) => (
              <li key={item.id} className="flex items-center justify-between gap-3 text-xs">
                <span className="text-gray-700 truncate">
                  <span className="font-bold text-gray-900">{quantity}×</span> {item.name}
                </span>
                <span className="shrink-0 font-semibold text-gray-900">
                  {formatPrice(item.price * quantity)}
                </span>
              </li>
            ))}
          </ul>

          <div className="px-3.5 py-3 space-y-1.5 bg-gray-50/60 rounded-b-card">
            <div className="flex items-center justify-between text-xs text-gray-600">
              <span>Payment Method</span>
              <span className="font-semibold text-gray-900">{order.paymentMethod}</span>
            </div>
            <div className="flex items-center justify-between text-sm font-bold">
              <span className="text-gray-900">Total</span>
              <span className="text-primary-dark">{formatPrice(order.totalAmount)}</span>
            </div>
            <p className="pt-1 text-[11px] text-gray-500 leading-relaxed">
              {paymentNote}
            </p>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-col gap-2.5 pt-1">
          <PrimaryButton
            type="button"
            onClick={onTrackOrder}
            className="w-full min-h-[44px] text-sm font-semibold"
          >
            Track My Order
          </PrimaryButton>
          {showChatAction && onViewInChat && (
            <GhostButton
              type="button"
              onClick={onViewInChat}
              className="w-full min-h-[44px] text-xs font-semibold border-gray-200 text-gray-700 hover:bg-gray-50 inline-flex items-center justify-center gap-1.5"
            >
              <MessageSquare size={14} aria-hidden="true" />
              View Confirmation in Chat
            </GhostButton>
          )}
        </div>
      </div>
    </Modal>
  );
}
