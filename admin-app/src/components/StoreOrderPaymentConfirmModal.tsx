import { useEffect, useMemo, useState } from "react";
import { Banknote, CheckCircle2, ExternalLink, Hash, Loader2 } from "lucide-react";
import {
  calculateCashChange,
  MAX_STORE_PAYMENT_REFERENCE_LENGTH
} from "@spark-inn/shared";
import { Modal } from "./Modal";
import { PrimaryButton } from "./PrimaryButton";
import { formatPrice } from "../utils/format";
import type { StoreOrder } from "../context/AdminContext";

export type StoreOrderPaymentModalMode = "cod-deliver" | "reference-confirm";

export interface StoreOrderPaymentConfirmationPayload {
  paymentConfirmed?: boolean;
  amountReceived?: number;
  paymentReferenceNumber?: string;
}

interface StoreOrderPaymentConfirmModalProps {
  open: boolean;
  order: StoreOrder | null;
  mode: StoreOrderPaymentModalMode;
  targetStatus: "confirmed" | "delivered";
  paymentMethodLabel: string;
  isSubmitting?: boolean;
  onConfirm: (payload: StoreOrderPaymentConfirmationPayload) => Promise<void>;
  onClose: () => void;
}

export function StoreOrderPaymentConfirmModal({
  open,
  order,
  mode,
  targetStatus,
  paymentMethodLabel,
  isSubmitting = false,
  onConfirm,
  onClose
}: StoreOrderPaymentConfirmModalProps) {
  const [amountInput, setAmountInput] = useState("");
  const [cashConfirmed, setCashConfirmed] = useState(false);
  const [referenceInput, setReferenceInput] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (!open || !order) return;
    setAmountInput(order.totalAmount > 0 ? String(order.totalAmount) : "0");
    setCashConfirmed(false);
    setReferenceInput(order.paymentReferenceNumber || "");
    setErrorMessage("");
  }, [open, order?.id, mode, targetStatus]);

  const totalAmount = Number(order?.totalAmount || 0);
  const parsedAmount = amountInput.trim() === "" ? Number.NaN : Number(amountInput);
  const cashCalc = useMemo(
    () => calculateCashChange(totalAmount, parsedAmount),
    [totalAmount, parsedAmount]
  );

  const quickCashOptions = useMemo(() => {
    const bills = [100, 200, 500, 1000, 2000].filter((bill) => bill > totalAmount);
    return [totalAmount, ...bills.slice(0, 3)];
  }, [totalAmount]);

  if (!order) return null;

  const isCodMode = mode === "cod-deliver";
  const trimmedRef = referenceInput.trim();
  const canSubmit = isCodMode
    ? cashConfirmed && cashCalc.valid && !isSubmitting
    : trimmedRef.length > 0 && !isSubmitting;

  const title = isCodMode
    ? "Confirm Cash Payment & Delivery"
    : targetStatus === "delivered"
      ? "Confirm Payment Reference & Delivery"
      : "Confirm Payment & Order";

  const submitLabel = isCodMode
    ? "Confirm Payment & Mark Delivered"
    : targetStatus === "delivered"
      ? "Confirm Reference & Mark Delivered"
      : "Confirm Payment & Order";

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage("");

    if (isCodMode) {
      if (!cashCalc.valid) {
        setErrorMessage(`Amount received must be at least ${formatPrice(totalAmount)}.`);
        return;
      }
      if (!cashConfirmed) {
        setErrorMessage("Please confirm that cash payment was received from the guest.");
        return;
      }
      try {
        await onConfirm({
          paymentConfirmed: true,
          amountReceived: cashCalc.amountReceived
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Unable to complete delivery.");
      }
      return;
    }

    if (!trimmedRef) {
      setErrorMessage("Please enter the payment reference number before confirming.");
      return;
    }

    try {
      await onConfirm({
        paymentReferenceNumber: trimmedRef
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Unable to confirm payment.");
    }
  };

  const roomDisplay =
    order.roomNumber === "WALK-IN" || order.roomId === "walk-in"
      ? "Walk-in / Counter"
      : `Room ${order.roomNumber}`;

  return (
    <Modal
      title={title}
      open={open}
      onClose={isSubmitting ? () => undefined : onClose}
      footer={
        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="min-h-[44px] rounded-lg border border-gray-200 px-4 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <PrimaryButton
            type="submit"
            form="store-order-payment-confirm-form"
            disabled={!canSubmit}
            className="min-h-[44px] px-5 text-xs font-bold"
          >
            {isSubmitting ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                Saving...
              </span>
            ) : (
              submitLabel
            )}
          </PrimaryButton>
        </div>
      }
    >
      <form
        id="store-order-payment-confirm-form"
        data-testid="store-order-payment-confirm-modal"
        onSubmit={handleSubmit}
        className="space-y-4"
      >
        {/* Order summary strip */}
        <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-xs font-bold text-gray-900">{order.orderRef}</p>
            <p className="text-xs text-gray-600 mt-0.5 truncate">
              {roomDisplay} · {order.guestName || "Guest"} · {paymentMethodLabel}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Total Due</p>
            <p className="text-base font-bold text-primary-dark">{formatPrice(totalAmount)}</p>
          </div>
        </div>

        {isCodMode ? (
          <div className="space-y-4">
            {/* Quick denomination buttons */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-gray-600">Quick fill cash received</span>
              <div className="flex flex-wrap gap-2">
                {quickCashOptions.map((amount, index) => (
                  <button
                    key={amount}
                    type="button"
                    onClick={() => {
                      setAmountInput(String(amount));
                      setErrorMessage("");
                    }}
                    className={`min-h-[36px] rounded-lg border px-3 text-xs font-semibold transition ${
                      Number(amountInput) === amount
                        ? "border-primary bg-primary-light text-primary-dark"
                        : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                    }`}
                  >
                    {index === 0 ? `Exact (${formatPrice(amount)})` : formatPrice(amount)}
                  </button>
                ))}
              </div>
            </div>

            {/* Amount received input */}
            <label className="grid gap-1.5 text-xs font-semibold text-gray-700">
              <span className="inline-flex items-center gap-1.5">
                <Banknote size={14} className="text-primary" aria-hidden="true" />
                Amount Received from Guest
              </span>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min={0}
                required
                data-testid="cod-amount-received-input"
                value={amountInput}
                onChange={(e) => {
                  setAmountInput(e.target.value);
                  setErrorMessage("");
                }}
                placeholder={`At least ${totalAmount}`}
                className="min-h-[44px] w-full rounded-lg border border-gray-200 bg-white px-3.5 text-sm font-semibold text-gray-900 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
              />
            </label>

            {/* Live change calculation readout */}
            <div
              data-testid="cod-change-readout"
              className={`rounded-lg border p-3.5 text-xs font-semibold ${
                amountInput.trim() === ""
                  ? "border-gray-200 bg-gray-50 text-gray-600"
                  : !cashCalc.valid
                    ? "border-red-200 bg-red-50 text-red-700"
                    : cashCalc.changeAmount > 0
                      ? "border-amber-200 bg-amber-50 text-amber-950"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800"
              }`}
            >
              {amountInput.trim() === "" ? (
                <span>Enter the cash amount received to calculate change.</span>
              ) : !cashCalc.valid ? (
                <span>
                  Short by {formatPrice(cashCalc.shortfall)} — amount received must be at least{" "}
                  {formatPrice(totalAmount)}.
                </span>
              ) : cashCalc.changeAmount > 0 ? (
                <div className="flex items-center justify-between gap-2">
                  <span>Change to return to guest:</span>
                  <span className="text-base font-bold text-amber-900">
                    {formatPrice(cashCalc.changeAmount)}
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <CheckCircle2 size={15} className="text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Exact amount received — no change needed.</span>
                </div>
              )}
            </div>

            {/* Required cash received confirmation checkbox */}
            <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-gray-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-gray-800 hover:bg-gray-50">
              <input
                type="checkbox"
                data-testid="cod-payment-confirmed-checkbox"
                checked={cashConfirmed}
                onChange={(e) => {
                  setCashConfirmed(e.target.checked);
                  setErrorMessage("");
                }}
                className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
              />
              <span>I confirm cash payment was received from the guest.</span>
            </label>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Show payment proof thumbnail inline so staff can copy the reference number */}
            {order.paymentProofUrl && (
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 flex items-center gap-3">
                <a
                  href={order.paymentProofUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 overflow-hidden rounded-lg border border-gray-200 bg-white"
                >
                  <img
                    src={order.paymentProofUrl}
                    alt={`Payment proof for ${order.orderRef}`}
                    className="h-20 w-20 object-cover"
                  />
                </a>
                <div className="min-w-0 space-y-1 text-xs">
                  <p className="font-semibold text-gray-900">Uploaded Payment Proof</p>
                  <p className="text-[11px] text-gray-500">
                    Verify the screenshot and enter the reference number below.
                  </p>
                  <a
                    href={order.paymentProofUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:underline"
                  >
                    Open full size
                    <ExternalLink size={11} aria-hidden="true" />
                  </a>
                </div>
              </div>
            )}

            {/* Required reference number input */}
            <label className="grid gap-1.5 text-xs font-semibold text-gray-700">
              <span className="inline-flex items-center gap-1.5">
                <Hash size={14} className="text-primary" aria-hidden="true" />
                Payment Reference Number
              </span>
              <input
                type="text"
                required
                maxLength={MAX_STORE_PAYMENT_REFERENCE_LENGTH}
                data-testid="store-payment-reference-input"
                value={referenceInput}
                onChange={(e) => {
                  setReferenceInput(e.target.value);
                  setErrorMessage("");
                }}
                placeholder={`Enter ${paymentMethodLabel} reference number`}
                className="min-h-[44px] w-full rounded-lg border border-gray-200 bg-white px-3.5 text-sm font-mono font-semibold text-gray-900 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
              />
              <span className="text-[11px] font-normal text-gray-500">
                Required by {paymentMethodLabel} settings before confirming this order.
              </span>
            </label>
          </div>
        )}

        {errorMessage && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700">
            {errorMessage}
          </div>
        )}
      </form>
    </Modal>
  );
}
