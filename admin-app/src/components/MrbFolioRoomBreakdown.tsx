import { useState, type ReactNode } from "react";
import { BedDouble, ChevronDown, Plus, ShieldCheck } from "lucide-react";
import type { Booking } from "../context/AdminContext";
import { StatusBadge } from "./StatusBadge";
import { formatPrice } from "../utils/format";
import { cn } from "../utils/cn";

export interface MrbFolioRoomBreakdownProps {
  rooms: Booking[];
  isDivergentDates?: boolean;
  reschedulableStatuses: readonly string[];
  pendingEditBookingIds?: Set<string>;
  onApplyDiscount: (room: Booking) => void;
  onReverifyDiscount: (room: Booking) => void;
  onJumpToRoomCheckIn?: (room: Booking) => void;
  renderRateBreakdown: (room: Booking) => ReactNode;
  renderRoomRewards?: (room: Booking) => ReactNode;
  renderRoomPendingEdit?: (room: Booking) => ReactNode;
}

function formatShortDate(dateStr: string | undefined | null): string {
  if (!dateStr) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return dateStr;
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function MrbFolioRoomBreakdown({
  rooms,
  isDivergentDates = false,
  reschedulableStatuses,
  pendingEditBookingIds,
  onApplyDiscount,
  onReverifyDiscount,
  onJumpToRoomCheckIn,
  renderRateBreakdown,
  renderRoomRewards,
  renderRoomPendingEdit
}: MrbFolioRoomBreakdownProps) {
  const [expandedRoomIds, setExpandedRoomIds] = useState<Record<string, boolean>>({});

  const toggleRoom = (roomId: string) => {
    setExpandedRoomIds((prev) => ({ ...prev, [roomId]: !prev[roomId] }));
  };

  const activeRooms = rooms.filter((r) => r.status !== "cancelled");
  const activeRoomsSubtotal = activeRooms.reduce(
    (sum, room) => sum + (Number(room.totalPrice) || 0) + Math.max(0, Number(room.otherAddOnTotal) || 0),
    0
  );

  return (
    <section
      data-testid="mrb-folio-room-breakdown"
      className="rounded-card border border-gray-200 bg-white p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
            <BedDouble size={14} className="text-primary" aria-hidden="true" />
            Per-room breakdown
          </h3>
          <p className="mt-0.5 text-[11px] text-gray-500">
            Expand a room to inspect nightly rates, discounts, or Spark Rewards.
          </p>
        </div>
        <span className="rounded-full bg-gray-100 px-2.5 py-1 text-[10px] font-bold text-gray-700">
          {activeRooms.length} active · {formatPrice(activeRoomsSubtotal)}
        </span>
      </div>

      <div className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-gray-50/40">
        {rooms.map((room) => {
          const isCancelled = room.status === "cancelled";
          const isExpanded = Boolean(expandedRoomIds[room.id]);
          const otherAddOnTotal = Math.max(0, Number(room.otherAddOnTotal) || 0);
          const roomSubtotal = (Number(room.totalPrice) || 0) + otherAddOnTotal;
          const hasVoucherOrDiscount = Boolean(room.discountType || room.voucherCode);
          const canApplyDiscount = !hasVoucherOrDiscount && reschedulableStatuses.includes(room.status);
          const canReverify = Boolean(room.discountRejected) && reschedulableStatuses.includes(room.status);
          const isDiscountPending = Boolean(room.discountType && !room.discountVerified && !room.discountRejected);

          return (
            <div key={room.id} data-testid={`mrb-folio-room-row-${room.roomNumber}`}>
              <button
                type="button"
                aria-expanded={isExpanded}
                onClick={() => toggleRoom(room.id)}
                className={cn(
                  "flex min-h-[48px] w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-white/80",
                  isCancelled && "opacity-65"
                )}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "text-xs font-bold text-gray-900",
                      isCancelled && "line-through text-gray-500"
                    )}
                  >
                    Room {room.roomNumber}
                  </span>
                  <span className="text-[11px] capitalize text-gray-500">
                    {room.roomType.replace(/-/g, " ")}
                  </span>
                  <StatusBadge label={room.status.replace(/-/g, " ")} status={room.status} />
                  {isDivergentDates && (
                    <span className="text-[10px] text-gray-500">
                      {formatShortDate(room.checkIn)} → {formatShortDate(room.checkOut)}
                    </span>
                  )}
                  {room.discountType && (
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px] font-bold",
                        room.discountVerified
                          ? "bg-green-50 text-green-700"
                          : room.discountRejected
                            ? "bg-red-50 text-red-700"
                            : "bg-amber-50 text-amber-800"
                      )}
                    >
                      {room.discountType.toUpperCase()}{" "}
                      {room.discountVerified ? "✓" : room.discountRejected ? "✗" : "pending"}
                    </span>
                  )}
                  {room.voucherCode && (
                    <span className="rounded bg-primary-light px-1.5 py-0.5 text-[10px] font-bold text-primary-dark">
                      {room.voucherCode}
                    </span>
                  )}
                  {room.pointsRedeemed > 0 && (
                    <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                      {room.pointsRedeemed} pts
                    </span>
                  )}
                  {pendingEditBookingIds?.has(room.id) && (
                    <span
                      data-testid={`mrb-room-pending-edit-badge-${room.roomNumber}`}
                      className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-inset ring-amber-300"
                    >
                      Pending edit
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className={cn(
                      "text-xs font-bold",
                      isCancelled ? "line-through text-gray-400" : "text-gray-900"
                    )}
                  >
                    {isCancelled ? "Cancelled" : formatPrice(roomSubtotal)}
                  </span>
                  <ChevronDown
                    size={14}
                    aria-hidden="true"
                    className={cn(
                      "text-gray-400 transition-transform duration-150",
                      isExpanded && "rotate-180"
                    )}
                  />
                </div>
              </button>

              {isExpanded && (
                <div className="space-y-3 border-t border-gray-200/70 bg-white px-3.5 py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-600">
                    <span>
                      Room &amp; booked add-ons:{" "}
                      <strong className="text-gray-900">{formatPrice(room.totalPrice)}</strong>
                      {otherAddOnTotal > 0 ? (
                        <>
                          {" · "}Other add-ons:{" "}
                          <strong className="text-gray-900">{formatPrice(otherAddOnTotal)}</strong>
                        </>
                      ) : null}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {isDiscountPending && onJumpToRoomCheckIn && (
                        <button
                          type="button"
                          onClick={() => onJumpToRoomCheckIn(room)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                        >
                          <ShieldCheck size={12} aria-hidden="true" />
                          Verify ID in Room {room.roomNumber}
                        </button>
                      )}
                      {canApplyDiscount && (
                        <button
                          type="button"
                          onClick={() => onApplyDiscount(room)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-primary/30 bg-white px-2.5 text-[11px] font-bold text-primary-dark hover:bg-primary-light"
                        >
                          <Plus size={12} aria-hidden="true" />
                          Apply discount
                        </button>
                      )}
                      {canReverify && (
                        <button
                          type="button"
                          onClick={() => onReverifyDiscount(room)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-emerald-600/30 bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                        >
                          <ShieldCheck size={12} aria-hidden="true" />
                          Re-verify ID
                        </button>
                      )}
                    </div>
                  </div>

                  {renderRoomPendingEdit ? renderRoomPendingEdit(room) : null}

                  {room.rateBreakdown && (
                    <div className="rounded-lg border border-gray-150 bg-gray-50/70 p-3">
                      {renderRateBreakdown(room)}
                    </div>
                  )}

                  {renderRoomRewards ? renderRoomRewards(room) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
