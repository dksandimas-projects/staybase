import React, { useEffect, useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import type { Booking, Room } from "../context/AdminContext";
import {
  BOOKING_EDIT_ALLOWED_STATUSES,
  applyRoomTypeDefaults,
  checkRoomTotalOccupancy,
  requiredExtraBedsFor,
  roundToTwoDecimals,
  type BookingEditChanges,
  type CreateBookingEditRequestInput,
  type RoomTypeEntry,
} from "@spark-inn/shared";
import { Modal } from "./Modal";

interface BookingEditModalProps {
  open: boolean;
  booking: Booking | null;
  rooms: Room[];
  roomTypes?: RoomTypeEntry[];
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

const INPUT_CLS =
  "min-h-[44px] w-full rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-900 placeholder-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20";

const LABEL_CLS = "flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600";

export const BookingEditModal: React.FC<BookingEditModalProps> = ({
  open,
  booking,
  rooms,
  roomTypes,
  roomTypeLabels,
  isAdmin,
  hasPendingEdit,
  onClose,
  onSubmit,
}) => {
  const [guestName, setGuestName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [roomId, setRoomId] = useState("");
  const [numAdults, setNumAdults] = useState(1);
  const [numChildren, setNumChildren] = useState(0);
  const [extraBedCount, setExtraBedCount] = useState(0);
  const [totalPriceStr, setTotalPriceStr] = useState("0");
  const [reason, setReason] = useState("");
  const [applyImmediately, setApplyImmediately] = useState(isAdmin);
  const [notifyGuest, setNotifyGuest] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initializedBookingIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open || !booking) {
      initializedBookingIdRef.current = null;
      return;
    }
    if (initializedBookingIdRef.current === booking.id) return;
    initializedBookingIdRef.current = booking.id;
    setGuestName(booking.guestName || "");
    setGuestEmail(booking.guestEmail || "");
    setGuestPhone(booking.guestPhone || "");
    setCheckIn(toYmd(booking.checkIn));
    setCheckOut(toYmd(booking.checkOut));
    setRoomId(booking.roomId || "");
    setNumAdults(
      Number.isFinite(Number(booking.numAdults))
        ? Number(booking.numAdults)
        : Math.max(1, Number(booking.numGuests) || 1)
    );
    setNumChildren(Math.max(0, Number(booking.numChildren) || 0));
    setExtraBedCount(Math.max(0, Number(booking.extraBedCount) || 0));
    setTotalPriceStr(String(Number(booking.totalPrice || 0)));
    setReason("");
    setApplyImmediately(isAdmin);
    setNotifyGuest(false);
    setError(null);
  }, [open, booking, isAdmin]);

  if (!booking) {
    return <Modal open={false} onClose={onClose} title="Edit Booking / Override Rate">{null}</Modal>;
  }

  const isStatusEditable = (BOOKING_EDIT_ALLOWED_STATUSES as readonly string[]).includes(booking.status);
  const activeRooms = rooms.filter((r) => r.isActive !== false || r.id === booking.roomId);
  const hasCurrentRoomOption = Boolean(booking.roomId && activeRooms.some((r) => r.id === booking.roomId));
  const selectedRoom = activeRooms.find((r) => r.id === roomId);
  const effectiveRoomTypeKey = selectedRoom?.type || booking.roomType;
  const rawRoomType = roomTypes?.find((rt) => rt.value === effectiveRoomTypeKey);
  const selectedRoomTypeEntry = rawRoomType ? applyRoomTypeDefaults(rawRoomType) : null;
  const occupancyTotalCheck = selectedRoomTypeEntry
    ? checkRoomTotalOccupancy({
        numAdults,
        numChildren,
        maxTotalGuests: selectedRoomTypeEntry.maxTotalGuests,
      })
    : null;
  const occupancyOverflow = selectedRoomTypeEntry
    ? requiredExtraBedsFor({
        numAdults,
        numChildren,
        maxCapacity: Math.max(0, Number(selectedRoomTypeEntry.maxCapacity) || 0),
        maxChildren: Math.max(0, Number(selectedRoomTypeEntry.maxChildren) || 0),
      })
    : null;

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

    if (selectedRoomTypeEntry) {
      if (occupancyTotalCheck?.exceedsTotalCap) {
        setError(
          `Exceeds the room type's maximum of ${occupancyTotalCheck.maxTotalGuests} total guest(s) per room.`
        );
        return;
      }
      const maxExtraBeds = Math.max(0, Number(selectedRoomTypeEntry.maxExtraBeds) || 0);
      if (extraBedCount > maxExtraBeds) {
        setError(`This room type allows at most ${maxExtraBeds} extra person(s).`);
        return;
      }
      if (occupancyOverflow && occupancyOverflow.requiredExtraBeds > extraBedCount) {
        setError(
          `Occupancy requires ${occupancyOverflow.requiredExtraBeds} extra person(s) for this room type.`
        );
        return;
      }
    }

    const initialAdults = Number.isFinite(Number(booking.numAdults))
      ? Number(booking.numAdults)
      : Math.max(1, Number(booking.numGuests) || 1);
    const initialChildren = Math.max(0, Number(booking.numChildren) || 0);
    const initialExtraBeds = Math.max(0, Number(booking.extraBedCount) || 0);
    const initialPrice = roundToTwoDecimals(Number(booking.totalPrice || 0));
    const nextPrice = roundToTwoDecimals(parsedPrice);
    const nextName = guestName.trim();
    const nextEmail = guestEmail.trim().toLowerCase();
    const nextPhone = guestPhone.trim();

    const changes: BookingEditChanges = {};
    if (nextName !== (booking.guestName || "").trim()) {
      changes.guestName = nextName;
    }
    if (nextEmail !== (booking.guestEmail || "").trim().toLowerCase()) {
      changes.guestEmail = nextEmail;
    }
    if (nextPhone !== (booking.guestPhone || "").trim()) {
      changes.guestPhone = nextPhone;
    }
    if (checkIn !== toYmd(booking.checkIn)) {
      changes.checkIn = checkIn;
    }
    if (checkOut !== toYmd(booking.checkOut)) {
      changes.checkOut = checkOut;
    }
    if (roomId && roomId !== (booking.roomId || "")) {
      changes.roomId = roomId;
      changes.roomType = selectedRoom?.type || booking.roomType;
    }
    if (numAdults !== initialAdults) {
      changes.numAdults = numAdults;
    }
    if (numChildren !== initialChildren) {
      changes.numChildren = numChildren;
    }
    if (extraBedCount !== initialExtraBeds) {
      changes.extraBedCount = extraBedCount;
    }
    if (nextPrice !== initialPrice) {
      changes.totalPriceOverride = nextPrice;
    }

    if (Object.keys(changes).length === 0) {
      setError("No fields were changed. Update at least one field before submitting.");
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
        changes,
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
    <Modal
      open={open}
      onClose={onClose}
      title="Edit Booking / Override Rate"
      className="max-w-lg"
      footer={
        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-4 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="booking-edit-modal-form"
            disabled={submitting || hasPendingEdit || !isStatusEditable}
            className="min-h-[44px] rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50"
          >
            {submitting
              ? "Submitting..."
              : isAdmin && applyImmediately
              ? "Apply Edit"
              : "Submit for Admin Approval"}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="rounded-lg border border-gray-150 bg-gray-50/70 px-3 py-2 text-xs text-gray-600">
          Booking <span className="font-bold text-gray-900">{booking.bookingRef}</span> · Room{" "}
          <span className="font-semibold text-gray-800">{booking.roomNumber || "Unassigned"}</span>
        </div>

        {hasPendingEdit && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>This booking already has a pending edit request. Withdraw or resolve it first.</span>
          </div>
        )}

        <form id="booking-edit-modal-form" onSubmit={handleSubmit} className="space-y-3.5">
          <label className={LABEL_CLS}>
            Guest Name
            <input
              type="text"
              required
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              className={INPUT_CLS}
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className={LABEL_CLS}>
              Guest Email
              <input
                type="email"
                required
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
                className={INPUT_CLS}
              />
            </label>
            <label className={LABEL_CLS}>
              Guest Phone
              <input
                type="text"
                required
                value={guestPhone}
                onChange={(e) => setGuestPhone(e.target.value)}
                className={INPUT_CLS}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className={LABEL_CLS}>
              Check-in Date
              <input
                type="date"
                required
                value={checkIn}
                onChange={(e) => setCheckIn(e.target.value)}
                className={INPUT_CLS}
              />
            </label>
            <label className={LABEL_CLS}>
              Check-out Date
              <input
                type="date"
                required
                value={checkOut}
                onChange={(e) => setCheckOut(e.target.value)}
                className={INPUT_CLS}
              />
            </label>
          </div>

          <label className={LABEL_CLS}>
            Assigned Room
            <select
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              className={INPUT_CLS}
            >
              {booking.roomId && !hasCurrentRoomOption && (
                <option value={booking.roomId}>
                  Room {booking.roomNumber || booking.roomId} · {roomTypeLabels[booking.roomType] || booking.roomType} (current)
                </option>
              )}
              {activeRooms.map((r) => (
                <option key={r.id} value={r.id}>
                  Room {r.roomNumber} · {roomTypeLabels[r.type] || r.type}
                </option>
              ))}
            </select>
          </label>

          <div className="space-y-1">
            <div className="grid grid-cols-3 gap-3">
              <label className={LABEL_CLS}>
                Adults
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={numAdults}
                  onChange={(e) => setNumAdults(Math.max(1, Number(e.target.value) || 1))}
                  className={INPUT_CLS}
                />
              </label>
              <label className={LABEL_CLS}>
                Children
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={numChildren}
                  onChange={(e) => setNumChildren(Math.max(0, Number(e.target.value) || 0))}
                  className={INPUT_CLS}
                />
              </label>
              <label className={LABEL_CLS}>
                Extra Beds
                <input
                  type="number"
                  min={0}
                  max={selectedRoomTypeEntry ? Math.max(0, Number(selectedRoomTypeEntry.maxExtraBeds) || 0) : 20}
                  value={extraBedCount}
                  onChange={(e) => setExtraBedCount(Math.max(0, Number(e.target.value) || 0))}
                  className={INPUT_CLS}
                />
              </label>
            </div>
            {selectedRoomTypeEntry && (
              <p className="text-[11px] text-gray-500">
                Room cap: base {selectedRoomTypeEntry.maxCapacity} adults, {selectedRoomTypeEntry.maxChildren} children, up to{" "}
                {selectedRoomTypeEntry.maxExtraBeds} extra person(s)
                {selectedRoomTypeEntry.maxTotalGuests != null
                  ? `, max ${selectedRoomTypeEntry.maxTotalGuests} total guests`
                  : ""}
                .
              </p>
            )}
          </div>

          <div className="space-y-1">
            <label className={LABEL_CLS}>
              Room Total / Rate Override (₱)
              <input
                type="number"
                min={0}
                max={1000000}
                step="0.01"
                required
                value={totalPriceStr}
                onChange={(e) => setTotalPriceStr(e.target.value)}
                className={`${INPUT_CLS} font-semibold`}
              />
            </label>
            <p className="text-[11px] text-gray-500">
              Add-to-bill Spark Essentials store charges remain preserved on the folio.
            </p>
          </div>

          <label className={LABEL_CLS}>
            <span>
              Reason for Edit <span className="text-red-500">*</span>
            </span>
            <textarea
              required
              rows={2}
              maxLength={500}
              placeholder="e.g. Guest requested late check-out / rate adjustment / typo correction"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full resize-none rounded-lg border border-gray-200 p-3 text-xs text-gray-900 placeholder-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </label>

          {isAdmin && (
            <div className="space-y-2 rounded-lg border border-gray-150 bg-gray-50/70 p-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-gray-800">
                <input
                  type="checkbox"
                  checked={applyImmediately}
                  onChange={(e) => setApplyImmediately(e.target.checked)}
                  className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary-light"
                />
                Apply immediately (Admin direct edit)
              </label>
              {applyImmediately && (
                <label className="flex items-center gap-2 pl-6 text-xs text-gray-700">
                  <input
                    type="checkbox"
                    checked={notifyGuest}
                    onChange={(e) => setNotifyGuest(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary-light"
                  />
                  Notify guest by email (for date, room, or price changes)
                </label>
              )}
            </div>
          )}

          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              {error}
            </p>
          )}
        </form>
      </div>
    </Modal>
  );
};
