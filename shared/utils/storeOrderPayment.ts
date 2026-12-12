export interface StorePaymentMethodReferenceLike {
  method?: string | null;
  requireReferenceNumber?: boolean | null;
}

export const MAX_STORE_PAYMENT_REFERENCE_LENGTH = 120;

/**
 * Determines whether a Spark Essentials payment method requires staff
 * to record a payment reference number when confirming / delivering.
 *
 * Rules:
 * - `cod` (cash on delivery) and `add-to-bill` (room folio) never require
 *   an external transfer reference number.
 * - Any other method looks up its `requireReferenceNumber` flag in
 *   `settings/hotelConfig.paymentMethods[]`. Only an explicit `false`
 *   disables the requirement (matches AdminContext + Settings defaults).
 */
export function doesStorePaymentMethodRequireReference(
  paymentMethodKey: string | null | undefined,
  paymentMethods: ReadonlyArray<StorePaymentMethodReferenceLike> | null | undefined
): boolean {
  const key = typeof paymentMethodKey === "string" ? paymentMethodKey.trim() : "";
  if (!key || key === "cod" || key === "add-to-bill") {
    return false;
  }

  const list = Array.isArray(paymentMethods) ? paymentMethods : [];
  const matched = list.find(
    (entry) => typeof entry?.method === "string" && entry.method.trim() === key
  );

  if (!matched) {
    return true;
  }

  return matched.requireReferenceNumber !== false;
}

export interface CashChangeCalculation {
  valid: boolean;
  amountReceived: number;
  changeAmount: number;
  shortfall: number;
}

/**
 * Computes cash tender validity and change due for a Cash on Delivery
 * Spark Essentials order, rounded to 2 decimal places.
 */
export function calculateCashChange(
  totalAmount: number,
  amountReceived: number
): CashChangeCalculation {
  const safeTotal = Number.isFinite(totalAmount) && totalAmount >= 0
    ? Math.round(totalAmount * 100) / 100
    : 0;

  if (!Number.isFinite(amountReceived) || amountReceived < 0) {
    return {
      valid: false,
      amountReceived: 0,
      changeAmount: 0,
      shortfall: safeTotal
    };
  }

  const safeReceived = Math.round(amountReceived * 100) / 100;
  const diff = Math.round((safeReceived - safeTotal) * 100) / 100;

  if (diff < 0) {
    return {
      valid: false,
      amountReceived: safeReceived,
      changeAmount: 0,
      shortfall: Math.abs(diff)
    };
  }

  return {
    valid: true,
    amountReceived: safeReceived,
    changeAmount: diff,
    shortfall: 0
  };
}
