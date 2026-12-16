import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Minus, Plus, Search, ShoppingBag } from "lucide-react";
import type { Booking, Room, StoreItem } from "../context/AdminContext";
import { Modal } from "./Modal";
import { formatPrice } from "../utils/format";
import { cn } from "../utils/cn";

interface CreateStoreOrderModalProps {
  open: boolean;
  onClose: () => void;
  bookings: Booking[];
  rooms: Room[];
  storeItems: StoreItem[];
  paymentMethods: Array<{ method: string; label: string }>;
  initialBooking?: Booking | null;
  onCreateOrder: (input: {
    bookingId?: string | null;
    isWalkIn?: boolean;
    roomId: string;
    roomNumber: string;
    guestName: string;
    items: Array<{ itemId: string; quantity: number }>;
    paymentMethod: string;
    notes?: string;
  }) => Promise<{ success: boolean; orderId?: string; orderRef?: string; totalAmount?: number; error?: string }>;
}

export function CreateStoreOrderModal({
  open,
  onClose,
  bookings,
  rooms,
  storeItems,
  paymentMethods,
  initialBooking = null,
  onCreateOrder
}: CreateStoreOrderModalProps) {
  const eligibleBookings = useMemo(() => {
    return bookings
      .filter((b) => b.status === "checked-in")
      .sort((a, b) =>
        String(a.roomNumber || "").localeCompare(String(b.roomNumber || ""), undefined, { numeric: true })
      );
  }, [bookings]);

  const activeItems = useMemo(() => {
    return storeItems
      .filter((item) => item.isActive)
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }, [storeItems]);

  const [orderMode, setOrderMode] = useState<"room" | "walkin">("room");
  const [selectedBookingId, setSelectedBookingId] = useState<string>("");
  const [walkInGuestName, setWalkInGuestName] = useState("");
  const [search, setSearch] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [paymentMethod, setPaymentMethod] = useState<string>("add-to-bill");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isWalkIn = !initialBooking && orderMode === "walkin";

  const availablePaymentMethods = useMemo(() => {
    const fallback = [
      { method: "add-to-bill", label: "Add to Room Bill" },
      { method: "cod", label: "Cash on Delivery" }
    ];
    const source = paymentMethods.length > 0 ? paymentMethods : fallback;
    return isWalkIn
      ? source.filter((m) => m.method !== "add-to-bill")
      : source;
  }, [paymentMethods, isWalkIn]);

  const pickDefaultPaymentMethod = (mode: "room" | "walkin") => {
    const source = paymentMethods.length > 0
      ? paymentMethods
      : [
          { method: "add-to-bill", label: "Add to Room Bill" },
          { method: "cod", label: "Cash on Delivery" }
        ];
    const candidates = mode === "walkin"
      ? source.filter((m) => m.method !== "add-to-bill")
      : source;
    if (mode === "room" && candidates.some((m) => m.method === "add-to-bill")) {
      return "add-to-bill";
    }
    if (candidates.some((m) => m.method === "cod")) {
      return "cod";
    }
    return candidates[0]?.method || "";
  };

  const initializedOpenKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      initializedOpenKeyRef.current = null;
      return;
    }
    const openKey = initialBooking?.id || "__new__";
    if (initializedOpenKeyRef.current === openKey) return;
    initializedOpenKeyRef.current = openKey;
    const defaultMode: "room" | "walkin" = initialBooking
      ? "room"
      : (eligibleBookings.length > 0 ? "room" : "walkin");
    setOrderMode(defaultMode);
    setSelectedBookingId(initialBooking?.id || eligibleBookings[0]?.id || "");
    setWalkInGuestName("");
    setSearch("");
    setQuantities({});
    setPaymentMethod(pickDefaultPaymentMethod(defaultMode));
    setNotes("");
    setErrorMessage(null);
  }, [open, initialBooking?.id, eligibleBookings]);

  useEffect(() => {
    if (availablePaymentMethods.length === 0) return;
    if (!availablePaymentMethods.some((m) => m.method === paymentMethod)) {
      setPaymentMethod(pickDefaultPaymentMethod(isWalkIn ? "walkin" : "room"));
    }
  }, [availablePaymentMethods, paymentMethod, isWalkIn]);

  const targetBooking = useMemo(() => {
    if (isWalkIn) return null;
    if (initialBooking) return initialBooking;
    return eligibleBookings.find((b) => b.id === selectedBookingId) || null;
  }, [isWalkIn, initialBooking, eligibleBookings, selectedBookingId]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return activeItems;
    return activeItems.filter(
      (item) =>
        item.name.toLowerCase().includes(q)
        || item.category.toLowerCase().includes(q)
        || (item.description || "").toLowerCase().includes(q)
    );
  }, [activeItems, search]);

  const selectedEntries = useMemo(() => {
    return activeItems
      .map((item) => ({ item, quantity: quantities[item.id] || 0 }))
      .filter((entry) => entry.quantity > 0);
  }, [activeItems, quantities]);

  const totalAmount = useMemo(() => {
    return selectedEntries.reduce((sum, entry) => sum + entry.item.price * entry.quantity, 0);
  }, [selectedEntries]);

  const totalUnits = useMemo(() => {
    return selectedEntries.reduce((sum, entry) => sum + entry.quantity, 0);
  }, [selectedEntries]);

  const updateQty = (item: StoreItem, delta: number) => {
    setQuantities((prev) => {
      const current = prev[item.id] || 0;
      const maxAllowed = item.stock === null ? 99 : Math.max(0, item.stock);
      const next = Math.max(0, Math.min(maxAllowed, current + delta));
      if (next === 0) {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      }
      return { ...prev, [item.id]: next };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!isWalkIn && !targetBooking) {
      setErrorMessage("Please select an active booking, or switch to Walk-in / Counter.");
      return;
    }
    if (selectedEntries.length === 0) {
      setErrorMessage("Add at least one Spark Essentials item to place the order.");
      return;
    }

    const matchedRoom = targetBooking
      ? rooms.find((r) => r.roomNumber === targetBooking.roomNumber)
      : null;
    const roomId = isWalkIn
      ? "walk-in"
      : (matchedRoom?.id || targetBooking!.roomId || targetBooking!.roomNumber);

    setSubmitting(true);
    try {
      const result = await onCreateOrder({
        bookingId: isWalkIn ? null : targetBooking!.id,
        isWalkIn,
        roomId,
        roomNumber: isWalkIn ? "WALK-IN" : targetBooking!.roomNumber,
        guestName: isWalkIn ? (walkInGuestName.trim() || "Walk-in Guest") : targetBooking!.guestName,
        items: selectedEntries.map((entry) => ({
          itemId: entry.item.id,
          quantity: entry.quantity
        })),
        paymentMethod,
        notes: notes.trim()
      });

      if (!result.success) {
        setErrorMessage(result.error || "Unable to place store order.");
        return;
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New Spark Essentials Order"
      className="max-w-2xl"
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs text-gray-600">
            <span className="font-semibold">{totalUnits}</span> {totalUnits === 1 ? "item" : "items"} ·{" "}
            <strong className="text-sm text-gray-900">{formatPrice(totalAmount)}</strong>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="create-store-order-form"
              data-testid="submit-create-store-order-btn"
              disabled={submitting || (!isWalkIn && !targetBooking) || selectedEntries.length === 0 || !paymentMethod}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-5 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  Placing order…
                </>
              ) : (
                <>
                  <ShoppingBag size={14} aria-hidden="true" />
                  Place Order
                </>
              )}
            </button>
          </div>
        </div>
      }
    >
      <form id="create-store-order-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {errorMessage && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
            {errorMessage}
          </div>
        )}

        {/* Guest & Room target */}
        {initialBooking ? (
          <div className="rounded-lg border border-primary/20 bg-primary-light/30 px-3.5 py-2.5 text-xs">
            <p className="text-[10px] font-bold uppercase tracking-wider text-primary-dark">Linked Booking</p>
            <p className="mt-0.5 font-bold text-gray-900">
              Room {initialBooking.roomNumber} · {initialBooking.guestName}{" "}
              <span className="font-mono text-[11px] font-semibold text-gray-500">({initialBooking.bookingRef})</span>
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-gray-100 p-1">
              <button
                type="button"
                data-testid="store-order-mode-room"
                onClick={() => {
                  setOrderMode("room");
                  setPaymentMethod(pickDefaultPaymentMethod("room"));
                }}
                className={cn(
                  "min-h-[38px] rounded-md text-xs font-bold transition",
                  orderMode === "room"
                    ? "bg-white text-primary-dark shadow-sm ring-1 ring-gray-200"
                    : "text-gray-600 hover:text-gray-900"
                )}
              >
                Room Guest
              </button>
              <button
                type="button"
                data-testid="store-order-mode-walkin"
                onClick={() => {
                  setOrderMode("walkin");
                  setPaymentMethod(pickDefaultPaymentMethod("walkin"));
                }}
                className={cn(
                  "min-h-[38px] rounded-md text-xs font-bold transition",
                  orderMode === "walkin"
                    ? "bg-white text-primary-dark shadow-sm ring-1 ring-gray-200"
                    : "text-gray-600 hover:text-gray-900"
                )}
              >
                Walk-in / Counter
              </button>
            </div>

            {orderMode === "room" ? (
              <label className="flex flex-col gap-1.5 text-xs font-semibold text-gray-700">
                Checked-in Room / Booking
                <select
                  data-testid="create-store-order-booking-select"
                  value={selectedBookingId}
                  onChange={(e) => setSelectedBookingId(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white px-3 text-xs text-gray-900"
                >
                  {eligibleBookings.length === 0 ? (
                    <option value="">No checked-in bookings available — use Walk-in / Counter</option>
                  ) : (
                    eligibleBookings.map((b) => (
                      <option key={b.id} value={b.id}>
                        Room {b.roomNumber} — {b.guestName} ({b.bookingRef})
                      </option>
                    ))
                  )}
                </select>
              </label>
            ) : (
              <label className="flex flex-col gap-1.5 text-xs font-semibold text-gray-700">
                Customer Name (optional)
                <input
                  type="text"
                  data-testid="create-store-order-walkin-name"
                  maxLength={120}
                  value={walkInGuestName}
                  onChange={(e) => setWalkInGuestName(e.target.value)}
                  placeholder="Walk-in Guest"
                  className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white px-3 text-xs text-gray-900 placeholder:text-gray-400"
                />
              </label>
            )}
          </div>
        )}

        {/* Catalog picker */}
        <div className="space-y-2">
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden="true" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search drinks, snacks, toiletries…"
              className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white pl-9 pr-3 text-xs text-gray-900 placeholder:text-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary-light"
            />
          </div>

          <div className="max-h-64 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200 bg-white">
            {filteredItems.length === 0 ? (
              <p className="p-4 text-center text-xs text-gray-500">No matching Spark Essentials items found.</p>
            ) : (
              filteredItems.map((item) => {
                const qty = quantities[item.id] || 0;
                const isOutOfStock = item.stock !== null && item.stock <= 0;
                const atStockLimit = item.stock !== null && qty >= item.stock;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "flex items-center justify-between gap-3 px-3 py-2.5 text-xs",
                      qty > 0 && "bg-primary-light/20",
                      isOutOfStock && "opacity-50"
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-gray-900">{item.name}</span>
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-gray-500">
                          {item.category}
                        </span>
                        {item.stock !== null && (
                          <span className={cn(
                            "text-[10px] font-semibold",
                            isOutOfStock ? "text-red-600" : "text-gray-500"
                          )}>
                            {isOutOfStock ? "Out of stock" : `${item.stock} in stock`}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 font-semibold text-primary-dark">{formatPrice(item.price)}</p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`Decrease ${item.name}`}
                        disabled={qty === 0}
                        onClick={() => updateQty(item, -1)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-250 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                      >
                        <Minus size={13} />
                      </button>
                      <span className="w-6 text-center font-bold text-gray-900">{qty}</span>
                      <button
                        type="button"
                        aria-label={`Increase ${item.name}`}
                        disabled={isOutOfStock || atStockLimit}
                        onClick={() => updateQty(item, 1)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-250 bg-white text-gray-700 hover:border-primary hover:text-primary disabled:opacity-40"
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Payment method & notes */}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-xs font-semibold text-gray-700">
            Payment Method
            <select
              data-testid="create-store-order-payment-select"
              value={paymentMethod}
              disabled={availablePaymentMethods.length === 0}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white px-3 text-xs text-gray-900 disabled:bg-gray-50 disabled:text-gray-600"
            >
              {availablePaymentMethods.length === 0 ? (
                <option value="">No store payment methods enabled in Settings</option>
              ) : (
                availablePaymentMethods.map((m) => (
                  <option key={m.method} value={m.method}>
                    {m.label}
                  </option>
                ))
              )}
            </select>
            {isWalkIn && (
              <span className="text-[10px] font-normal text-gray-500">
                Add to Room Bill is unavailable for walk-in orders.
              </span>
            )}
          </label>
          <label className="flex flex-col gap-1.5 text-xs font-semibold text-gray-700">
            Staff Note (optional)
            <input
              type="text"
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Front desk counter purchase, extra ice"
              className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white px-3 text-xs text-gray-900 placeholder:text-gray-400"
            />
          </label>
        </div>
      </form>
    </Modal>
  );
}
