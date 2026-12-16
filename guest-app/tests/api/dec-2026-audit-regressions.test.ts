import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(__dirname, "../../..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), "utf8");
}

describe("Dec 2026 Audit Regressions — Server & UI Invariant Guards", () => {
  it("booking-edits.ts never passes a numeric status as the first argument to BookingValidationError", () => {
    const src = readRepoFile("guest-app/server/handlers/booking-edits.ts");
    expect(src).not.toMatch(/new BookingValidationError\(\s*\d{3}\s*,/);
    expect(src).not.toMatch(/resolveServerAuditActor\(/);
    expect(src).toMatch(/serverAuditActor\(staff,\s*staffName\)/);
  });

  it("voided payments are filtered out in bookings.ts, reconciliation.ts, AdminContext.tsx, and ReportsPage.tsx", () => {
    const bookingsSrc = readRepoFile("guest-app/server/handlers/bookings.ts");
    const reconSrc = readRepoFile("guest-app/server/lib/reconciliation.ts");
    const adminCtxSrc = readRepoFile("admin-app/src/context/AdminContext.tsx");
    const reportsSrc = readRepoFile("admin-app/src/pages/ReportsPage.tsx");

    expect(bookingsSrc).toMatch(/function sumLedgerAmounts[\s\S]{0,250}voided === true/);
    expect(reconSrc).toMatch(/function toLedgerEntry[\s\S]{0,250}voided:\s*data\.voided === true/);
    expect(adminCtxSrc).toMatch(/paymentData\?\.voided === true/);
    expect(reportsSrc).toMatch(/paymentDoc\.data\(\)\?\.voided !== true/);
  });

  it("breakfast-manage.ts and breakfast-staff-update.ts clear stale originalPrice on change and sum MRB sibling quotas", () => {
    const manageSrc = readRepoFile("guest-app/server/handlers/breakfast-manage.ts");
    const staffSrc = readRepoFile("guest-app/server/handlers/breakfast-staff-update.ts");

    expect(manageSrc).toMatch(/originalPrice:\s*_dropOrig/);
    expect(manageSrc).toMatch(/quotaBookingsInTx/);
    expect(staffSrc).toMatch(/originalPrice:\s*_dropOrig/);
    expect(staffSrc).toMatch(/staffQuotaBookingsInTx/);
  });

  it("WalkinBreakfastGrid.tsx respects explicit 0 complimentary breakfast override", () => {
    const src = readRepoFile("admin-app/src/components/breakfast/WalkinBreakfastGrid.tsx");
    expect(src).not.toMatch(/Number\(includedQuotaPerMorning\)\s*\|\|/);
    expect(src).toMatch(/includedQuotaPerMorning !== undefined/);
  });

  it("BookingsPage.tsx MRB Group Actions panel exposes add-room-button for multi-room reservations", () => {
    const src = readRepoFile("admin-app/src/pages/BookingsPage.tsx");
    const mrbCancelIdx = src.indexOf("Cancel all ${selectedReservationContext.roomCount} rooms?");
    expect(mrbCancelIdx).toBeGreaterThan(-1);
    const slice = src.slice(Math.max(0, mrbCancelIdx - 1200), mrbCancelIdx);
    expect(slice).toContain('data-testid="add-room-button"');
    expect(slice).not.toContain("!selectedReservationContext && selectedBooking.reservationId");
  });

  it("second-pass audit guards: MRB appliedPromotion stripping, cancel preview voided filter, zero-quota restore, PaymentCorrectionModal ref guard", () => {
    const bookingsSrc = readRepoFile("guest-app/server/handlers/bookings.ts");
    const manageSrc = readRepoFile("guest-app/server/handlers/breakfast-manage.ts");
    const staffSrc = readRepoFile("guest-app/server/handlers/breakfast-staff-update.ts");
    const paymentModalSrc = readRepoFile("admin-app/src/components/PaymentCorrectionModal.tsx");

    expect(bookingsSrc).toContain("appliedPromotion: _resAppliedPromo");
    expect(bookingsSrc).toContain("appliedPromotion: _walkinAppliedPromo");
    expect(bookingsSrc).toContain("walkinPromoVoucherAmount");
    expect(bookingsSrc).not.toContain("stay.regularRoomTotal + (idx === 0 ? breakfastTotal : 0)");
    expect(manageSrc).toContain("hasAnyComplimentaryFlag");
    expect(staffSrc).toContain("hasAnyStaffComplimentary");
    expect(paymentModalSrc).toContain("initializedPaymentKeyRef");
  });
});
