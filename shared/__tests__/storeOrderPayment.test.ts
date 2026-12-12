import { describe, expect, it } from "vitest";
import {
  calculateCashChange,
  doesStorePaymentMethodRequireReference
} from "../utils/storeOrderPayment";

describe("storeOrderPayment helpers", () => {
  describe("doesStorePaymentMethodRequireReference", () => {
    const methods = [
      { method: "cod", requireReferenceNumber: true },
      { method: "add-to-bill", requireReferenceNumber: true },
      { method: "gcash", requireReferenceNumber: true },
      { method: "maya", requireReferenceNumber: false },
      { method: "bpi" }
    ];

    it("always returns false for cod and add-to-bill", () => {
      expect(doesStorePaymentMethodRequireReference("cod", methods)).toBe(false);
      expect(doesStorePaymentMethodRequireReference("add-to-bill", methods)).toBe(false);
    });

    it("respects requireReferenceNumber on configured online methods", () => {
      expect(doesStorePaymentMethodRequireReference("gcash", methods)).toBe(true);
      expect(doesStorePaymentMethodRequireReference("maya", methods)).toBe(false);
    });

    it("defaults to true when requireReferenceNumber is omitted or method is unconfigured", () => {
      expect(doesStorePaymentMethodRequireReference("bpi", methods)).toBe(true);
      expect(doesStorePaymentMethodRequireReference("unknown-wallet", methods)).toBe(true);
    });
  });

  describe("calculateCashChange", () => {
    it("calculates exact payment with zero change", () => {
      expect(calculateCashChange(180, 180)).toEqual({
        valid: true,
        amountReceived: 180,
        changeAmount: 0,
        shortfall: 0
      });
    });

    it("calculates change cleanly to two decimal places", () => {
      expect(calculateCashChange(180.25, 200)).toEqual({
        valid: true,
        amountReceived: 200,
        changeAmount: 19.75,
        shortfall: 0
      });
    });

    it("reports shortfall when cash received is less than total", () => {
      expect(calculateCashChange(180, 150)).toEqual({
        valid: false,
        amountReceived: 150,
        changeAmount: 0,
        shortfall: 30
      });
    });

    it("rejects non-finite or negative input", () => {
      expect(calculateCashChange(180, Number.NaN).valid).toBe(false);
      expect(calculateCashChange(180, -50).valid).toBe(false);
    });
  });
});
