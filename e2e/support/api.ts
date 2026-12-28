/**
 * Shared Playwright E2E API, Firestore inspection & fixture helpers.
 *
 * Consolidates duplicated walk-in seeding, safe cleanup, Firestore REST
 * inspection (decoded from the staff JWT `aud` claim — works on both staging
 * and production without service-account keys), and Resend-safe QA identities.
 */

import { writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type APIRequestContext } from "@playwright/test";
import { ENV_CONFIG } from "./env";
import { adminIdToken } from "./guest-write";
import { testRunId } from "./qa";

export const API_BASE = ENV_CONFIG.guestBaseUrl.replace(/\/$/, "");

/** In-memory per-process token cache so tests do not re-hit Identity Toolkit on every spec. */
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

export async function staffIdToken(email: string, password: string): Promise<string> {
  const key = `${API_BASE}::${email.toLowerCase()}`;
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.token;
  }
  const token = await adminIdToken(email, password);
  // Firebase ID tokens live 60 min; cache for 45 min.
  tokenCache.set(key, { token, expiresAt: Date.now() + 45 * 60_000 });
  return token;
}

export function staffHeaders(idToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${idToken}`,
    "Content-Type": "application/json"
  };
}

export function randomId(prefix: string, len = 14): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = prefix;
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return new Date(d.getTime() + days * 86400000).toISOString().slice(0, 10);
}

/** Minimal valid 1×1 PNG written to OS tmpdir for payment proof / ID uploads. */
export function ensureDummyProofPng(filename = "pw-qa-dummy-proof.png"): string {
  const filePath = join(tmpdir(), filename);
  if (!existsSync(filePath)) {
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=";
    writeFileSync(filePath, Buffer.from(pngBase64, "base64"));
  }
  return filePath;
}

/** Decode the Firebase project ID from a Firebase Auth JWT `aud` claim. */
export function decodeProjectId(idToken: string): string {
  try {
    const payloadB64 = idToken.split(".")[1] || "";
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    return String(payload?.aud || "");
  } catch {
    return "";
  }
}

/** Unwrap a Firestore REST Value object into plain JS. */
export function unwrapFirestoreValue(val: any): any {
  if (val == null || typeof val !== "object") return val;
  if ("nullValue" in val) return null;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("stringValue" in val) return String(val.stringValue);
  if ("timestampValue" in val) return String(val.timestampValue);
  if ("arrayValue" in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(unwrapFirestoreValue)
      : [];
  }
  if ("mapValue" in val) {
    return unwrapFirestoreFields(val.mapValue?.fields || {});
  }
  return val;
}

export function unwrapFirestoreFields(fields: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields || {})) {
    out[k] = unwrapFirestoreValue(v);
  }
  return out;
}

/** Wrap a plain JS value into a Firestore REST Value object. */
export function wrapFirestoreValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(wrapFirestoreValue) } };
  }
  if (typeof val === "object") {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = wrapFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

/** Read a Firestore document via REST using a staff ID token. Returns null on 404. */
export async function getFirestoreDoc(
  request: APIRequestContext,
  idToken: string,
  docPath: string
): Promise<Record<string, any> | null> {
  const projectId = decodeProjectId(idToken);
  if (!projectId) return null;
  const cleanPath = docPath.replace(/^\/+/, "");
  const res = await request.get(
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}`,
    { headers: { Authorization: `Bearer ${idToken}` } }
  );
  if (res.status() === 404) return null;
  if (res.status() !== 200) {
    throw new Error(`Firestore GET ${cleanPath} failed (${res.status()}): ${await res.text()}`);
  }
  const json = await res.json();
  return unwrapFirestoreFields(json.fields || {});
}

/** Create or overwrite a Firestore document via REST using an admin ID token. */
export async function setFirestoreDoc(
  request: APIRequestContext,
  idToken: string,
  docPath: string,
  data: Record<string, any>
): Promise<void> {
  const projectId = decodeProjectId(idToken);
  if (!projectId) throw new Error("Could not decode projectId from staff JWT");
  const cleanPath = docPath.replace(/^\/+/, "");
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = wrapFirestoreValue(v);
  }
  const res = await request.patch(
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}`,
    {
      headers: staffHeaders(idToken),
      data: { fields }
    }
  );
  if (res.status() !== 200) {
    throw new Error(`Firestore PATCH ${cleanPath} failed (${res.status()}): ${await res.text()}`);
  }
}

/** Delete a Firestore document via REST (best-effort, ignores 404). */
export async function deleteFirestoreDocSafe(
  request: APIRequestContext,
  idToken: string,
  docPath: string
): Promise<void> {
  const projectId = decodeProjectId(idToken);
  if (!projectId) return;
  const cleanPath = docPath.replace(/^\/+/, "");
  await request
    .delete(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}`,
      { headers: { Authorization: `Bearer ${idToken}` } }
    )
    .catch(() => undefined);
}

/** List documents in a Firestore collection/subcollection via REST. */
export async function listFirestoreCollection(
  request: APIRequestContext,
  idToken: string,
  collectionPath: string,
  pageSize = 100
): Promise<Array<{ id: string; data: Record<string, any> }>> {
  const projectId = decodeProjectId(idToken);
  if (!projectId) return [];
  const cleanPath = collectionPath.replace(/^\/+/, "");
  const res = await request.get(
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanPath}?pageSize=${pageSize}`,
    { headers: { Authorization: `Bearer ${idToken}` } }
  );
  if (res.status() !== 200) return [];
  const json = await res.json();
  return (json.documents || []).map((doc: any) => ({
    id: String(doc.name || "").split("/").pop() || "",
    data: unwrapFirestoreFields(doc.fields || {})
  }));
}

export type WalkinOptions = {
  bookingId?: string;
  roomId: string;
  rooms?: Array<{
    roomId: string;
    numAdults?: number;
    numChildren?: number;
    extraBedCount?: number;
  }>;
  checkIn: string;
  checkOut: string;
  guests?: number;
  numAdults?: number;
  numChildren?: number;
  extraBedCount?: number;
  status?: "confirmed" | "checked-in" | "pending";
  paymentMethod?: string;
  source?: string;
  totalPriceOverride?: number;
  promotionId?: string;
  discountType?: "senior" | "pwd" | "none";
  voucherCode?: string;
  tag?: string;
  extraBody?: Record<string, any>;
};

export async function createWalkinBooking(
  request: APIRequestContext,
  idToken: string,
  opts: WalkinOptions
): Promise<{ bookingId: string; body: any }> {
  const bookingId = opts.bookingId || randomId("pwBk");
  const tag = opts.tag || "qa";
  const payload: Record<string, any> = {
    bookingId,
    roomId: opts.roomId,
    ...(opts.rooms ? { rooms: opts.rooms } : {}),
    checkIn: opts.checkIn,
    checkOut: opts.checkOut,
    guests: opts.guests ?? 2,
    numAdults: opts.numAdults ?? opts.guests ?? 2,
    numChildren: opts.numChildren ?? 0,
    ...(opts.extraBedCount !== undefined ? { extraBedCount: opts.extraBedCount } : {}),
    guestDetails: {
      firstName: "QA",
      lastName: `Test ${tag}`,
      email: `qa.playwright+${tag}-${bookingId.slice(-6).toLowerCase()}@example.invalid`,
      phone: "09170000099"
    },
    paymentMethod: opts.paymentMethod ?? "pay-at-hotel",
    source: opts.source ?? "walk-in",
    status: opts.status ?? "confirmed",
    ...(opts.totalPriceOverride !== undefined ? { totalPriceOverride: opts.totalPriceOverride } : {}),
    ...(opts.promotionId ? { promotionId: opts.promotionId } : {}),
    ...(opts.discountType && opts.discountType !== "none" ? { discountType: opts.discountType } : {}),
    ...(opts.voucherCode ? { voucherCode: opts.voucherCode } : {}),
    ...(testRunId ? { testRunId } : {}),
    ...(opts.extraBody || {})
  };

  const res = await request.post(`${API_BASE}/api/bookings/create-walkin`, {
    headers: staffHeaders(idToken),
    data: payload
  });
  expect(res.status(), `create-walkin (${tag}) failed: ${await res.text()}`).toBe(200);
  const body = await res.json();
  return { bookingId: String(body?.data?.bookingId || bookingId), body };
}

export async function cancelBookingSafe(
  request: APIRequestContext,
  idToken: string,
  bookingId: string,
  scope: "room" | "reservation" = "room",
  reason = "Playwright QA cleanup"
): Promise<void> {
  if (!bookingId) return;
  await request
    .post(`${API_BASE}/api/bookings/cancel`, {
      headers: staffHeaders(idToken),
      data: { bookingId, reason, scope }
    })
    .catch(() => undefined);
}

export async function addBookingPayment(
  request: APIRequestContext,
  idToken: string,
  opts: { bookingId: string; paymentId?: string; amount: number; method?: string; reference?: string; notes?: string }
): Promise<any> {
  const res = await request.post(`${API_BASE}/api/bookings/add-payment`, {
    headers: staffHeaders(idToken),
    data: {
      bookingId: opts.bookingId,
      paymentId: opts.paymentId ?? randomId("pwPay"),
      amount: opts.amount,
      method: opts.method ?? "cash",
      transactionReference: opts.reference ?? `PW-REF-${Date.now().toString().slice(-6)}`,
      ...(opts.notes ? { notes: opts.notes } : {})
    }
  });
  expect(res.status(), `add-payment failed: ${await res.text()}`).toBe(200);
  return res.json();
}
