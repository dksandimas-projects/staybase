import React, { useEffect, useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import type { OnsitePayment } from "../context/AdminContext";
import { roundToTwoDecimals, type CreateBookingEditRequestInput } from "@spark-inn/shared";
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

const INPUT_CLS =
  "min-h-[44px] w-full rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-900 placeholder-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20";

const LABEL_CLS = "flex flex-col gap-1.5 text-[10px] font-semibold text-gray-600";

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
  const initializedPaymentKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open || !payment) {
      initializedPaymentKeyRef.current = null;
      return;
    }
    const paymentKey = `${payment.id}:${(payment as any).path || ""}`;
    if (initializedPaymentKeyRef.current === paymentKey) return;
    initializedPaymentKeyRef.current = paymentKey;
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

    const originalAmount = roundToTwoDecimals(Number(payment.amount || 0));
    const nextAmount = roundToTwoDecimals(parsedAmount);
    const originalMethod = payment.method || "";
    const originalRef = payment.transactionReference ? payment.transactionReference.trim() : null;
    const nextRef = transactionReference.trim() || null;
    if (nextAmount === originalAmount && method === originalMethod && nextRef === originalRef) {
      setError("No payment fields were changed. Update at least one field before submitting.");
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
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      className="max-w-md"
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
            form="payment-correction-modal-form"
            disabled={submitting || hasPendingEdit}
            className="min-h-[44px] rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50"
          >
            {submitting
              ? "Submitting..."
              : isAdmin && applyImmediately
              ? "Void & Replace Payment"
              : "Submit for Admin Approval"}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="rounded-lg border border-gray-150 bg-gray-50/70 px-3 py-2 text-xs text-gray-600">
          Booking <span className="font-bold text-gray-900">{bookingRef}</span> · Original:{" "}
          <span className="font-semibold text-gray-800">
            ₱{Number(payment.amount || 0).toLocaleString()} ({payment.method})
          </span>
        </div>

        {hasPendingEdit && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>This booking already has a pending edit request. Withdraw or resolve it first.</span>
          </div>
        )}

        <form id="payment-correction-modal-form" onSubmit={handleSubmit} className="space-y-3.5">
          <label className={LABEL_CLS}>
            Corrected Amount (₱)
            <input
              type="number"
              min={0.01}
              max={1000000}
              step="0.01"
              required
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              className={`${INPUT_CLS} font-semibold`}
            />
          </label>

          <label className={LABEL_CLS}>
            Payment Method
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              className={INPUT_CLS}
            >
              {payment.method && !paymentMethods.some((pm) => pm.method === payment.method) && (
                <option value={payment.method}>{payment.method}</option>
              )}
              {paymentMethods.map((pm) => (
                <option key={pm.method} value={pm.method}>
                  {pm.label}
                </option>
              ))}
            </select>
          </label>

          <label className={LABEL_CLS}>
            Transaction Reference
            <input
              type="text"
              maxLength={128}
              value={transactionReference}
              onChange={(e) => setTransactionReference(e.target.value)}
              placeholder="Optional reference number"
              className={INPUT_CLS}
            />
          </label>

          <label className={LABEL_CLS}>
            <span>
              Reason for Correction <span className="text-red-500">*</span>
            </span>
            <textarea
              required
              rows={2}
              maxLength={500}
              placeholder="e.g. Miskeyed GCash amount or wrong payment method selected"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full resize-none rounded-lg border border-gray-200 p-3 text-xs text-gray-900 placeholder-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </label>

          {isAdmin && (
            <label className="flex items-center gap-2 rounded-lg border border-gray-150 bg-gray-50/70 p-3 text-xs font-semibold text-gray-800">
              <input
                type="checkbox"
                checked={applyImmediately}
                onChange={(e) => setApplyImmediately(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary-light"
              />
              Apply immediately (Void & Replace)
            </label>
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
