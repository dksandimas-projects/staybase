import type { VercelRequest, VercelResponse } from "@vercel/node";
import { adminAuth, adminDb } from "./lib/firebase-admin";
import { loadBotProtectionMode } from "./lib/botProtection-settings";
import { sendBookingTrigger } from "./handlers/email";
import { writeNotification } from "./lib/notifications";
import { getConfiguredBookingRefPrefix, handleAddPayment, handleAddRefund, handleAddRoomToReservation, handleApplyBookingDiscount, handleApplyReservationDiscount, handleAssignBookingRoom, handleCancelBooking, handleCancelPreview, handleCheckinBooking, handleCheckoutBooking, handleConfirmBooking, handleConfirmBookingWithBalance, handleCreateBooking, handleCreateWalkin, handleGetCancellationLiability, handleLookupBooking, handleMarkPaymentConfirmed, handleRecordCancellationException, handleRejectDiscount, handleRejectPayment, handleRemoveVoucher, handleRescheduleBooking, handleResolveEarlyCheckin, handleSetLouReceived, handleSetSpecialRequests, handleVerifyAndRecordPayment, handleExtendStay } from "./handlers/bookings";
import {
  handleApproveBookingEditRequest,
  handleCreateBookingEditRequest,
  handleRejectBookingEditRequest,
  handleWithdrawBookingEditRequest,
} from "./handlers/booking-edits";
import { handleRoomAvailability } from "./handlers/rooms";
import { handleCancelRoomBlock, handleCreateBulkRoomBlocks, handleCreateRoomBlock, handleUpdateRoomBlock } from "./handlers/room-blocks";
import { handleAcquireStaffInventoryHold, handleExtendStaffInventoryHold, handleReleaseStaffInventoryHold } from "./handlers/staff-inventory-holds";
import { handleValidateVoucher } from "./handlers/vouchers";
import { handleValidateCorporateCode } from "./handlers/corporate-codes";
import { handleConvertInquiryToBooking, handleCreateCorporateInquiry } from "./handlers/corporate-inquiries";
import { handleCreateContactInquiry } from "./handlers/contact";
import { handleGenerateReference } from "./handlers/reference";
import { handleEraseMemberAccount, handleLinkBookingToMember, handleListMemberStays, handleManualAdjustPoints, handleRedeemMemberPoints, handleRedeemPointsSelf, handleRegisterMember, handleSendVerificationEmail, handleSetMemberActive, handleUndoMemberPointsRedemption } from "./handlers/members";
import { handleUpdateTerms } from "./handlers/legal";
import { handleCreateStaff, handleDisableStaff, handleUpdateStaff } from "./handlers/admin";
import { handleCancelStoreOrder, handleConfirmStoreOrder, handleCreateStoreOrder, handleDeliverStoreOrder, handleGetStoreOrderStatus, handleStaffStoreOrderStatus } from "./handlers/store";
import { formatUnknownEndpoint } from "./lib/apiPath";
import { handleVerifyIntercomGuest, handleSendGuestMessage, handleIntercomRoomStatus } from "./handlers/intercom";
import { handleEmailTrigger, handleEmailPreview } from "./handlers/email";
import { handleH2BackfillStatus, handleH2LookupTokenBackfill, handleJanitorStats, handleJanitorStorageSweep } from "./handlers/janitor";
import { handleGetBreakfastConfig } from "./handlers/breakfast-config";
import { handleGetBreakfastManage, handleUpdateBreakfast } from "./handlers/breakfast-manage";
import { handleStaffUpdateBreakfast } from "./handlers/breakfast-staff-update";
import { handleMarkServed } from "./handlers/breakfast-mark-served";
import { handleMarkRefundPaid } from "./handlers/breakfast-refund-paid";
import { handleGetAddOnsConfig } from "./handlers/addons-config";
import { handleGetAddOnsManage } from "./handlers/addons-manage";
import { handleUpdateAddOns } from "./handlers/addons-manage-save";
import { handleStaffUpdateAddOns } from "./handlers/addons-staff-update";
import { handleMarkServedAddOns } from "./handlers/addons-mark-served";
import { handleUpdateOtherAddOnPrep } from "./handlers/addons-prep-update";
import { handleMarkRefundPaidAddOns } from "./handlers/addons-refund-paid";
import {
  handleAcknowledgeKitchenListAudit,
  handleGetKitchenList
} from "./handlers/breakfast-kitchen-list";
import { handleMarkRefundPaidStandalone } from "./handlers/refunds";
import { handlePublishSeo } from "./handlers/seo";
import { handleNotificationsPrune } from "./handlers/notifications-prune";
import { handleReconciliationCron } from "./handlers/reconciliation";
import { handleHoldExpiryCron } from "./handlers/hold-expiry";
import { handleExtendInFlowHold, handleReadInFlowHold, handleStartInFlowHold, handleSweepInFlowHolds } from "./handlers/in-flow-hold";
import { handleGetPrivateStorageUrl } from "./handlers/storage";
import { handleGetCorporateRates, handleGetPublicHotelConfig } from "./handlers/public-config";
// Per decision #320 (2026-11-19): the payment-method QR download
// route (`GET /api/public/payment-qr?method=<key>`). A same-origin
// proxy so the guest can SAVE the QR (a cross-origin `download`
// attribute is ignored, and the Storage bucket's CORS allow-list does
// not cover a white-label domain).
import { handleGetPaymentQr } from "./handlers/payment-qr";
import { handleCreateTestRun, handleCloseTestRun, handleDeleteTestRun, handleListTestRuns, handleStagingRefreshPreview, handleStagingRefreshImport, handleStagingRefreshDestroy, handleStagingResetPreview, handleStagingResetExecute } from "./handlers/test-runs";
import config from "../../hotel.config";

const staffOnlyEmailActions = new Set([
  "payment-confirmed",
  "booking-confirmed",
  // Per RSQ-01 (2026-11-19): the desk-facing RESEND path for the
  // "your booking changed" email. The template + the trigger
  // already existed (the inline reschedule path fires
  // `booking-rescheduled` after every room/date move), but the
  // action was in NEITHER allowlist — so `POST
  // /api/email/booking-rescheduled` fell through to the router's
  // fallback 404 and the desk could not re-send a notification
  // whose delivery had failed. Staff-only for the same reason as
  // `booking-confirmed`: this is the DESK's resend button, and
  // no guest code path calls it.
  "booking-rescheduled",
  // Per CWB-02 / decision #122 (2026-07-23): confirm-with-balance
  // is a server-triggered email fired from
  // `handleConfirmBookingWithBalance` after the transaction
  // commits. Listed here so the email preview endpoint can
  // render it; never reachable as a public POST.
  "booking-confirmed-with-balance",
  "discount-rejected",
  "corporate-inquiry",
  // Per W4.4 / decision #104: the 8 new templates are
  // server-triggered from authenticated mutations; the public
  // /api/email/* endpoint only re-sends for guest-driven actions.
  // voucher-issued + store-order-* + staff-* are not in
  // publicEmailActions below â€” they bypass the endpoint and are
  // fired directly from the handler.
  //
  // Per CNE-01 (2026-11-19): `store-order-placed` /
  // `store-order-confirmed` / `store-order-out-for-delivery` were
  // removed — the client cut the guest's store-order notifications
  // (the Intercom panel shows the live order tracker). The
  // `store-order-delivered` + `store-order-cancelled` actions stay.
  "voucher-issued",
  "store-order-delivered",
  "store-order-cancelled",
  "staff-new-booking",
  "staff-new-payment"
]);
// Per the audit of 2026-10-27: "booking-confirmed" was listed here AND
// in `staffOnlyEmailActions`. The staff-only gate is checked FIRST, so
// a guest POST to `/api/email/booking-confirmed` got a 401 — which is
// CORRECT: the action is the DESK's "resend confirmation email"
// (`BookingEmailActions.tsx`), and no guest code or email template
// calls it.
//
// It is removed from this list because the listing was dead code that
// read as "this action is guest-reachable". The staff-only list is the
// authoritative one.
//
// Proven live (2026-10-27): no token -> 401; admin token -> 400
// (reaches validation, so the gate let it through).
const publicEmailActions = new Set([
  "booking-submitted",
  "payment-confirmed",
  "checkin-reminder",
  "booking-cancelled",
  "discount-rejected",
  "early-checkin-request"
]);

const configuredGuestHost = config.domain.replace(/^https?:\/\//, "").replace(/\/$/, "");
const configuredAdminHost = config.adminDomain.replace(/^https?:\/\//, "").replace(/\/$/, "");
const PRODUCTION_GUEST_HOSTS = new Set([
  configuredGuestHost,
  `www.${configuredGuestHost}`.replace(/^www\.www\./, "www.")
]);

// Non-production surfaces (Vercel Preview = staging on the `dev` branch) serve
// the admin/guest apps from staging subdomains that are NOT the production
// `config.domain`/`config.adminDomain`. Because the admin app calls the guest
// API cross-origin, those staging origins must be in the CORS allow-list or
// every staff action (confirm, checkout, payment, â€¦) is blocked by the browser
// preflight. Derive them from the base guest domain using the documented
// `stg.` / `stg-admin.` convention (see plan/project/PROD-CUTOVER-RUNBOOK.md),
// only when this deployment is not production.
const isProductionDeploy = process.env.VERCEL_ENV === "production";
const stagingOrigins = isProductionDeploy
  ? []
  : [
      `https://stg.${configuredGuestHost}`,
      `https://stg-admin.${configuredGuestHost}`
    ];

// White-label / per-client escape hatch: comma-separated absolute origins
// (e.g. "https://staging.acme.com,https://admin-staging.acme.com") set in the
// deployment's env for any host that doesn't follow the derivation above.
const extraAllowedOrigins = (process.env.EXTRA_ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const ALLOWED_ORIGINS = new Set<string>([
  `https://${configuredGuestHost}`,
  `https://www.${configuredGuestHost}`.replace(/^https:\/\/www\.www\./, "https://www."),
  `https://${configuredAdminHost}`,
  ...stagingOrigins,
  ...extraAllowedOrigins,
  "http://localhost:5173", // guest-app dev (Vite)
  "http://localhost:5174", // admin-app dev (Vite)
  "http://localhost:3000", // generic CRA / Next.js dev
]);

function resolveAllowedOrigin(originHeader: string | string[] | undefined): string {
  const requestOrigin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  if (!requestOrigin) return "";

  try {
    const parsedOrigin = new URL(requestOrigin).origin;
    return ALLOWED_ORIGINS.has(parsedOrigin) ? parsedOrigin : "";
  } catch (parseErr) {
    console.debug("CORS origin parse failed:", parseErr);
    return "";
  }
}

function setCorsHeaders(req: VercelRequest, res: VercelResponse) {
  const allowOrigin = resolveAllowedOrigin(req.headers.origin);
  if (allowOrigin) res.setHeader("Access-Control-Allow-Origin", allowOrigin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS,PATCH,DELETE,POST,PUT");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Cron-Secret"
  );
}

function getJwtAudience(token: string): string | undefined {
  try {
    const payload = token.split(".")[1];
    if (!payload) return undefined;
    const normalizedPayload = payload.replace(/-/g, "+").replace(/_/g, "/");
    const paddedPayload = normalizedPayload.padEnd(Math.ceil(normalizedPayload.length / 4) * 4, "=");
    const decodedPayload = JSON.parse(Buffer.from(paddedPayload, "base64").toString("utf8")) as { aud?: unknown };
    return typeof decodedPayload.aud === "string" ? decodedPayload.aud : undefined;
  } catch {
    return undefined;
  }
}

function getTokenVerificationFailureMessage(token: string) {
  const expectedProjectId = process.env.FIREBASE_PROJECT_ID;
  const tokenAudience = getJwtAudience(token);

  if (expectedProjectId && tokenAudience && tokenAudience !== expectedProjectId) {
    console.error("Firebase token project mismatch:", {
      expectedProjectId,
      tokenAudience
    });
    return "Unauthorized: Signed in to the wrong Firebase project. Please sign out and sign in again.";
  }

  return "Unauthorized: Invalid or expired token.";
}



async function authenticateStaff(req: VercelRequest): Promise<{ success: boolean; uid?: string; email?: string; role?: string; error?: string }> {
  if (process.env.NODE_ENV === "test") {
    return {
      success: true,
      uid: "mock_staff_uid",
      email: "mock_staff@sparkinn.com",
      role: "admin"
    };
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { success: false, error: "Unauthorized: Missing or invalid authorization token." };
  }

  const token = authHeader.split("Bearer ")[1];
  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    if (decodedToken.role !== "admin" && decodedToken.role !== "front-desk") {
      return { success: false, error: "Forbidden: Access restricted to staff members." };
    }
    return {
      success: true,
      uid: decodedToken.uid,
      email: decodedToken.email,
      role: decodedToken.role
    };
  } catch (err: any) {
    console.error("Token verification failed:", err);
    return { success: false, error: `Unauthorized: Token verification failed: ${err.message || err}` };
  }
}

async function authenticateUser(req: VercelRequest): Promise<{ success: boolean; uid?: string; email?: string; email_verified?: boolean; name?: string; picture?: string; error?: string }> {
  if (process.env.NODE_ENV === "test") {
    return {
      success: true,
      uid: "mock_member_uid",
      email: "member@sparkinn.com",
      // Per Spark Rewards audit 2026-07-18 HIGH-1: tests assume the
      // mock user has a verified email so the email-based booking
      // matchers still work (the gate is enforced at the call site
      // with the same `email_verified` shape).
      email_verified: true,
      name: "Mock Member"
    };
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { success: false, error: "Unauthorized: Missing or invalid authorization token." };
  }

  const token = authHeader.split("Bearer ")[1];
  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    return {
      success: true,
      uid: decodedToken.uid,
      email: decodedToken.email,
      // Per Spark Rewards audit 2026-07-18 HIGH-1: surface
      // `email_verified` so the email-based booking matchers
      // (registration linkage, /api/members/stays, early check-in
      // request) can gate on it. Without this, an attacker who
      // signs up with a victim's email could read and cancel the
      // victim's anonymous bookings (the `lookupToken` leak in
      // /api/members/stays is the cancel credential). Google
      // sign-in tokens always carry `email_verified: true`.
      email_verified: decodedToken.email_verified === true,
      name: decodedToken.name,
      picture: decodedToken.picture
    };
  } catch (err) {
    console.error("Token verification failed:", err);
    return { success: false, error: getTokenVerificationFailureMessage(token) };
  }
}

// Per Spark Rewards audit 2026-07-18 HIGH-1: every member-scoped
// booking match that keys off the ID token's `email` claim must
// first require `email_verified === true`. The `uid`-only match
// (`booking.memberId == token.uid`) is always safe â€” the attacker
// would need their own uid, which they already have. Returns a
// structured 403 response the client recognizes (`code:
// "EMAIL_NOT_VERIFIED"`) so it can render a "Verify your email"
// prompt instead of a generic auth error.
//
// `actionLabel` is the human-readable next step rendered in the
// error copy (e.g. "see your past stays").
function emailClaimGuardResponse(user: { email?: string; email_verified?: boolean }, actionLabel: string) {
  if (user.email && user.email_verified === true) return null;
  return {
    status: 403,
    body: {
      success: false,
      code: "EMAIL_NOT_VERIFIED",
      error: `Please verify your email address to ${actionLabel}. Check your inbox for the verification link, or resend it from your profile.`
    }
  };
}


// Simple in-memory IP cache for rate limiting
const rateLimitCache = new Map<string, { count: number; resetTime: number }>();

// Per PR-AUDIT-H6 (2026-10-20): the cache was never pruned, so every
// distinct key (IP Ã— route Ã— window) stayed in the Map for the life of
// the instance. On Vercel the instance is short-lived, so the leak is
// bounded in practice â€” but a long-lived warm instance (or a local
// `vercel dev` session) accumulated keys indefinitely. Sweep expired
// entries opportunistically. The sweep is amortized: at most one pass
// per `PRUNE_INTERVAL_MS`.
const RATE_LIMIT_PRUNE_INTERVAL_MS = 60_000;
let lastRateLimitPruneAt = 0;

function pruneRateLimitCache(now: number) {
  if (now - lastRateLimitPruneAt < RATE_LIMIT_PRUNE_INTERVAL_MS) return;
  lastRateLimitPruneAt = now;
  for (const [key, record] of rateLimitCache) {
    if (now > record.resetTime) rateLimitCache.delete(key);
  }
}

function isRateLimited(ip: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  pruneRateLimitCache(now);
  const record = rateLimitCache.get(ip);

  if (!record) {
    rateLimitCache.set(ip, { count: 1, resetTime: now + windowMs });
    return false;
  }

  if (now > record.resetTime) {
    record.count = 1;
    record.resetTime = now + windowMs;
    return false;
  }

  record.count++;
  return record.count > limit;
}

// Per S2 (soft batch 2026-06-26): the booking-lookup
// endpoint is a ref+token oracle. Turnstile (H1) raises
// the per-attempt cost, and the 10/min rate limit caps
// throughput, but a determined attacker with a residential
// proxy pool can still iterate the 99,999-key daily
// namespace. We add a second layer: after 3 consecutive
// 404s from the same IP, the IP is parked in a 1-hour
// backoff bucket. A single successful lookup resets the
// counter. This drops the per-IP PoR from ~14%/day
// (14,400 attempts / 99,999 keys) to ~0.07%/day
// (3 attempts / IP / hour Ã— 24 = 72 attempts/day/IP).
//
// The state lives in module memory (same as the
// per-minute rate-limit cache). Keep it local to avoid
// loading workspace packages before CORS preflight can run.
const lookupFailures = (() => {
  const failures = new Map<string, { count: number; resetTime: number }>();

  return {
    isInBackoff(key: string, threshold: number): boolean {
      const now = Date.now();
      const record = failures.get(key);
      if (!record) return false;

      if (now > record.resetTime) {
        failures.delete(key);
        return false;
      }

      return record.count >= threshold;
    },
    record(key: string, windowMs: number): void {
      const now = Date.now();
      const record = failures.get(key);
      if (!record || now > record.resetTime) {
        failures.set(key, { count: 1, resetTime: now + windowMs });
        return;
      }

      record.count++;
      record.resetTime = now + windowMs;
    },
    clear(key: string): void {
      failures.delete(key);
    }
  };
})();
const LOOKUP_FAILURE_THRESHOLD = 3;
const LOOKUP_FAILURE_WINDOW_MS = 3600000;

async function verifyTurnstile(token: string | undefined, req?: VercelRequest): Promise<{ success: boolean; error?: string }> {
  // Per BI-02 (booking-intercom audit 2026-07-06): the bypass is
  // gated on NODE_ENV === "test" ONLY. The previous version also
  // short-circuited on the literal tokens "mock_token" and the
  // Cloudflare sentinel keys â€” in every environment, including
  // production. Since every guest-app caller shipped a
  // `|| "mock_token"` fallback in its bundle, any bot could read
  // it and bypass Turnstile on all gated endpoints. Local dev /
  // vercel dev does not need a sentinel: non-production origins
  // fall through to the Cloudflare always-pass test secret below,
  // which verifies any token the dev-sitekey widget issues.
  if (process.env.NODE_ENV === "test") {
    return { success: true };
  }

  // Per QA-2026-10-23 §3.2 (2026-10-25): the hotel-wide
  // bot-protection mode, stored on `settings/hotelConfig.botProtectionMode`.
  //
  // The Settings → Environment Testing tab can open the gate for a
  // testing window (the 2026-10-23 QA pass could not execute 21
  // scenarios because the Cloudflare challenge platform was unreachable
  // from the QA host, so no token was ever issued).
  //
  // This check sits BEFORE the token check on purpose: every gated
  // path in this router funnels through `verifyTurnstile`, so one
  // check here honours the mode for booking create / cancel /
  // extend-stay / lookup, breakfast update, add-ons update, voucher,
  // corporate code, inquiry and contact alike.
  //
  // FAIL CLOSED: `loadBotProtectionMode` returns "disabled" ONLY for an
  // exact `botProtectionMode: "disabled"` setting. A missing field, an
  // unrecognised value or a failed read all resolve to "turnstile", so
  // the gate below still runs.
  const botProtectionMode = await loadBotProtectionMode();
  if (botProtectionMode === "disabled") {
    return { success: true };
  }

  if (!token) {
    return { success: false, error: "Bot verification token is missing." };
  }

  // Per LR-H1: production is determined from trusted server
  // environment, never client-controlled Origin/Referer. A request
  // that omits Origin must still verify against the real secret in
  // production.
  const isProduction = process.env.VERCEL_ENV === "production";
  const requestOrigin = (req?.headers.origin || req?.headers.referer || "") as string;
  let originAllowed = !isProduction;
  try {
    if (requestOrigin) {
      const originHost = new URL(requestOrigin).hostname;
      if (PRODUCTION_GUEST_HOSTS.has(originHost)) {
        originAllowed = true;
      }
    }
  } catch (parseErr) {
    console.debug("Turnstile origin parse failed:", parseErr);
  }

  if (isProduction && requestOrigin && !originAllowed) {
    return { success: false, error: "Bot verification failed. Please try again." };
  }

  const secret = isProduction
    ? process.env.TURNSTILE_SECRET_KEY
    : "1x0000000000000000000000000000000AA";

  if (!secret) {
    console.error("TURNSTILE_SECRET_KEY is required for production bot verification.");
    return { success: false, error: "Bot verification is not configured. Please try again later." };
  }

  try {
    const verifyResponse = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `secret=${encodeURIComponent(secret)}&response=${encodeURIComponent(token)}`
    });

    const verifyData = (await verifyResponse.json()) as { success: boolean; "error-codes"?: string[] };
    if (!verifyData.success) {
      return { success: false, error: "Bot verification failed. Please try again." };
    }

    return { success: true };
  } catch (err) {
    console.error("Turnstile verification error:", err);
    return { success: false, error: "Turnstile connection failed. Please try again." };
  }
}

/**
 * The bot gate for a WRITE path.
 *
 * Per P0-STAFF-TURNSTILE (2026-10-24): an AUTHENTICATED staff write
 * does not need a bot token.
 *
 * The six staff breakfast / other-add-on mutations authenticate the
 * caller FIRST â€” `authenticateStaff` verifies the Firebase ID token's
 * SIGNATURE (`adminAuth.verifyIdToken`) and then requires the
 * `role` claim to be `admin` or `front-desk` â€” and only then ran the
 * Turnstile gate. The admin app has no widget that can obtain a token
 * and sends `turnstileToken: undefined`, so every one of those six
 * endpoints answered HTTP 400 "Bot verification token is missing." and
 * the staff features were dead in production.
 *
 * A bot token is a defence against ANONYMOUS callers: a bot cannot
 * hold a verified ID token with a staff role claim. A staff write is
 * already behind a strictly stronger control, so gating it again buys
 * nothing and costs the whole feature.
 *
 * This is the posture `bookings/cancel` has used since 2026-06-26
 * ("Staff requests bypass (they're already authenticated)"). This
 * helper makes it one call instead of six copies of the same block.
 *
 * Returns `null` when the request may proceed, or the response to send
 * when the gate refuses it.
 */
export async function enforceBotGate(
  req: VercelRequest,
  res: VercelResponse
): Promise<VercelResponse | null> {
  // Already authenticated as staff (or explicitly refused staff auth on
  // a guest-only endpoint, which sets `staff` to `null`).
  if ((req as any).staff) return null;
  const verification = await verifyTurnstile(req.body?.turnstileToken, req);
  if (verification.success) return null;
  return res.status(400).json({ success: false, error: verification.error });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Per S2 (soft batch 2026-06-26): wrap `res.status` once
  // so the post-handler hooks (e.g. the lookup
  // 404-backoff counter) can read the final status code.
  // The wrapper is transparent: it returns `res` so the
  // existing `res.status(200).json(...)` call sites work
  // unchanged. We only wrap when `res.status` is the real
  // Vercel response (not a vi.fn spy) so existing unit
  // tests that mock the response object keep working.
  const existingStatus = (res as any).status;
  if (typeof existingStatus === "function" && !existingStatus.mock) {
    const originalStatus = existingStatus.bind(res);
    (res as any)._lastStatusCode = 200;
    (res as any).status = (code: number) => {
      (res as any)._lastStatusCode = code;
      return originalStatus(code);
    };
  } else {
    (res as any)._lastStatusCode = 200;
  }

  // 1. Enforce CORS
  // Per W4.6 / W1.13 / decision #106 / #86: explicit allowlist from config + dev origins.
  // `Access-Control-Allow-Credentials` is removed â€” Firebase ID tokens ride in the
  // Authorization header, not cookies, so credentials are not needed.
  // (Closes SEV-1 #2 cross-cutting + 1.7 SEV-1 from the audit.)
  setCorsHeaders(req, res);

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  // 2. Parse Path Segments
  const parsedUrl = new URL(req.url || "", `http://${req.headers.host || "localhost"}`);
  const rewrittenRoute = (req.query as any)?.route ?? parsedUrl.searchParams.get("route");
  const routePath = Array.isArray(rewrittenRoute)
    ? rewrittenRoute.join("/")
    : typeof rewrittenRoute === "string"
      ? rewrittenRoute
      : parsedUrl.pathname.replace(/^\/api\//, "");
  const pathSegments = routePath
    .split("/")
    .filter(Boolean);

  const [domain, action] = pathSegments;

  // 3. Rate Limiting based on IP
  //
  // Per PR-AUDIT-H6 (2026-10-20): the header order now prefers
  // `x-vercel-forwarded-for`. Vercel OVERWRITES `x-forwarded-for`
  // and does not forward external IPs (per Vercel's request-headers
  // documentation), so the previous first-hop read was NOT spoofable
  // on Vercel â€” this is a robustness improvement, not a fix for a
  // live bypass. `x-vercel-forwarded-for` is Vercel's own sanitized
  // single-value client IP and stays correct even when a proxy sits
  // in front of Vercel (which is the one configuration where
  // `x-forwarded-for` could be overwritten).
  const rawIp =
    req.headers["x-vercel-forwarded-for"] ||
    req.headers["x-forwarded-for"] ||
    req.headers["x-real-ip"] ||
    req.socket.remoteAddress ||
    "unknown";
  const ip = Array.isArray(rawIp) ? rawIp[0] : String(rawIp).split(",")[0].trim();

  // Route Dispatch and Middlewares
  if (domain === "bookings" && action === "create" && req.method === "POST") {
    // 5 requests / IP / minute
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-create:${ip}`, 5, 60000)) {
      return res.status(429).json({ success: false, error: "Too many booking requests. Please try again in a minute." });
    }

    // Honeypot Bot Check
    if (req.body && typeof req.body === "object" && req.body._hp) {
      console.log("Honeypot triggered, silently ignoring write.");
      // Per BF-44 (booking-flow audit 2026-06-26): the previous
      // echo included `req.body.bookingId` if the bot supplied
      // one â€” a real preallocated ID was leaked back to the bot
      // as part of the fake success. Always return a fresh fake
      // ID; never reflect the bot's input.
      return res.status(200).json({
        success: true,
        data: {
          bookingId: "hp_" + Math.random().toString(36).substring(2, 9),
          bookingRef: `${getConfiguredBookingRefPrefix()}-${new Date().getFullYear()}0608-00099`
        }
      });
    }

    // Turnstile Bot Check
    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    
    return await handleCreateBooking(req, res);
  }

  if (domain === "bookings" && action === "create-walkin" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleCreateWalkin(req, res);
  }

  if (domain === "storage" && action === "signed-url" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleGetPrivateStorageUrl(req, res);
  }

  if (domain === "bookings" && action === "add-payment" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleAddPayment(req, res);
  }

  if (domain === "bookings" && action === "add-refund" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleAddRefund(req, res);
  }

  // Per CRL-07 (2026-08-03, per decision #173): the
  // admin-only exception endpoint. The handler
  // re-checks the admin role (front-desk staff are
  // rejected with 403) â€” the apiRouter-level
  // `authenticateStaff` only verifies the staff
  // credential, not the role. Same pattern as
  // `add-refund` (the handler is the source of
  // truth for the admin role check). Rate-limited
  // at 30/min â€” an exception is a deliberate
  // admin mutation, not a tap-and-confirm action.
  if (domain === "bookings" && action === "cancellation-exception" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-cancellation-exception:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many exception requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleRecordCancellationException(req, res);
  }

  // Per CRL-07 (2026-08-03, per decision #173):
  // the read-only liability projection endpoint.
  // The admin UI + future Reports (CRL-08) call
  // this to render the live state without
  // computing the cumulative processed refund
  // client-side. Authenticated-staff (any role)
  // â€” the data is non-sensitive (no PII, just
  // money-state numbers) and the admin UI uses
  // it for the drawer panel.
  if (domain === "bookings" && action === "cancellation-liability" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleGetCancellationLiability(req, res);
  }

  if (domain === "bookings" && action === "verify-and-record-payment" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleVerifyAndRecordPayment(req, res);
  }

  if (domain === "bookings" && action === "mark-payment-confirmed" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleMarkPaymentConfirmed(req, res);
  }

  if (domain === "bookings" && action === "reject-discount" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleRejectDiscount(req, res);
  }

  // Per Phase 12 â€” Dashboard Payment Rejection & Reference
  // Verification (2026-07-15): staff can reject a pending
  // payment proof from the dashboard pending-payments
  // alerts. The booking bounces back to `pending` (room
  // stays held), the reason is stamped on the booking +
  // emailed to the guest so they can re-upload a corrected
  // proof. Rate-limited at the same 30/min as the other
  // staff confirm/checkout routes since this is a fast
  // tap-and-confirm action.
  if (domain === "bookings" && action === "reject-payment" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-reject-payment:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many reject requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    // Per XCC-05 (AI-BROWSER-QA 2026-10-25): the side effects (the
    // guest email + the staff notification) are fired by the HANDLER,
    // gated on the transaction's own transition flag. This route used
    // to decide from a PRE-READ of the status, which is a
    // read-then-write race: two rejections of the same proof both read
    // `payment-uploaded`, and the losing call still emailed the guest
    // (the provider's log caught it: two "payment proof rejected"
    // emails for SI-20261021-00046, 1.25 s apart, for ONE rejection).
    return await handleRejectPayment(req, res);
  }

  if (domain === "bookings" && action === "apply-discount" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleApplyBookingDiscount(req, res);
  }

  // Per DSC-04 (2026-08-15): apply-reservation-discount is
  // the atomic sibling of apply-discount. The admin client's
  // reservation-scope path uses this endpoint instead of
  // looping apply-discount, so partial-failure (room 1
  // succeeds, room 2 fails) can't leave the reservation
  // half-discounted. Same staff-auth posture as apply-discount.
  if (domain === "bookings" && action === "apply-reservation-discount" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleApplyReservationDiscount(req, res);
  }

  // Per VOU-02 (2026-08-14): remove-voucher is the missing
  // half of the apply-discount symmetry. Senior/PWD has
  // handleRejectDiscount; vouchers had no equivalent.
  // Staff-only (mirrors apply-discount's auth posture) â€”
  // guest-facing "Remove" link in VOUCHERS.md:44 is a
  // separate future endpoint.
  if (domain === "bookings" && action === "remove-voucher" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleRemoveVoucher(req, res);
  }

  // Per LOW-1 (reports audit 2026-08-10) +
  // `DECISIONS-FEATURES.md #99` (LOU workflow):
  // the staff-toggled LOU (Letter of Undertaking) flag
  // for corporate chargeback bookings. Staff-only
  // (mirrors the auth posture of `apply-discount` +
  // `reject-discount` + `reject-payment`). Rate-limited
  // at 30/min/IP â€” same bucket as the other staff
  // tap-and-confirm booking mutations.
  if (domain === "bookings" && action === "set-lou-received" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-set-lou:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many LOU updates. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleSetLouReceived(req, res);
  }

  // Per feat/staff-special-requests-capture (2026-08-21):
  // the staff-only closed-loop write for the booking's
  // `specialRequests` field. Staff captures requests
  // received via email or phone; the field is never
  // user-input on the public form (see feat/special-
  // requests-redirect, commit 78a79f7). Same auth
  // posture + rate-limit bucket as set-lou-received:
  // 30/min/IP, staff role gate, server-side char cap.
  if (domain === "bookings" && action === "set-special-requests" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-set-special-requests:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many special-request updates. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleSetSpecialRequests(req, res);
  }

  if (domain === "bookings" && action === "confirm" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-confirm:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many confirm requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleConfirmBooking(req, res);
  }

  // Per CWB-01 / decision #122 (2026-07-23): staff can confirm
  // a `payment-uploaded` booking with a positive balance when
  // the rest will be collected at check-in. Rate-limited at
  // the same 30/min/IP as the standard confirm + checkin +
  // checkout routes since this is a fast tap-and-confirm
  // action. Staff-auth required; admin role enforced inside
  // the handler when balance > threshold.
  if (domain === "bookings" && action === "confirm-with-balance" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-confirm-with-balance:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many confirm-with-balance requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleConfirmBookingWithBalance(req, res);
  }

  if (domain === "bookings" && action === "early-checkin-resolve" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-early-checkin-resolve:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    
    return await handleResolveEarlyCheckin(req, res);
  }

  if (domain === "bookings" && action === "reschedule" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-reschedule:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many reschedule requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleRescheduleBooking(req, res);
  }

  // Per RAR-01 (2026-11-19, decision #323): the pre-assigned
  // room OVERRIDE. Staff re-point a booking at a different room
  // of the SAME CATEGORY when the auto-assignment was wrong.
  // Same auth posture as the reschedule surface (staff-only,
  // 401/403 split) — the desk is the audience, and the guest
  // app never calls it.
  //
  // The rate limit shares the bookings-reschedule bucket: both
  // are deliberate, staff-driven room mutations, and a separate
  // bucket would starve one path at the other's expense.
  if (domain === "bookings" && action === "assign-room" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-reschedule:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many reschedule requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleAssignBookingRoom(req, res);
  }

  // Per MRB-14 (2026-08-03, per decision #180 â€” proposed):
  // the add-room surface. Staff adds a room to an
  // existing pre-arrival reservation using the
  // header's current dates. Same auth posture as the
  // reschedule surface (staff-only, 401/403 split).
  // The rate limit shares the bookings-reschedule
  // bucket â€” both are staff-driven, deliberate
  // mutations that the desk performs a handful of
  // times per session. A separate bucket would just
  // starve one path at the expense of the other.
  if (domain === "bookings" && action === "add-room" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-reschedule:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many reschedule requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleAddRoomToReservation(req, res);
  }

  // Per Milestone D (#11 Booking Edit, Rate Override & Payment Correction):
  if (domain === "bookings" && action === "edit-request" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-edit-request:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many booking edit requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    const subAction = pathSegments[2];
    if (!subAction) {
      return await handleCreateBookingEditRequest(req, res);
    }
    if (subAction === "withdraw") {
      return await handleWithdrawBookingEditRequest(req, res);
    }
    if (subAction === "approve") {
      return await handleApproveBookingEditRequest(req, res);
    }
    if (subAction === "reject") {
      return await handleRejectBookingEditRequest(req, res);
    }
  }

  if (domain === "room-blocks" && ["create", "create-bulk", "update", "cancel"].includes(action) && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`room-blocks-${action}:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many room block requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    if (action === "create") return await handleCreateRoomBlock(req, res);
    if (action === "create-bulk") return await handleCreateBulkRoomBlocks(req, res);
    if (action === "update") return await handleUpdateRoomBlock(req, res);
    return await handleCancelRoomBlock(req, res);
  }

  if (domain === "staff-inventory-holds" && ["acquire", "extend", "release"].includes(action) && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`staff-inventory-holds-${action}:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many room hold requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    if (action === "acquire") return await handleAcquireStaffInventoryHold(req, res);
    if (action === "extend") return await handleExtendStaffInventoryHold(req, res);
    return await handleReleaseStaffInventoryHold(req, res);
  }

  if (domain === "bookings" && action === "checkout" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-checkout:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many checkout requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    
    return await handleCheckoutBooking(req, res);
  }

  if (domain === "bookings" && action === "checkin" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-checkin:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many check-in requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleCheckinBooking(req, res);
  }

  if (domain === "bookings" && action === "cancel" && req.method === "POST") {
    // Per PR-AUDIT-H5 (2026-10-20): the cancel path had NO IP rate
    // limit â€” Turnstile was the only throttle, and Turnstile is a
    // per-request human-verification challenge, not a throughput
    // cap. Its read-only sibling `cancel-preview` already had
    // 10/min; the cancel endpoint now matches it, so a caller cannot
    // drive unbounded cancellation attempts at the booking lookup.
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-cancel:${ip}`, 10, 60000)) {
      return res.status(429).json({
        success: false,
        error: "Too many cancellation requests. Please try again in a minute."
      });
    }
    let authResult: { success: boolean; uid?: string; email?: string } = { success: false };
    if (req.headers.authorization) {
      const staffAuth = await authenticateStaff(req);
      if (staffAuth.success) {
        authResult = staffAuth;
      }
    }
    (req as any).staff = authResult.success ? authResult : null;

    // Per H1 (hardening batch 2026-06-26): gate the
    // guest-self-service cancel path behind Turnstile so
    // a bot can't iterate bookingRef guesses. Staff
    // requests bypass (they're already authenticated).
    if (!(req as any).staff) {
      const verification = await verifyTurnstile(req.body?.turnstileToken, req);
      if (!verification.success) {
        return res.status(400).json({ success: false, error: verification.error });
      }
    }


    return await handleCancelBooking(req, res);
  }

  // Per CRL-06 (2026-08-02): the cancellation preview.
  // The URL is `POST /api/bookings/cancel-preview` (the
  // apiRouter splits on `/` and uses `[domain, action]`
  // â€” a slash-separated path would drop the second
  // segment, so the action name uses the same hyphen-
  // separated shape as `add-payment` / `create-walkin` /
  // `confirm-with-balance`). The preview is rate-limited
  // independently of the cancel bucket (10/min/IP) so
  // a flood of previews cannot starve a legitimate
  // cancel attempt. The handler is read-only â€” no
  // Turnstile, no `runTransaction`, no writes to
  // Firestore. The same `ref + (email | token)` credential
  // as the destructive cancel is the guest gate; the
  // staff path bypasses (already authenticated).
  if (domain === "bookings" && action === "cancel-preview" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-cancel-preview:${ip}`, 10, 60000)) {
      return res.status(429).json({
        success: false,
        error: "Too many cancellation previews. Please try again in a minute."
      });
    }
    let authResult: { success: boolean; uid?: string; email?: string } = { success: false };
    if (req.headers.authorization) {
      const staffAuth = await authenticateStaff(req);
      if (staffAuth.success) {
        authResult = staffAuth;
      }
    }
    (req as any).staff = authResult.success ? authResult : null;
    return await handleCancelPreview(req, res);
  }

  // Per EXT-02 (2026-01-27): guest self-service extend stay.
  // Same bookingRef + (email | token) credential as cancel.
  // Turnstile gates the guest path; staff auth is NOT accepted
  // on this endpoint (staff use handleRescheduleBooking directly
  // via the admin API router).
  if (domain === "bookings" && action === "extend-stay" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-extend-stay:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many extend requests. Please try again in a minute." });
    }

    // Staff token â†’ reject (guest-only endpoint)
    if (req.headers.authorization) {
      const staffAuth = await authenticateStaff(req);
      if (staffAuth.success) {
        return res.status(403).json({ success: false, error: "Staff authentication is not accepted on this endpoint." });
      }
    }

    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    return await handleExtendStay(req, res);
  }

  if (domain === "bookings" && action === "lookup" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-lookup:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many lookup attempts. Please try again in a minute." });
    }

    // Per S2 (soft batch 2026-06-26): an IP that has
    // burned through 3 consecutive 404s on this endpoint
    // is parked in a 1-hour backoff. The bucket is keyed
    // independently of the per-minute limit so a slow
    // trickle of attempts still trips it.
    if (process.env.NODE_ENV !== "test" && lookupFailures.isInBackoff(`bookings-lookup-fail:${ip}`, LOOKUP_FAILURE_THRESHOLD)) {
      return res.status(429).json({
        success: false,
        error: "Too many failed lookups. Please contact the front desk for help finding your booking."
      });
    }

    // Per H1 (hardening batch 2026-06-26): the lookup
    // endpoint is a ref+email oracle â€” without Turnstile,
    // a bot can probe the 99,999-key daily namespace
    // (5-digit post-H3) within the 10/min rate limit and
    // learn which refs are real via the 200 vs 404 timing
    // channel. Turnstile closes that.
    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    
    const lookupResult = await handleLookupBooking(req, res);

    // S2: a 404 increments the per-IP failure counter; a
    // 2xx clears it. We can't read the response status
    // directly here (the handler has already called
    // `res.status(...)`), so we wrap `res.status` once
    // to capture the most recent code, then read it
    // after the handler returns.
    if (process.env.NODE_ENV !== "test") {
      const statusCode = (res as any)._lastStatusCode;
      if (statusCode === 200) {
        lookupFailures.clear(`bookings-lookup-fail:${ip}`);
      } else if (statusCode === 404) {
        lookupFailures.record(`bookings-lookup-fail:${ip}`, LOOKUP_FAILURE_WINDOW_MS);
      }
    }

    return lookupResult;
  }

  if (domain === "rooms" && action === "availability" && req.method === "GET") {
    // Per W4.7: public guest-side availability query, PII-stripped. Bumped
    // above the per-IP booking limit so browsing dates on the booking page
    // does not collide with the booking-create limit.
    if (process.env.NODE_ENV !== "test" && isRateLimited(`rooms-availability:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many availability requests. Please try again in a minute." });
    }
    
    return await handleRoomAvailability(req, res);
  }

  // Per BR-04 (2026-10-13, decision #233): the
  // guest Manage Breakfast read endpoint
  // (`/api/bookings/breakfast/manage`). Lookup-token
  // gated via the `handleGetBreakfastManage`
  // dispatcher (mirrors the
  // `handleLookupBooking` magic-link gate from H2);
  // the path's third segment is `manage`, which the
  // `[domain, action]` destructuring above drops. We
  // discriminate by `pathSegments[2]` because both
  // routes share `domain === "bookings" && action
  // === "breakfast"`. Route order matters â€” the
  // more-specific `manage` / `update` blocks come
  // before the catch-all `breakfast-config` block
  // below so the dispatch lands on the right branch.
  if (
    domain === "bookings" &&
    action === "breakfast" &&
    pathSegments[2] === "manage" &&
    req.method === "GET"
  ) {
    // Per feat/relax-booking-lookup: the same
    // ref-alone OR ref+token path lookup applies.
    // Mirror the `bookings-lookup` budget (10/min/IP)
    // so a probing bot can't fan out faster than the
    // existing lookup surface. The 3-failure 1-hour
    // backoff doesn't apply here â€” the manage path
    // always discloses "Booking not found" identically
    // to lookup, so a sophisticated attacker can't
    // distinguish, and the rate limit is the
    // load-bearing defense.
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-breakfast-manage:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many manage-breakfast requests. Please try again in a minute." });
    }

    return await handleGetBreakfastManage(req, res);
  }

  // Per BR-04: the guest Manage Breakfast save
  // endpoint (`/api/bookings/breakfast/update`).
  // Lookup-token gated via the dispatcher +
  // Turnstile-gated per `plan/docs/SECURITY.md`
  // (the same gate the booking-create path uses for
  // mutations). Rate-limited at 10/min/IP â€” the same
  // window as the lookup + cancel-preview surfaces.
  if (
    domain === "bookings" &&
    action === "breakfast" &&
    pathSegments[2] === "update" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-breakfast-update:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many breakfast-save requests. Please try again in a minute." });
    }

    // Per H1 (hardening batch 2026-06-26): the
    // mutation is Turnstile-gated like every other
    // write path.
    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    return await handleUpdateBreakfast(req, res);
  }

  // Per BR-05 (2026-10-13, decision #234): the staff
  // booking-drawer batch save endpoint
  // (`/api/bookings/breakfast/staff-update`). Mirrors the
  // BR-04 `/update` path but reads the booking by
  // `bookingId` and is gated behind `authenticateStaff`
  // (the staff drawer is admin-app-only, never the
  // guest Magic-Link token gate). Turnstile-gated per
  // `plan/docs/SECURITY.md` (same posture as every other
  // staff mutation endpoint â€” see `add-refund`,
  // `add-payment`). Rate-limited at 30/min/IP â€” front
  // desk can fan out across many bookings in a shift
  // but the per-booking context still keeps the limit
  // generous enough for the multi-booking workflow.
  if (
    domain === "bookings" &&
    action === "breakfast" &&
    pathSegments[2] === "staff-update" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-breakfast-staff-update:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many staff breakfast-update requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res
        .status(authResult.error?.includes("Forbidden") ? 403 : 401)
        .json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    // Per P0-STAFF-TURNSTILE (2026-10-24): an authenticated staff write
    // is already behind a verified ID token + a role claim, so it does
    // not need a bot token. Same posture as `bookings/cancel`.
    //
    // It WAS Turnstile-gated (per H1, 2026-06-26), which is what made
    // the feature dead in production: the admin app has no widget that
    // can obtain a token, so every call answered HTTP 400.
    const denied = await enforceBotGate(req, res);
    if (denied) return denied;

    return await handleStaffUpdateBreakfast(req, res);
  }

  // Per BR-05: the staff kitchen-visibility endpoint
  // (`/api/bookings/breakfast/mark-served`). Stamps
  // `breakfastServed[key]` + `breakfastAudit` for the
  // BR-07 kitchen list. STAFF-Token gated; Turnstile-
  // gated per SECURITY.md; rate-limited at 60/min/IP
  // â€” kitchen ticks happen frequently during the
  // breakfast service window (a 12-table morning can
  // plate 60+ meals in 90 minutes).
  if (
    domain === "bookings" &&
    action === "breakfast" &&
    pathSegments[2] === "mark-served" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-breakfast-mark-served:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many mark-served requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res
        .status(authResult.error?.includes("Forbidden") ? 403 : 401)
        .json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    // Per P0-STAFF-TURNSTILE (2026-10-24): an authenticated staff write
    // is already behind a verified ID token + a role claim, so it does
    // not need a bot token. Same posture as `bookings/cancel`.
    const denied = await enforceBotGate(req, res);
    if (denied) return denied;

    return await handleMarkServed(req, res);
  }

  // Per BR-05: the staff refund-liability "Mark as
  // paid" endpoint (`/api/bookings/breakfast/mark-refund-paid`).
  // STAFF-Token gated; Turnstile-gated; rate-limited
  // at 30/min/IP (this is a manual ops action, not
  // kitchen-frequency). Idempotent on `refundId` per
  // CRL-01 â€” a re-POST returns the existing paid
  // entry unchanged.
  if (
    domain === "bookings" &&
    action === "breakfast" &&
    pathSegments[2] === "mark-refund-paid" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-breakfast-mark-refund-paid:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many mark-refund-paid requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res
        .status(authResult.error?.includes("Forbidden") ? 403 : 401)
        .json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    // Per P0-STAFF-TURNSTILE (2026-10-24): an authenticated staff write
    // is already behind a verified ID token + a role claim, so it does
    // not need a bot token. Same posture as `bookings/cancel`.
    const denied = await enforceBotGate(req, res);
    if (denied) return denied;

    return await handleMarkRefundPaid(req, res);
  }

  // Per BR-06 (2026-10-13, decision #235): the
  // standalone "Mark as paid" endpoint for the
  // admin Refunds view. Distinct URL from the
  // booking-drawer path (`/api/bookings/breakfast/mark-refund-paid`,
  // above) because this one is gated separately
  // (admin staff only â€” no public inbound) and
  // posts to the SAME helper via the dedicated
  // refund-handler. The helper is the single
  // source of truth for the `status: "paid"`
  // transition regardless of entrypoint. The
  // 12-function Vercel cap is unchanged (this is a
  // handler in the existing catch-all
  // `api/[...route].js`, NOT a new function).
  if (
    domain === "refunds" &&
    action === "mark-paid" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`refunds-mark-paid:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many mark-refund-paid requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res
        .status(authResult.error?.includes("Forbidden") ? 403 : 401)
        .json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleMarkRefundPaidStandalone(req, res);
  }

  // Per BR-07 (2026-10-13, decision #236): the kitchen
  // list read endpoint. Returns the `finalized` (live
  // recompute from `breakfastSelections`) + `lateChanges`
  // (`breakfastAudit` with `occurredAfterCutoff === true`)
  // for one date. STAFF-Token gated; rate-limited at
  // 30/min/IP â€” the page reloads occasionally during a
  // shift. The 30s in-memory cache is owned by the
  // handler module (not Redis) â€” see
  // `breakfast-kitchen-list.ts` for the cache contract.
  if (
    domain === "bookings" &&
    action === "breakfast" &&
    pathSegments[2] === "kitchen-list" &&
    pathSegments[3] === undefined &&
    req.method === "GET"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-breakfast-kitchen-list:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many kitchen-list requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res
        .status(authResult.error?.includes("Forbidden") ? 403 : 401)
        .json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleGetKitchenList(req, res);
  }

  // Per BR-07: the per-audit acknowledge endpoint for
  // the kitchen list's "Late changes" column. STAFF-Token
  // gated; rate-limited at 120/min/IP â€” a single shift
  // can acknowledge 60+ entries during the breakfast
  // service window.
  if (
    domain === "bookings" &&
    action === "breakfast" &&
    pathSegments[2] === "kitchen-list" &&
    pathSegments[3] === "acknowledge" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-breakfast-kitchen-list-acknowledge:${ip}`, 120, 60000)) {
      return res.status(429).json({ success: false, error: "Too many acknowledge requests. Please slow down." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res
        .status(authResult.error?.includes("Forbidden") ? 403 : 401)
        .json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    // Acknowledge is a low-risk idempotent mutation
    // (the handler writes a fresh `acknowledgedAt`
    // if absent; re-acknowledge is a no-op update).
    // Turnstile is omitted intentionally to avoid
    // punishing the kitchen for routine clicks.
    return await handleAcknowledgeKitchenListAudit(req, res);
  }

  // Per BR-03 (2026-10-12, decision #232): the public
  // breakfast-config endpoint. Returns the meal catalog
  // + cutoff + instructions for the guest Step 2 UI +
  // the future Manage Breakfast page. No auth required
  // (the meal catalog is non-sensitive public site
  // content). Cached 60s via the `Cache-Control` header
  // set inside the handler. Rate-limited at 60/min/IP
  // â€” the same window the existing per-IP mutation
  // limits use, generous enough for a multi-render page.
  // The third URL segment (`config`) is dropped by the
  // `[domain, action] = pathSegments` destructuring
  // above; the route is fully identified by
  // `domain === "bookings" && action === "breakfast" && req.method === "GET"`.
  // The block is restricted to the `config` segment (or
  // no segment, for backward-compat) so the BR-04
  // `manage` / `update` segments above fall through to
  // their dedicated blocks instead of being answered
  // here.
  if (
    domain === "bookings" &&
    action === "breakfast" &&
    (pathSegments[2] === undefined || pathSegments[2] === "config") &&
    req.method === "GET"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-breakfast-config:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many breakfast-config requests. Please try again in a minute." });
    }
    return await handleGetBreakfastConfig(req, res);
  }

  // Per BR-12 (Phase 14 â€” Other Add-Ons, decision #245 reserved,
  // 2026-10-14): the guest Manage Other Add-Ons read endpoint
  // (`/api/bookings/addons/manage`). Lookup-token gated via the
  // `handleGetAddOnsManage` dispatcher. Rate-limited at 10/min/IP.
  if (
    domain === "bookings" &&
    action === "addons" &&
    pathSegments[2] === "manage" &&
    req.method === "GET"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-addons-manage:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many manage-addons requests. Please try again in a minute." });
    }
    return await handleGetAddOnsManage(req, res);
  }

  // Per BR-12: the guest Manage Other Add-Ons save endpoint
  // (`/api/bookings/addons/update`). Lookup-token gated + Turnstile
  // gated at the apiRouter layer. Rate-limited at 10/min/IP.
  if (
    domain === "bookings" &&
    action === "addons" &&
    pathSegments[2] === "update" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-addons-update:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many addons-save requests. Please try again in a minute." });
    }
    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }
    return await handleUpdateAddOns(req, res);
  }

  // Per BR-12: the staff booking-drawer batch-save endpoint
  // (`/api/bookings/addons/staff-update`). STAFF-Token gated +
  // Turnstile gated; rate-limited at 30/min/IP.
  if (
    domain === "bookings" &&
    action === "addons" &&
    pathSegments[2] === "staff-update" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-addons-staff-update:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many staff addons-update requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    // Per P0-STAFF-TURNSTILE (2026-10-24): an authenticated staff write
    // is already behind a verified ID token + a role claim, so it does
    // not need a bot token. Same posture as `bookings/cancel`.
    const denied = await enforceBotGate(req, res);
    if (denied) return denied;
    return await handleStaffUpdateAddOns(req, res);
  }

  // Per BR-12: the staff mark-served endpoint
  // (`/api/bookings/addons/mark-served`). STAFF-Token gated +
  // Turnstile gated; rate-limited at 60/min/IP.
  if (
    domain === "bookings" &&
    action === "addons" &&
    pathSegments[2] === "mark-served" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-addons-mark-served:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many mark-served addons requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    // Per P0-STAFF-TURNSTILE (2026-10-24): an authenticated staff write
    // is already behind a verified ID token + a role claim, so it does
    // not need a bot token. Same posture as `bookings/cancel`.
    const denied = await enforceBotGate(req, res);
    if (denied) return denied;
    return await handleMarkServedAddOns(req, res);
  }

  // Per AOP (decision #348): staff add-on prep workflow endpoint
  // (`/api/bookings/addons/prep-update`). STAFF-Token gated; rate-limited at 60/min/IP.
  if (
    domain === "bookings" &&
    action === "addons" &&
    pathSegments[2] === "prep-update" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-addons-prep-update:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many add-on prep requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    const denied = await enforceBotGate(req, res);
    if (denied) return denied;
    return await handleUpdateOtherAddOnPrep(req, res);
  }

  // Per BR-12: the staff mark-refund-paid endpoint
  // (`/api/bookings/addons/mark-refund-paid`). STAFF-Token gated +
  // Turnstile gated; rate-limited at 30/min/IP.
  if (
    domain === "bookings" &&
    action === "addons" &&
    pathSegments[2] === "mark-refund-paid" &&
    req.method === "POST"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-addons-mark-refund-paid:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many mark-refund-paid addons requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    // Per P0-STAFF-TURNSTILE (2026-10-24): an authenticated staff write
    // is already behind a verified ID token + a role claim, so it does
    // not need a bot token. Same posture as `bookings/cancel`.
    const denied = await enforceBotGate(req, res);
    if (denied) return denied;
    return await handleMarkRefundPaidAddOns(req, res);
  }

  // Per BR-12: the public other-add-ons catalog endpoint
  // (`/api/bookings/addons/config`). Mirrors the BR-03
  // breakfast-config surface. No auth, cached 60s, rate-
  // limited at 60/min/IP.
  if (
    domain === "bookings" &&
    action === "addons" &&
    (pathSegments[2] === undefined || pathSegments[2] === "config") &&
    req.method === "GET"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`bookings-addons-config:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many addons-config requests. Please try again in a minute." });
    }
    return await handleGetAddOnsConfig(req, res);
  }

  // Per F09 / SEC-6 (2026-10-22, P2 revenue leak): the public
  // projection of `settings/hotelConfig`
  // (`GET /api/public/hotel-config`). The Firestore rules no longer
  // serve `settings/hotelConfig` to an unauthenticated client, so the
  // guest site reads the hotel's PUBLIC content â€” name, contact
  // details, room types, amenities, public prices, booking
  // preferences, payment methods â€” through this endpoint instead.
  //
  // The payload is a corporate-rate-free projection: no
  // `roomTypes[].corporateRate`, and no `accountNumber` for a
  // payment method the admin hid from the corporate surface.
  // Rate-limited at 60/min/IP, cached 60s.
  if (
    domain === "public" &&
    action === "hotel-config" &&
    req.method === "GET"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`public-hotel-config:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many hotel-config requests. Please try again in a minute." });
    }
    return await handleGetPublicHotelConfig(req, res);
  }

  // Per decision #320 (2026-11-19): the payment-method QR download
  // (`GET /api/public/payment-qr?method=<key>`).
  //
  // The Review & Pay step shows the selected method's QR as a small
  // thumbnail; this route lets the guest SAVE it. The QR file itself
  // is already public (the public hotel-config payload carries
  // `paymentMethods[].qrUrl`), so nothing new is exposed — the route
  // only adds a download disposition and a file name we control.
  //
  // The upstream URL comes from the admin-configured hotel config, so
  // the route cannot be pointed at an arbitrary host. Rate-limited at
  // 30/min/IP: every request costs one Storage read.
  if (
    domain === "public" &&
    action === "payment-qr" &&
    req.method === "GET"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`public-payment-qr:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many QR download requests. Please try again in a minute." });
    }
    return await handleGetPaymentQr(req, res);
  }

  // Per F09 / SEC-5 / SEC-6 (2026-10-22): the PUBLISHED flat
  // corporate rate card (`GET /api/corporate/rates`). This is the
  // hotel's public corporate rate (RATE-MANAGEMENT.md: "This is the
  // public rate at `/corporate/book`"), served from the server so the
  // ladder never ships inside the guest's JavaScript bundle. The
  // NEGOTIATED per-company rates stay behind
  // `POST /api/validate/corporate-code`. Rate-limited at 30/min/IP.
  if (
    domain === "corporate" &&
    action === "rates" &&
    req.method === "GET"
  ) {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`corporate-rates:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many corporate-rates requests. Please try again in a minute." });
    }
    return await handleGetCorporateRates(req, res);
  }

  if (domain === "validate" && action === "voucher" && req.method === "POST") {
    // 20 requests / IP / minute
    if (process.env.NODE_ENV !== "test" && isRateLimited(`validate-voucher:${ip}`, 20, 60000)) {
      return res.status(429).json({ success: false, error: "Too many requests. Please try again later." });
    }

    // Turnstile Bot Check
    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    
    return await handleValidateVoucher(req, res);
  }

  if (domain === "validate" && action === "corporate-code" && req.method === "POST") {
    // 10 requests / IP / minute
    if (process.env.NODE_ENV !== "test" && isRateLimited(`validate-corporate-code:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many requests. Please try again later." });
    }

    // Turnstile Bot Check
    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    
    return await handleValidateCorporateCode(req, res);
  }

  if (domain === "corporate" && action === "inquiry" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`corporate-inquiry:${ip}`, 5, 60000)) {
      return res.status(429).json({ success: false, error: "Too many inquiry requests. Please try again in a minute." });
    }

    if (req.body && typeof req.body === "object" && req.body._hp) {
      return res.status(200).json({
        success: true,
        data: { inquiryId: "hp_" + Math.random().toString(36).substring(2, 9) }
      });
    }

    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    
    return await handleCreateCorporateInquiry(req, res);
  }

  if (domain === "contact" && action === "inquiry" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`contact-inquiry:${ip}`, 5, 60000)) {
      return res.status(429).json({ success: false, error: "Too many contact requests. Please try again in a minute." });
    }

    if (req.body && typeof req.body === "object" && req.body._hp) {
      return res.status(200).json({
        success: true,
        data: { inquiryId: "hp_" + Math.random().toString(36).substring(2, 9) }
      });
    }

    const verification = await verifyTurnstile(req.body?.turnstileToken, req);
    if (!verification.success) {
      return res.status(400).json({ success: false, error: verification.error });
    }

    
    return await handleCreateContactInquiry(req, res);
  }

  // Per W2.14 / decision #102 / audit S4.2: staff can convert a
  // corporate inquiry into a real bookings document. The new
  // booking is pre-filled from the inquiry (company, contact,
  // preferred dates, numRooms), linked back via linkedInquiryId,
  // and the inquiry status flips to "converted" + a note + the
  // back-link is persisted. The booking source is "corporate" per
  // W2.15 / decision #103.
  if (domain === "corporate" && action === "convert-inquiry" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    // Per the AI browser QA pass (2026-10-23) + the handoff's Wave 2 item
    // SEC-4: converting a corporate inquiry into a real booking is an
    // ADMIN-only action.
    //
    // `authenticateStaff` admits BOTH staff roles, so before this the
    // front-desk role could create a priced corporate booking and flip the
    // inquiry's status — a real money-affecting write that the UI never
    // offered them. The server is the only place that can refuse it.
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can convert corporate inquiries into bookings." });
    }
    (req as any).staff = authResult;
    
    return await handleConvertInquiryToBooking(req, res);
  }

  if (domain === "reference" && action === "generate" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    
    return await handleGenerateReference(req, res);
  }

  if (domain === "members" && action === "register" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`members-register:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many rewards registration requests. Please try again in a minute." });
    }

    const authResult = await authenticateUser(req);
    if (!authResult.success) {
      return res.status(401).json({ success: false, error: authResult.error });
    }
    (req as any).user = authResult;
    
    return await handleRegisterMember(req, res);
  }

  if (domain === "members" && action === "send-verification-email" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`members-send-verification:${ip}`, 5, 60000)) {
      return res.status(429).json({ success: false, error: "Too many verification email requests. Please try again in a minute." });
    }

    const authResult = await authenticateUser(req);
    if (!authResult.success) {
      return res.status(401).json({ success: false, error: authResult.error });
    }
    (req as any).user = authResult;

    return await handleSendVerificationEmail(req, res);
  }

  if (domain === "members" && action === "stays" && req.method === "GET") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`members-stays:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many stay lookup requests. Please try again in a minute." });
    }

    const authResult = await authenticateUser(req);
    if (!authResult.success) {
      return res.status(401).json({ success: false, error: authResult.error });
    }
    (req as any).user = authResult;

    return await handleListMemberStays(req, res);
  }

  if (domain === "members" && action === "redeem-points" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    // Per the AI browser QA pass (2026-10-23) + the handoff's Wave 2 item
    // SEC-3: applying points against a booking is an ADMIN-only action.
    //
    // The admin UI hides the redemption panel from the front desk, but the
    // SERVER did not enforce it — `authenticateStaff` admits BOTH staff
    // roles, so a front-desk client could redeem a member's points against
    // any booking by calling this endpoint directly. The visible buttons
    // were the only thing doing the work.
    //
    // This is the same "the buttons are the security" shape as QA §3.7
    // (the desk's store-order transitions), so the gate belongs here, on
    // the server, where it holds regardless of what the client renders.
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can apply points redemptions." });
    }
    (req as any).staff = authResult;

    return await handleRedeemMemberPoints(req, res);
  }

  if (domain === "members" && action === "redeem-points-self" && req.method === "POST") {
    // Per PR #9 (2026-10-13): the member-self-service redemption
    // endpoint. NOT staff-authenticated â€” the handler does its own
    // Firebase ID token verification + the toggle check +
    // ownership guard (booking.memberId === authUser.uid) inside
    // `applyPointsRedemption`.
    //
    // Per PR-AUDIT-H5 (2026-10-20): this endpoint had NO rate limit
    // of any kind. The handler's own comment claimed a
    // `withRateLimit` middleware applied "at the Vercel API catch-all
    // level" â€” no such middleware exists anywhere in the repo. A
    // redemption mutates points and writes to the points ledger, so
    // an unbounded retry loop is a real risk, not a theoretical one.
    // 10/min per IP is generous for a human redeeming a voucher.
    if (process.env.NODE_ENV !== "test" && isRateLimited(`members-redeem-points-self:${ip}`, 10, 60000)) {
      return res.status(429).json({
        success: false,
        error: "Too many redemption attempts. Please try again in a minute."
      });
    }
    return await handleRedeemPointsSelf(req, res);
  }

  if (domain === "members" && action === "undo-redemption" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can undo points redemption." });
    }
    (req as any).staff = authResult;
    
    return await handleUndoMemberPointsRedemption(req, res);
  }

  if (domain === "members" && action === "set-active" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`members-set-active:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many member account update requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can suspend or activate member accounts." });
    }
    (req as any).staff = authResult;
    return await handleSetMemberActive(req, res);
  }

  // Per Spark Rewards audit 2026-07-18 MED-1: manual points
  // adjustment now lives server-side (Admin SDK) so the
  // `rewardsPoints` + `pointsHistory` write is in one transaction
  // and the Firestore rule can drop `rewardsPoints` from the
  // staff update allowlist. The handler enforces admin-only and
  // returns 403 for front-desk (mirrors the client UI guard at
  // MembersPage.tsx). Rate-limited to 10/min/IP â€” the same
  // budget as `set-active`.
  if (domain === "members" && action === "manual-adjust" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`members-manual-adjust:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many points adjustment requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can adjust member points." });
    }
    (req as any).staff = authResult;
    return await handleManualAdjustPoints(req, res);
  }

  // Per Spark Rewards audit 2026-07-18 MED-3 (decision #135):
  // manual link of an existing booking to a member, used when the
  // member's account email differs from the email on an earlier
  // anonymous booking. Admin-only (front-desk 403), rate-limited to
  // 10/min/IP â€” the same posture as the other staff-mediated
  // member mutations. The handler refuses cancelled / test-run
  // bookings and refuses re-linking to a different member
  // (no unlink from this surface; the booking-drawer memberId edit
  // is the work-around for that).
  if (domain === "members" && action === "link-booking" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`members-link-booking:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many booking-link requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can link bookings to a member." });
    }
    (req as any).staff = authResult;
    return await handleLinkBookingToMember(req, res);
  }

  if (domain === "members" && action === "delete-account" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`members-delete-account:${ip}`, 5, 60000)) {
      return res.status(429).json({ success: false, error: "Too many account deletion requests. Please try again in a minute." });
    }

    const authResult = await authenticateUser(req);
    if (!authResult.success) {
      return res.status(401).json({ success: false, error: authResult.error });
    }
    (req as any).user = authResult;
    
    return await handleEraseMemberAccount(req, res);
  }

  if (domain === "admin" && action === "email-config" && req.method === "GET") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    return res.status(200).json({
      success: true,
      fromEmail: process.env.RESEND_FROM_EMAIL || "noreply@sparkinnbohol.com",
      adminEmail: process.env.RESEND_ADMIN_EMAIL || config.supportEmail
    });
  }

  // Per LCE-01 (decision #137, 2026-07-25): admin-only endpoint
  // that overwrites `settings/websiteContent.termsBody` and
  // auto-bumps the patch version. Mirrors the existing
  // `set-active` route's role gate + rate limit posture; the
  // admin-only role is the gate (front-desk 403). No new
  // Vercel function â€” this reuses the existing catch-all
  // pattern per `plan/docs/VERCEL-FUNCTION-LIMIT.md`.
  if (domain === "admin" && action === "update-terms" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`admin-update-terms:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many terms updates. Please wait a minute and try again." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can update terms." });
    }
    (req as any).staff = authResult;
    return await handleUpdateTerms(req, res);
  }

  if (domain === "admin" && action === "publish-seo" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`admin-publish-seo:${ip}`, 5, 60000)) {
      return res.status(429).json({ success: false, error: "Too many publish requests. Please wait a minute and try again." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can publish SEO changes." });
    }
    (req as any).staff = authResult;
    return await handlePublishSeo(req, res);
  }

  if (domain === "admin" && action === "create-staff" && req.method === "POST") {
    // Per S4 (soft batch 2026-06-26): rate-limit the
    // staff-creation endpoint. An attacker with admin
    // access could otherwise iterate the email
    // already-exists oracle at high speed.
    if (process.env.NODE_ENV !== "test" && isRateLimited(`admin-create-staff:${ip}`, 5, 60000)) {
      return res.status(429).json({ success: false, error: "Too many staff-creation requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can create staff accounts." });
    }
    (req as any).staff = authResult;
    
    return await handleCreateStaff(req, res);
  }

  if (domain === "admin" && action === "disable-staff" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`admin-disable-staff:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many disable-staff requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can disable staff accounts." });
    }
    (req as any).staff = authResult;
    
    return await handleDisableStaff(req, res);
  }

  if (domain === "admin" && action === "update-staff" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`admin-update-staff:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many update-staff requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can update staff accounts." });
    }
    (req as any).staff = authResult;
    
    return await handleUpdateStaff(req, res);
  }

  if (domain === "store" && action === "create-order" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`store:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many store order requests. Please try again in a minute." });
    }

    // Per RPT-17 / F08 (2026-10-22): `create-order` has TWO
    // credentials, and the route has to offer both.
    //   - the GUEST in the room presents the intercom session
    //     capability token (`sessionToken`), which the handler
    //     verifies against `intercoms/{roomNumber}.currentStayToken`
    //     â€” the same binding `handleSendGuestMessage` uses. A
    //     missing / unknown / mismatched token is rejected 401/403.
    //   - STAFF present a Firebase ID token. `authenticateStaff`
    //     is attempted FIRST: on success the handler runs its
    //     staff path and skips the guest-session check, exactly
    //     like the other staff routes in this router.
    // Staff auth that does not apply (no bearer header) falls
    // through to the guest path rather than failing the request â€”
    // the guest has no Firebase session.
    const authResult = await authenticateStaff(req);
    if (authResult.success) {
      (req as any).staff = authResult;
    }

    return await handleCreateStoreOrder(req, res);
  }

  // Per STR-01 (2026-08-14): confirm-order is the missing
  // staff-authenticated endpoint that decrements stock +
  // stamps `stockDecrementedAt` + flips status to "confirmed".
  // The cancel-order endpoint reads `stockDecrementedAt`
  // before restoring, so this is the writer half of the
  // create-then-confirm-then-cancel state machine.
  if (domain === "store" && action === "confirm-order" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;

    return await handleConfirmStoreOrder(req, res);
  }

  if (domain === "store" && action === "cancel-order" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`store-cancel:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many store cancellation requests. Please try again in a minute." });
    }

    
    return await handleCancelStoreOrder(req, res);
  }

  if (domain === "store" && action === "order-status" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`store-status:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many store status requests. Please try again in a minute." });
    }

    
    return await handleGetStoreOrderStatus(req, res);
  }

  if (domain === "store" && action === "deliver-order" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleDeliverStoreOrder(req, res);
  }

  // Per QA §3.7 (2026-10-26): the staff order transitions that used to
  // be a raw client-side Firestore write. The state machine now lives on
  // the server — including the TENDER GUARD, which refuses any
  // transition on an order whose direct payment has already been
  // collected, so a delivered order can no longer be cancelled into a
  // void order that still holds a cash tender.
  if (domain === "store" && action === "update-order-status" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleStaffStoreOrderStatus(req, res);
  }

  if (domain === "intercom" && action === "room-status" && req.method === "GET") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`intercom-room-status:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many requests. Please try again in a minute." });
    }
    return await handleIntercomRoomStatus(req, res);
  }

  if (domain === "intercom" && action === "verify-guest" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`intercom-verify:${ip}`, 20, 60000)) {
      return res.status(429).json({ success: false, error: "Too many verification attempts. Please try again in a minute." });
    }

    return await handleVerifyIntercomGuest(req, res);
  }

  // G-04 (E2E audit 2026-07-17): guest intercom messages routed
  // through the API instead of direct Firestore writes. Rate-limited
  // at 30/room/10min (enforced in the handler with an IP/room key).
  if (domain === "intercom" && action === "send-message" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`intercom-send:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many message requests. Please try again in a minute." });
    }
    return await handleSendGuestMessage(req, res);
  }

  if (domain === "email" && action === "preview" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`email-preview:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many requests. Please try again later." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    (req as any).staff = authResult;
    return await handleEmailPreview(req, res);
  }

  const isCronEmailMethod = action === "checkin-reminder" && req.method === "GET";

  const isKnownEmailAction = publicEmailActions.has(action) || staffOnlyEmailActions.has(action);
  if (domain === "email" && isKnownEmailAction && (req.method === "POST" || isCronEmailMethod)) {
    // Per PR-AUDIT-H5 (2026-10-20): the limit was keyed ONLY on a
    // CLIENT-SUPPLIED value (`bookingRef` / `bookingId` /
    // `inquiry.email` / `email`), falling back to the IP only when
    // none of those were present. Varying that value handed the
    // caller a fresh bucket every request, so the "3 per hour"
    // ceiling was not a ceiling at all.
    //
    // The fix is TWO limits:
    //   1. per-IP-per-action (20/hour) â€” the anti-spam ceiling. It
    //      is keyed on the platform-sanitized client IP, so it
    //      cannot be varied by the caller.
    //   2. per-IP-per-action-per-target (3/hour) â€” the original
    //      intent, so one specific booking can still not have its
    //      guest spammed with repeated triggers.
    //
    // The per-IP ceiling is deliberately looser than the per-target
    // one: every guest of the hotel shares one NAT address on the
    // hotel wifi, so a tight per-IP limit would block legitimate
    // confirmation emails for unrelated guests.
    const rateLimitKey = req.body?.bookingRef || req.body?.bookingId || req.body?.inquiry?.email || req.body?.email || "";
    if (process.env.NODE_ENV !== "test" && isRateLimited(`email:${action}:ip:${ip}`, 20, 3600000)) {
      return res.status(429).json({ success: false, error: "Too many email requests. Please try again later." });
    }
    if (
      process.env.NODE_ENV !== "test" &&
      rateLimitKey &&
      isRateLimited(`email:${action}:ip:${ip}:target:${rateLimitKey}`, 3, 3600000)
    ) {
      return res.status(429).json({ success: false, error: "Too many email requests. Please try again later." });
    }

    const cronSecret = req.headers["x-cron-secret"];
    const authHeader = req.headers.authorization;
    const bearerSecret =
      typeof authHeader === "string" && authHeader.startsWith("Bearer ")
        ? authHeader.split("Bearer ")[1]
        : "";
    const isCronRequest =
      action === "checkin-reminder" &&
      process.env.CRON_SECRET &&
      ((typeof cronSecret === "string" && cronSecret === process.env.CRON_SECRET) ||
        bearerSecret === process.env.CRON_SECRET);

    if (staffOnlyEmailActions.has(action) || (action === "checkin-reminder" && !isCronRequest)) {
      const authResult = await authenticateStaff(req);
      if (!authResult.success) {
        return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
      }
      (req as any).staff = authResult;
    } else if (action === "early-checkin-request") {
      const authResult = await authenticateStaff(req);
      if (!authResult.success) {
        const userAuth = await authenticateUser(req);
        if (!userAuth.success) {
          return res.status(401).json({ success: false, error: "Authentication required." });
        }
        // Per Spark Rewards audit 2026-07-18 HIGH-1: gate the
        // email-claim match in findBooking on `email_verified`. A
        // staff caller bypasses this gate (their role token is
        // verified and they don't key off the email claim). The
        // member-side `emailMatches` branch in findBooking would
        // otherwise let an unverified email/password signup fire
        // an early check-in write against a stranger's booking.
        if (userAuth.email_verified !== true) {
          return res.status(403).json({
            success: false,
            code: "EMAIL_NOT_VERIFIED",
            error: "Please verify your email to request early check-in. Check your inbox for the verification link, or resend it from your profile."
          });
        }
        (req as any).user = userAuth;
      } else {
        (req as any).staff = authResult;
      }
    } else if (req.headers.authorization) {
      const authResult = await authenticateStaff(req);
      if (!authResult.success) {
        return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
      } else {
        (req as any).staff = authResult;
      }
    }

    
    return await handleEmailTrigger(req, res, action as any);
  }

  // Per BF-50 (booking-flow audit 2026-06-26): Vercel
  // Cron-driven janitor that deletes orphaned
  // `bookings/{id}/` Storage subfolders where the matching
  // Firestore doc was never written (user abandoned the
  // form). Auth-gated by `CRON_SECRET`.
  if (domain === "janitor" && action === "storage-sweep" && (req.method === "POST" || req.method === "GET")) {
    
    return await handleJanitorStorageSweep(req, res);
  }

  // Per H5 (hardening batch 2026-06-26): ops endpoint that
  // returns the in-memory sweep history (last 50 runs).
  // Same CRON_SECRET auth as the sweep itself.
  if (domain === "janitor" && action === "stats" && req.method === "GET") {
    
    return await handleJanitorStats(req, res);
  }

  // Per S1 (soft batch 2026-06-26): one-time backfill that
  // adds `lookupToken` to every legacy booking doc so the
  // H2 deep-link works for the whole catalogue, not just
  // post-H2 bookings. Resumable (cursor persisted in
  // Firestore). CRON_SECRET-gated.
  if (domain === "janitor" && action === "h2-backfill" && (req.method === "POST" || req.method === "GET")) {

    return await handleH2LookupTokenBackfill(req, res);
  }
  if (domain === "janitor" && action === "h2-status" && req.method === "GET") {

    return await handleH2BackfillStatus(req, res);
  }

  // Per Phase 12 â€” Notification Center (decision #120):
  // daily retention job that prunes `notifications` docs
  // older than 30 days. Wired into `vercel.json` (see the
  // `crons` array). CRON_SECRET-gated like the existing
  // janitor sweep + check-in reminder.
  if (domain === "notifications" && action === "prune" && (req.method === "POST" || req.method === "GET")) {

    return await handleNotificationsPrune(req, res);
  }

  // Per PEX-06 (2026-08-01, per decision #147): the daily
  // cleanup cron for expired `pending` payment holds. Same
  // CRON_SECRET auth as the other Vercel cron handlers;
  // registered in `guest-app/vercel.json` so the
  // project-local cron config (not the monorepo-root
  // `vercel.json`) owns the schedule. Idempotent â€” re-fires
  // of the same cron tick find zero matches.
  if (domain === "holds" && action === "expire" && (req.method === "POST" || req.method === "GET")) {

    return await handleHoldExpiryCron(req, res);
  }

  // Per H8 (production-readiness audit 2026-10-20): the NIGHTLY money
  // reconciliation. It recomputes every money figure from the raw
  // Firestore documents — the same independent arithmetic the AI browser
  // QA pass used to find a refund written without a settled status, and
  // add-ons that never reached `revenueAllocation` — and reports any
  // disagreement. READ-ONLY with respect to the money.
  //
  // Same CRON_SECRET auth as the other crons; registered in
  // `guest-app/vercel.json` so the project-local cron config owns the
  // schedule. Idempotent — a re-fire finds the same state and reports the
  // same result.
  if (domain === "reconciliation" && action === "run" && (req.method === "POST" || req.method === "GET")) {

    return await handleReconciliationCron(req, res);
  }

  // In-flow hold (Steps 2 + 3 countdown banner) â€” see
  // `plan/features/BOOKING-FLOW.md Â§In-flow hold`. Public
  // surface, rate-limited at 30/IP/min (matches the public
  // availability endpoint's surface; a guest browsing dates
  // and starting a hold should not collide with the
  // booking-create limit).
  //
  // No Turnstile gate on the start endpoint â€” the
  // `useInFlowHold` hook fires POST on Step 2 mount,
  // BEFORE the BookingPage's Turnstile widget (gated to
  // `isReviewStep`) has loaded a token. Requiring
  // Turnstile here made the banner 400 in production with
  // "We couldn't load the hold timer" (see
  // `fix/holds-start-turnstile`). The actual security gate
  // is the booking transaction (`/api/bookings/create` IS
  // Turnstile-gated) â€” a hold is a soft UX signal, not a
  // server-state change with security implications. A
  // spam attacker creating fake hold docs gets nothing
  // (they can't book a room â€” the booking transaction is
  // the real security boundary). Rate limit (30/IP/min)
  // is the spam protection. The daily Janitor sweep keeps
  // the `bookingHolds` collection bounded.
  if (domain === "holds" && action === "start" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`holds-start:${ip}`, 30, 60000)) {
      return res.status(429).json({ success: false, error: "Too many hold requests. Please try again in a minute." });
    }

    return await handleStartInFlowHold(req, res);
  }

  if (domain === "holds" && action === "read" && req.method === "GET") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`holds-read:${ip}`, 60, 60000)) {
      return res.status(429).json({ success: false, error: "Too many hold read requests. Please try again in a minute." });
    }

    return await handleReadInFlowHold(req, res);
  }

  // Per IMT-02 (2026-10-14, `plan/project/ROADMAP.md Â§IMT`): the "I
  // need more time" endpoint. Adds a window to an active hold, or
  // revives an expired one â€” the explicit-action-only counterpart to
  // IMT-01's "Pick a new room" fresh-hold path.
  //
  // Rate limit is 10/IP/min, deliberately TIGHTER than start's 30.
  // Start is a one-per-booking-attempt call; extend is the one that
  // extends doc lifetime, so it gets the tighter budget. Combined with
  // the server-side `MAX_IN_FLOW_HOLD_EXTENSIONS` cap, the two bound
  // how long a doc can sit in `"active"`.
  //
  // No Turnstile gate, same reason as start: the banner renders on
  // Steps 2 + 3 and fires before the Step-3-only Turnstile widget has
  // loaded a token, so gating here would break the exact surface the
  // button lives on (see `fix/holds-start-turnstile`). Extending a
  // SOFT hold unlocks nothing â€” the authoritative boundary stays the
  // Turnstile-gated `/api/bookings/create`.
  if (domain === "holds" && action === "extend" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`holds-extend:${ip}`, 10, 60000)) {
      return res.status(429).json({ success: false, error: "Too many hold extension requests. Please try again in a minute." });
    }

    return await handleExtendInFlowHold(req, res);
  }

  // Per the IFH-01 follow-up: the daily Janitor sweep
  // for stale in-flow holds (Vercel Hobby plan only
  // allows daily cron jobs â€” the previous hourly
  // schedule was rejected; see
  // `fix/vercel-hobby-hourly-cron`). The IFH-01 commit
  // shipped the start + read + consume handlers but
  // deferred the sweep â€” the read-time
  // `isInFlowHoldActive` evaluation already reports
  // stale holds as `"expired"` honestly, so the sweep
  // is a cleanup of the on-disk `status`, not a UX-
  // critical path. Same `CRON_SECRET` auth as the
  // existing PEX-06 `/api/holds/expire` cron. See
  // `server/handlers/in-flow-hold.ts` +
  // `guest-app/vercel.json Â§crons`.
  if (domain === "holds" && action === "sweep" && (req.method === "POST" || req.method === "GET")) {

    const result = await handleSweepInFlowHolds(req, res);
    if ("ok" in result && result.ok === false) {
      return res.status(result.status).json({ success: false, error: result.error });
    }

    return res.status(200).json({ success: true, data: result });
  }

  // â”€â”€ Test Runs (ETR) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (domain === "test-runs" && action === "create" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`test-runs-create:${ip}`, 5, 60000)) {
      return res.status(429).json({ success: false, error: "Too many requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can manage test runs." });
    }
    (req as any).staff = authResult;
    return await handleCreateTestRun(req, res);
  }

  if (domain === "test-runs" && action === "close" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can manage test runs." });
    }
    (req as any).staff = authResult;
    return await handleCloseTestRun(req, res);
  }

  if (domain === "test-runs" && action === "delete" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can manage test runs." });
    }
    (req as any).staff = authResult;
    return await handleDeleteTestRun(req, res);
  }

  if (domain === "test-runs" && action === "list" && req.method === "GET") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can list test runs." });
    }
    (req as any).staff = authResult;
    return await handleListTestRuns(req, res);
  }

  // â”€â”€ Staging Reset (ETR-S) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (domain === "test-runs" && action === "staging-reset-preview" && req.method === "POST") {
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can preview staging reset." });
    }
    (req as any).staff = authResult;
    return await handleStagingResetPreview(req, res);
  }

  if (domain === "test-runs" && action === "staging-reset-execute" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`staging-reset:${ip}`, 2, 60000)) {
      return res.status(429).json({ success: false, error: "Too many reset requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can execute staging reset." });
    }
    (req as any).staff = authResult;
    return await handleStagingResetExecute(req, res);
  }

  // ETR-R01 / ETR-R04 / ETR-R10 (foundation) â€” production-to-
  // staging refresh preview. Accepts a JSON export of the production
  // collections and returns the sanitized version + an audit row.
  // See `handleStagingRefreshPreview` for the full contract.
  if (domain === "test-runs" && action === "staging-refresh-preview" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`staging-refresh-preview:${ip}`, 3, 60000)) {
      return res.status(429).json({ success: false, error: "Too many refresh requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can refresh staging from production." });
    }
    (req as any).staff = authResult;
    return await handleStagingRefreshPreview(req, res);
  }

  // Per ETR-R09 (controlled replacement):
  // the import endpoint takes the
  // sanitizedExport from the preview +
  // writes the docs to staging. Server
  // contract + audit row + finance
  // invariant are in
  // handleStagingRefreshImport.
  if (domain === "test-runs" && action === "staging-refresh-import" && req.method === "POST") {
    if (process.env.NODE_ENV !== "test" && isRateLimited(`staging-refresh-import:${ip}`, 3, 60000)) {
      return res.status(429).json({ success: false, error: "Too many import requests. Please try again in a minute." });
    }

    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can import staging refreshes." });
    }
    (req as any).staff = authResult;
    return await handleStagingRefreshImport(req, res);
  }

  // Per ETR-D06 (TTL + destruction) +
  // ETR-D07 (restore ordinary staging): the
  // destroy endpoint. The operator clicks
  // "Destroy diagnostic snapshot" or the
  // TTL expires + the scheduled job fires
  // the destroy.
  if (domain === "test-runs" && action === "staging-refresh-destroy" && req.method === "POST") {
    // Per ETR-RATE-LIMIT-1: the destroy
    // endpoint was missing a rate limit
    // (the preview + import endpoints both
    // have 3/min limits). A malicious admin
    // (or a leaked admin token) could spam
    // the destroy endpoint + overload
    // Firestore. Mirror the same rate limit.
    if (process.env.NODE_ENV !== "test" && isRateLimited(`staging-refresh-destroy:${ip}`, 3, 60000)) {
      return res.status(429).json({ success: false, error: "Too many destroy requests. Please try again in a minute." });
    }
    const authResult = await authenticateStaff(req);
    if (!authResult.success) {
      return res.status(authResult.error?.includes("Forbidden") ? 403 : 401).json({ success: false, error: authResult.error });
    }
    if (authResult.role !== "admin") {
      return res.status(403).json({ success: false, error: "Only admins can destroy staging refreshes." });
    }
    (req as any).staff = authResult;
    return await handleStagingRefreshDestroy(req, res);
  }

  // Fallback 404
  //
  // Per QA §3.8 (2026-10-26): the message used to interpolate
  // `/api/${domain}/${action}`, and `action` is `undefined` for a
  // single-segment path — so `/api/version` answered
  // "Endpoint /api/version/undefined not found.". Echo the path the
  // caller actually asked for instead.
  return res.status(404).json({
    success: false,
    error: `Endpoint ${formatUnknownEndpoint(pathSegments)} not found.`
  });
}
