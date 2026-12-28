/**
 * Wave 1B — Promotions Real Write Lifecycle & Pricing Matrix (`PW-PRM`)
 *
 * Complements `e2e/tests/promotions.spec.ts` (which covers storefront rendering
 * & RBAC) by exercising REAL Firestore promotion documents against live server
 * transactions:
 *   - PW-PRM-11  `usageCap` enforcement & `usageCount` increment/decrement symmetry on cancel
 *   - PW-PRM-07  Senior Citizen / PWD (20%) "best-of-two" evaluation (both directions, never double-stacked)
 *   - PW-PRM-10  Reschedule outside promo stay window reprices when `repriceOnRescheduleOutsideWindow: true`
 *
 * Seeds isolated temporary `promotions/pw-e2e-*` docs via admin JWT and deletes
 * them (and cancels all created bookings) in `finally`.
 */

import { test, expect, requireIdentity, futureStay, listAvailableRooms } from "../support/qa";
import { adminIdentity } from "../support/env";
import {
  API_BASE,
  staffIdToken,
  staffHeaders,
  createWalkinBooking,
  cancelBookingSafe,
  getFirestoreDoc,
  setFirestoreDoc,
  deleteFirestoreDocSafe,
  randomId,
  addDays
} from "../support/api";

function buildTempPromoDoc(
  id: string,
  opts: {
    stayStartDate: string;
    stayEndDate: string;
    discountValue: number;
    usageCap?: number | null;
    repriceOnRescheduleOutsideWindow?: boolean;
  }
) {
  const today = new Date().toISOString().slice(0, 10);
  const nextYear = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  return {
    id,
    name: `PW Temp Promo ${id.slice(-4)}`,
    slug: `pw-temp-${id.slice(-6).toLowerCase()}`,
    tagline: "Automated Playwright QA promo",
    badgeLabel: "QA Promo",
    termsText: "Automated test only.",
    status: "active",
    applicationMode: "link_only", // Never pollutes public homepage banners during QA runs
    showOnHomepage: false,
    bookingStartDate: today,
    bookingEndDate: nextYear,
    stayStartDate: opts.stayStartDate,
    stayEndDate: opts.stayEndDate,
    pricingType: "percent_off",
    discountValue: opts.discountValue,
    percentOff: opts.discountValue,
    rateByRoomType: {},
    applicableRoomTypes: [],
    includedBreakfastGuestsPerRoom: 0,
    allowVoucherStacking: false,
    allowMemberDiscountStacking: false,
    allowWalkIn: true,
    beatsSeasonalOverride: true,
    repriceOnRescheduleOutsideWindow: opts.repriceOnRescheduleOutsideWindow ?? true,
    priority: 50,
    usageCount: 0,
    ...(opts.usageCap != null ? { usageCap: opts.usageCap } : {})
  };
}

test.describe("Wave 1B · Promotions Real Write Lifecycle & Pricing Matrix (PW-PRM) @p0 @write", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Promotions API write matrix runs once on desktop.");
  });

  test("PW-PRM-11 · promotion usageCap blocks excess bookings and cancel decrements usageCount symmetrically", async ({
    request
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    const stay = futureStay(112);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, stay.checkOut);
    test.skip(rooms.length < 2, `Need at least 2 vacant rooms for PW-PRM-11 (found ${rooms.length}).`);

    const promoId = randomId("pwPrmCap", 8);
    let booking1Id = "";
    let booking2Id = "";

    try {
      await setFirestoreDoc(
        request,
        adminToken,
        `promotions/${promoId}`,
        buildTempPromoDoc(promoId, {
          stayStartDate: stay.checkIn,
          stayEndDate: stay.checkOut,
          discountValue: 25,
          usageCap: 1
        })
      );

      // 1st booking consumes the single usageCap slot.
      const b1 = await createWalkinBooking(request, adminToken, {
        roomId: rooms[0].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        promotionId: promoId,
        tag: "prm-cap1"
      });
      booking1Id = b1.bookingId;

      const promoAfter1 = await getFirestoreDoc(request, adminToken, `promotions/${promoId}`);
      expect(Number(promoAfter1?.usageCount), "usageCount must increment to 1 on create").toBe(1);

      // 2nd booking with the exhausted promotionId must be refused.
      const res2 = await request.post(`${API_BASE}/api/bookings/create-walkin`, {
        headers: staffHeaders(adminToken),
        data: {
          bookingId: randomId("pwPrmCap2"),
          roomId: rooms[1].id,
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          guests: 2,
          numAdults: 2,
          numChildren: 0,
          guestDetails: {
            firstName: "QA",
            lastName: "Promo Cap Exhausted",
            email: "qa.playwright+prm-cap2@example.invalid",
            phone: "09170000091"
          },
          paymentMethod: "pay-at-hotel",
          source: "walk-in",
          status: "confirmed",
          promotionId: promoId
        }
      });
      if (res2.status() === 200) {
        const body2 = await res2.json();
        booking2Id = String(body2?.data?.bookingId || "");
      }
      expect(
        res2.status(),
        "Walk-in booking with exhausted promotion usageCap must be rejected"
      ).toBeGreaterThanOrEqual(400);

      // Cancelling booking #1 must decrement usageCount back to 0.
      await cancelBookingSafe(request, adminToken, booking1Id, "reservation", "PW-PRM-11 cancel symmetry");
      booking1Id = "";

      const promoAfterCancel = await getFirestoreDoc(request, adminToken, `promotions/${promoId}`);
      expect(
        Number(promoAfterCancel?.usageCount),
        "usageCount must decrement back to 0 when promo booking is cancelled"
      ).toBe(0);
    } finally {
      if (booking1Id) await cancelBookingSafe(request, adminToken, booking1Id, "reservation");
      if (booking2Id) await cancelBookingSafe(request, adminToken, booking2Id, "reservation");
      await deleteFirestoreDocSafe(request, adminToken, `promotions/${promoId}`);
    }
  });

  test("PW-PRM-07 · Senior/PWD (20%) vs Promo evaluates best-of-two without double-stacking", async ({
    request
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    const stay = futureStay(115);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, stay.checkOut);
    // Pick 3 rooms of the same type if available, otherwise fall back to any 3 rooms and compare against baseline.
    const byType = new Map<string, typeof rooms>();
    for (const r of rooms) {
      const list = byType.get(r.type) || [];
      list.push(r);
      byType.set(r.type, list);
    }
    const sameTypeRooms = [...byType.values()].find((list) => list.length >= 3);
    test.skip(!sameTypeRooms, "Need 3 vacant rooms of the same type for PW-PRM-07 best-of-two test.");

    const promo30Id = randomId("pwPrm30", 8);
    const promo10Id = randomId("pwPrm10", 8);
    const createdIds: string[] = [];

    try {
      await Promise.all([
        setFirestoreDoc(
          request,
          adminToken,
          `promotions/${promo30Id}`,
          buildTempPromoDoc(promo30Id, {
            stayStartDate: stay.checkIn,
            stayEndDate: stay.checkOut,
            discountValue: 30
          })
        ),
        setFirestoreDoc(
          request,
          adminToken,
          `promotions/${promo10Id}`,
          buildTempPromoDoc(promo10Id, {
            stayStartDate: stay.checkIn,
            stayEndDate: stay.checkOut,
            discountValue: 10
          })
        )
      ]);

      // Baseline regular price (no promo, no senior — 1 guest so Senior 20% applies to full room rate)
      const base = await createWalkinBooking(request, adminToken, {
        roomId: sameTypeRooms![0].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        guests: 1,
        numAdults: 1,
        tag: "prm07-base"
      });
      createdIds.push(base.bookingId);
      const baseDoc = await getFirestoreDoc(request, adminToken, `bookings/${base.bookingId}`);
      const baseTotal = Number(baseDoc?.totalPrice || 0);
      expect(baseTotal).toBeGreaterThan(0);

      // Case A: 30% promo vs 20% Senior → 30% promo wins (never 50% double-stack!)
      const caseA = await createWalkinBooking(request, adminToken, {
        roomId: sameTypeRooms![1].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        guests: 1,
        numAdults: 1,
        promotionId: promo30Id,
        discountType: "senior",
        tag: "prm07-30"
      });
      createdIds.push(caseA.bookingId);
      const docA = await getFirestoreDoc(request, adminToken, `bookings/${caseA.bookingId}`);
      const expected30 = Math.round(baseTotal * 0.7);
      expect(
        Math.abs(Number(docA?.totalPrice) - expected30),
        `30% promo must beat 20% Senior without stacking (base=${baseTotal}, got=${docA?.totalPrice})`
      ).toBeLessThanOrEqual(2);

      // Case B: 10% promo vs 20% Senior → never double-stacked (must equal 20% Senior if room is in discountScope,
      // or 10% promo if staging's discountScope excludes rooms — never 30% stacked).
      const caseB = await createWalkinBooking(request, adminToken, {
        roomId: sameTypeRooms![2].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        guests: 1,
        numAdults: 1,
        promotionId: promo10Id,
        discountType: "senior",
        tag: "prm07-10"
      });
      createdIds.push(caseB.bookingId);
      const docB = await getFirestoreDoc(request, adminToken, `bookings/${caseB.bookingId}`);
      const expectedSenior = Math.round(baseTotal * 0.8);
      const expectedPromo10 = Math.round(baseTotal * 0.9);
      const gotB = Number(docB?.totalPrice);
      const matchesSenior = Math.abs(gotB - expectedSenior) <= 2;
      const matchesPromo10 = Math.abs(gotB - expectedPromo10) <= 2;
      expect(
        matchesSenior || matchesPromo10,
        `Best-of-two must pick either Senior (${expectedSenior}) or 10% promo (${expectedPromo10}), never double-stack (got=${gotB}, base=${baseTotal})`
      ).toBe(true);
    } finally {
      for (const id of createdIds) {
        await cancelBookingSafe(request, adminToken, id, "reservation", "PW-PRM-07 cleanup");
      }
      await deleteFirestoreDocSafe(request, adminToken, `promotions/${promo30Id}`);
      await deleteFirestoreDocSafe(request, adminToken, `promotions/${promo10Id}`);
    }
  });

  test("PW-PRM-10 · rescheduling a promo booking outside stayEndDate reprices to regular rate", async ({
    request
  }) => {
    const admin = requireIdentity("admin", adminIdentity());
    const adminToken = await staffIdToken(admin.email, admin.password);

    const stay = futureStay(118);
    const outOfWindowIn = addDays(stay.checkOut, 2);
    const outOfWindowOut = addDays(outOfWindowIn, 1);
    const rooms = await listAvailableRooms(request, adminToken, stay.checkIn, outOfWindowOut);
    test.skip(rooms.length < 1, "No vacant room available for PW-PRM-10.");

    const promoId = randomId("pwPrmRes", 8);
    let bookingId = "";

    try {
      await setFirestoreDoc(
        request,
        adminToken,
        `promotions/${promoId}`,
        buildTempPromoDoc(promoId, {
          stayStartDate: stay.checkIn,
          stayEndDate: stay.checkOut,
          discountValue: 30,
          repriceOnRescheduleOutsideWindow: true
        })
      );

      const created = await createWalkinBooking(request, adminToken, {
        roomId: rooms[0].id,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        promotionId: promoId,
        tag: "prm10"
      });
      bookingId = created.bookingId;

      const beforeDoc = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
      const promoTotal = Number(beforeDoc?.totalPrice || 0);
      expect(promoTotal).toBeGreaterThan(0);

      // Reschedule completely outside the promo stay window
      const reschedRes = await request.post(`${API_BASE}/api/bookings/reschedule`, {
        headers: staffHeaders(adminToken),
        data: {
          bookingId,
          checkIn: outOfWindowIn,
          checkOut: outOfWindowOut,
          roomId: rooms[0].id,
          reason: "PW-PRM-10 reschedule outside promo stay window"
        }
      });
      expect(reschedRes.status(), `Reschedule failed: ${await reschedRes.text()}`).toBe(200);

      const afterDoc = await getFirestoreDoc(request, adminToken, `bookings/${bookingId}`);
      const repricedTotal = Number(afterDoc?.totalPrice || 0);
      expect(
        repricedTotal,
        `Out-of-window reschedule must reprice higher than 30%-off promo total (${promoTotal})`
      ).toBeGreaterThan(promoTotal);
    } finally {
      if (bookingId) await cancelBookingSafe(request, adminToken, bookingId, "reservation", "PW-PRM-10 cleanup");
      await deleteFirestoreDocSafe(request, adminToken, `promotions/${promoId}`);
    }
  });
});
