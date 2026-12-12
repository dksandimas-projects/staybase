import React, { useState } from "react";
import { X, Pencil, AlertCircle } from "lucide-react";
import type { Booking, Room } from "../context/AdminContext";
import { BOOKING_EDIT_ALLOWED_STATUSES, type CreateBookingEditRequestInput } from "@spark-inn/shared";

interface BookingEditModalProps {
  booking: Booking;
  rooms: Room[];
  roomTypeLabels: Record<string, string>;
  isAdmin: boolean;
  hasPendingEdit: boolean;
  onClose: () => void;
  onSubmit: (
    payload: CreateBookingEditRequestInput
  ) => Promise<{ success: boolean; error?: string; data?: { appliedImmediately?: boolean; emailQueued?: boolean } }>;
}

function toYmd(val: string | undefined): string {
  if (!val) return "";
  return val.slice(0, 10);
}

export const BookingEditModal: React.FC<BookingEditModalProps> = ({
  booking,
  rooms,
  roomTypeLabels,
  isAdmin,
  hasPendingEdit,
  onClose,
  onSubmit,
}) => {
  const [guestName, setGuestName] = useState(booking.guestName || "");
  const [guestEmail, setGuestEmail] = useState(booking.guestEmail || "");
  const [guestPhone, setGuestPhone] = useState(booking.guestPhone || "");
  const [checkIn, setCheckIn] = useState(toYmd(booking.checkIn));
  const [checkOut, setCheckOut] = useState(toYmd(booking.checkOut));
  const [roomId, setRoomId] = useState(booking.roomId || "");
  const [numAdults, setNumAdults] = useState(
    Number.isFinite(Number(booking.numAdults)) ? Number(booking.numAdults) : Math.max(1, Number(booking.numGuests) || 1)
  );
  const [numChildren, setNumChildren] = useState(Math.max(0, Number(booking.numChildren) || 0));
  const [extraBedCount, setExtraBedCount] = useState(Math.max(0, Number(booking.extraBedCount) || 0));
  const [totalPriceStr, setTotalPriceStr] = useState(String(Number(booking.totalPrice || 0)));
  const [reason, setReason] = useState("");
  const [applyImmediately, setApplyImmediately] = useState(isAdmin);
  const [notifyGuest, setNotifyGuest] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isStatusEditable = (BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(booking.status);
  const activeRooms = rooms.filter((r) => r.isActive !== false || r.id === booking.roomId);
  const selectedRoom = activeRooms.find((r) => r.id === roomId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!isStatusEditable) {
      setError(`Bookings with status "${booking.status}" cannot be edited.`);
      return;
    }
    if (hasPendingEdit) {
      setError("This booking already has a pending edit request. Resolve or withdraw it first.");
      return;
    }
    if (!reason.trim()) {
      setError("Please enter a reason for this edit.");
      return;
    }
    const parsedPrice = Number(totalPriceStr);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0 || parsedPrice > 1_000_000) {
      setError("Total price must be between ₱0 and ₱1,000,000.");
      return;
    }
    if (!checkIn || !checkOut || checkOut <= checkIn) {
      setError("Check-out date must be after check-in date.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await onSubmit({
        kind: "booking-edit",
        bookingId: booking.id,
        reason: reason.trim(),
        applyImmediately: isAdmin ? applyImmediately : false,
        notifyGuest: isAdmin && applyImmediately ? notifyGuest : false,
        changes: {
          guestName: guestName.trim(),
          guestEmail: guestEmail.trim(),
          guestPhone: guestPhone.trim(),
          checkIn,
          checkOut,
          roomId,
          roomType: selectedRoom?.type || booking.roomType,
          numAdults,
          numChildren,
          extraBedCount,
          totalPriceOverride: parsedPrice,
        },
      });
      if (!res.success) {
        setError(res.error || "Failed to submit booking edit.");
      } else {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="booking-edit-modal-title"
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-card bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-100 pb-3">
          <div className="flex items-center gap-2">
            <Pencil size={16} className="text-primary" />
            <h2 id="booking-edit-modal-title" className="text-base font-bold text-gray-900">
              Edit Booking / Override Rate
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-600"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <p className="mt-2 text-xs text-gray-500">
          Booking <span className="font-semibold text-gray-800">{booking.bookingRef}</span> · Room{" "}
          {booking.roomNumber || "Unassigned"}
        </p>

        {hasPendingEdit && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>This booking already has a pending edit request. Withdraw or resolve it first.</span>
          </div>
        )}

        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-gray-700">Guest Name</label>
            <input
              type="text"
              required
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-gray-700">Guest Email</label>
              <input
                type="email"
                required
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-700">Guest Phone</label>
              <input
                type="text"
                required
                value={guestPhone}
                onChange={(e) => setGuestPhone(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-gray-700">Check-in Date</label>
              <input
                type="date"
                required
                value={checkIn}
                onChange={(e) => setCheckIn(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-700">Check-out Date</label>
              <input
                type="date"
                required
                value={checkOut}
                onChange={(e) => setCheckOut(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700">Assigned Room</label>
            <select
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 bg-white px-3 text-sm focus:border-primary focus:outline-none"
            >
              {activeRooms.map((r) => (
                <option key={r.id} value={r.id}>
                  Room {r.roomNumber} · {roomTypeLabels[r.type] || r.type}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-gray-700">Adults</label>
              <input
                type="number"
                min={1}
                max={20}
                value={numAdults}
                onChange={(e) => setNumAdults(Math.max(1, Number(e.target.value) || 1))}
                className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-700">Children</label>
              <input
                type="number"
                min={0}
                max={20}
                value={numChildren}
                onChange={(e) => setNumChildren(Math.max(0, Number(e.target.value) || 0))}
                className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-700">Extra Beds</label>
              <input
                type="number"
                min={0}
                max={20}
                value={extraBedCount}
                onChange={(e) => setExtraBedCount(Math.max(0, Number(e.target.value) || 0))}
                className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700">
              Room Total / Rate Override (₱)
            </label>
            <input
              type="number"
              min={0}
              max={1000000}
              step="0.01"
              required
              value={totalPriceStr}
              onChange={(e) => setTotalPriceStr(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm font-semibold focus:border-primary focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-gray-500">
              Add-to-bill Spark Essentials store charges remain preserved on the folio.
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700">
              Reason for Edit <span className="text-red-500">*</span>
            </label>
            <textarea
              required
              rows={2}
              maxLength={500}
              placeholder="e.g. Guest requested late check-out / rate adjustment / typo correction"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="mt-1 w-full rounded-btn border border-gray-300 p-2.5 text-sm focus:border-primary focus:outline-none"
            />
          </div>

          {isAdmin && (
            <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-gray-800">
                <input
                  type="checkbox"
                  checked={applyImmediately}
                  onChange={(e) => setApplyImmediately(e.target.checked)}
                  className="h-4 w-4 rounded border-gray-300 text-primary"
                />
                Apply immediately (Admin direct edit)
              </label>
              {applyImmediately && (
                <label className="flex items-center gap-2 pl-6 text-xs text-gray-700">
                  <input
                    type="checkbox"
                    checked={notifyGuest}
                    onChange={(e) => setNotifyGuest(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-primary"
                  />
                  Notify guest by email (for date, room, or price changes)
                </label>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-btn border border-gray-300 px-4 text-xs font-semibold text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || hasPendingEdit || !isStatusEditable}
              className="min-h-[44px] rounded-btn bg-primary px-4 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {submitting
                ? "Submitting..."
                : isAdmin && applyImmediately
                ? "Apply Edit"
                : "Submit for Admin Approval"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
