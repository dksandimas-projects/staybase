import {
  calculateCashChange,
  doesStorePaymentMethodRequireReference,
  generateStoreOrderRef,
  getEffectiveStorePaymentMethods,
  getManilaDateInfo,
  MAX_STORE_PAYMENT_REFERENCE_LENGTH
} from "@spark-inn/shared";
import { adminDb } from "../lib/firebase-admin";
import { writeNotification } from "../lib/notifications";
import { sendStaffRefundReviewTrigger, sendStoreOrderTrigger } from "./email";
// Per ETR-23 (2026-11-19): the active-run resolver. Store orders
// created while a test run is active are tagged too — the admin
// app renders a TEST badge on store-order rows (and the run's
// cleanup manifest counts store orders by `testRunId`), but until
// now NO write path ever stamped the fields, so that badge could
// never appear and a test order survived the run's cleanup.
import { resolveActiveTestRun } from "./test-runs";

interface StoreOrderItemInput {
  itemId: string;
  quantity: number;
}

interface CreateStoreOrderBody {
  roomId: string;
  roomNumber: string;
  guestName: string;
  items: StoreOrderItemInput[];
  // Optional explicit booking link for staff-created orders so the
  // front desk always attaches the order to the exact stay it is
  // viewing (rather than an arbitrary active booking in the room).
  bookingId?: string;
  // Optional staff-only flag for non-booking counter / walk-in purchases.
  // Disallows `add-to-bill` (no room folio) and leaves `bookingId: null`.
  isWalkIn?: boolean;
  // Optional staff note (e.g. "counter purchase", "extra ice").
  notes?: string;
  // Per RPT-17 / F08 (2026-10-22): the intercom session capability
  // token the server issued to the guest in this room. It is the
  // guest's ONLY credential for `create-order` — the body fields
  // above are all attacker-controlled, so without this token any
  // caller who knew a room number could place a store order in that
  // guest's name. Staff requests carry a Firebase ID token instead
  // (the router sets `req.staff`) and do not need this field.
  sessionToken?: string;
  // `paymentMethod` is the open string key the admin configured
  // for the store — see `plan/features/SETTINGS.md §11 Store`.
  // Open string key from `settings/hotelConfig.paymentMethods[]`.
  // Store visibility is controlled by each method's `showInStore`
  // flag; the server validates the key against
  // `getEffectiveStorePaymentMethods(...)` inside the Firestore
  // transaction below.
  paymentMethod: string;
  paymentProofUrl?: string;
  paymentProofPath?: string;
}

interface CancelStoreOrderBody {
  orderId: string;
  roomNumber: string;
  orderRef: string;
  cancellationReason?: string;
}

interface StoreOrderStatusBody {
  orderId: string;
  roomNumber: string;
  orderRef: string;
}

interface ConfirmStoreOrderBody extends CancelStoreOrderBody {
  paymentReferenceNumber?: string;
}

interface DeliverStoreOrderBody {
  orderId: string;
  paymentConfirmed?: boolean;
  amountReceived?: number;
  paymentReferenceNumber?: string;
}

// Per H4 (hardening batch 2026-06-26): bounded lengths on
// every free-form string the store-order endpoints accept.
// A 100KB body used to land in the order doc as-is. Values
// mirror the booking-schema caps so the two surfaces
// stay consistent.
const MAX_GUEST_NAME_LENGTH = 120;
const MAX_NOTES_LENGTH = 500;
const MAX_ROOM_NUMBER_LENGTH = 12;
const MAX_ORDER_REF_LENGTH = 40;
const MAX_REASON_LENGTH = 500;
// Per RPT-17 / F08 (2026-10-22): the intercom capability token is
// 32 hex characters (128 bits). The cap mirrors the guest-message
// schema's `sessionToken` bound in `handlers/intercom.ts`.
const MAX_SESSION_TOKEN_LENGTH = 64;

// The deterministic document id of a direct-paid store order's tender.
// The delivery handler WRITES it; the staff status handler READS it to
// refuse a transition on an order whose money has already been
// collected. Both sides must name it the same way, so it lives here.
const STORE_TENDER_DOC_ID = "delivery-tender";

async function pushStoreOrderStatusToIntercom(params: {
  roomNumber?: string;
  bookingId?: string | null;
  orderRef?: string;
  status: "confirmed" | "out-for-delivery" | "delivered" | "cancelled";
  cancellationReason?: string;
}) {
  try {
    const roomNumber = String(params.roomNumber || "").trim();
    const orderRef = String(params.orderRef || "").trim();
    if (!roomNumber || roomNumber === "WALK-IN" || !orderRef) return;

    const intercomRef = adminDb.collection("intercoms").doc(roomNumber);
    if (typeof intercomRef?.get !== "function") return;
    const intercomSnap = await intercomRef.get();
    if (!intercomSnap?.exists) return;

    const intercomData = intercomSnap.data() || {};
    const sessionToken = String(intercomData.currentStayToken || "").trim();
    const stayId = String(intercomData.currentStayId || "").trim();
    if (!sessionToken || !stayId) return;
    if (params.bookingId && stayId !== String(params.bookingId)) return;

    const statusTextMap: Record<typeof params.status, string> = {
      confirmed: `Order ${orderRef} has been confirmed. The front desk is preparing your items.`,
      "out-for-delivery": `Order ${orderRef} is on the way to Room ${roomNumber}!`,
      delivered: `Order ${orderRef} has been delivered to Room ${roomNumber}. Enjoy!`,
      cancelled: params.cancellationReason
        ? `Order ${orderRef} was cancelled: ${params.cancellationReason}`
        : `Order ${orderRef} was cancelled by the front desk.`
    };

    const messagesCol = adminDb.collection("intercomSessions").doc(sessionToken).collection("messages");
    if (typeof messagesCol?.add !== "function") return;

    await messagesCol.add({
      sender: "front-desk",
      text: statusTextMap[params.status],
      roomNumber,
      currentStayId: stayId,
      isRead: false,
      isStoreOrder: true,
      isOrderStatusUpdate: true,
      isCancelledOrder: params.status === "cancelled",
      orderRef,
      orderStatus: params.status,
      timestamp: new Date()
    });
  } catch (err) {
    console.error("Failed to push store order status to intercom:", err);
  }
}

export async function handleDeliverStoreOrder(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const body = (req.body || {}) as DeliverStoreOrderBody;
  const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
  if (!orderId || orderId.length > 64) {
    return res.status(400).json({ success: false, error: "A valid store order ID is required." });
  }
  const providedRef = typeof body.paymentReferenceNumber === "string"
    ? body.paymentReferenceNumber.trim().slice(0, MAX_STORE_PAYMENT_REFERENCE_LENGTH)
    : "";

  try {
    let responseData: Record<string, unknown> = {};
    // Per CNE-01 (2026-11-19): whether THIS request performed the
    // delivery (as opposed to an idempotent replay of an order
    // that was already delivered). The delivered email must fire
    // ONCE, not on every retry.
    let justDelivered = false;
    let deliveredOrderSnapshot: Record<string, any> | null = null;
    await adminDb.runTransaction(async (transaction) => {
      const orderRef = adminDb.collection("storeOrders").doc(orderId);
      const hotelConfigRef = adminDb.collection("settings").doc("hotelConfig");
      const [orderDoc, hotelConfigDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(hotelConfigRef)
      ]);
      if (!orderDoc.exists) {
        throw new Error("ORDER_NOT_FOUND");
      }

      const order = orderDoc.data()!;
      if (order.status === "delivered") {
        responseData = {
          orderId,
          status: "delivered",
          tenderRecorded: order.paymentMethod !== "add-to-bill",
          isBilled: order.isBilled === true
        };
        return;
      }
      if (order.status !== "out-for-delivery") {
        throw new Error("ORDER_NOT_DELIVERABLE");
      }

      const totalAmount = Number(order.totalAmount);
      if (!Number.isFinite(totalAmount) || totalAmount < 0 || totalAmount > 1_000_000) {
        throw new Error("INVALID_ORDER_TOTAL");
      }

      const deliveredAt = new Date();
      const staffUid = req.staff?.uid || "staff";
      const isAddToBill = order.paymentMethod === "add-to-bill";
      const isCod = order.paymentMethod === "cod";
      const isDirectPaid = !isAddToBill;
      const configuredPaymentMethods = Array.isArray(hotelConfigDoc?.data?.()?.paymentMethods)
        ? hotelConfigDoc.data()!.paymentMethods
        : [];

      // Validate payment confirmation rules before writing
      let cashAmountReceived: number | null = null;
      let cashChangeAmount: number | null = null;
      let effectivePaymentReference = providedRef || String(order.paymentReferenceNumber || "").trim();

      if (isCod && totalAmount > 0) {
        const rawReceived = typeof body.amountReceived === "number"
          ? body.amountReceived
          : Number(body.amountReceived);
        const calc = calculateCashChange(totalAmount, rawReceived);
        if (body.paymentConfirmed !== true || !calc.valid) {
          throw new Error("COD_PAYMENT_REQUIRED");
        }
        cashAmountReceived = calc.amountReceived;
        cashChangeAmount = calc.changeAmount;
      } else if (!isAddToBill && !isCod && totalAmount > 0) {
        const requiresRef = doesStorePaymentMethodRequireReference(
          order.paymentMethod,
          configuredPaymentMethods
        );
        if (requiresRef && !effectivePaymentReference) {
          throw new Error("PAYMENT_REFERENCE_REQUIRED");
        }
      }

      // Auto-bill `add-to-bill` orders to the guest's room folio upon delivery
      const autoBillToFolio = isAddToBill && Boolean(order.bookingId);

      const orderUpdate: Record<string, unknown> = {
        status: "delivered",
        deliveredAt,
        updatedAt: deliveredAt,
        handledBy: staffUid
      };

      if (autoBillToFolio) {
        orderUpdate.isBilled = true;
        orderUpdate.billedAt = deliveredAt;
      }
      if (isCod && cashAmountReceived !== null && cashChangeAmount !== null) {
        orderUpdate.cashAmountReceived = cashAmountReceived;
        orderUpdate.cashChangeAmount = cashChangeAmount;
        orderUpdate.paymentConfirmedAt = deliveredAt;
        orderUpdate.paymentConfirmedBy = staffUid;
      }
      if (!isAddToBill && !isCod && effectivePaymentReference) {
        orderUpdate.paymentReferenceNumber = effectivePaymentReference;
        if (!order.paymentConfirmedAt) {
          orderUpdate.paymentConfirmedAt = deliveredAt;
          orderUpdate.paymentConfirmedBy = staffUid;
        }
      }

      transaction.update(orderRef, orderUpdate);
      justDelivered = true;
      deliveredOrderSnapshot = order;

      if (isDirectPaid) {
        // A deterministic document id makes retries idempotent. Store tenders
        // live under the order (not the linked booking), so they participate in
        // the collection-group reconciliation without reducing the room folio.
        const tenderRef = orderRef.collection("payments").doc(STORE_TENDER_DOC_ID);
        const tenderNote = isCod && cashAmountReceived !== null && cashChangeAmount !== null
          ? `Direct store payment for ${String(order.orderRef || orderId)} (Received: ${cashAmountReceived}, Change: ${cashChangeAmount})`.slice(0, 500)
          : `Direct store payment for ${String(order.orderRef || orderId)}`.slice(0, 500);

        transaction.set(tenderRef, {
          type: "payment",
          amount: totalAmount,
          method: isCod ? "cash" : String(order.paymentMethod || "unknown"),
          transactionReference: effectivePaymentReference || null,
          ...(isCod && cashAmountReceived !== null && cashChangeAmount !== null
            ? {
                amountReceived: cashAmountReceived,
                changeAmount: cashChangeAmount
              }
            : {}),
          note: tenderNote,
          reason: null,
          approvedBy: null,
          recordedBy: staffUid,
          recordedAt: deliveredAt,
          source: "store-order",
          sourceId: orderId,
          orderRef: String(order.orderRef || orderId),
          bookingId: order.bookingId || null,
          roomNumber: String(order.roomNumber || ""),
          guestName: String(order.guestName || "")
        });
      }

      responseData = {
        orderId,
        status: "delivered",
        tenderRecorded: isDirectPaid,
        isBilled: autoBillToFolio || order.isBilled === true,
        ...(isCod && cashAmountReceived !== null && cashChangeAmount !== null
          ? { cashAmountReceived, cashChangeAmount }
          : {}),
        ...(effectivePaymentReference ? { paymentReferenceNumber: effectivePaymentReference } : {})
      };
    });

    // Per CNE-01 (2026-11-19): the `store-order-delivered` email
    // NOW FIRES. The template + the subject + the route have
    // existed since the W4.4 batch, but NO code path ever sent
    // it — `handleDeliverStoreOrder` marked the order delivered
    // and returned. So "your order has arrived" was dead code.
    //
    // It is the ONE store-order email the client kept, and it
    // earns its place: the guest ordered from the in-room store,
    // the order lands on their folio, and "delivered" is the
    // last thing they need to know. The intermediate steps
    // (`placed` / `confirmed` / `out-for-delivery`) were cut —
    // the guest's Intercom panel shows those live.
    //
    // The guest's email comes from the LINKED BOOKING (the order
    // doc carries a `bookingId`), same lookup the other store
    // triggers used. Best-effort: a delivery notification must
    // never fail the delivery itself.
    try {
      const order = justDelivered && responseData.orderId
        ? (await adminDb.collection("storeOrders").doc(String(responseData.orderId)).get()).data()
        : null;
      let guestEmail = "";
      if (order?.bookingId) {
        const bookingDoc = await adminDb.collection("bookings").doc(order.bookingId).get();
        if (bookingDoc.exists) {
          guestEmail = String(bookingDoc.data()?.guestEmail || "");
        }
      }
      if (guestEmail && order) {
        await sendStoreOrderTrigger("store-order-delivered", {
          ...order,
          guestEmail,
          status: "delivered"
        });
      }
    } catch (emailErr) {
      console.error("Failed to send store-order-delivered email:", emailErr);
    }

    if (justDelivered && deliveredOrderSnapshot) {
      await pushStoreOrderStatusToIntercom({
        roomNumber: String((deliveredOrderSnapshot as any).roomNumber || ""),
        bookingId: (deliveredOrderSnapshot as any).bookingId || null,
        orderRef: String((deliveredOrderSnapshot as any).orderRef || orderId),
        status: "delivered"
      });
    }

    return res.status(200).json({ success: true, data: responseData });
  } catch (error: any) {
    const knownErrors: Record<string, { status: number; message: string }> = {
      ORDER_NOT_FOUND: { status: 404, message: "Store order was not found." },
      ORDER_NOT_DELIVERABLE: { status: 409, message: "Only an order out for delivery can be marked delivered." },
      INVALID_ORDER_TOTAL: { status: 409, message: "The store order total is invalid and cannot be recorded." },
      COD_PAYMENT_REQUIRED: { status: 400, message: "Please confirm cash payment was received and enter an amount at least equal to the order total." },
      PAYMENT_REFERENCE_REQUIRED: { status: 400, message: "A payment reference number is required to confirm this payment method." }
    };
    const mapped = knownErrors[error.message];
    if (!mapped) console.error("Store order delivery failed:", error);
    return res.status(mapped?.status || 500).json({
      success: false,
      error: mapped?.message || "Unable to mark the store order delivered."
    });
  }
}

// Per BF-42 (booking-flow audit 2026-06-26): the
// `getManilaDateInfo()` helper was duplicated in 5
// server-side files. The shared implementation lives in
// `shared/utils/bookingDates.ts` and is imported as
// `getManilaDateInfo` above. Local definition removed BF-42.

// Per RPT-17 / F08 (2026-10-22): the credential gate for
// `create-order`.
//
// ROOT CAUSE. A store order is a guest action with two costs: the
// hotel has to fulfil it, and it lands in that guest's folio. The
// create endpoint used to validate the request BODY only —
// `roomId`, `roomNumber`, `guestName` and `items` were all
// attacker-controlled — so any caller who knew a room number could
// place a minibar order in that guest's name.
//
// THE CREDENTIAL. The guest already holds one: the intercom session
// capability token the server issues at `POST /api/intercom/verify-guest`
// and stores on `intercoms/{roomNumber}.currentStayToken`. It is 32
// hex characters of `crypto.randomBytes(16)` (128 bits), it is stable
// for the duration of the stay, and it is regenerated whenever the
// stay changes — the same "unguessable share link" model the
// booking-lookup token uses, and the same credential
// `handleSendGuestMessage` already re-verifies.
//
// WHY THIS DOC. `intercoms/{roomNumber}` is the SERVER's own record
// of "which token belongs to which room + which stay". It is the
// authoritative token → room binding (the `intercomSessions/{token}`
// path holds the guest's THREAD, not the binding — the parent
// document is never written, so it cannot be the authority here).
// Reading it through the Admin SDK needs no Firestore-rules change.
//
// The staff path is unaffected: the front desk authenticates with a
// Firebase ID token (the router sets `req.staff`) and skips this
// check entirely.
type StoreOrderSessionCheck =
  | { ok: true; stayId: string }
  | { ok: false; status: number; error: string };

async function verifyStoreOrderSession(params: {
  roomNumber: string;
  sessionToken: string;
}): Promise<StoreOrderSessionCheck> {
  const { roomNumber, sessionToken } = params;

  const intercomSnap = await adminDb.collection("intercoms").doc(roomNumber).get();
  const intercom = intercomSnap.exists ? (intercomSnap.data() || {}) : {};
  const issuedToken = String(intercom.currentStayToken || "");
  const stayId = String(intercom.currentStayId || "");

  // A missing / unknown token and a token issued for ANOTHER room
  // are indistinguishable on purpose: the caller must not be able to
  // probe which tokens exist. Both are a rejected credential.
  if (!issuedToken || !stayId || issuedToken !== sessionToken) {
    return {
      ok: false,
      status: 403,
      error: "Your in-room session is not valid for this room. Please verify your stay again."
    };
  }

  return { ok: true, stayId };
}

export async function handleCreateStoreOrder(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const body = (req.body || {}) as CreateStoreOrderBody;

  // Per RPT-17 / F08 (2026-10-22): the credential gate. Staff (the
  // front desk) create with a Firebase ID token — the router sets
  // `req.staff`. Everyone else must present the intercom session
  // capability token for THIS room.
  const isStaffRequest = !!(req.staff && req.staff.uid);
  let sessionStayId: string | null = null;

  if (!isStaffRequest) {
    const sessionToken = typeof body.sessionToken === "string" ? body.sessionToken.trim() : "";
    // A missing credential is an AUTH failure, not a validation
    // error — the caller must be able to tell "you are not
    // authenticated" apart from "your order is malformed".
    if (!sessionToken || sessionToken.length > MAX_SESSION_TOKEN_LENGTH) {
      return res.status(401).json({
        success: false,
        error: "Your in-room session has expired. Please verify your stay again."
      });
    }
  }

  const isStaffWalkIn = isStaffRequest && body.isWalkIn === true;

  if (!body || !Array.isArray(body.items) || body.items.length === 0) {
    return res.status(400).json({ success: false, error: "Missing required store order fields." });
  }
  if (!isStaffWalkIn && (!body.roomId || !body.roomNumber || !body.guestName)) {
    return res.status(400).json({ success: false, error: "Missing required store order fields." });
  }
  if (isStaffWalkIn && body.paymentMethod === "add-to-bill") {
    return res.status(400).json({
      success: false,
      error: "Walk-in store orders cannot be billed to a room. Please choose another payment method."
    });
  }

  // Per H4 (hardening batch 2026-06-26): trim + cap every
  // free-form string up front so a 100KB body doesn't reach
  // the transaction. Trims happen before the length check
  // so leading/trailing whitespace doesn't count against
  // the cap.
  const roomId = isStaffWalkIn ? "walk-in" : String(body.roomId).trim();
  const roomNumber = isStaffWalkIn ? "WALK-IN" : String(body.roomNumber).trim();
  const guestName = isStaffWalkIn
    ? (String(body.guestName || "").trim() || "Walk-in Guest")
    : String(body.guestName).trim();
  const requestedBookingId = !isStaffWalkIn && isStaffRequest && typeof body.bookingId === "string"
    ? body.bookingId.trim().slice(0, 64)
    : "";
  const staffNotes = isStaffRequest && typeof body.notes === "string"
    ? body.notes.trim().slice(0, MAX_NOTES_LENGTH)
    : "";
  if (roomId.length === 0 || roomId.length > 64) {
    return res.status(400).json({ success: false, error: "Invalid room id." });
  }
  if (roomNumber.length === 0 || roomNumber.length > MAX_ROOM_NUMBER_LENGTH) {
    return res.status(400).json({ success: false, error: "Invalid room number." });
  }
  if (guestName.length === 0 || guestName.length > MAX_GUEST_NAME_LENGTH) {
    return res.status(400).json({ success: false, error: "Please share the guest's name (up to 120 characters)." });
  }

  // Per RPT-17 / F08 (2026-10-22): the guest's session capability
  // token must be the one the server issued for THIS room's current
  // stay. A token issued for another room, a token from a previous
  // stay, and an unknown token are all rejected here — the request
  // never reaches the transaction.
  if (!isStaffRequest) {
    const sessionToken = String(body.sessionToken).trim();
    const verified = await verifyStoreOrderSession({ roomNumber, sessionToken });
    if (!verified.ok) {
      return res.status(verified.status).json({ success: false, error: verified.error });
    }
    sessionStayId = verified.stayId;
  }

  if (typeof body.paymentMethod !== "string" || body.paymentMethod.length === 0) {
    return res.status(400).json({ success: false, error: "Invalid store payment method." });
  }

  const parsedItems = body.items.map((item) => ({
    itemId: String(item.itemId || "").trim(),
    quantity: Number(item.quantity)
  }));

  if (parsedItems.some((item) => !item.itemId || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99)) {
    return res.status(400).json({ success: false, error: "Invalid store order item quantity." });
  }

  // Per #110 (store toggle): any non-`cod`/non-`add-to-bill`
  // method is an "online" payment that requires a proof of
  // transfer screenshot. Mirrors the client-side check in
  // `IntercomPage.tsx → isOnlinePaymentMethod`. New uploads send a
  // private object path; `paymentProofUrl` remains legacy-only.
  // Either may be empty for `cod` / `add-to-bill` (we
  // coalesce to `""` when writing the order doc).
  const isOnlinePaymentMethod = body.paymentMethod !== "cod" && body.paymentMethod !== "add-to-bill";
  const expectedProofPrefix = `store-orders/${roomNumber}/payment-proof/`;
  const paymentProofPath = typeof body.paymentProofPath === "string" ? body.paymentProofPath.trim() : "";
  const proofFileName = paymentProofPath.slice(expectedProofPrefix.length);
  if (paymentProofPath && (!paymentProofPath.startsWith(expectedProofPrefix) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(proofFileName))) {
    return res.status(400).json({ success: false, error: "Invalid payment proof path." });
  }
  // Per PR-AUDIT-B7 (2026-10-20): `paymentProofPath` is prefix-validated
  // (above), but `paymentProofUrl` was written to the order doc
  // VERBATIM — while the admin renders that field as a link, so a
  // caller could plant an arbitrary URL in an order the desk is
  // looking at. The current guest client never sends `paymentProofUrl`
  // at all (it sends only the path — `IntercomPage.tsx`), so this
  // field is legacy-only on the write path. Validate it to a
  // Firebase Storage download URL under THIS room's proof folder and
  // drop it otherwise — an untrusted URL must never reach the desk.
  const rawPaymentProofUrl = typeof body.paymentProofUrl === "string" ? body.paymentProofUrl.trim() : "";
  const encodedProofPrefix = encodeURIComponent(expectedProofPrefix);
  const paymentProofUrl =
    rawPaymentProofUrl.startsWith("https://firebasestorage.googleapis.com/") &&
    rawPaymentProofUrl.includes(encodedProofPrefix)
      ? rawPaymentProofUrl
      : "";
  // Staff-authenticated counter orders verify direct payments in person,
  // so only guest self-service orders require an uploaded transfer proof.
  if (!isStaffRequest && isOnlinePaymentMethod && !paymentProofPath && !paymentProofUrl) {
    return res.status(400).json({ success: false, error: "Payment proof is required for this method." });
  }

  const normalizedItems = Array.from(
    parsedItems.reduce((itemsById, item) => {
      const current = itemsById.get(item.itemId) || 0;
      itemsById.set(item.itemId, current + item.quantity);
      return itemsById;
    }, new Map<string, number>())
  ).map(([itemId, quantity]) => ({ itemId, quantity }));

  try {
    let responseData: { orderId: string; orderRef: string; totalAmount: number; bookingId: string | null; items: any[] } | null = null;
    const { todayStr, manilaDate } = getManilaDateInfo();

    // Per ETR-23 (2026-11-19): resolve the active run OUTSIDE the
    // transaction (FOL-03 — a transaction body must not read after
    // it writes; this read is not part of the transaction at all).
    const activeTestRun = await resolveActiveTestRun();

    await adminDb.runTransaction(async (transaction) => {
      const storeConfigRef = adminDb.collection("settings").doc("storeConfig");
      const storeConfigDoc = await transaction.get(storeConfigRef);
      const storeConfig = storeConfigDoc.exists ? storeConfigDoc.data()! : { isEnabled: true, paymentMethods: [] };

      if (storeConfig.isEnabled === false) {
        throw new Error("STORE_DISABLED");
      }

      // Store payment methods now come from the single Payment
      // Methods list (`settings/hotelConfig.paymentMethods[]`).
      // Reading `hotelConfig` inside the transaction keeps the
      // allowlist in sync with any concurrent admin edits.
      const hotelConfigRef = adminDb.collection("settings").doc("hotelConfig");
      const hotelConfigDoc = await transaction.get(hotelConfigRef);
      const hotelConfigData = hotelConfigDoc.exists ? hotelConfigDoc.data() : null;
      const paymentMethods = Array.isArray(hotelConfigData?.paymentMethods)
        ? hotelConfigData.paymentMethods
        : [];
      const effectiveMethods = getEffectiveStorePaymentMethods(paymentMethods);
      const effectiveSet = new Set<string>(effectiveMethods.map((m) => m.method));
      if (!effectiveSet.has(body.paymentMethod)) {
        throw new Error("PAYMENT_METHOD_DISABLED");
      }

      const itemRefs = normalizedItems.map((item) => adminDb.collection("storeItems").doc(item.itemId));
      const itemDocs = await Promise.all(itemRefs.map((itemRef) => transaction.get(itemRef)));

      const orderItems = itemDocs.map((itemDoc, index) => {
        if (!itemDoc.exists) {
          throw new Error("ITEM_NOT_FOUND");
        }

        const data = itemDoc.data()!;
        if (data.isActive === false) {
          throw new Error("ITEM_INACTIVE");
        }

        const requested = normalizedItems[index];
        const stock = data.stock ?? null;
        if (stock !== null && stock < requested.quantity) {
          throw new Error("INSUFFICIENT_STOCK");
        }

        return {
          itemId: itemDoc.id,
          name: data.name || "Store item",
          price: Number(data.price || 0),
          quantity: requested.quantity
        };
      });

      // Per RPT-17 / F08 (2026-10-22): the guest's order is bound to
      // the stay their session token was issued for — NOT to "any
      // active booking that happens to carry this room number"
      // (a room can hold a future booking for the next guest, and
      // the room-scoped query returns an arbitrary one of them).
      // Staff requests keep the room-scoped lookup: the desk is
      // placing the order on the guest's behalf.
      //
      // Per FOL-03: this is a READ, so it stays above the writes.
      let bookingId: string | null = null;
      if (isStaffWalkIn) {
        bookingId = null;
      } else if (sessionStayId) {
        const staySnap = await transaction.get(adminDb.collection("bookings").doc(sessionStayId));
        if (!staySnap.exists) {
          throw new Error("NO_ACTIVE_BOOKING");
        }
        const stay = staySnap.data() || {};
        const stayRoom = String(stay.roomNumber || "").trim();
        const stayStatus = String(stay.status || "");
        if (stayRoom !== roomNumber || (stayStatus !== "confirmed" && stayStatus !== "checked-in")) {
          throw new Error("NO_ACTIVE_BOOKING");
        }
        bookingId = staySnap.id;
      } else if (requestedBookingId) {
        const staySnap = await transaction.get(adminDb.collection("bookings").doc(requestedBookingId));
        if (!staySnap.exists) {
          throw new Error("NO_ACTIVE_BOOKING");
        }
        const stay = staySnap.data() || {};
        const stayRoom = String(stay.roomNumber || "").trim();
        const stayStatus = String(stay.status || "");
        if (stayRoom !== roomNumber || stayStatus === "cancelled") {
          throw new Error("NO_ACTIVE_BOOKING");
        }
        bookingId = staySnap.id;
      } else {
        const activeBookingQuery = adminDb.collection("bookings")
          .where("roomNumber", "==", roomNumber)
          .where("status", "in", ["confirmed", "checked-in"])
          .limit(1);
        const activeBookingSnapshot = await transaction.get(activeBookingQuery);
        if (!activeBookingSnapshot.empty) {
          bookingId = activeBookingSnapshot.docs[0].id;
        }
      }

      if (!isStaffWalkIn && !bookingId) {
        throw new Error("NO_ACTIVE_BOOKING");
      }

      const counterRef = adminDb.collection("counters").doc(`store-orders-${todayStr}`);
      const counterDoc = await transaction.get(counterRef);
      const sequence = counterDoc.exists ? (counterDoc.data()?.count || 0) + 1 : 1;
      if (counterDoc.exists) {
        transaction.update(counterRef, { count: sequence });
      } else {
        transaction.set(counterRef, { count: sequence });
      }

      const orderRef = generateStoreOrderRef(manilaDate, sequence);
      const totalAmount = orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
      const orderDocRef = adminDb.collection("storeOrders").doc();

      transaction.set(orderDocRef, {
        orderRef,
        roomId,
        roomNumber,
        bookingId,
        guestName,
        items: orderItems,
        totalAmount,
        paymentMethod: body.paymentMethod,
        paymentProofUrl: paymentProofUrl || "",
        paymentProofPath: paymentProofPath || "",
        status: "placed",
        stockRestoredAt: null,
        stockDecrementedAt: null,
        isBilled: false,
        billedAt: null,
        cancellationReason: "",
        handledBy: isStaffRequest ? String(req.staff?.uid || "") : "",
        notes: staffNotes,
        // Per ETR-23 (2026-11-19): the test-run stamp. Present only
        // while a run is active — a missing flag means "live data"
        // (ETR-08's live-by-default rule still holds for every order
        // created outside a run).
        ...(activeTestRun
          ? {
              isTestData: true,
              testRunId: activeTestRun.id,
              testRunName: activeTestRun.name,
              testRunEnvironment: activeTestRun.environment
            }
          : {}),
        createdAt: new Date(),
        updatedAt: new Date()
      });

      responseData = {
        orderId: orderDocRef.id,
        orderRef,
        totalAmount,
        bookingId,
        items: orderItems
      };
    });

    // Per CNE-01 (2026-11-19): NO `store-order-placed` email.
    // The client asked to cut the guest's store-order notifications:
    // the guest PLACED the order on screen, and the Intercom panel
    // shows a live order tracker (placed → confirmed → out for
    // delivery → delivered, with an ETA) that the guest is already
    // looking at. The email duplicated both — and its own copy said
    // so ("Watch the Intercom chat for status updates").
    //
    // `store-order-delivered` (a bug — it never fired — now fixed)
    // and `store-order-cancelled` (money) remain.
    if (responseData) {

      // Per Phase 12 — Notification Center (decision #120):
      // persist a `notifications` doc for the bell panel so
      // the front desk sees the store order in the persistent
      // log. Deep-links to /store-management via entityId.
      //
      // Per NC-01 (post-ship review 2026-07-15): awaited
      // so Vercel does not freeze the instance after
      // `res.json()` and drop the doc. Safe — the helper
      // never throws.
      await writeNotification({
        type: "store-order",
        title: `New store order — ${responseData.orderRef} (Room ${roomNumber})`,
        entityType: "storeOrder",
        entityId: responseData.orderId,
        roomNumber,
        bookingRef: null
      });
    }

    if (justDelivered && deliveredOrderSnapshot) {
      await pushStoreOrderStatusToIntercom({
        roomNumber: String((deliveredOrderSnapshot as any).roomNumber || ""),
        bookingId: (deliveredOrderSnapshot as any).bookingId || null,
        orderRef: String((deliveredOrderSnapshot as any).orderRef || orderId),
        status: "delivered"
      });
    }

    return res.status(200).json({ success: true, data: responseData });
  } catch (error: any) {
    console.error("Store order creation failed:", error);
    const knownErrors: Record<string, { status: number; message: string }> = {
      STORE_DISABLED: { status: 403, message: "The in-room store is currently unavailable." },
      PAYMENT_METHOD_DISABLED: { status: 400, message: "That payment method is currently unavailable." },
      ITEM_NOT_FOUND: { status: 404, message: "One of the selected items is no longer available." },
      ITEM_INACTIVE: { status: 409, message: "One of the selected items is no longer available." },
      INSUFFICIENT_STOCK: { status: 409, message: "One of the selected items no longer has enough stock." },
      NO_ACTIVE_BOOKING: {
        // Per H4: the in-room store requires an active
        // reservation. Return 403 (not 404) so the client
        // distinguishes "no booking" from "stock error".
        status: 403,
        message: "Store orders require an active reservation in this room."
      }
    };
    const mapped = knownErrors[error.message];
    return res.status(mapped?.status || 500).json({
      success: false,
      error: mapped?.message || "Unable to place store order. Please try again."
    });
  }
}

// Per DECISIONS-FEATURES.md #80 + plan/features/STORE-MANAGEMENT.md:67:
// stock decrement happens on order confirmation, not on order
// creation. This is the missing half of the create-then-confirm
// split. The cancel handler at line ~427 checks `stockDecrementedAt`
// before restoring — that check has always been there; what was
// missing is the matching confirm-side write that SETS
// `stockDecrementedAt`. Without this handler, stock is never
// decremented and an order can be "confirmed" without any
// inventory change.
//
// STR-01 (2026-08-14, found during the audit pass that followed
// RPT-05 + EXB-12.1 + VOU-01): the spec promised this handler but
// it was never built. The handler composes with the cancel
// handler's `!stockRestoredAt && stockDecrementedAt` guard —
// confirm writes `stockDecrementedAt`, cancel reads it.
//
// Behavior:
//   1. Staff-authenticated (the deliver-order endpoint is the
//      same shape; the desk confirms orders as part of the
//      placed → confirmed → out-for-delivery → delivered flow).
//   2. Reads the order + each storeItems doc in one transaction
//      (FOL-03 reads-before-writes rule).
//   3. Idempotent: if `stockDecrementedAt` is already set, return
//      success without decrementing again. This handles the
//      "desk double-clicks Confirm" race + the "confirm-order is
//      retried after a Vercel freeze" case.
//   4. For each item with `stock !== null && stock !== undefined`
//      (skipping unlimited inventory items), decrements
//      `stock` by `item.quantity`. Throws `OUT_OF_STOCK` if any
//      decrement would push stock below 0 — the transaction
//      aborts, the desk sees the error, no partial decrement.
//   5. Sets `status: "confirmed"`, `stockDecrementedAt: now`,
//      `handledBy: req.staff?.uid`, `updatedAt: now` on the
//      order doc.
//   6. Best-effort email (mirrors the deliver-order flow).
export async function handleConfirmStoreOrder(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const body = (req.body || {}) as ConfirmStoreOrderBody;
  if (!body || !body.orderId || !body.roomNumber || !body.orderRef) {
    return res.status(400).json({ success: false, error: "Missing required confirmation fields." });
  }
  const providedRef = typeof body.paymentReferenceNumber === "string"
    ? body.paymentReferenceNumber.trim().slice(0, MAX_STORE_PAYMENT_REFERENCE_LENGTH)
    : "";

  // Per H4 (hardening batch 2026-06-26): trim + cap
  // every free-form string before the transaction. Same
  // trim/cap pattern as handleCancelStoreOrder.
  const orderId = String(body.orderId).trim();
  const roomNumber = String(body.roomNumber).trim();
  const orderRef = String(body.orderRef).trim();
  if (orderId.length === 0 || orderId.length > 64) {
    return res.status(400).json({ success: false, error: "Invalid order id." });
  }
  if (roomNumber.length === 0 || roomNumber.length > MAX_ROOM_NUMBER_LENGTH) {
    return res.status(400).json({ success: false, error: "Invalid room number." });
  }
  if (orderRef.length === 0 || orderRef.length > MAX_ORDER_REF_LENGTH) {
    return res.status(400).json({ success: false, error: "Invalid order reference." });
  }

  // Per STR-01: confirm is a staff operation. The
  // router wraps this in `authenticateStaff`; the
  // handler reads `req.staff?.uid` for `handledBy`.
  const staffUid = String(req.staff?.uid || "staff");

  try {
    let confirmedOrder: any = null;
    let justConfirmed = false;
    await adminDb.runTransaction(async (transaction) => {
      const orderRefDoc = adminDb.collection("storeOrders").doc(orderId);
      const hotelConfigRef = adminDb.collection("settings").doc("hotelConfig");
      const orderDoc = await transaction.get(orderRefDoc);
      const hotelConfigDoc = await transaction.get(hotelConfigRef);
      if (!orderDoc.exists) {
        throw new Error("ORDER_NOT_FOUND");
      }

      const orderData = orderDoc.data()!;
      if (String(orderData.roomNumber || "").trim() !== roomNumber) {
        throw new Error("ORDER_ROOM_MISMATCH");
      }
      if (String(orderData.orderRef || "").trim() !== orderRef) {
        throw new Error("ORDER_REF_MISMATCH");
      }
      if (orderData.status !== "placed") {
        throw new Error("ORDER_NOT_CONFIRMABLE");
      }

      // Idempotency: if the operator double-clicks
      // Confirm, the second call returns success
      // without decrementing again. Also covers the
      // Vercel-freeze retry case where the first call
      // committed but the response didn't reach the
      // client.
      if (orderData.stockDecrementedAt) {
        confirmedOrder = orderData;
        return;
      }

      const configuredPaymentMethods = Array.isArray(hotelConfigDoc?.data?.()?.paymentMethods)
        ? hotelConfigDoc.data()!.paymentMethods
        : [];
      const effectiveRef = providedRef || String(orderData.paymentReferenceNumber || "").trim();
      const totalAmount = Number(orderData.totalAmount || 0);
      if (
        totalAmount > 0 &&
        doesStorePaymentMethodRequireReference(orderData.paymentMethod, configuredPaymentMethods) &&
        !effectiveRef
      ) {
        throw new Error("PAYMENT_REFERENCE_REQUIRED");
      }

      // Per FOL-03 reads-before-writes: read the order
      // + every storeItem doc BEFORE any writes. The
      // stock decrement + the order-doc writes go in
      // one contiguous write block after the reads.
      const orderItems = Array.isArray(orderData.items) ? orderData.items : [];
      const itemRefs = orderItems.map((item: any) => adminDb.collection("storeItems").doc(item.itemId));
      const itemDocs = await Promise.all(itemRefs.map((itemRef) => transaction.get(itemRef)));

      for (let index = 0; index < orderItems.length; index++) {
        const item = orderItems[index];
        const itemDoc = itemDocs[index];
        if (!itemDoc.exists) continue;
        const itemData = itemDoc.data()!;
        // Skip unlimited stock items (stock: null).
        if (itemData.stock === null || itemData.stock === undefined) continue;
        const currentStock = Number(itemData.stock || 0);
        const requestedQuantity = Number(item.quantity || 0);
        const newStock = currentStock - requestedQuantity;
        // Race-safety: a concurrent order between stock
        // check + decrement could push stock negative.
        // Throw to abort the transaction (no partial
        // decrement lands) so the desk never confirms
        // an order the inventory can't fill.
        if (newStock < 0) {
          throw new Error("OUT_OF_STOCK");
        }
        transaction.update(itemRefs[index], {
          stock: newStock,
          updatedAt: new Date()
        });
      }

      transaction.update(orderRefDoc, {
        status: "confirmed",
        stockDecrementedAt: new Date(),
        handledBy: staffUid,
        updatedAt: new Date(),
        ...(effectiveRef
          ? {
              paymentReferenceNumber: effectiveRef,
              paymentConfirmedAt: new Date(),
              paymentConfirmedBy: staffUid
            }
          : {})
      });

      confirmedOrder = { ...orderData, status: "confirmed", stockDecrementedAt: new Date() };
      justConfirmed = true;
    });

    if (justConfirmed && confirmedOrder) {
      await pushStoreOrderStatusToIntercom({
        roomNumber: String(confirmedOrder.roomNumber || roomNumber),
        bookingId: confirmedOrder.bookingId || null,
        orderRef: String(confirmedOrder.orderRef || orderRef),
        status: "confirmed"
      });
    }

    // Per CNE-01 (2026-11-19): NO `store-order-confirmed` email.
    // The guest's Intercom panel shows the same confirmation as a
    // live tracker step, and the client asked to cut the guest's
    // store-order notifications. The desk's own bell notification
    // (below) is unchanged.

    return res.status(200).json({
      success: true,
      data: {
        orderId,
        status: "confirmed",
        idempotentReplay: confirmedOrder ? !confirmedOrder.stockDecrementedAt || false : false
      }
    });
  } catch (error: any) {
    const code = error.message || "UNKNOWN_ERROR";
    const statusMap: Record<string, number> = {
      ORDER_NOT_FOUND: 404,
      ORDER_ROOM_MISMATCH: 403,
      ORDER_REF_MISMATCH: 403,
      ORDER_NOT_CONFIRMABLE: 400,
      OUT_OF_STOCK: 409,
      PAYMENT_REFERENCE_REQUIRED: 400
    };
    // Per QA §3.7 (2026-10-26): the desk used to be shown the raw code
    // ("OUT_OF_STOCK") because this endpoint was never reached — the
    // admin app did the confirm client-side and failed silently. Now
    // that the desk goes through the server, the message has to read
    // like a sentence. The machine-readable code rides along in `code`.
    const messageMap: Record<string, string> = {
      ORDER_NOT_FOUND: "Store order was not found.",
      ORDER_ROOM_MISMATCH: "This order does not belong to this room.",
      ORDER_REF_MISMATCH: "This order reference does not match.",
      ORDER_NOT_CONFIRMABLE: "This order cannot be confirmed from where it is now.",
      OUT_OF_STOCK: "One of the selected items no longer has enough stock.",
      PAYMENT_REFERENCE_REQUIRED: "A payment reference number is required to confirm this order."
    };
    const status = statusMap[code] || 500;
    return res.status(status).json({
      success: false,
      error: messageMap[code] || "Unable to confirm the store order.",
      code
    });
  }
}

export async function handleCancelStoreOrder(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const body = (req.body || {}) as CancelStoreOrderBody;
  if (!body || !body.orderId || !body.roomNumber || !body.orderRef) {
    return res.status(400).json({ success: false, error: "Missing required cancellation fields." });
  }

  // Per H4 (hardening batch 2026-06-26): trim + cap
  // every free-form string before the transaction. The
  // room-number + order-ref comparison below used to
  // fail silently on trailing whitespace — a legitimate
  // copy-paste bug, but also a way for a bot to
  // distinguish "no match" from "match" via timing.
  const orderId = String(body.orderId).trim();
  const roomNumber = String(body.roomNumber).trim();
  const orderRef = String(body.orderRef).trim();
  const cancellationReason = typeof body.cancellationReason === "string"
    ? body.cancellationReason.trim().slice(0, MAX_REASON_LENGTH)
    : "";
  if (orderId.length === 0 || orderId.length > 64) {
    return res.status(400).json({ success: false, error: "Invalid order id." });
  }
  if (roomNumber.length === 0 || roomNumber.length > MAX_ROOM_NUMBER_LENGTH) {
    return res.status(400).json({ success: false, error: "Invalid room number." });
  }
  if (orderRef.length === 0 || orderRef.length > MAX_ORDER_REF_LENGTH) {
    return res.status(400).json({ success: false, error: "Invalid order reference." });
  }

  try {
    let cancelledOrder: any = null;
    await adminDb.runTransaction(async (transaction) => {
      const orderRefDoc = adminDb.collection("storeOrders").doc(orderId);
      const orderDoc = await transaction.get(orderRefDoc);
      if (!orderDoc.exists) {
        throw new Error("ORDER_NOT_FOUND");
      }

      const orderData = orderDoc.data()!;
      if (String(orderData.roomNumber || "").trim() !== roomNumber) {
        throw new Error("ORDER_ROOM_MISMATCH");
      }
      if (String(orderData.orderRef || "").trim() !== orderRef) {
        throw new Error("ORDER_REF_MISMATCH");
      }
      if (orderData.status !== "placed") {
        throw new Error("ORDER_NOT_CANCELLABLE");
      }

      const orderItems = Array.isArray(orderData.items) ? orderData.items : [];
      const itemRefs = orderItems.map((item: any) => adminDb.collection("storeItems").doc(item.itemId));
      const itemDocs = await Promise.all(itemRefs.map((itemRef) => transaction.get(itemRef)));

      if (!orderData.stockRestoredAt && orderData.stockDecrementedAt) {
        orderItems.forEach((item: any, index: number) => {
          const itemDoc = itemDocs[index];
          if (!itemDoc.exists) return;
          const itemData = itemDoc.data()!;
          if (itemData.stock !== null && itemData.stock !== undefined) {
            transaction.update(itemRefs[index], {
              stock: Number(itemData.stock || 0) + Number(item.quantity || 0),
              updatedAt: new Date()
            });
          }
        });
      }

      transaction.update(orderRefDoc, {
        status: "cancelled",
        // Per H4: prefer the (now-capped) `cancellationReason`
        // collected at the top of the handler, falling back to
        // the default message if the guest supplied nothing.
        cancellationReason: cancellationReason || "Guest cancelled from intercom",
        stockRestoredAt: new Date(),
        updatedAt: new Date()
      });

      // Capture the order snapshot for the post-transaction
      // email. The guest's email is looked up from the active
      // booking (if any) — see post-transaction block below.
      cancelledOrder = orderData;
    });

    // Per W4.4 / decision #104: fire the cancelled email. We
    // re-read the order to get the latest status (cancelled) +
    // the cancellation reason.
    if (cancelledOrder) {
      try {
        let guestEmail = "";
        if (cancelledOrder.bookingId) {
          const bookingDoc = await adminDb.collection("bookings").doc(cancelledOrder.bookingId).get();
          if (bookingDoc.exists) {
            guestEmail = String(bookingDoc.data()?.guestEmail || "");
          }
        }
        if (guestEmail) {
          // Per H4 (hardening batch 2026-06-26): the
          // previous code queried `cancelledOrder.orderRef`
          // as the doc id, which is wrong — that's the
          // human-readable ref (e.g. `SO-20260615-001`),
          // not the Firestore doc id (`body.orderId`).
          // The query returned `exists: false` and the
          // email used the stale snapshot. The fix binds
          // the re-read to `orderId`.
          const freshDoc = await adminDb.collection("storeOrders").doc(orderId).get();
          const fresh = freshDoc.exists ? freshDoc.data() : cancelledOrder;
          await sendStoreOrderTrigger("store-order-cancelled", {
            orderRef: fresh.orderRef,
            orderId,
            roomNumber,
            guestEmail,
            guestName: fresh.guestName,
            items: fresh.items,
            totalAmount: fresh.totalAmount,
            paymentMethod: fresh.paymentMethod,
            status: "cancelled",
            cancellationReason: cancellationReason || "Guest cancelled from intercom"
          });
        }

        // Per CRL-04 (2026-08-02): a paid GCash store order
        // was cancelled — the guest has already sent money
        // via GCash, and the cancellation alone does not
        // issue a refund. The guest email mentions that
        // the front desk will reach out, but the staff
        // also need a dedicated, queue-able alert so the
        // refund review has an owner. COD (`paymentMethod
        // === "cod"`) and Add-to-Bill orders do not need
        // a refund review: the money has either not been
        // collected yet (COD) or rolls into the booking
        // folio (Add-to-Bill, settled at checkout).
        const freshDoc = await adminDb.collection("storeOrders").doc(orderId).get();
        const fresh = freshDoc.exists ? freshDoc.data() : cancelledOrder;
        if (fresh && fresh.paymentMethod === "gcash" && fresh.paymentProofUrl) {
          try {
            await sendStaffRefundReviewTrigger({
              orderRef: fresh.orderRef,
              orderId,
              roomNumber,
              guestName: fresh.guestName,
              totalAmount: fresh.totalAmount,
              paymentMethod: fresh.paymentMethod,
              paymentProofUrl: fresh.paymentProofUrl,
              cancellationReason: cancellationReason || "Guest cancelled from intercom",
              bookingId: fresh.bookingId || null
            });
          } catch (staffEmailErr) {
            // Best-effort: the staff alert is a queue item,
            // not a payment. A failure here does not block
            // the cancellation; the order's audit row is
            // the canonical record.
            console.error("Failed to send staff refund-review alert:", staffEmailErr);
          }
        }
      } catch (emailErr) {
        console.error("Failed to send store-order-cancelled email:", emailErr);
      }
    }

    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error("Store order cancellation failed:", error);
    const knownErrors: Record<string, { status: number; message: string }> = {
      ORDER_NOT_FOUND: { status: 404, message: "Store order was not found." },
      ORDER_ROOM_MISMATCH: { status: 403, message: "This order does not belong to this room." },
      ORDER_REF_MISMATCH: { status: 403, message: "This order reference does not match." },
      ORDER_NOT_CANCELLABLE: { status: 409, message: "This order can no longer be cancelled from the guest page." }
    };
    const mapped = knownErrors[error.message];
    return res.status(mapped?.status || 500).json({
      success: false,
      error: mapped?.message || "Unable to cancel store order. Please contact the front desk."
    });
  }
}

// ---------------------------------------------------------------------------
// Per QA §3.7 (2026-10-26): the STAFF store-order state machine.
//
// The desk's order actions used to be a raw client-side Firestore write
// (`updateDoc` on `storeOrders/{orderId}` in the admin app), so the
// state machine existed only as UI BUTTONS — nothing enforced it. Any
// staff client could write any status onto any order, including
// cancelling an order that had already been DELIVERED, whose
// direct-payment tender had been recorded. The result is a cancelled
// order holding a cash tender: money collected against a void order,
// and a reconciliation delta that never closes.
//
// This handler owns the two staff transitions the desk performs that
// were never server-owned:
//
//   out-for-delivery   from `confirmed`
//   cancelled          from `placed` / `confirmed` / `out-for-delivery`
//
// `confirmed` stays on `handleConfirmStoreOrder` (it owns the stock
// decrement), `delivered` on `handleDeliverStoreOrder` (it owns the
// tender), and the GUEST's own cancel on `handleCancelStoreOrder` —
// one implementation per rule, no duplicated stock arithmetic.
//
// THE TENDER GUARD. A direct-paid order's tender is written at
// delivery, under `storeOrders/{id}/payments/delivery-tender`. If that
// document exists the money has already been collected, so the order
// can no longer be voided — it can only be REFUNDED, which is a
// different instrument (`POST /api/bookings/add-refund`). Every
// transition below refuses a tendered order.
//
// FOL-03: every read completes before any write.
// ---------------------------------------------------------------------------
export async function handleStaffStoreOrderStatus(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const body = (req.body || {}) as {
    orderId?: string;
    status?: string;
    cancellationReason?: string;
  };
  const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
  if (!orderId || orderId.length > 64) {
    return res.status(400).json({ success: false, error: "A valid store order ID is required." });
  }

  const targetStatus = typeof body.status === "string" ? body.status.trim() : "";
  if (!["out-for-delivery", "cancelled"].includes(targetStatus)) {
    return res.status(400).json({ success: false, error: "That store order status is not supported here." });
  }
  const cancellationReason = typeof body.cancellationReason === "string"
    ? body.cancellationReason.trim().slice(0, MAX_REASON_LENGTH)
    : "";

  const staffUid = String(req.staff?.uid || "staff");

  try {
    let transitioned: any = null;
    await adminDb.runTransaction(async (transaction) => {
      const orderRef = adminDb.collection("storeOrders").doc(orderId);
      const orderDoc = await transaction.get(orderRef);
      if (!orderDoc.exists) {
        throw new Error("ORDER_NOT_FOUND");
      }
      const order = orderDoc.data()!;

      // THE TENDER GUARD — the money has already been collected, so
      // the order can no longer be voided.
      const tenderDoc = await transaction.get(orderRef.collection("payments").doc(STORE_TENDER_DOC_ID));
      if (tenderDoc.exists) {
        throw new Error("ORDER_ALREADY_PAID");
      }

      const from = String(order.status || "");
      const allowedFrom = targetStatus === "out-for-delivery"
        ? ["confirmed"]
        : ["placed", "confirmed", "out-for-delivery"];
      if (!allowedFrom.includes(from)) {
        throw new Error("ORDER_TRANSITION_NOT_ALLOWED");
      }

      const orderItems = Array.isArray(order.items) ? order.items : [];

      if (targetStatus === "out-for-delivery") {
        transaction.update(orderRef, {
          status: targetStatus,
          updatedAt: new Date(),
          handledBy: staffUid
        });
        transitioned = { ...order, status: targetStatus };
        return;
      }

      // targetStatus === "cancelled"
      //
      // Restore the stock exactly once. The decrement happened at
      // confirmation, so a `placed` order that was never confirmed has
      // nothing to give back.
      if (!order.stockRestoredAt && order.stockDecrementedAt && orderItems.length > 0) {
        const itemRefs = orderItems.map((item: any) => adminDb.collection("storeItems").doc(item.itemId));
        const itemDocs = await Promise.all(itemRefs.map((itemRef) => transaction.get(itemRef)));
        for (let index = 0; index < orderItems.length; index++) {
          const itemDoc = itemDocs[index];
          if (!itemDoc.exists) continue;
          const itemData = itemDoc.data()!;
          // Unlimited stock items (stock: null) were never decremented.
          if (itemData.stock === null || itemData.stock === undefined) continue;
          transaction.update(itemRefs[index], {
            stock: Number(itemData.stock || 0) + Number(orderItems[index].quantity || 0),
            updatedAt: new Date()
          });
        }
      }

      transaction.update(orderRef, {
        status: targetStatus,
        cancellationReason: cancellationReason || "Cancelled by the front desk",
        stockRestoredAt: new Date(),
        updatedAt: new Date(),
        handledBy: staffUid
      });
      transitioned = { ...order, status: targetStatus, cancellationReason };
    });

    if (transitioned) {
      try {
        let guestEmail = "";
        if (transitioned.bookingId) {
          const bookingDoc = await adminDb.collection("bookings").doc(transitioned.bookingId).get();
          if (bookingDoc.exists) {
            guestEmail = String(bookingDoc.data()?.guestEmail || "");
          }
        }

        if (targetStatus === "cancelled") {
          await sendStoreOrderTrigger("store-order-cancelled", {
            orderRef: transitioned.orderRef,
            orderId,
            roomNumber: transitioned.roomNumber,
            guestEmail,
            guestName: transitioned.guestName,
            items: transitioned.items,
            totalAmount: transitioned.totalAmount,
            paymentMethod: transitioned.paymentMethod,
            status: "cancelled",
            cancellationReason: cancellationReason || "Cancelled by the front desk"
          });

          // Per CRL-04 (2026-08-02): a paid GCash order that is
          // cancelled needs a REFUND REVIEW with an owner — the guest
          // has already sent the money, and a cancellation alone does
          // not issue a refund. The guest's own cancel path fires this
          // trigger; the DESK's cancel path did not, because it was a
          // client-side Firestore write that never reached the server.
          if (transitioned.paymentMethod === "gcash" && transitioned.paymentProofUrl) {
            try {
              await sendStaffRefundReviewTrigger({
                orderRef: transitioned.orderRef,
                orderId,
                roomNumber: transitioned.roomNumber,
                guestName: transitioned.guestName,
                totalAmount: transitioned.totalAmount,
                paymentMethod: transitioned.paymentMethod,
                paymentProofUrl: transitioned.paymentProofUrl,
                cancellationReason: cancellationReason || "Cancelled by the front desk",
                bookingId: transitioned.bookingId || null
              });
            } catch (staffEmailErr) {
              console.error("Failed to send staff refund-review alert:", staffEmailErr);
            }
          }
        }
        // Per CNE-01 (2026-11-19): NO `store-order-out-for-delivery`
        // email — the client asked to cut the guest's store-order
        // notifications. The guest's Intercom panel shows the same
        // "on its way" step in the live tracker (with the ETA),
        // which is where the guest is already looking. The
        // `store-order-delivered` + `store-order-cancelled` emails
        // remain.
      } catch (emailErr) {
        console.error("Failed to send store order status email:", emailErr);
      }
    }

    if (transitioned) {
      await pushStoreOrderStatusToIntercom({
        roomNumber: String(transitioned.roomNumber || ""),
        bookingId: transitioned.bookingId || null,
        orderRef: String(transitioned.orderRef || orderId),
        status: targetStatus as "out-for-delivery" | "cancelled",
        cancellationReason: targetStatus === "cancelled"
          ? (cancellationReason || "Cancelled by the front desk")
          : undefined
      });
    }

    return res.status(200).json({ success: true, data: { orderId, status: targetStatus } });
  } catch (error: any) {
    const knownErrors: Record<string, { status: number; message: string }> = {
      ORDER_NOT_FOUND: { status: 404, message: "Store order was not found." },
      ORDER_ALREADY_PAID: {
        status: 409,
        message: "This order has already been paid and delivered, so its status can no longer be changed. Record a refund instead."
      },
      ORDER_TRANSITION_NOT_ALLOWED: {
        status: 409,
        message: "This order cannot move to that status from where it is now."
      }
    };
    const mapped = knownErrors[error.message];
    if (!mapped) console.error("Store order status update failed:", error);
    return res.status(mapped?.status || 500).json({
      success: false,
      error: mapped?.message || "Unable to update the store order."
    });
  }
}

export async function handleGetStoreOrderStatus(req: any, res: any) {  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const body = (req.body || {}) as StoreOrderStatusBody;
  if (!body || !body.orderId || !body.roomNumber || !body.orderRef) {
    return res.status(400).json({ success: false, error: "Missing required order status fields." });
  }

  // Per H4 (hardening batch 2026-06-26): same trim + cap
  // pattern as the cancel handler so a 100KB body or a
  // trailing-space room number doesn't reach Firestore.
  const orderId = String(body.orderId).trim();
  const roomNumber = String(body.roomNumber).trim();
  const orderRef = String(body.orderRef).trim();
  if (orderId.length === 0 || orderId.length > 64) {
    return res.status(400).json({ success: false, error: "Invalid order id." });
  }
  if (roomNumber.length === 0 || roomNumber.length > MAX_ROOM_NUMBER_LENGTH) {
    return res.status(400).json({ success: false, error: "Invalid room number." });
  }
  if (orderRef.length === 0 || orderRef.length > MAX_ORDER_REF_LENGTH) {
    return res.status(400).json({ success: false, error: "Invalid order reference." });
  }

  try {
    const orderDoc = await adminDb.collection("storeOrders").doc(orderId).get();
    if (!orderDoc.exists) {
      return res.status(404).json({ success: false, error: "Store order was not found." });
    }

    const orderData = orderDoc.data()!;
    if (String(orderData.roomNumber || "").trim() !== roomNumber || String(orderData.orderRef || "").trim() !== orderRef) {
      return res.status(403).json({ success: false, error: "This order does not belong to this room." });
    }

    return res.status(200).json({
      success: true,
      data: {
        status: orderData.status || "placed",
        updatedAt: orderData.updatedAt?.toDate ? orderData.updatedAt.toDate().toISOString() : null
      }
    });
  } catch (error) {
    console.error("Store order status lookup failed:", error);
    return res.status(500).json({ success: false, error: "Unable to refresh store order status." });
  }
}
