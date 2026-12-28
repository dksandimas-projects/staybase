import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { sameLedgerPayments, type LedgerPayment } from "../utils/bookingPaymentEntries";

const REPO_ROOT = resolve(__dirname, "../../..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), "utf8");
}

function makePayment(overrides: Partial<LedgerPayment> = {}): LedgerPayment {
  return {
    id: "reservations/res-1/payments/p-1",
    type: "payment",
    amount: 2500,
    method: "gcash",
    note: "",
    status: null,
    transactionReference: "GC-123",
    reason: null,
    approvedBy: null,
    recordedBy: "admin",
    recordedAt: "2026-12-20T10:00:00.000Z",
    voided: false,
    ...overrides,
  };
}

describe("Booking Edit Audit Bug Fixes — Admin Layer", () => {
  it("sameLedgerPayments detects changes in voided, method, transactionReference, and status", () => {
    const base = [makePayment()];
    expect(sameLedgerPayments(base, [makePayment()])).toBe(true);
    expect(sameLedgerPayments(base, [makePayment({ voided: true })])).toBe(false);
    expect(sameLedgerPayments(base, [makePayment({ method: "cash" })])).toBe(false);
    expect(sameLedgerPayments(base, [makePayment({ transactionReference: "GC-999" })])).toBe(false);
    expect(sameLedgerPayments(base, [makePayment({ status: "paid" })])).toBe(false);
  });

  it("excludes voided payments in PDF receipt, isBookingPaid, ConfirmWithBalanceForm, and DashboardPage", () => {
    const bookingsPage = readRepoFile("admin-app/src/pages/BookingsPage.tsx");
    const confirmForm = readRepoFile("admin-app/src/components/ConfirmWithBalanceForm.tsx");
    const dashboardPage = readRepoFile("admin-app/src/pages/DashboardPage.tsx");

    expect(bookingsPage).toMatch(/const activeReceiptPayments = selectedBookingPayments\.filter\([\s\S]{0,120}voided !== true/);
    expect(bookingsPage).toMatch(/const paymentsTotalForSummary = sumCollectedPayments\(selectedBookingPayments\)/);
    expect(bookingsPage).toMatch(/const isBookingPaid = \(row: Booking\) => \{[\s\S]{0,120}sumCollectedPayments\(row\.onsitePayments \?\? \[\]\)/);

    expect(confirmForm).toContain("sumCollectedPayments(booking.onsitePayments || [])");
    expect(confirmForm).not.toMatch(/\(booking\.onsitePayments \|\| \[\]\)\.reduce\(/);

    const dashboardCodeLines = dashboardPage
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(dashboardCodeLines).not.toMatch(/verifyTarget\.onsitePayments\?\.reduce\(/);
    expect(dashboardCodeLines).toContain("sumCollectedPayments(verifyTarget.onsitePayments || [])");
  });

  it("includes pendingEditBookingIds in filteredRows deps, uses getIdToken(false), and handles emailQueued === false", () => {
    const bookingsPage = readRepoFile("admin-app/src/pages/BookingsPage.tsx");
    const adminCtx = readRepoFile("admin-app/src/context/AdminContext.tsx");
    const editModal = readRepoFile("admin-app/src/components/BookingEditModal.tsx");
    const payModal = readRepoFile("admin-app/src/components/PaymentCorrectionModal.tsx");

    expect(bookingsPage).toMatch(/bCorp, bDiscount, pendingEditBookingIds\]\);/);
    expect(bookingsPage).toContain("emailQueued === false");
    expect(adminCtx).toMatch(/callBookingEditApi[\s\S]{0,150}getIdToken\(false\)/);

    expect(editModal).toContain("const changes: BookingEditChanges = {};");
    expect(editModal).toContain("Object.keys(changes).length === 0");

    expect(payModal).toContain("!paymentMethods.some((pm) => pm.method === payment.method)");
    expect(payModal).toContain("No payment fields were changed.");
  });
});
