import { test as base, expect, type Page, type ConsoleMessage } from "@playwright/test";
import {
  ENV_CONFIG,
  QA_RUN_ID,
  adminIdentity,
  frontDeskIdentity,
  memberIdentity,
  type Identity
} from "./env";

/**
 * AI-BROWSER-QA (2026-10-23) — shared test fixtures.
 *
 * Two things every spec needs:
 *  1. A console/network watchdog. The scenario catalog requires recording
 *     console and network errors for each case, so they are captured
 *     automatically rather than remembered. `assertClean()` is opt-in per
 *     test because a few surfaces are EXPECTED to log (e.g. a deliberately
 *     invalid request).
 *  2. Auth helpers that skip — never silently pass — when the matching
 *     credential is not available.
 */

export type Watcher = {
  consoleErrors: string[];
  consoleWarnings: string[];
  pageErrors: string[];
  failedRequests: string[];
  httpErrors: string[];
  reset: () => void;
  summary: () => string;
};

export const test = base.extend<{ watcher: Watcher }>({
  watcher: async ({ page }, use) => {
    const watcher: Watcher = {
      consoleErrors: [],
      consoleWarnings: [],
      pageErrors: [],
      failedRequests: [],
      httpErrors: [],
      reset: () => {
        watcher.consoleErrors = [];
        watcher.consoleWarnings = [];
        watcher.pageErrors = [];
        watcher.failedRequests = [];
        watcher.httpErrors = [];
      },
      summary: () =>
        [
          `console errors: ${watcher.consoleErrors.length}`,
          `page errors: ${watcher.pageErrors.length}`,
          `failed requests: ${watcher.failedRequests.length}`,
          `http>=400: ${watcher.httpErrors.length}`
        ].join(" · ")
    };

    page.on("console", (m: ConsoleMessage) => {
      const text = m.text();
      if (m.type() === "error") watcher.consoleErrors.push(text.slice(0, 300));
      if (m.type() === "warning") watcher.consoleWarnings.push(text.slice(0, 300));
    });
    page.on("pageerror", (e) => watcher.pageErrors.push(String(e).slice(0, 300)));
    page.on("requestfailed", (r) => {
      const text = `${r.method()} ${r.url().slice(0, 160)} :: ${r.failure()?.errorText}`;
      // Cloudflare's challenge platform hosts are unreachable from some
      // networks; the widget degrades but the product still renders. The
      // failure is recorded, not hidden.
      watcher.failedRequests.push(text);
    });
    page.on("response", (r) => {
      if (r.status() >= 400) watcher.httpErrors.push(`${r.status()} ${r.url().slice(0, 180)}`);
    });

    await use(watcher);
  }
});

export { expect };

/** Skip with an explicit reason rather than passing silently. */
export function requireIdentity(kind: string, identity: Identity | null): Identity {
  if (!identity) {
    test.skip(true, `No credentials for the ${kind} QA identity — scenario not executed.`);
  }
  return identity as Identity;
}

/**
 * Staff sign-in on the ADMIN app.
 *
 * The Playwright `baseURL` is the GUEST origin (both projects target the
 * guest site), so the admin app must be addressed with its own absolute
 * URL — a relative "/login" would land on the guest site.
 */
export async function staffLogin(page: Page, identity: Identity) {
  await page.goto(`${ENV_CONFIG.adminBaseUrl}/login`, { waitUntil: "domcontentloaded" });
  const emailInput = page.locator('input[type="email"]');
  await expect(emailInput).toBeVisible({ timeout: 20_000 });
  await emailInput.fill(identity.email);
  await page.locator("#pwd").fill(identity.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((url) => !/\/login/i.test(url.pathname), { timeout: 45_000 });
  // Wait for the authenticated admin shell (role claim resolved) instead of a blind sleep.
  await expect(
    page.locator('[data-testid="brand-wordmark"], nav, main').first()
  ).toBeVisible({ timeout: 25_000 });
}

/** Open a path on the ADMIN app by absolute URL. */
export async function openAdmin(page: Page, path: string) {
  await page.goto(`${ENV_CONFIG.adminBaseUrl}${path}`, { waitUntil: "domcontentloaded" });
  await expect(
    page.locator('[data-testid="brand-wordmark"], main, h1, h2').first()
  ).toBeVisible({ timeout: 25_000 });
}

/** Guest sign-in on the rewards/account surface. */
export async function guestLogin(page: Page, identity: Identity) {
  await page.goto("/signin", { waitUntil: "domcontentloaded" });
  await page.locator('input[type="email"]').fill(identity.email);
  await page.locator('input[type="password"]').fill(identity.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/account|\/rewards|\/$/i, { timeout: 45_000 });
  await page.waitForTimeout(1200);
}

/**
 * The test-run id stamped onto every booking this pass creates. It makes
 * "every record I created" a Firestore query rather than a promise.
 */
export const testRunId = QA_RUN_ID;

/**
 * A future date pair far enough out that the room inventory is not
 * contended, used by the read-only availability assertions.
 */
export function futureStay(offsetDays = 30) {
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const start = new Date(Date.now() + offsetDays * 86400000);
  const end = new Date(Date.now() + (offsetDays + 1) * 86400000);
  return { checkIn: fmt(start), checkOut: fmt(end) };
}

/**
 * List vacant physical rooms for `[checkIn, checkOut)` by querying the
 * staff-readable Firestore `rooms` collection (project ID decoded from the
 * staff JWT `aud` claim — works on both staging and production) and filtering
 * out any room appearing in `GET /api/rooms/availability` `bookedRanges`.
 */
export async function listAvailableRooms(
  request: any,
  idToken: string,
  checkIn: string,
  checkOut: string
): Promise<Array<{ id: string; roomNumber: string; type: string }>> {
  const apiBase = ENV_CONFIG.guestBaseUrl.replace(/\/$/, "");
  // Decode Firebase project ID from the JWT payload (`aud` claim).
  let projectId = "";
  try {
    const payloadB64 = idToken.split(".")[1] || "";
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    projectId = String(payload?.aud || "");
  } catch {
    return [];
  }
  if (!projectId) return [];

  const [roomsRes, availRes, checkedInRes] = await Promise.all([
    request.get(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/rooms?pageSize=200`,
      { headers: { Authorization: `Bearer ${idToken}` } }
    ),
    request.get(`${apiBase}/api/rooms/availability?checkIn=${checkIn}&checkOut=${checkOut}`),
    request.post(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:runQuery`,
      {
        headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
        data: {
          structuredQuery: {
            from: [{ collectionId: "bookings" }],
            where: {
              fieldFilter: {
                field: { fieldPath: "status" },
                op: "EQUAL",
                value: { stringValue: "checked-in" }
              }
            }
          }
        }
      }
    )
  ]);
  if (roomsRes.status() !== 200 || availRes.status() !== 200) return [];

  const roomsJson = await roomsRes.json();
  const availJson = await availRes.json();
  const checkedInRows: any[] = checkedInRes.status() === 200 ? await checkedInRes.json() : [];
  const bookedRanges: Array<{ roomId?: string; checkIn?: string; checkOut?: string }> =
    availJson?.data?.bookedRanges ?? [];

  const busyRoomIds = new Set<string>();
  for (const row of checkedInRows) {
    const rid = row?.document?.fields?.roomId?.stringValue;
    if (rid) busyRoomIds.add(String(rid));
  }
  for (const r of bookedRanges) {
    if (!r.roomId || !r.checkIn || !r.checkOut) continue;
    // Overlap test: [r.checkIn, r.checkOut) overlaps [checkIn, checkOut)
    if (r.checkIn < checkOut && r.checkOut > checkIn) {
      busyRoomIds.add(String(r.roomId));
    }
  }

  const docs: any[] = roomsJson?.documents ?? [];
  const available: Array<{ id: string; roomNumber: string; type: string }> = [];
  for (const doc of docs) {
    const id = String(doc.name || "").split("/").pop() || "";
    if (!id || busyRoomIds.has(id)) continue;
    const fields = doc.fields || {};
    const status = fields.status?.stringValue || "available";
    if (status === "maintenance" || status === "blocked" || status === "occupied") continue;
    const roomNumber =
      fields.roomNumber?.stringValue ||
      fields.number?.stringValue ||
      String(fields.roomNumber?.integerValue || id);
    const type = fields.type?.stringValue || fields.roomType?.stringValue || "";
    available.push({ id, roomNumber, type });
  }

  return available.sort((a, b) => a.roomNumber.localeCompare(b.roomNumber));
}

export const ENV = ENV_CONFIG;
export const ADMIN = adminIdentity;
export const FRONT_DESK = frontDeskIdentity;
export const MEMBER = memberIdentity;
