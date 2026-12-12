import React, { useState } from "react";
import { CheckCircle2, Clock, XCircle } from "lucide-react";
import type {
  BookingEditRequest,
  BookingEditSnapshot,
  PaymentCorrectionSnapshot,
} from "@spark-inn/shared";

interface PendingBookingEditCardProps {
  request: BookingEditRequest;
  isAdmin: boolean;
  currentUid: string;
  showRoomBadge?: boolean;
  onApprove: (input: { requestId: string; notifyGuest?: boolean }) => Promise<{ success: boolean; error?: string }>;
  onReject: (input: { requestId: string; rejectionReason: string }) => Promise<{ success: boolean; error?: string }>;
  onWithdraw: (requestId: string) => Promise<{ success: boolean; error?: string }>;
}

export const PendingBookingEditCard: React.FC<PendingBookingEditCardProps> = ({
  request,
  isAdmin,
  currentUid,
  showRoomBadge = false,
  onApprove,
  onReject,
  onWithdraw,
}) => {
  const [notifyGuest, setNotifyGuest] = useState(false);
  const [showRejectInput, setShowRejectInput] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canWithdraw = request.requestedBy === currentUid || isAdmin;
  const isPayment = request.kind === "payment-correction";

  const handleApprove = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await onApprove({
        requestId: request.id,
        notifyGuest: !isPayment && notifyGuest,
      });
      if (!res.success) setError(res.error || "Failed to approve request.");
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!rejectionReason.trim()) {
      setError("Please enter a rejection reason.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await onReject({
        requestId: request.id,
        rejectionReason: rejectionReason.trim(),
      });
      if (!res.success) setError(res.error || "Failed to reject request.");
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await onWithdraw(request.id);
      if (!res.success) setError(res.error || "Failed to withdraw request.");
    } finally {
      setBusy(false);
    }
  };

  const renderDiffRows = () => {
    if (isPayment) {
      const before = request.before as PaymentCorrectionSnapshot;
      const after = request.after as PaymentCorrectionSnapshot;
      return (
        <div className="mt-2.5 grid grid-cols-2 gap-2 rounded-lg border border-amber-200/80 bg-white p-2.5 text-[11px]">
          <div>
            <p className="font-bold uppercase tracking-wide text-gray-400">Before</p>
            <p className="mt-1 font-semibold text-gray-800">₱{Number(before.amount || 0).toLocaleString()}</p>
            <p className="text-gray-600">Method: {before.method}</p>
            <p className="text-gray-500">Ref: {before.transactionReference || "—"}</p>
          </div>
          <div>
            <p className="font-bold uppercase tracking-wide text-primary">After</p>
            <p className="mt-1 font-semibold text-gray-900">₱{Number(after.amount || 0).toLocaleString()}</p>
            <p className="text-gray-700">Method: {after.method}</p>
            <p className="text-gray-600">Ref: {after.transactionReference || "—"}</p>
          </div>
        </div>
      );
    }

    const before = request.before as BookingEditSnapshot;
    const after = request.after as BookingEditSnapshot;
    const diffs: Array<{ label: string; prev: string; next: string }> = [];
    if (before.guestName !== after.guestName) {
      diffs.push({ label: "Guest", prev: before.guestName || "—", next: after.guestName || "—" });
    }
    if (before.guestEmail !== after.guestEmail) {
      diffs.push({ label: "Email", prev: before.guestEmail || "—", next: after.guestEmail || "—" });
    }
    if (before.guestPhone !== after.guestPhone) {
      diffs.push({ label: "Phone", prev: before.guestPhone || "—", next: after.guestPhone || "—" });
    }
    if (before.checkIn !== after.checkIn || before.checkOut !== after.checkOut) {
      diffs.push({
        label: "Dates",
        prev: `${before.checkIn} → ${before.checkOut}`,
        next: `${after.checkIn} → ${after.checkOut}`,
      });
    }
    if (before.roomNumber !== after.roomNumber) {
      diffs.push({
        label: "Room",
        prev: `Room ${before.roomNumber || "—"}`,
        next: `Room ${after.roomNumber || "—"}`,
      });
    }
    if (
      before.numAdults !== after.numAdults ||
      before.numChildren !== after.numChildren ||
      before.extraBedCount !== after.extraBedCount
    ) {
      diffs.push({
        label: "Guests",
        prev: `${before.numAdults ?? 0}A / ${before.numChildren ?? 0}C / ${before.extraBedCount ?? 0}EB`,
        next: `${after.numAdults ?? 0}A / ${after.numChildren ?? 0}C / ${after.extraBedCount ?? 0}EB`,
      });
    }
    if (before.totalPrice !== after.totalPrice) {
      diffs.push({
        label: "Room Total",
        prev: `₱${Number(before.totalPrice || 0).toLocaleString()}`,
        next: `₱${Number(after.totalPrice || 0).toLocaleString()}`,
      });
    }

    return (
      <div className="mt-2.5 space-y-1.5 rounded-lg border border-amber-200/80 bg-white p-2.5 text-[11px]">
        {diffs.length === 0 ? (
          <p className="text-gray-500">No field changes detected.</p>
        ) : (
          diffs.map((d) => (
            <div key={d.label} className="grid grid-cols-[70px_1fr_1fr] items-center gap-2">
              <span className="font-semibold text-gray-500">{d.label}</span>
              <span className="truncate text-gray-500 line-through">{d.prev}</span>
              <span className="truncate font-semibold text-gray-900">{d.next}</span>
            </div>
          ))
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="pending-booking-edit-card"
      className="rounded-card border border-amber-300 bg-amber-50/70 p-3.5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Clock size={14} className="text-amber-700" />
          <span className="text-xs font-bold text-amber-950">
            {isPayment ? "Pending Payment Correction" : "Pending Booking Edit"}
          </span>
          {showRoomBadge && request.roomNumber && (
            <span className="rounded-full bg-amber-200/80 px-2 py-0.5 text-[10px] font-bold text-amber-900">
              Room {request.roomNumber}
            </span>
          )}
        </div>
        {request.priceDelta !== 0 && (
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
              request.priceDelta > 0
                ? "bg-emerald-100 text-emerald-800"
                : "bg-red-100 text-red-800"
            }`}
          >
            Delta: {request.priceDelta > 0 ? "+" : ""}₱{request.priceDelta.toLocaleString()}
          </span>
        )}
      </div>

      <p className="mt-1 text-[11px] text-amber-900/90">
        Requested by <span className="font-semibold">{request.requestedByName}</span> · Reason:{" "}
        <span className="italic">"{request.reason}"</span>
      </p>

      {renderDiffRows()}

      {error && (
        <p className="mt-2 text-xs font-semibold text-red-700">{error}</p>
      )}

      {showRejectInput && (
        <div className="mt-2.5 space-y-2">
          <input
            type="text"
            value={rejectionReason}
            onChange={(e) => setRejectionReason(e.target.value)}
            placeholder="Reason for rejecting this request..."
            className="min-h-[44px] w-full rounded-btn border border-gray-300 bg-white px-3 text-xs focus:border-primary focus:outline-none"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowRejectInput(false)}
              className="min-h-[44px] rounded-btn border border-gray-300 bg-white px-3 text-xs font-semibold text-gray-700"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleReject}
              className="min-h-[44px] rounded-btn bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              Confirm Reject
            </button>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {isAdmin && !isPayment && (
          <label className="flex items-center gap-2 text-[11px] font-medium text-amber-950">
            <input
              type="checkbox"
              checked={notifyGuest}
              onChange={(e) => setNotifyGuest(e.target.checked)}
              className="h-4 w-4 rounded border-amber-400 text-primary"
            />
            Notify guest by email
          </label>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {canWithdraw && (
            <button
              type="button"
              disabled={busy}
              onClick={handleWithdraw}
              className="min-h-[44px] rounded-btn border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              Withdraw
            </button>
          )}
          {isAdmin && !showRejectInput && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowRejectInput(true)}
                className="min-h-[44px] inline-flex items-center gap-1 rounded-btn border border-red-300 bg-white px-3 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                <XCircle size={13} />
                Reject
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleApprove}
                className="min-h-[44px] inline-flex items-center gap-1 rounded-btn bg-primary px-3 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                <CheckCircle2 size={13} />
                Approve & Apply
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
