import React, { useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";
import type { OnsitePayment } from "../context/AdminContext";
import type { CreateBookingEditRequestInput } from "@spark-inn/shared";
import { Modal } from "./Modal";

interface PaymentCorrectionModalProps {
  open: boolean;
  bookingId: string;
  bookingRef: string;
  payment: OnsitePayment | null;
  paymentMethods: Array<{ method: string; label: string }>;
  isAdmin: boolean;
  hasPendingEdit: boolean;
  onClose: () => void;
  onSubmit: (
    payload: CreateBookingEditRequestInput
  ) => Promise<{ success: boolean; error?: string }>;
}

export const PaymentCorrectionModal: React.FC<PaymentCorrectionModalProps> = ({
  open,
  bookingId,
  bookingRef,
  payment,
  paymentMethods,
  isAdmin,
  hasPendingEdit,
  onClose,
  onSubmit,
}) => {
  const [amountStr, setAmountStr] = useState("0");
  const [method, setMethod] = useState(paymentMethods[0]?.method || "cash");
  const [transactionReference, setTransactionReference] = useState("");
  const [reason, setReason] = useState("");
  const [applyImmediately, setApplyImmediately] = useState(isAdmin);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !payment) return;
    setAmountStr(String(Number(payment.amount || 0)));
    setMethod(payment.method || paymentMethods[0]?.method || "cash");
    setTransactionReference(payment.transactionReference || "");
    setReason("");
    setApplyImmediately(isAdmin);
    setError(null);
  }, [open, payment, paymentMethods, isAdmin]);

  const title = isAdmin ? "Correct Payment (Void & Replace)" : "Request Payment Correction";

  if (!payment) {
    return <Modal open={false} onClose={onClose} title={title}>{null}</Modal>;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (hasPendingEdit) {
      setError("This booking already has a pending edit request. Resolve or withdraw it first.");
      return;
    }
    if (!payment.path) {
      setError("Payment path is unavailable for correction.");
      return;
    }
    const parsedAmount = Number(amountStr);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 1_000_000) {
      setError("Corrected amount must be greater than ₱0 and at most ₱1,000,000.");
      return;
    }
    if (!reason.trim()) {
      setError("Please enter a reason for this payment correction.");
      return;
    }

    const paymentDocId = payment.path.split("/").pop() || payment.id;

    setSubmitting(true);
    try {
      const res = await onSubmit({
        kind: "payment-correction",
        bookingId,
        reason: reason.trim(),
        applyImmediately: isAdmin ? applyImmediately : false,
        notifyGuest: false,
        changes: {
          paymentId: paymentDocId,
          paymentPath: payment.path,
          amount: parsedAmount,
          method,
          transactionReference: transactionReference.trim() || null,
        },
      });
      if (!res.success) {
        setError(res.error || "Failed to submit payment correction.");
      } else {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={title} className="max-w-md">
      <div className="space-y-4">
        <p className="text-xs text-gray-500">
          Booking <span className="font-semibold text-gray-800">{bookingRef}</span> · Original:{" "}
          <span className="font-semibold text-gray-800">
            ₱{Number(payment.amount || 0).toLocaleString()} ({payment.method})
          </span>
        </p>

        {hasPendingEdit && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>This booking already has a pending edit request. Withdraw or resolve it first.</span>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-gray-700">Corrected Amount (₱)</label>
            <input
              type="number"
              min={0.01}
              max={1000000}
              step="0.01"
              required
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm font-semibold focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700">Payment Method</label>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 bg-white px-3 text-sm focus:border-primary focus:outline-none"
            >
              {paymentMethods.map((pm) => (
                <option key={pm.method} value={pm.method}>
                  {pm.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700">
              Transaction Reference
            </label>
            <input
              type="text"
              maxLength={128}
              value={transactionReference}
              onChange={(e) => setTransactionReference(e.target.value)}
              placeholder="Optional reference number"
              className="mt-1 min-h-[44px] w-full rounded-btn border border-gray-300 px-3 text-sm focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700">
              Reason for Correction <span className="text-red-500">*</span>
            </label>
            <textarea
              required
              rows={2}
              maxLength={500}
              placeholder="e.g. Miskeyed GCash amount or wrong payment method selected"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="mt-1 w-full rounded-btn border border-gray-300 p-2.5 text-sm focus:border-primary focus:outline-none"
            />
          </div>

          {isAdmin && (
            <label className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs font-semibold text-gray-800">
              <input
                type="checkbox"
                checked={applyImmediately}
                onChange={(e) => setApplyImmediately(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 text-primary"
              />
              Apply immediately (Void & Replace)
            </label>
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
              disabled={submitting || hasPendingEdit}
              className="min-h-[44px] rounded-btn bg-primary px-4 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {submitting
                ? "Submitting..."
                : isAdmin && applyImmediately
                ? "Void & Replace Payment"
                : "Submit for Admin Approval"}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
};
