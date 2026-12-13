import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArchiveRestore,
  Check,
  CheckCheck,
  ExternalLink,
  MessageSquare,
  Phone,
  PhoneMissed,
  PhoneOff,
  RotateCcw,
  Send,
  ShoppingBag,
  User,
  Volume2,
  XCircle,
  type LucideIcon
} from "lucide-react";
import { cn } from "../utils/cn";
import { formatPrice } from "../utils/format";
import { useBreakpoint } from "../utils/useBreakpoint";
import { Modal } from "./Modal";
import { StoreOrderMessageCard } from "./StoreOrderMessageCard";
import type { IntercomMessage, StoreOrder } from "../context/AdminContext";

export type ThreadFilter = "active" | "resolved";

export interface IntercomBookingSummary {
  guestName: string;
  bookingRef: string;
  checkIn: string;
  checkOut: string;
  status: string;
  specialRequests?: string;
}

interface IntercomChatPanelProps {
  roomNumber: string;
  messages: IntercomMessage[];
  storeOrdersByRef: Map<string, StoreOrder | undefined>;
  bookingSummary?: IntercomBookingSummary | null;
  threadFilter: ThreadFilter;
  isResolved: boolean;
  onToggleResolved: () => void;
  replyText: string;
  onReplyTextChange: (text: string) => void;
  onSend: () => void;
  onBack?: () => void;
  BackIcon?: LucideIcon;
  variant?: "panel" | "drawer";
}

export function IntercomChatPanel({
  roomNumber,
  messages,
  storeOrdersByRef,
  bookingSummary,
  threadFilter,
  isResolved,
  onToggleResolved,
  replyText,
  onReplyTextChange,
  onSend,
  onBack,
  BackIcon,
  variant = "panel"
}: IntercomChatPanelProps) {
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const { isMobile } = useBreakpoint();
  const inDrawer = variant === "drawer";

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages, roomNumber]);

  const [trackedOrderRef, setTrackedOrderRef] = useState<string | null>(null);
  const trackedOrder = trackedOrderRef ? storeOrdersByRef.get(trackedOrderRef) : undefined;

  const renderTextWithOrderLinks = (text: string, isDarkBg: boolean) => {
    const parts = text.split(/(\bSO-\d{8}-\d+\b)/g);
    if (parts.length === 1) return text;
    return parts.map((part, idx) => {
      if (/^SO-\d{8}-\d+$/.test(part)) {
        return (
          <button
            key={`${part}-${idx}`}
            type="button"
            onClick={() => setTrackedOrderRef(part)}
            className={cn(
              "inline font-bold underline underline-offset-2 transition",
              isDarkBg
                ? "text-white decoration-white/70 hover:decoration-white"
                : "text-primary decoration-primary/50 hover:decoration-primary"
            )}
          >
            {part}
          </button>
        );
      }
      return part;
    });
  };

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden bg-white",
        inDrawer ? "flex-1" : "rounded-card shadow-sm ring-1 ring-gray-200 min-h-[460px]"
      )}
    >
      {/* Header */}
      <div
        className={cn(
          "flex shrink-0 items-center gap-3 border-b border-gray-200 bg-gray-50/50",
          inDrawer ? "px-4 py-3" : "p-4"
        )}
      >
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to threads"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 active:bg-gray-200"
          >
            {BackIcon ? <BackIcon size={18} aria-hidden="true" /> : null}
          </button>
        )}
        <div className="h-8 w-8 shrink-0 rounded-full bg-primary/10 text-center text-xs font-bold leading-8 text-primary">
          {roomNumber || "--"}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-xs font-bold leading-none text-gray-900">
            {inDrawer ? `Room ${roomNumber || "unselected"}` : `Intercom Feed Room ${roomNumber || "unselected"}`}
          </h3>
          <span className="mt-1 inline-block text-[9px] capitalize text-gray-400">
            {isResolved ? "Resolved conversation" : "Active stay room link"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-bold",
              isResolved ? "border-green-200 bg-green-50 text-green-700" : "border-primary/20 bg-primary/5 text-primary-dark"
            )}
          >
            <CheckCheck size={10} />
            {isResolved ? "Resolved" : "Operational feed online"}
          </span>

          <button
            type="button"
            disabled={!roomNumber}
            onClick={onToggleResolved}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 text-[10px] font-bold text-gray-700 transition hover:border-primary/30 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isResolved ? <RotateCcw size={12} /> : <ArchiveRestore size={12} />}
            {isResolved ? "Reopen" : "Mark Resolved"}
          </button>
        </div>
      </div>

      {bookingSummary && (
        <div className="shrink-0 border-b border-gray-200 bg-white px-4 py-3">
          <div className="grid gap-2 text-[10px] text-gray-500 sm:grid-cols-4">
            <div className="min-w-0">
              <p className="font-bold uppercase tracking-wider text-gray-400">Guest</p>
              <p className="truncate text-xs font-bold text-gray-900">{bookingSummary.guestName || "Guest"}</p>
            </div>
            <div className="min-w-0">
              <p className="font-bold uppercase tracking-wider text-gray-400">Booking</p>
              <p className="truncate text-xs font-semibold text-gray-800">{bookingSummary.bookingRef || "Walk-in"}</p>
            </div>
            <div>
              <p className="font-bold uppercase tracking-wider text-gray-400">Stay</p>
              <p className="text-xs font-semibold text-gray-800">
                {bookingSummary.checkIn || "--"} to {bookingSummary.checkOut || "--"}
              </p>
            </div>
            <div className="min-w-0">
              <p className="font-bold uppercase tracking-wider text-gray-400">Status</p>
              <p className="truncate text-xs font-semibold capitalize text-gray-800">{bookingSummary.status.replace("-", " ")}</p>
            </div>
          </div>
          {bookingSummary.specialRequests && (
            <p className="mt-2 line-clamp-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[10px] font-medium leading-4 text-amber-800">
              {bookingSummary.specialRequests}
            </p>
          )}
        </div>
      )}

      {/* Message history */}
      <div
        className={cn(
          "flex-1 space-y-4 overflow-y-auto bg-gray-50/20",
          isMobile || inDrawer ? "p-4" : "max-h-[340px] p-6"
        )}
      >
        {messages.length > 0 ? (
          messages.map((msg) => {
            const isFd = msg.sender === "front-desk";
            const storeOrder = msg.orderRef ? storeOrdersByRef.get(msg.orderRef) : undefined;

            // Per `feat/call-history-messages`: system messages
            // (sender === "system", messageType set) render in a
            // distinct centered footer-style row — italic, muted,
            // with the call-state icon (Phone / PhoneMissed /
            // PhoneOff). They ignore the FD-vs-guest alignment
            // because they aren't owned by either party, and they
            // skip the "FD" / guest-avatar circle entirely. The
            // text body already carries the human-readable
            // summary (e.g. "Call answered at 2:14 PM · 3m 22s")
            // written by recordCallHistory, so we don't reconstruct
            // the line here — we just pick the right icon.
            if (msg.sender === "system" && msg.messageType) {
              // Per decision #217 (2026-08-19): the four
              // messageType values map to four distinct icons and
              // tone classes. New outcomes must be added to the
              // dispatch tables below — the fallthrough is
              // narrowed to the remaining values by TypeScript
              // so the order of checks matters.
              const callIconByType: Record<"call-answered" | "call-missed" | "call-declined" | "call-failed", typeof Phone> = {
                "call-answered": Phone,
                "call-missed": PhoneMissed,
                "call-declined": PhoneOff,
                "call-failed": PhoneOff
              };
              const callToneByType: Record<"call-answered" | "call-missed" | "call-declined" | "call-failed", string> = {
                "call-answered": "text-primary",
                // amber: the call rang and no one picked up —
                // the caller's attempt went to voicemail.
                "call-missed": "text-amber-600",
                // gray: the staff explicitly chose to ignore.
                "call-declined": "text-gray-400",
                // orange: distinct from missed (amber) and
                // declined (gray). Staff TRIED to answer — the
                // audio stack failed (mic permission denial,
                // createAnswer throw, writeDoc rejection).
                "call-failed": "text-orange-600"
              };
              const icon = callIconByType[msg.messageType];
              const toneClass = callToneByType[msg.messageType];
              return (
                <div
                  key={msg.id}
                  data-testid={`call-system-message-${msg.messageType}`}
                  role="status"
                  className="flex w-full justify-center"
                >
                  <div className="inline-flex max-w-[90%] items-center gap-1.5 rounded-full bg-gray-50 px-3 py-1 text-center text-[10px] italic text-gray-500 ring-1 ring-gray-150">
                    {(() => {
                      const Icon = icon;
                      return <Icon size={11} aria-hidden="true" className={cn("shrink-0", toneClass)} />;
                    })()}
                    <span className="leading-tight">{msg.text}</span>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={msg.id}
                className={cn("flex max-w-[85%] gap-3", isFd ? "ml-auto flex-row-reverse" : "mr-auto")}
              >
                <div
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                    isFd ? "bg-primary/10 text-primary" : "bg-gray-150 text-gray-650"
                  )}
                >
                  {isFd ? "FD" : <User size={12} />}
                </div>

                <div className="space-y-1">
                  {msg.isStoreOrder && !isFd ? (
                    <StoreOrderMessageCard
                      message={msg}
                      order={storeOrder}
                      onTrackOrder={(ref) => setTrackedOrderRef(ref)}
                    />
                  ) : (
                    <div
                      className={cn(
                        "rounded-xl p-3 text-xs leading-relaxed",
                        isFd
                          ? "bg-primary font-medium text-white shadow-sm rounded-tr-none"
                          : msg.isQuickRequest
                            ? "rounded-tl-none rounded-xl border border-primary/20 bg-primary-light font-bold text-primary-dark"
                            : "rounded-tl-none rounded-xl border border-gray-200 bg-white text-gray-800"
                      )}
                    >
                      {msg.isQuickRequest && !isFd && (
                        <span className="mb-1 block text-[9px] uppercase tracking-wider opacity-70">Quick request</span>
                      )}
                      {renderTextWithOrderLinks(msg.text, isFd)}
                    </div>
                  )}

                  <p
                    className={cn(
                      "px-1 text-[8px] font-semibold text-gray-400",
                      isFd ? "text-right" : "text-left"
                    )}
                  >
                    {msg.timestamp}
                  </p>
                </div>
              </div>
            );
          })
        ) : (
          <div className="flex h-full flex-col items-center justify-center space-y-2 text-center text-gray-400">
            <MessageSquare size={32} className="text-gray-300" />
            <p className="text-xs italic">
              {roomNumber
                ? `No message feeds recorded for Room ${roomNumber}. Send a greeting below.`
                : `No ${threadFilter} conversations to show.`}
            </p>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Reply form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSend();
        }}
        className={cn(
          "flex shrink-0 gap-3 border-t border-gray-200 bg-white",
          inDrawer ? "px-4 py-3" : "p-4"
        )}
      >
        <input
          type="text"
          required
          disabled={!roomNumber}
          value={replyText}
          onChange={(e) => onReplyTextChange(e.target.value)}
          placeholder={roomNumber ? `Type reply statement to Room ${roomNumber}...` : "Select a room conversation first"}
          className="min-h-[44px] flex-1 rounded-lg border border-gray-250 bg-white px-3 text-xs outline-none focus:border-primary"
        />
        <button
          type="submit"
          disabled={!roomNumber}
          className="min-h-[44px] rounded-lg bg-primary px-5 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 flex items-center gap-1.5"
        >
          <Send size={12} aria-hidden="true" />
          Send
        </button>
      </form>

      <Modal
        open={Boolean(trackedOrderRef)}
        onClose={() => setTrackedOrderRef(null)}
        title={`Order ${trackedOrderRef || ""}`}
        className="max-w-md"
        footer={
          trackedOrderRef ? (
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setTrackedOrderRef(null)}
                className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50"
              >
                Close
              </button>
              <Link
                to={`/bookings?tab=store&orderRef=${encodeURIComponent(trackedOrderRef)}`}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark"
              >
                Manage in Store
                <ExternalLink size={13} aria-hidden="true" />
              </Link>
            </div>
          ) : null
        }
      >
        {trackedOrder ? (
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between gap-3 rounded-lg border border-gray-150 bg-gray-50/70 p-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-light text-primary">
                  <ShoppingBag size={15} aria-hidden="true" />
                </span>
                <div>
                  <p className="font-bold text-gray-900">{trackedOrder.orderRef}</p>
                  <p className="text-[11px] text-gray-500">
                    Room {trackedOrder.roomNumber || roomNumber} · {trackedOrder.paymentMethod}
                  </p>
                </div>
              </div>
              <span className="rounded-full border border-primary/20 bg-white px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-primary-dark">
                {trackedOrder.status.replace(/-/g, " ")}
              </span>
            </div>

            {trackedOrder.status === "cancelled" ? (
              <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-red-700 font-semibold">
                <XCircle size={16} aria-hidden="true" />
                Order was cancelled
              </div>
            ) : (
              <ol className="grid grid-cols-4 gap-1 pt-1">
                {[
                  { key: "placed", label: "Placed" },
                  { key: "confirmed", label: "Confirmed" },
                  { key: "out-for-delivery", label: "On the way" },
                  { key: "delivered", label: "Delivered" },
                ].map((step, index) => {
                  const statusOrder = ["placed", "confirmed", "out-for-delivery", "delivered"];
                  const currentIdx = Math.max(0, statusOrder.indexOf(trackedOrder.status));
                  const complete = index < currentIdx || trackedOrder.status === "delivered";
                  const current = index === currentIdx && trackedOrder.status !== "delivered";
                  return (
                    <li key={step.key} className="relative text-center">
                      <div
                        className={cn(
                          "mx-auto flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-bold",
                          complete && "border-primary bg-primary text-white",
                          current && "border-primary bg-primary-light text-primary-dark",
                          !complete && !current && "border-gray-200 bg-white text-gray-400"
                        )}
                      >
                        {complete ? <Check size={12} aria-hidden="true" /> : index + 1}
                      </div>
                      <p
                        className={cn(
                          "mt-1 text-[11px] font-semibold",
                          current ? "text-primary-dark" : complete ? "text-gray-700" : "text-gray-400"
                        )}
                      >
                        {step.label}
                      </p>
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="space-y-2 rounded-lg border border-gray-200 bg-white p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Items</p>
              {trackedOrder.items.map((item) => (
                <div key={`${item.itemId}-${item.name}`} className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-gray-700">
                    {item.quantity}x {item.name}
                  </span>
                  <span className="font-bold text-gray-900">
                    {formatPrice(item.price * item.quantity)}
                  </span>
                </div>
              ))}
              <div className="flex items-center justify-between border-t border-gray-100 pt-2 font-bold text-gray-950">
                <span>Total</span>
                <span className="text-primary-dark">{formatPrice(trackedOrder.totalAmount)}</span>
              </div>
            </div>
          </div>
        ) : (
          <p className="text-xs text-gray-500">
            Order details for <span className="font-bold text-gray-800">{trackedOrderRef}</span> are not loaded yet. Click{" "}
            <span className="font-semibold">Manage in Store</span> below to view it.
          </p>
        )}
      </Modal>
    </div>
  );
}
