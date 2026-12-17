/**
 * Hotel-wide outbound email switch (`settings/hotelConfig.outboundEmailsEnabled`).
 *
 * The Settings → Environment Testing tab can pause outbound Resend emails during
 * QA / Playwright runs to conserve Resend credits without writing noise to the
 * `failed_emails` DLQ.
 *
 * FAIL OPEN: a missing doc, a missing field, or a Firestore read failure all
 * resolve to `true` (emails enabled) so a transient blip never silently drops
 * real guest confirmation emails. Only an explicit boolean `false` (or the
 * `DISABLE_OUTBOUND_EMAILS=true` env override) suppresses delivery.
 */

import { adminDb } from "./firebase-admin";

const CACHE_TTL_MS = 10_000;

let cachedEnabled: boolean | null = null;
let cachedAt = 0;
let lastLoggedEnabled: boolean | null = null;

function logStateOnce(enabled: boolean) {
  if (lastLoggedEnabled === enabled) return;
  lastLoggedEnabled = enabled;
  if (!enabled) {
    console.warn(
      "⚠️ Outbound emails are DISABLED (settings/hotelConfig.outboundEmailsEnabled === false). Resend calls will be skipped."
    );
  }
}

export async function loadOutboundEmailsEnabled(): Promise<boolean> {
  if (process.env.DISABLE_OUTBOUND_EMAILS === "true") {
    return false;
  }

  const now = Date.now();
  if (cachedEnabled !== null && now - cachedAt < CACHE_TTL_MS) {
    return cachedEnabled;
  }

  let enabled = true;
  try {
    const snap = await adminDb.collection("settings").doc("hotelConfig").get();
    if (snap.exists && snap.data()?.outboundEmailsEnabled === false) {
      enabled = false;
    }
  } catch (err) {
    console.error(
      "Failed to read settings/hotelConfig.outboundEmailsEnabled; keeping outbound emails enabled:",
      err
    );
    enabled = true;
  }

  cachedEnabled = enabled;
  cachedAt = Date.now();
  logStateOnce(enabled);
  return enabled;
}
