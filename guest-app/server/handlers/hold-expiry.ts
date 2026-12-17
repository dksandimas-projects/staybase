// Per PEX-06 (2026-08-01, per decision #147): the daily cleanup
// cron for expired `pending` payment holds. Authoritative path
// for holds that no later booking transaction encountered (a
// guest abandons the booking, never returns, and the hold's
// deadline lapses). The in-transaction retirement at
// `handleCreateBooking` / `handleCreateWalkin` /
// `handleRescheduleBooking` is the *primary* retirement path —
// when the next guest takes the room, the expired hold is
// atomically cancelled as part of that transaction. This cron
// is the *secondary* path for holds nobody claimed.
//
// Auth: the request must carry a `x-cron-secret` header
// (or `Authorization: Bearer <CRON_SECRET>`) matching the
// server's `CRON_SECRET` env var. Vercel sets that header
// on every cron invocation. Same pattern as the janitor /
// storage-sweep cron (per PEX-08's MD sync).

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Timestamp } from "firebase-admin/firestore";
import { sendBookingTrigger } from "./email";
import { adminDb } from "../lib/firebase-admin";
import {
  readVoucherReleases,
  applyVoucherReleases,
  readCorporateCodeReleases,
  applyCorporateCodeReleases,
  readPromotionReleases,
  applyPromotionReleases
} from "../lib/voucherRelease";
import {
  isBookingOccupyingRoom,
  EXPIRED_HOLD_CANCELLATION_REASON
} from "@spark-inn/shared";
// Per CRL-02 (2026-08-02): the cron-driven retirement is a
// server-initiated cancellation, so the audit metadata is
// `cancelledBy: "system"` + `cancellationSource: "system"`.
const SYSTEM_CANCELLATION_SOURCE = "system" as const;

const EXPIRY_BATCH_SIZE = 200;

function isAuthorizedCronRequest(req: VercelRequest): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const headerSecret = req.headers["x-cron-secret"];
  if (typeof headerSecret === "string" && headerSecret === expected) return true;
  const authHeader = req.headers.authorization;
  if (
    typeof authHeader === "string" &&
    authHeader.startsWith("Bearer ") &&
    authHeader.slice("Bearer ".length) === expected
  ) {
    return true;
  }
  return false;
}

export async function handleHoldExpiryCron(
  req: VercelRequest,
  res: VercelResponse
) {
  if (req.method !== "POST" && req.method !== "GET") {
    return res
      .status(405)
      .json({ success: false, error: "Method not allowed." });
  }

  if (!process.env.CRON_SECRET) {
    return res.status(500).json({
      success: false,
      error: "CRON_SECRET is not configured on the server."
    });
  }

  if (!isAuthorizedCronRequest(req)) {
    return res
      .status(401)
      .json({ success: false, error: "Unauthorized cron request." });
  }

  // Per PEX-06 (2026-08-01, per decision #147): one `now` is
  // captured at the top of the run and threaded into every
  // eligibility check + every per-doc transaction. A Vercel
  // Hobby cron that runs at midnight UTC may straddle a day
  // boundary if the function is slow — the captured `now`
  // means each run reports a consistent deadline.
  const now = new Date();
  // Track every retirement this run performs so the response
  // payload (and the per-doc email) is auditable. Re-fires of
  // the same cron tick (e.g. a manual re-run for ops
  // investigation) are idempotent: a second run finds zero
  // matches because the first run cancelled them all.
  const retirements: Array<{
    bookingId: string;
    bookingRef: string;
    guestName: string;
    guestEmail: string;
    roomNumber: string;
    roomName: string;
    roomType: string;
    checkIn: any;
    checkOut: any;
    numNights: number;
    totalPrice: number;
    holdExpiresAt: Date | null;
  }> = [];
  const errors: Array<{ bookingId: string; error: string }> = [];

  try {
    // Per PEX-06 (2026-08-01, per decision #147): the
    // Firestore coarse filter is `status == "pending"` plus
    // an `orderBy` on `holdExpiresAt` so the oldest deadlines
    // are retired first (matters at scale). The per-doc
    // eligibility recheck inside the transaction (the
    // `isBookingOccupyingRoom` + `now` test) is the
    // authoritative gate; the coarse filter is a cheap
    // pre-selector. Legacy bookings (no `holdExpiresAt` field
    // at all) are NOT matched by the Firestore query — they
    // occupy indefinitely per `isBookingOccupyingRoom`'s
    // "null deadline = occupies" rule.
    const expiredSnapshot = await adminDb
      .collection("bookings")
      .where("status", "==", "pending")
      .where("holdExpiresAt", "<", Timestamp.fromDate(now))
      .limit(EXPIRY_BATCH_SIZE)
      .get();

    for (const doc of expiredSnapshot.docs) {
      const data = doc.data() || {};
      try {
        const retired = await adminDb.runTransaction(async (transaction) => {
          const freshDoc = await transaction.get(doc.ref);
          if (!freshDoc.exists) return null;
          const freshData = freshDoc.data() || {};
          // Recheck eligibility inside the transaction —
          // a guest may have re-uploaded a proof between
          // the coarse query and this transaction, moving
          // the booking out of `pending` and into
          // `payment-uploaded` (or `confirmed`). Only retire
          // bookings that are STILL `pending` AND whose hold
          // has expired (`!isBookingOccupyingRoom`).
          if (
            freshData.status !== "pending" ||
            isBookingOccupyingRoom({
              status: freshData.status,
              holdExpiresAt: freshData.holdExpiresAt
            }, now)
          ) {
            return null;
          }
          // ── The voucher / corporate-code release ────────────────
          //
          // Per MRB-13: a booking that is cancelled RELEASES the
          // voucher and corporate-code uses it consumed. The guest
          // cancel path (`handleCancelBooking`) does this — it
          // decrements `usageCount` once per cancelled child.
          //
          // This cron did NOT. It retired the booking and left the
          // usage count where it was, so every hold that lapsed
          // silently burned a use of a voucher nobody ever spent.
          // In production that showed up as the `OFFNOW` voucher
          // reading `usageCount: 5` against 2 live bookings — the
          // other 3 were holds that expired and were released.
          //
          // The effect on a REAL guest: the voucher's `usageCap` is
          // consumed by bookings that were never completed, so a
          // legitimate guest is refused a voucher that was never
          // actually used.
          //
          // The release is the SHARED implementation
          // (`readVoucherReleases` / `applyVoucherReleases`), so
          // this path and the guest cancel path cannot drift into
          // different arithmetic. It mirrors `handleCancelBooking`:
          // the same `Math.max(..., 0)` floor, the same `updatedAt`
          // stamp, and one decrement per retired booking.
          //
          // FOL-03: every read in this transaction happens BEFORE any
          // write, so the release READS are issued here — before the
          // booking update below.
          const voucherRelease = await readVoucherReleases(transaction, [
            {
              code: String(freshData.voucherCode || ""),
              count: 1,
              now
            }
          ]);

          const corporateRelease = await readCorporateCodeReleases(transaction, [
            {
              code: String(freshData.corporateCode || ""),
              count: 1,
              now
            }
          ]);

          // Release promotional campaign usageCount once per expired reservation
          // (keyed on lead room position 1, mirroring the +1 per reservation increment).
          const expiredPromoId =
            Number(freshData.reservationPosition || 1) === 1
              ? String((freshData as any).appliedPromotion?.promotionId || "").trim()
              : "";
          const promotionRelease = await readPromotionReleases(
            transaction,
            expiredPromoId ? [{ promotionId: expiredPromoId, count: 1, now }] : []
          );

          // Pre-read member doc before writes (FOL-03) if points were redeemed on this hold
          const redeemedPoints = Number(freshData.pointsRedeemed || 0);
          const memberIdForRefund = String(freshData.memberId || "").trim();
          const memberRefForRefund =
            redeemedPoints > 0 && memberIdForRefund
              ? adminDb.collection("members").doc(memberIdForRefund)
              : null;
          const memberDocForRefund = memberRefForRefund
            ? await transaction.get(memberRefForRefund)
            : null;

          transaction.update(doc.ref, {
            status: "cancelled",
            cancellationReason: EXPIRED_HOLD_CANCELLATION_REASON,
            cancelledBy: SYSTEM_CANCELLATION_SOURCE,
            cancellationSource: SYSTEM_CANCELLATION_SOURCE,
            cancelledAt: now,
            ...(redeemedPoints > 0 ? { pointsRedeemed: 0, pointsRedeemedValue: 0 } : {}),
            updatedAt: now
          });

          if (memberRefForRefund && memberDocForRefund?.exists && redeemedPoints > 0) {
            const currentPts = Number(memberDocForRefund.data()?.rewardsPoints || 0);
            transaction.update(memberRefForRefund, {
              rewardsPoints: currentPts + redeemedPoints,
              updatedAt: now
            });
            const historyRef = memberRefForRefund.collection("pointsHistory").doc(`refund-redeem-${doc.id}`);
            transaction.set(historyRef, {
              type: "manual",
              points: redeemedPoints,
              bookingId: doc.id,
              bookingRef: String(freshData.bookingRef || doc.id),
              description: `Refunded redeemed points for expired hold (${String(freshData.bookingRef || doc.id)})`,
              reason: EXPIRED_HOLD_CANCELLATION_REASON,
              by: SYSTEM_CANCELLATION_SOURCE,
              at: now,
              createdAt: now
            });
          }

          // Apply the releases. The reads happened above, so every
          // write in this transaction now follows every read (FOL-03).
          applyVoucherReleases(transaction, voucherRelease);
          applyCorporateCodeReleases(transaction, corporateRelease);
          applyPromotionReleases(transaction, promotionRelease);

          return {
            bookingId: doc.id,
            bookingRef: String(freshData.bookingRef || doc.id),
            guestName: String(freshData.guestName || ""),
            guestEmail: String(freshData.guestEmail || ""),
            roomNumber: String(freshData.roomNumber || ""),
            roomName: String(freshData.roomName || freshData.roomType || ""),
            roomType: String(freshData.roomType || ""),
            checkIn: freshData.checkIn || null,
            checkOut: freshData.checkOut || null,
            numNights: Number(freshData.numNights || 0),
            totalPrice: Number(freshData.totalPrice || 0),
            holdExpiresAt: freshData.holdExpiresAt
              ? (freshData.holdExpiresAt instanceof Date
                ? freshData.holdExpiresAt
                : (typeof freshData.holdExpiresAt.toDate === "function"
                  ? freshData.holdExpiresAt.toDate()
                  : null))
              : null
          };
        });
        if (retired) {
          retirements.push(retired);
        }
      } catch (perDocErr: any) {
        errors.push({ bookingId: doc.id, error: perDocErr.message || "unknown" });
        console.error("[hold-expiry] failed to retire booking", doc.id, perDocErr);
      }
    }

    // Per PEX-05 (2026-08-01, per decision #147): best-effort
    // per-retirement email, sent from outside any transaction.
    // The email template is the same `booking-cancelled` template
    // the guest-facing cancel path uses; the
    // `cancellationReason: payment-hold-expired` field is the
    // discriminator the template uses to switch the headline +
    // rebook CTA.
    for (const retirement of retirements) {
      if (!retirement.guestEmail) continue;
      try {
        await sendBookingTrigger("booking-cancelled", {
          bookingRef: retirement.bookingRef,
          guestName: retirement.guestName,
          guestEmail: retirement.guestEmail,
          roomNumber: retirement.roomNumber,
          roomName: retirement.roomName,
          roomType: retirement.roomType,
          checkIn: retirement.checkIn,
          checkOut: retirement.checkOut,
          numNights: retirement.numNights,
          totalPrice: retirement.totalPrice,
          source: "online",
          cancellationSource: SYSTEM_CANCELLATION_SOURCE,
          cancellationReason: EXPIRED_HOLD_CANCELLATION_REASON,
          notes: "Held until " + (retirement.holdExpiresAt ? retirement.holdExpiresAt.toISOString() : "unknown")
            + " — your reservation has been released. Please rebook at /book to choose new dates."
        });
      } catch (emailErr: any) {
        console.error("[hold-expiry] failed to send expiry email for", retirement.bookingRef, emailErr);
        errors.push({ bookingId: retirement.bookingId, error: "email: " + (emailErr.message || "unknown") });
      }
    }

    console.log(
      `[hold-expiry] cron run scanned=${expiredSnapshot.size} retired=${retirements.length} errors=${errors.length} now=${now.toISOString()}`
    );

    return res.status(200).json({
      success: true,
      data: {
        scanned: expiredSnapshot.size,
        retired: retirements.length,
        errors: errors.length,
        retirements: retirements.map((r) => ({ bookingRef: r.bookingRef, guestEmail: r.guestEmail })),
        errorDetails: errors
      }
    });
  } catch (err: any) {
    console.error("[hold-expiry] cron run failed:", err);
    return res
      .status(500)
      .json({ success: false, error: err.message || "Hold expiry cron failed." });
  }
}
