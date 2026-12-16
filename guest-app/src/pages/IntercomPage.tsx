import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useParams, useNavigate, useLocation, Link } from "react-router-dom";
import {
  Send, Phone, ShoppingBag, MessageSquare, Plus, Minus, Trash2, X,
  ChevronRight, PhoneOff, Mic, MicOff, AlertCircle, Sparkles,
  Upload, Info, Check, Loader2, Search, ArrowUpDown
} from "lucide-react";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where
} from "firebase/firestore";
import { ref, uploadBytes } from "firebase/storage";
import config from "@config";
import { db, storage } from "../firebase/config";
import { formatPrice } from "../utils/format";
import { PrimaryButton } from "../components/PrimaryButton";
// Per decision #320 (2026-11-19): the payment-method QR tile —
// full-size view + download.
import { PaymentQrCode } from "../components/PaymentQrCode";
import { GhostButton } from "../components/GhostButton";
// Per decision #342 (2026-11-23): the Spark Essentials item photo —
// the grid crop is the thumbnail, tapping it opens the full photo.
import { StoreItemImage } from "../components/StoreItemImage";
import { ActiveOrderWidget, type GuestActiveOrder } from "../components/ActiveOrderWidget";
import { OrderSuccessModal } from "../components/OrderSuccessModal";
import { ChatOrderTrackerBar } from "../components/ChatOrderTrackerBar";
import { getOrderStatusMeta, type GuestOrderStatus } from "../utils/storeOrderStatus";
import { getEffectiveStorePaymentMethods, resolveHotelContact, resolveInRoomChatTabSurface, everyInRoomFeatureIsOff as everyInRoomFeatureIsOffResolver, type EffectiveStorePaymentMethod, type HotelContact } from "@spark-inn/shared";
import { fetchPublicHotelConfig } from "../hooks/usePublicHotelConfig";
import { resolveIntercomTab, withIntercomTab, resolveIntercomLandingTab, type IntercomTab } from "../utils/intercomTab";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ACCEPTED_UPLOAD_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const rtcConfiguration: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

// Interfaces
interface Message {
  id: string;
  sender: "guest" | "front-desk";
  text: string;
  timestamp: string;
  isRead?: boolean;
  isQuickRequest?: boolean;
  isStoreOrder?: boolean;
  isOrderStatusUpdate?: boolean;
  orderRef?: string;
  orderStatus?: GuestOrderStatus;
  isEarlyCheckInRequest?: boolean;
  isCancelledOrder?: boolean;
}

interface StoreItem {
  id: string;
  name: string;
  category: StoreCategory;
  description: string;
  price: number;
  stock: number | null; // null represents unlimited
  imageUrl: string;
}

// GSD-01: store item categories are owned by the admin catalog
// (SettingsPage → Store). The guest client mirrors the same 5-value
// union with a stable label map so chip text stays consistent with
// what staff see when editing items. Legacy/missing values fall
// back to "other" (see `normalizeStoreCategory` in
// `admin-app/src/context/AdminContext.tsx` for the matching
// server-side normalization).
type StoreCategory = "drinks" | "snacks" | "toiletries" | "rentals" | "other";

type GuestStoreSortOption = "featured" | "price-asc" | "price-desc" | "name-asc" | "name-desc";

const GUEST_STORE_SORT_OPTIONS: readonly { value: GuestStoreSortOption; label: string }[] = [
  { value: "featured", label: "Featured" },
  { value: "price-asc", label: "Price: Low to High" },
  { value: "price-desc", label: "Price: High to Low" },
  { value: "name-asc", label: "Name (A–Z)" },
  { value: "name-desc", label: "Name (Z–A)" }
];

const STORE_CATEGORY_VALUES: readonly StoreCategory[] = [
  "drinks",
  "snacks",
  "toiletries",
  "rentals",
  "other"
] as const;

const STORE_CATEGORY_LABELS: Record<StoreCategory, string> = {
  drinks: "Drinks",
  snacks: "Snacks",
  toiletries: "Toiletries",
  rentals: "Rentals",
  other: "Other"
};

const STORE_CATEGORY_LABEL_ORDER: readonly StoreCategory[] = [
  "drinks",
  "snacks",
  "toiletries",
  "rentals",
  "other"
] as const;

function normalizeStoreCategory(value: unknown): StoreCategory {
  return STORE_CATEGORY_VALUES.includes(value as StoreCategory)
    ? (value as StoreCategory)
    : "other";
}

interface CartItem {
  item: StoreItem;
  quantity: number;
}

// The store payment method key — see `EffectiveStorePaymentMethod`
// (re-exported from `@spark-inn/shared`) for the full union
// shape. The key is owned by Settings → Payment Methods and can be
// any configured store-visible method (`cod`, `add-to-bill`,
// `gcash`, `maya`, etc.). The type stays `string` so the
// order-create API can accept any configured key.
type StorePaymentMethod = string;

// Renamed for clarity — used to render the per-method payment
// details panel (QR + account info + screenshot upload) for any
// non-`cod`/non-`add-to-bill` method. The legacy 3-key
// `StorePaymentMethodConfig` interface is preserved as an alias
// for backwards compat with the rest of the file.
type StorePaymentMethodConfig = EffectiveStorePaymentMethod;

type ActiveOrder = GuestActiveOrder & { isSynthetic?: boolean };

/**
 * Per IFS-01 (2026-11-20, decision #318): the fallback card the guest
 * gets when the in-room CHAT is switched off.
 *
 * The guest is not left with a dead panel — they get one calm screen
 * with the ONE next step that still works. WHICH next step depends on
 * the VOICE CALL switch (decision #335, owner-specified 2026-11-21):
 *
 *   call ON  → the in-app intercom call ("Call Desk"). The phone is
 *              NOT offered alongside it — the two are mutually
 *              exclusive.
 *   call OFF → the phone ("Call Front Desk" + the number).
 *
 * The card mirrors the existing "this room is not checked in" screen so
 * the two unavailable states look like the same family.
 */
function IntercomUnavailableCard({ phone, title, message, icon, onCallDesk }: {
  phone: string;
  title: string;
  message: string;
  icon?: React.ReactNode;
  /**
   * Per IFS-01 follow-up (2026-11-21, decision #335): when the hotel
   * switched the CHAT off but the VOICE CALL is still on, the in-room
   * call is the guest's next step — so the card's action is the "Call
   * Desk" button (the one in the middle). WITHOUT this prop the card is
   * the phone-only fallback, which is what a hotel with BOTH switches
   * off must show.
   *
   * The two affordances are MUTUALLY EXCLUSIVE (owner-specified
   * 2026-11-21): "Call Desk" via the intercom while the voice call is
   * on, "Call Front Desk" via the phone only while it is off. A guest
   * is never offered both.
   */
  onCallDesk?: () => void;
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-6 py-10 text-center">
      <div className="mx-auto h-12 w-12 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center">
        {icon || <MessageSquare size={24} />}
      </div>
      <h2 className="mt-4 font-heading text-xl lowercase text-gray-950">{title}</h2>
      <p className="mt-2 text-sm leading-relaxed text-gray-600 max-w-xs">{message}</p>
      {/*
       * Per IFS-01 follow-up (decision #335): the in-room call is offered
       * whenever the hotel left it ON — the guest's next step is the
       * call, not the phone.
       */}
      {onCallDesk && (
        <button
          type="button"
          onClick={onCallDesk}
          className="mt-5 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-primary px-5 text-sm font-bold text-white shadow-sm transition hover:bg-primary-dark active:scale-[0.98]"
        >
          <Phone size={16} />
          Call Desk
        </button>
      )}
      {/*
       * The PHONE line renders ONLY when there is no in-room call to
       * offer (owner-specified 2026-11-21): "Call Front Desk" via the
       * phone belongs to the voice-call-OFF world. While the intercom
       * call is on, the guest is offered the intercom call — never both.
       * The guest is still never left with a dead panel: when the call
       * is off, this link IS the next step (FRONTEND.md §UX Philosophy:
       * "Every error has a next step").
       */}
      {!onCallDesk && (
        <>
          <a
            href={`tel:${phone}`}
            className="mt-5 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-primary px-5 text-sm font-bold text-white"
          >
            <Phone size={16} />
            Call Front Desk
          </a>
          {phone && (
            <p className="mt-3 text-xs text-gray-500">
              {phone}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function IntercomPage() {
  const { roomId } = useParams<{ roomId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const shopScrollRef = useRef<HTMLDivElement>(null);

  // Guest Identity States
  const [guestName, setGuestName] = useState<string>("");
  const [showNamePrompt, setShowNamePrompt] = useState<boolean>(true);
  const [nameInput, setNameInput] = useState<string>("");
  const [currentStayId, setCurrentStayId] = useState<string>("");
  // Per PR-AUDIT-B3 (2026-10-20): the capability token issued by
  // `/api/intercom/verify-guest`. It is part of the Firestore path
  // the guest's thread lives at (`intercomSessions/{sessionToken}`),
  // so it is the guest's only credential for reading their own
  // conversation. The server issues it; the guest never chooses it.
  const [sessionToken, setSessionToken] = useState<string>("");
  const [isVerifyingGuest, setIsVerifyingGuest] = useState<boolean>(false);
  const [verificationError, setVerificationError] = useState<string>("");

  // Navigation Tab State
  //
  // Per the QR deep link (2026-11-21): the Spark Essentials QR encodes
  // `/intercom/{roomId}?tab=shop` (see `plan/features/QR-MANAGEMENT.md`),
  // so a guest who scans a "scan to order" card must land on the STORE
  // tab — the panel used to always open on Chat, which sent the guest
  // to the wrong surface for that card. The chat QR encodes no param,
  // so it still opens on Chat.
  //
  // The param is read ONCE (the initial state) and the URL is kept in
  // sync when the guest switches tabs, so a refresh — or a shared link
  // — preserves the surface the guest is actually on.
  const [activeTab, setActiveTab] = useState<IntercomTab>(() =>
    resolveIntercomTab(location.search)
  );

  // Per IFS-01 follow-up (2026-11-21, decision #336): the panel must
  // LAND on the shop when the hotel switched the CHAT off but left the
  // store on — the chat QR must not open on the "chat is unavailable"
  // card. The landing is ONE-SHOT: it is decided once, when the public
  // config arrives, and it is NOT a standing redirect. A guest who taps
  // "Chat Support" stays on Chat.
  //
  // `guestChoseTabRef` — the guest picked a tab by hand; the landing
  // must never fight them.
  // `landingAppliedRef` — the landing already happened.
  const guestChoseTabRef = useRef<boolean>(false);
  const landingAppliedRef = useRef<boolean>(false);

  const handleTabChange = useCallback((tab: IntercomTab, source: "guest" | "system" = "system") => {
    if (source === "guest") {
      guestChoseTabRef.current = true;
    }
    setActiveTab(tab);
    // `replace` keeps the tab switch out of the history stack — the
    // guest's Back button still leaves the intercom, it does not walk
    // backwards through their own tab clicks.
    navigate(
      {
        pathname: location.pathname,
        search: withIntercomTab(window.location.search, tab)
      },
      { replace: true }
    );
  }, [location.pathname, navigate]);

  // Chat States
  const INITIAL_MESSAGE_LIMIT = 50;
  const LOAD_MORE_STEP = 30;

  const [messages, setMessages] = useState<Message[]>([]);
  const [allMessagesLoaded, setAllMessagesLoaded] = useState(false);
  const [messageLimit, setMessageLimit] = useState(INITIAL_MESSAGE_LIMIT);
  const [storeItems, setStoreItems] = useState<StoreItem[]>([]);
  const [typedMessage, setTypedMessage] = useState<string>("");
  const [isRoomLoading, setIsRoomLoading] = useState<boolean>(true);
  const [isValidRoom, setIsValidRoom] = useState<boolean>(false);
  const [roomAccessError, setRoomAccessError] = useState<"invalid" | "vacant" | "">("");
  const [roomNumber, setRoomNumber] = useState<string>(roomId || "");
  const [quickRequests, setQuickRequests] = useState<string[]>([]);
  // Per HC-01 (decision #328): the front-desk phone the panel shows
  // comes from the RUNTIME hotel config, with the deploy-time config
  // as the fallback.
  const [hotelContact, setHotelContact] = useState<HotelContact>(() =>
    resolveHotelContact(null, config)
  );
  const [isStoreEnabled, setIsStoreEnabled] = useState<boolean>(true);
  // Per IFS-01 (2026-11-20, decision #318): the hotel-wide in-room
  // feature switches, projected through `GET /api/public/hotel-config`.
  //
  // `intercomChatEnabled === false` → the chat surface is replaced by
  // a phone-only fallback card (the store tab keeps working — it has
  // its own master switch).
  // `intercomCallsEnabled === false` → the "Call Desk" button is
  // hidden and the call handler refuses to start.
  //
  // Both default to ON: only an explicit `false` in the settings
  // document turns a feature off, so a hotel is never left without a
  // guest service because a field is missing.
  const [intercomChatEnabled, setIntercomChatEnabled] = useState<boolean>(true);
  const [intercomCallsEnabled, setIntercomCallsEnabled] = useState<boolean>(true);
  const [isOffline, setIsOffline] = useState<boolean>(!navigator.onLine);
  const [messageError, setMessageError] = useState<string>("");
  const [storeError, setStoreError] = useState<string>("");
  const [unreadFromFrontDesk, setUnreadFromFrontDesk] = useState(0);

  // Cart & Shop States
  const [cart, setCart] = useState<CartItem[]>([]);
  const [showCartDrawer, setShowCartDrawer] = useState<boolean>(false);
  const [checkoutStep, setCheckoutStep] = useState<"cart" | "payment">("cart");
  const [paymentMethod, setPaymentMethod] = useState<StorePaymentMethod>("cod");
  const [storePaymentMethods, setStorePaymentMethods] = useState<StorePaymentMethodConfig[]>([
    { method: "cod", label: "Cash on Delivery", isEnabled: true, source: "payment" },
    { method: "add-to-bill", label: "Room Bill", isEnabled: true, source: "payment" },
    { method: "gcash", label: "GCash Wallet", isEnabled: true, source: "payment" }
  ]);

  // GSD-01 (Store Catalog Discovery) — search + category filter
  // state. Lives at the IntercomPage scope (not inside the Shop
  // sub-tree) so it survives Shop/Chat/cart/checkout view
  // switches, and is independent from the `cart` state so adding
  // or removing items never clears the active filter.
  const [storeSearch, setStoreSearch] = useState<string>("");
  const [storeCategoryFilter, setStoreCategoryFilter] = useState<StoreCategory | "all">("all");
  const [storeInStockOnly, setStoreInStockOnly] = useState<boolean>(false);
  const [storeSort, setStoreSort] = useState<GuestStoreSortOption>("featured");

  // GSD-01: client-side filter + sort derived from the existing
  // real-time item snapshot — typing and category changes issue no
  // additional Firestore reads. Search matches name + description,
  // trimmed and case-insensitive; combined with the category chip
  // and in-stock toggle via AND. Default "featured" sort groups
  // in-stock items (alphabetical) before out-of-stock items.
  const filteredStoreItems = useMemo(() => {
    const normalizedQuery = storeSearch.trim().toLowerCase();
    const isInStock = (item: StoreItem) => item.stock === null || item.stock > 0;
    const filtered = storeItems.filter((item) => {
      if (storeCategoryFilter !== "all" && item.category !== storeCategoryFilter) {
        return false;
      }
      if (storeInStockOnly && !isInStock(item)) {
        return false;
      }
      if (normalizedQuery.length > 0) {
        const haystack = `${item.name} ${item.description}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) {
          return false;
        }
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (storeSort === "price-asc") {
        return a.price - b.price || a.name.localeCompare(b.name);
      }
      if (storeSort === "price-desc") {
        return b.price - a.price || a.name.localeCompare(b.name);
      }
      if (storeSort === "name-asc") {
        return a.name.localeCompare(b.name);
      }
      if (storeSort === "name-desc") {
        return b.name.localeCompare(a.name);
      }
      const aInStock = isInStock(a);
      const bInStock = isInStock(b);
      if (aInStock !== bInStock) {
        return aInStock ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
  }, [storeItems, storeSearch, storeCategoryFilter, storeInStockOnly, storeSort]);

  // GSD-01: only render category chips for categories that
  // actually exist in the live store catalog. Order follows
  // STORE_CATEGORY_LABEL_ORDER so the chip rail stays stable
  // (All → Drinks → Snacks → Toiletries → Rentals → Other).
  const representedStoreCategories = useMemo<StoreCategory[]>(() => {
    const present = new Set<StoreCategory>();
    for (const item of storeItems) {
      present.add(item.category);
    }
    return STORE_CATEGORY_LABEL_ORDER.filter((category) => present.has(category));
  }, [storeItems]);

  const hasActiveStoreFilters = storeSearch.trim().length > 0 || storeCategoryFilter !== "all" || storeInStockOnly;

  const clearStoreFilters = () => {
    setStoreSearch("");
    setStoreCategoryFilter("all");
    setStoreInStockOnly(false);
  };
  
  // Payment proof screenshot state — used for any non-`cod` /
  // non-`add-to-bill` method (GCash, Maya, PayPal, etc.). The state
  // variables keep the legacy `gcash*` prefix for backwards
  // compat with the checkout submit handler and the per-method
  // panel; the field is just used generically now.
  const [gcashFile, setGcashFile] = useState<File | null>(null);
  const [gcashPreview, setGcashPreview] = useState<string | null>(null);
  const [isUploadingProof, setIsUploadingProof] = useState<boolean>(false);

  // Active Order Tracker (Multi-order) & Success Modal States
  const [activeOrders, setActiveOrders] = useState<ActiveOrder[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string>("");
  const [lastSubmittedOrder, setLastSubmittedOrder] = useState<ActiveOrder | null>(null);
  const [showOrderSuccessModal, setShowOrderSuccessModal] = useState<boolean>(false);
  const [isCancellingOrder, setIsCancellingOrder] = useState<boolean>(false);

  const selectedActiveOrder = useMemo(() => {
    if (activeOrders.length === 0) return null;
    return activeOrders.find((o) => o.orderId === selectedOrderId) || activeOrders[0];
  }, [activeOrders, selectedOrderId]);

  const activeOrdersStorageKey = roomNumber && currentStayId
    ? `intercomActiveOrders:${roomNumber}:${currentStayId}`
    : "";
  const legacySingleOrderStorageKey = roomNumber && currentStayId
    ? `intercomActiveOrder:${roomNumber}:${currentStayId}`
    : "";

  // Restore active orders for this stay across page reloads (with legacy single-order migration)
  useEffect(() => {
    if (!activeOrdersStorageKey) return;
    try {
      const savedList = localStorage.getItem(activeOrdersStorageKey);
      if (savedList) {
        const parsed = JSON.parse(savedList);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter(
            (entry): entry is ActiveOrder =>
              Boolean(entry && typeof entry.orderId === "string" && typeof entry.orderRef === "string")
          );
          if (valid.length > 0) {
            setActiveOrders((current) => (current.length > 0 ? current : valid));
            return;
          }
        }
      }
      if (legacySingleOrderStorageKey) {
        const legacySaved = localStorage.getItem(legacySingleOrderStorageKey);
        if (legacySaved) {
          const parsed = JSON.parse(legacySaved) as Partial<ActiveOrder>;
          if (parsed && typeof parsed.orderId === "string" && typeof parsed.orderRef === "string") {
            setActiveOrders((current) => (current.length > 0 ? current : [parsed as ActiveOrder]));
            localStorage.removeItem(legacySingleOrderStorageKey);
          }
        }
      }
    } catch {
      localStorage.removeItem(activeOrdersStorageKey);
    }
  }, [activeOrdersStorageKey, legacySingleOrderStorageKey]);

  // Persist active orders whenever non-empty so a refresh doesn't drop them
  useEffect(() => {
    if (!activeOrdersStorageKey) return;
    const persistable = activeOrders.filter((o) => !o.isSynthetic && o.orderId !== o.orderRef);
    if (persistable.length === 0) return;
    try {
      localStorage.setItem(activeOrdersStorageKey, JSON.stringify(persistable));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, [activeOrders, activeOrdersStorageKey]);

  // Map orderRef -> live status from both activeOrders and real-time chat status updates
  const orderStatusByRef = useMemo(() => {
    const map = new Map<string, GuestOrderStatus>();
    for (const msg of messages) {
      if (msg.orderRef && msg.orderStatus) {
        map.set(msg.orderRef, msg.orderStatus);
      } else if (msg.orderRef && msg.isStoreOrder && !map.has(msg.orderRef)) {
        map.set(msg.orderRef, "placed");
      }
    }
    for (const order of activeOrders) {
      if (order.orderRef && !order.isSynthetic) {
        map.set(order.orderRef, order.status);
      }
    }
    return map;
  }, [messages, activeOrders]);

  // Voice Call States
  const [callState, setCallState] = useState<"idle" | "requesting" | "ringing" | "connected" | "ended">("idle");
  const [callTimer, setCallTimer] = useState<number>(0);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [callError, setCallError] = useState<string>("");
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null);
  const guestPeerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const guestMediaStreamRef = useRef<MediaStream | null>(null);
  const guestRemoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const guestAudioContextRef = useRef<AudioContext | null>(null);
  const ringbackIntervalRef = useRef<any>(null);
  const callUnsubscribeRef = useRef<(() => void) | null>(null);
  const iceUnsubscribeRef = useRef<(() => void) | null>(null);
  const callTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processedIceIdsRef = useRef<Set<string>>(new Set());
  const pendingIceCandidatesRef = useRef<RTCIceCandidate[]>([]);

  const playGuestRingbackTone = () => {
    try {
      if (!guestAudioContextRef.current) {
        guestAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      const ctx = guestAudioContextRef.current;
      if (ctx.state === "suspended") {
        void ctx.resume();
      }

      const now = ctx.currentTime;
      const frequencies = [440, 480];
      const duration = 1.5;

      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(0, now);
      gainNode.gain.linearRampToValueAtTime(0.06, now + 0.05);
      gainNode.gain.setValueAtTime(0.06, now + duration - 0.1);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      const oscs = frequencies.map((freq) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now);
        osc.connect(gainNode);
        return osc;
      });

      gainNode.connect(ctx.destination);

      oscs.forEach((osc) => {
        osc.start(now);
        osc.stop(now + duration);
      });
    } catch (e) {
      console.warn("Failed to play guest ringback tone:", e);
    }
  };

  const stopGuestCallResources = () => {
    callUnsubscribeRef.current?.();
    callUnsubscribeRef.current = null;
    iceUnsubscribeRef.current?.();
    iceUnsubscribeRef.current = null;
    if (callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
    processedIceIdsRef.current.clear();
    pendingIceCandidatesRef.current = [];
    guestPeerConnectionRef.current?.close();
    guestPeerConnectionRef.current = null;
    guestMediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    guestMediaStreamRef.current = null;
    if (guestRemoteAudioRef.current) {
      guestRemoteAudioRef.current.pause();
      guestRemoteAudioRef.current.srcObject = null;
      guestRemoteAudioRef.current = null;
    }
    if (ringbackIntervalRef.current) {
      clearInterval(ringbackIntervalRef.current);
      ringbackIntervalRef.current = null;
    }
  };

  // Init logic
  useEffect(() => {
    setGuestName("");
    setNameInput("");
    setCurrentStayId("");
    setVerificationError("");
    setRoomAccessError("");
    setShowNamePrompt(true);
  }, [roomId]);

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    let isMounted = true;

    async function loadRoomAndSettings() {
      if (!roomId) {
        setIsRoomLoading(false);
        setIsValidRoom(false);
        setRoomAccessError("invalid");
        return;
      }

      const normalizedRoomParam = (() => {
        try {
          return decodeURIComponent(roomId).trim();
        } catch {
          return roomId.trim();
        }
      })();
      if (!normalizedRoomParam) {
        setIsRoomLoading(false);
        setIsValidRoom(false);
        setRoomAccessError("invalid");
        return;
      }

      setIsRoomLoading(true);
      try {
        let resolvedRoomNumber = normalizedRoomParam;
        let resolvedRoomStatus = "";
        let roomFoundInFirestore = false;
        try {
          const directRoom = await getDoc(doc(db, "rooms", normalizedRoomParam));
          if (directRoom.exists()) {
            const roomData = directRoom.data();
            resolvedRoomNumber = String(roomData.roomNumber || normalizedRoomParam).trim();
            resolvedRoomStatus = String(roomData.status || "");
            roomFoundInFirestore = Boolean(resolvedRoomNumber);
          } else {
            const roomsQuery = query(collection(db, "rooms"), where("roomNumber", "==", normalizedRoomParam), limit(1));
            const roomsSnapshot = await getDocs(roomsQuery);
            if (!roomsSnapshot.empty) {
              const roomData = roomsSnapshot.docs[0].data();
              resolvedRoomNumber = String(roomData.roomNumber || normalizedRoomParam).trim();
              resolvedRoomStatus = String(roomData.status || "");
              roomFoundInFirestore = Boolean(resolvedRoomNumber);
            } else {
              const tokenQuery = query(collection(db, "rooms"), where("qrToken", "==", normalizedRoomParam), limit(1));
              const tokenSnapshot = await getDocs(tokenQuery);
              if (!tokenSnapshot.empty) {
                const roomData = tokenSnapshot.docs[0].data();
                resolvedRoomNumber = String(roomData.roomNumber || "").trim();
                resolvedRoomStatus = String(roomData.status || "");
                roomFoundInFirestore = Boolean(resolvedRoomNumber);
              }
            }
          }
        } catch (firestoreLookupError) {
          console.error("Client Firestore room lookup failed, falling back to server check:", firestoreLookupError);
        }

        // Authoritative server fallback whenever the client lookup fails or
        // reports a non-occupied status, preventing intermittent "invalid" or
        // "vacant" lockouts when rooms.status drifts from an active check-in.
        let isOccupiedRoom = roomFoundInFirestore && resolvedRoomStatus === "occupied";
        if (!isOccupiedRoom) {
          try {
            const statusRes = await fetch(
              `/api/intercom/room-status?roomId=${encodeURIComponent(normalizedRoomParam)}`
            );
            if (statusRes.ok) {
              const statusPayload = await statusRes.json();
              if (statusPayload?.success && statusPayload?.data) {
                if (statusPayload.data.valid && statusPayload.data.roomNumber) {
                  roomFoundInFirestore = true;
                  resolvedRoomNumber = String(statusPayload.data.roomNumber).trim();
                  isOccupiedRoom = Boolean(statusPayload.data.occupied);
                } else if (!roomFoundInFirestore) {
                  roomFoundInFirestore = false;
                }
              }
            }
          } catch (serverStatusError) {
            console.error("Intercom server room-status fallback failed:", serverStatusError);
          }
        }

        if (!roomFoundInFirestore || !resolvedRoomNumber) {
          if (!isMounted) return;
          setIsValidRoom(false);
          setRoomAccessError("invalid");
          setIsRoomLoading(false);
          return;
        }

        if (!isOccupiedRoom) {
          if (!isMounted) return;
          setRoomNumber(resolvedRoomNumber);
          setIsValidRoom(false);
          setRoomAccessError("vacant");
          setIsRoomLoading(false);
          return;
        }

        // Per F09 / SEC-6 (2026-10-22): the guest app reads the PUBLIC PROJECTION
        // `GET /api/public/hotel-config`. Isolate config fetch errors so a
        // transient network hiccup never marks a valid checked-in room "invalid".
        let publicConfig: Awaited<ReturnType<typeof fetchPublicHotelConfig>> | null = null;
        try {
          publicConfig = await fetchPublicHotelConfig();
        } catch (configError) {
          console.error("Failed to fetch public hotel config for intercom, using defaults:", configError);
        }
        const configuredQuickRequests = publicConfig?.intercomQuickRequests;
        const configuredPaymentMethods = publicConfig?.paymentMethods;

        if (!isMounted) return;
        setHotelContact(resolveHotelContact(publicConfig, config));
        setRoomNumber(resolvedRoomNumber);
        setIsValidRoom(true);
        setRoomAccessError("");
        const quickRequests = Array.isArray(configuredQuickRequests)
          ? configuredQuickRequests.filter(Boolean)
          : [];
        setQuickRequests(
          quickRequests.length > 0
            ? quickRequests
            : ["Extra Towels", "Bottled Water", "Room Cleaning", "Extra Pillow", "Do Not Disturb"]
        );
        setIsStoreEnabled(publicConfig?.storeEnabled !== false);
        // Per IFS-01 (2026-11-20, decision #318): the in-room feature
        // switches travel in the same public projection. `!== false`
        // keeps a switch ON unless the hotel explicitly turned it off.
        setIntercomChatEnabled(publicConfig?.intercomChatEnabled !== false);
        setIntercomCallsEnabled(publicConfig?.intercomCallsEnabled !== false);
        const paymentMethods = Array.isArray(configuredPaymentMethods)
          ? configuredPaymentMethods
          : [];
        const effective = getEffectiveStorePaymentMethods(paymentMethods);
        setStorePaymentMethods(effective);
        if (effective.length > 0) {
          setPaymentMethod(effective[0].method);
        } else {
          setPaymentMethod("");
        }

        const cachedVerification = localStorage.getItem(`intercomVerified:${resolvedRoomNumber}`);
        if (cachedVerification) {
          try {
            const parsed = JSON.parse(cachedVerification) as { bookingId?: string; guestName?: string };
            if (parsed.bookingId) {
              const response = await fetch("/api/intercom/verify-guest", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ roomNumber: resolvedRoomNumber, bookingId: parsed.bookingId })
              });
              const result = await response.json();
              if (response.ok && result.success && result.data?.bookingId && isMounted) {
                setCurrentStayId(result.data.bookingId);
                setSessionToken(result.data.sessionToken || "");
                setGuestName(parsed.guestName || "Guest");
                setShowNamePrompt(false);
              }
            }
          } catch {
            localStorage.removeItem(`intercomVerified:${resolvedRoomNumber}`);
          }
        }
      } catch (error) {
        console.error("Failed to load intercom room settings:", error);
        if (isMounted) {
          setIsValidRoom(false);
          setRoomAccessError("invalid");
        }
      } finally {
        if (isMounted) {
          setIsRoomLoading(false);
        }
      }
    }

    void loadRoomAndSettings();
    return () => {
      isMounted = false;
    };
  }, [roomId]);

  useEffect(() => {
    if (!isValidRoom || !roomNumber || !currentStayId || !sessionToken || showNamePrompt) return;

    // Per PR-AUDIT-B3 (2026-10-20): the thread now lives in the
    // SESSION-SCOPED collection whose path carries the capability
    // token the server issued at verification. The legacy
    // room-scoped collection is staff-only, so this path is the
    // guest's only route to their own conversation — and it is not
    // reachable without the token.
    const messagesQuery = query(
      collection(db, "intercomSessions", sessionToken, "messages"),
      orderBy("timestamp", "asc"),
      limit(messageLimit)
    );

    const unsubscribe = onSnapshot(
      messagesQuery,
      (snapshot) => {
        const liveMessages = snapshot.docs.flatMap((docSnap) => {
          const data = docSnap.data();
          if (data.currentStayId !== currentStayId) return [];
          const messageDate = data.timestamp?.toDate ? data.timestamp.toDate() : null;
          const validStatuses: GuestOrderStatus[] = [
            "placed",
            "confirmed",
            "out-for-delivery",
            "delivered",
            "cancelled"
          ];
          const parsedOrderStatus = validStatuses.includes(data.orderStatus)
            ? (data.orderStatus as GuestOrderStatus)
            : undefined;
          return [{
            id: docSnap.id,
            sender: data.sender || "guest",
            text: data.text || "",
            timestamp: messageDate
              ? messageDate.toLocaleTimeString(config.locale, { hour: "2-digit", minute: "2-digit" })
              : "",
            isRead: !!data.isRead,
            isQuickRequest: !!data.isQuickRequest,
            isStoreOrder: !!data.isStoreOrder,
            isOrderStatusUpdate: !!data.isOrderStatusUpdate,
            orderRef: data.orderRef || undefined,
            orderStatus: parsedOrderStatus,
            isEarlyCheckInRequest: !!data.isEarlyCheckInRequest,
            isCancelledOrder: !!data.isCancelledOrder
          } satisfies Message];
        });

        setAllMessagesLoaded(snapshot.docs.length < messageLimit);
        setMessages(liveMessages);

        // Real-time sync: update matching orders in activeOrders immediately when
        // the server pushes an order status update into the chat stream.
        const latestStatusByRef = new Map<string, GuestOrderStatus>();
        for (const msg of liveMessages) {
          if (msg.orderRef && msg.orderStatus) {
            latestStatusByRef.set(msg.orderRef, msg.orderStatus);
          }
        }
        if (latestStatusByRef.size > 0) {
          setActiveOrders((prev) => {
            let changed = false;
            const next = prev.map((order) => {
              const pushedStatus = latestStatusByRef.get(order.orderRef);
              if (pushedStatus && pushedStatus !== order.status) {
                changed = true;
                return { ...order, status: pushedStatus };
              }
              return order;
            });
            return changed ? next : prev;
          });
        }

        // Only mark as read when guest is on the Chat tab
        if (activeTab === "chat") {
          const unreadFrontDeskMessages = liveMessages.filter(
            (message) => message.sender === "front-desk" && !message.isRead
          );
          unreadFrontDeskMessages.forEach((message) => {
            void updateDoc(doc(db, "intercomSessions", sessionToken, "messages", message.id), { isRead: true });
          });
          setUnreadFromFrontDesk(0);
        } else {
          // On Shop tab — count unread for the pulse indicator
          const count = liveMessages.filter(
            (message) => message.sender === "front-desk" && !message.isRead
          ).length;
          setUnreadFromFrontDesk(count);
        }
      },
      (error) => {
        console.error("Failed to listen to intercom messages:", error);
        setMessageError("We could not load the chat. Please refresh or call the front desk.");
      }
    );

    return unsubscribe;
  }, [isValidRoom, roomNumber, currentStayId, sessionToken, showNamePrompt, messageLimit, activeTab]);

  // Mark unread FD messages as read when guest switches to Chat tab
  useEffect(() => {
    if (activeTab !== "chat" || !roomNumber || !isValidRoom || !currentStayId || !sessionToken) return;
    const unreadOnChat = messages.filter((m) => m.sender === "front-desk" && !m.isRead);
    if (unreadOnChat.length === 0) return;
    unreadOnChat.forEach((message) => {
      void updateDoc(doc(db, "intercomSessions", sessionToken, "messages", message.id), { isRead: true });
    });
    setUnreadFromFrontDesk(0);
  }, [activeTab, messages, roomNumber, isValidRoom, currentStayId, sessionToken]);

  const handleLoadMore = () => {
    setMessageLimit((prev) => prev + LOAD_MORE_STEP);
  };

  useEffect(() => {
    if (!isStoreEnabled) {
      setStoreItems([]);
      return;
    }

    const storeItemsQuery = query(
      collection(db, "storeItems"),
      where("isActive", "==", true)
    );

    const unsubscribe = onSnapshot(
      storeItemsQuery,
      (snapshot) => {
        setStoreItems(snapshot.docs
          .map((docSnap) => {
            const data = docSnap.data();
            return {
              id: docSnap.id,
              name: data.name || "Store item",
              // GSD-01: keep `category` on the guest item; fall back
              // to "other" for legacy items missing the field. The
              // matching admin-side normalizer lives in
              // `AdminContext.tsx → normalizeStoreCategory`.
              category: normalizeStoreCategory(data.category),
              description: data.description || "",
              price: Number(data.price || 0),
              stock: data.stock ?? null,
              imageUrl: data.imageUrl || data.photoUrl || ""
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name)));
      },
      (error) => {
        console.error("Failed to listen to store items:", error);
        setStoreError("The shop could not load items. Please try again later.");
      }
    );

    return unsubscribe;
  }, [isStoreEnabled]);

  // Auto-scroll chat to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    // Per the QR deep link (2026-11-21): a `?tab=shop` scan that lands
    // on a hotel whose store is switched OFF must not leave the guest
    // staring at an empty store panel — fall back to Chat and drop the
    // param from the URL so a refresh does not re-request the store.
    if (!isStoreEnabled && activeTab === "shop") {
      handleTabChange("chat");
    }
  }, [activeTab, isStoreEnabled, handleTabChange]);

  // Per IFS-01 follow-up (2026-11-21, decision #336): WHERE the panel
  // lands once the public config is known.
  //
  // The hotel can switch the CHAT off and leave the STORE on. The chat
  // QR then opened on the "chat is unavailable" card — a dead end for a
  // guest whose only working surface was the shop. The landing moves
  // them to the shop instead.
  //
  // THREE rules keep this honest:
  //   1. ONE-SHOT — `landingAppliedRef` makes it a single decision,
  //      never a standing redirect that drags the guest back.
  //   2. It never fights the guest — `guestChoseTabRef` short-circuits
  //      the landing the moment the guest taps a tab by hand.
  //   3. It waits for the config — `isRoomLoading` is still true until
  //      the public projection lands, so the switches are known before
  //      the landing is taken.
  useEffect(() => {
    if (landingAppliedRef.current) return;
    if (guestChoseTabRef.current) return;
    if (isRoomLoading) return;

    const landingTab = resolveIntercomLandingTab(
      activeTab,
      intercomChatEnabled,
      isStoreEnabled
    );
    if (landingTab === activeTab) return;

    landingAppliedRef.current = true;
    handleTabChange(landingTab);
  }, [activeTab, intercomChatEnabled, isStoreEnabled, isRoomLoading, handleTabChange]);

  const inProgressOrdersKey = useMemo(
    () =>
      activeOrders
        .filter((o) => o.status !== "delivered" && o.status !== "cancelled")
        .map((o) => `${o.orderId}:${o.orderRef}:${o.status}`)
        .join("|"),
    [activeOrders]
  );

  useEffect(() => {
    if (!roomNumber || !inProgressOrdersKey) return;

    const ordersToPoll = activeOrders.filter(
      (o) => !o.isSynthetic && o.orderId !== o.orderRef && o.status !== "delivered" && o.status !== "cancelled"
    );
    if (ordersToPoll.length === 0) return;

    let isCancelled = false;

    const refreshOrderStatuses = async () => {
      await Promise.all(
        ordersToPoll.map(async ({ orderId, orderRef }) => {
          try {
            const response = await fetch("/api/store/order-status", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ orderId, orderRef, roomNumber })
            });
            const result = await response.json();
            if (!response.ok || !result.success || isCancelled) return;
            const nextStatus = result.data?.status as ActiveOrder["status"] | undefined;
            if (!nextStatus || !["placed", "confirmed", "out-for-delivery", "delivered", "cancelled"].includes(nextStatus)) return;
            setActiveOrders((prev) =>
              prev.map((o) => (o.orderId === orderId && o.status !== nextStatus ? { ...o, status: nextStatus } : o))
            );
          } catch (error) {
            console.error("Failed to refresh store order status:", error);
          }
        })
      );
    };

    void refreshOrderStatuses();
    const refreshInterval = window.setInterval(() => {
      void refreshOrderStatuses();
    }, 10000);

    return () => {
      isCancelled = true;
      window.clearInterval(refreshInterval);
    };
  }, [inProgressOrdersKey, roomNumber]);

  // Call timer effect
  useEffect(() => {
    let interval: any;
    if (callState === "connected") {
      interval = setInterval(() => {
        setCallTimer(prev => prev + 1);
      }, 1000);
    } else {
      setCallTimer(0);
    }
    return () => clearInterval(interval);
  }, [callState]);

  useEffect(() => {
    if (callState === "ringing" || callState === "requesting") {
      if (!ringbackIntervalRef.current) {
        playGuestRingbackTone();
        ringbackIntervalRef.current = setInterval(() => {
          playGuestRingbackTone();
        }, 4500);
      }
    } else {
      if (ringbackIntervalRef.current) {
        clearInterval(ringbackIntervalRef.current);
        ringbackIntervalRef.current = null;
      }
    }

    return () => {
      if (ringbackIntervalRef.current) {
        clearInterval(ringbackIntervalRef.current);
        ringbackIntervalRef.current = null;
      }
    };
  }, [callState]);

  useEffect(() => {
    return () => {
      stopGuestCallResources();
      if (guestAudioContextRef.current) {
        void guestAudioContextRef.current.close();
        guestAudioContextRef.current = null;
      }
    };
  }, []);

  const getFormattedTime = () => {
    return new Date().toLocaleTimeString(config.locale, {
      hour: "2-digit",
      minute: "2-digit"
    });
  };

  const canSendGuestMessage = () => {
    if (!roomNumber) return false;
    const now = Date.now();
    const key = `intercomRate:${roomNumber}`;
    try {
      const recent = JSON.parse(localStorage.getItem(key) || "[]")
        .filter((value: unknown) => typeof value === "number" && now - value < 10 * 60 * 1000);
      if (recent.length >= 30) return false;
      recent.push(now);
      localStorage.setItem(key, JSON.stringify(recent));
    } catch {
      return true;
    }
    return true;
  };

  // Name Prompt Submission
  const handleNameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const lastName = nameInput.trim();
    if (!lastName || !roomNumber) return;

    setIsVerifyingGuest(true);
    setVerificationError("");
    try {
      const response = await fetch("/api/intercom/verify-guest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomNumber, lastName })
      });
      const result = await response.json();
      if (!response.ok || !result.success || !result.data?.bookingId) {
        throw new Error(result.error || "We could not verify this room.");
      }

      const verifiedGuestName = result.data.guestName || lastName;
      setCurrentStayId(result.data.bookingId);
      setSessionToken(result.data.sessionToken || "");
      setGuestName(verifiedGuestName);
      localStorage.setItem(`intercomVerified:${roomNumber}`, JSON.stringify({
        bookingId: result.data.bookingId,
        guestName: verifiedGuestName
      }));
      setShowNamePrompt(false);
    } catch (error: any) {
      setVerificationError(error?.message || "We could not verify this room.");
    } finally {
      setIsVerifyingGuest(false);
    }
  };

  // Text message sending
  const sendGuestMessage = async (text: string, options?: { isQuickRequest?: boolean; isStoreOrder?: boolean; orderRef?: string; isEarlyCheckInRequest?: boolean; isCancelledOrder?: boolean }) => {
    if (!roomNumber || !guestName.trim() || !currentStayId || !sessionToken) return;
    setMessageError("");
    if (!canSendGuestMessage()) {
      setMessageError("Too many messages sent from this room. Please wait a few minutes or call the front desk.");
      return;
    }

    // G-04 (E2E audit 2026-07-17): guest messages are now routed
    // through the rate-limited API endpoint instead of direct
    // Firestore writes. Firestore rules block guest creates.
    try {
      const response = await fetch("/api/intercom/send-message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomNumber,
          guestName,
          currentStayId,
          // Per PR-AUDIT-B3 (2026-10-20): the capability token the
          // server issued at verification. The server re-validates it
          // against the stay before writing.
          sessionToken,
          text,
          isQuickRequest: !!options?.isQuickRequest,
          isStoreOrder: !!options?.isStoreOrder,
          orderRef: options?.orderRef || "",
          isEarlyCheckInRequest: !!options?.isEarlyCheckInRequest,
          isCancelledOrder: !!options?.isCancelledOrder
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) {
        throw new Error(result.error || "Message was not sent.");
      }
    } catch (error) {
      console.error("Failed to send intercom message:", error);
      setMessageError("Your message was not sent. Please try again or call the front desk.");
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!typedMessage.trim()) return;

    const nextMessage = typedMessage.trim();
    setTypedMessage("");
    await sendGuestMessage(nextMessage);
  };

  // Quick Request Chips
  const handleQuickRequest = async (requestLabel: string) => {
    await sendGuestMessage(requestLabel, { isQuickRequest: true });
  };

  // Voice Call Signaling Actions
  const handleStartCall = async () => {
    // Per IFS-01 (2026-11-20, decision #318): the hotel switched the
    // voice call off. The button is hidden in that state; this guard
    // is the belt-and-braces half, so a stale render (or a click on a
    // screen that was open before the switch flipped) cannot start a
    // call either.
    if (!intercomCallsEnabled) {
      setCallError(
        "Voice calls are currently unavailable. Please message us or call the front desk."
      );
      setCallState("idle");
      return;
    }
    if (!roomNumber || !currentStayId || !sessionToken || callState !== "idle") return;

    setCallError("");
    setCallState("requesting");

    try {
      // Per PR-AUDIT-B4 (2026-10-20): the WebRTC signalling path moved
      // to the SESSION-SCOPED collection, whose path carries the
      // capability token. The legacy `calls/{room}` path is staff-only,
      // so an anonymous caller can no longer read a call document or
      // inject an SDP offer that would point the guest's peer
      // connection at an attacker.
      const callRef = doc(db, "callSessions", sessionToken);
      const existingCall = await getDoc(callRef);
      const existingStatus = existingCall.exists() ? existingCall.data().status : "";
      if (existingStatus === "ringing" || existingStatus === "active") {
        setCallError("A front desk call is already active for this room. Please wait or send a message.");
        setCallState("idle");
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      guestMediaStreamRef.current = stream;
      setMediaStream(stream);
      setIsMuted(false);

      const peerConnection = new RTCPeerConnection(rtcConfiguration);
      guestPeerConnectionRef.current = peerConnection;
      stream.getTracks().forEach((track) => peerConnection.addTrack(track, stream));

      peerConnection.onicecandidate = (event) => {
        if (!event.candidate) return;
        void addDoc(collection(db, "callSessions", sessionToken, "iceCandidates"), {
          candidate: event.candidate.toJSON(),
          from: "guest",
          createdAt: serverTimestamp()
        });
      };
      peerConnection.ontrack = (event) => {
        const [remoteStream] = event.streams;
        if (!remoteStream) return;
        const remoteAudio = guestRemoteAudioRef.current ?? new Audio();
        remoteAudio.autoplay = true;
        remoteAudio.srcObject = remoteStream;
        guestRemoteAudioRef.current = remoteAudio;
        void remoteAudio.play().catch(() => {
          // Browser autoplay policy can still require guest interaction.
        });
      };

      const offer = await peerConnection.createOffer();
      await peerConnection.setLocalDescription(offer);

      await setDoc(callRef, {
        offer: {
          type: offer.type,
          sdp: offer.sdp
        },
        answer: null,
        status: "ringing",
        guestName,
        // The desk maps a session document back to a room using these
        // fields (the session path itself carries only the token).
        roomNumber,
        currentStayId,
        startedAt: serverTimestamp(),
        endedAt: null
      });

      callUnsubscribeRef.current = onSnapshot(callRef, async (snapshot) => {
        if (!snapshot.exists()) return;
        const data = snapshot.data();

        if (data.status === "active") {
          if (callTimeoutRef.current) {
            clearTimeout(callTimeoutRef.current);
            callTimeoutRef.current = null;
          }
          if (data.answer && !peerConnection.currentRemoteDescription) {
            await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
            // Flush pending ICE candidates once remoteDescription is set
            while (pendingIceCandidatesRef.current.length > 0) {
              const candidate = pendingIceCandidatesRef.current.shift();
              if (candidate) {
                void peerConnection.addIceCandidate(candidate).catch((err) => {
                  console.warn("Failed to add queued ICE candidate:", err);
                });
              }
            }
          }
          setCallState("connected");
          return;
        }

        if (data.status === "ended") {
          stopGuestCallResources();
          setMediaStream(null);
          setCallState("ended");
          setTimeout(() => setCallState("idle"), 1000);
        }
      });

      iceUnsubscribeRef.current = onSnapshot(
        collection(db, "callSessions", sessionToken, "iceCandidates"),
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type !== "added") return;
            const data = change.doc.data();
            if (data.from !== "staff" || processedIceIdsRef.current.has(change.doc.id)) return;
            processedIceIdsRef.current.add(change.doc.id);
            if (data.candidate) {
              const cand = new RTCIceCandidate(data.candidate);
              if (peerConnection.remoteDescription) {
                void peerConnection.addIceCandidate(cand).catch((err) => {
                  console.warn("Failed to add ICE candidate directly:", err);
                });
              } else {
                pendingIceCandidatesRef.current.push(cand);
              }
            }
          });
        }
      );

      callTimeoutRef.current = setTimeout(async () => {
        const latestCall = await getDoc(callRef);
        if (latestCall.exists() && latestCall.data().status === "ringing") {
          await updateDoc(callRef, {
            status: "ended",
            endedAt: serverTimestamp()
          });
          setCallError("No answer from the front desk yet. Please try again or send a message.");
        }
      }, 30000);

      setCallState("ringing");

    } catch (err: any) {
      console.warn("Microphone access denied or not supported:", err);
      stopGuestCallResources();
      setMediaStream(null);
      setCallError("Could not access microphone. Fallback direct calling enabled.");
      setCallState("ended");
      setTimeout(() => {
        setCallState("idle");
      }, 5000);
    }
  };

  const handleEndCall = async () => {
    if (roomNumber) {
      try {
        await updateDoc(doc(db, "callSessions", sessionToken), {
          status: "ended",
          endedAt: serverTimestamp()
        });
        // Per W2.10 / decision #98: delete the call doc after a 30s
        // grace period (both sides have observed status: "ended").
        // Prevents the calls collection from growing unboundedly.
        setTimeout(() => {
          if (roomNumber) {
            deleteDoc(doc(db, "callSessions", sessionToken)).catch((err) => {
              console.error("Error deleting call doc:", err);
            });
          }
        }, 30000);
      } catch (error) {
        console.error("Error ending call:", error);
      }
    }
    stopGuestCallResources();
    setMediaStream(null);
    setCallState("ended");
    setTimeout(() => {
      setCallState("idle");
    }, 1000);
  };

  const toggleMute = () => {
    const activeStream = mediaStream || guestMediaStreamRef.current;
    if (activeStream) {
      activeStream.getAudioTracks().forEach(track => {
        track.enabled = !track.enabled;
      });
      setIsMuted(prev => !prev);
    }
  };

  // Cart operations
  const addToCart = (item: StoreItem) => {
    if (item.stock === 0) return;
    
    setCart(prev => {
      const existing = prev.find(i => i.item.id === item.id);
      if (existing) {
        return prev.map(i => i.item.id === item.id ? { ...i, quantity: i.quantity + 1 } : i);
      }
      return [...prev, { item, quantity: 1 }];
    });
  };

  const updateCartQuantity = (itemId: string, amount: number) => {
    setCart(prev => {
      const existing = prev.find(i => i.item.id === itemId);
      if (!existing) return prev;
      
      const newQty = existing.quantity + amount;
      if (newQty <= 0) {
        return prev.filter(i => i.item.id !== itemId);
      }
      return prev.map(i => i.item.id === itemId ? { ...i, quantity: newQty } : i);
    });
  };

  const removeFromCart = (itemId: string) => {
    setCart(prev => prev.filter(i => i.item.id !== itemId));
  };

  const getCartCount = () => {
    return cart.reduce((sum, item) => sum + item.quantity, 0);
  };

  const getCartSubtotal = () => {
    return cart.reduce((sum, item) => sum + (item.item.price * item.quantity), 0);
  };

  // Methods that don't require a payment proof upload. The
  // `cod` (cash on delivery) and `add-to-bill` (room folio)
  // methods are store-specific and never need a screenshot;
  // every other configured method (GCash, Maya, PayPal, etc.)
  // is an "online" payment that requires the guest to upload
  // proof of transfer before the order can be placed. Mirrors
  // the server-side check in
  // `guest-app/server/handlers/store.ts`.
  const isOnlinePaymentMethod = (method: string) => method !== "cod" && method !== "add-to-bill";

  const getPaymentLabel = (method: StorePaymentMethod) => {
    const configuredMethod = storePaymentMethods.find(payment => payment.method === method);
    if (configuredMethod?.label) return configuredMethod.label;
    if (method === "cod") return "Cash on Delivery";
    if (method === "add-to-bill") return "Add to Room Bill";
    if (method === "gcash") return "GCash Transfer";
    if (method === "maya") return "Maya Transfer";
    if (method === "paypal") return "PayPal";
    if (method === "bank") return "Bank Transfer";
    return method;
  };

  // Currently-selected method's config — used to render the
  // payment details panel (QR + account info + screenshot
  // upload) for any non-`cod`/non-`add-to-bill` method. Empty
  // when no method is selected.
  const currentPaymentMethodConfig = storePaymentMethods.find(method => method.method === paymentMethod);

  // GCash file input change
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      if (!ACCEPTED_UPLOAD_TYPES.has(file.type)) {
        setStoreError("Please upload a JPG, PNG, or WEBP receipt image.");
        e.target.value = "";
        return;
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        setStoreError("Please upload a receipt image that is 5MB or smaller.");
        e.target.value = "";
        return;
      }
      setStoreError("");
      setGcashFile(file);
      setGcashPreview(URL.createObjectURL(file));
    }
  };

  // Order placement
  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cart.length === 0) return;

    if (!storePaymentMethods.some(method => method.method === paymentMethod)) {
      setStoreError("That payment method is no longer available. Please choose another option.");
      return;
    }

    // Any non-`cod`/non-`add-to-bill` method requires a payment
    // proof screenshot. The variable name keeps the legacy
    // `gcashFile` for backwards compat — the field is just
    // used generically now (works for GCash, Maya, PayPal,
    // bank transfer, etc.).
    if (isOnlinePaymentMethod(paymentMethod) && !gcashFile) {
      setStoreError("Please upload your payment confirmation screenshot before placing your order.");
      return;
    }

    // Per RPT-17 / F08 (2026-10-22): a store order lands in the
    // guest's folio, so the server needs to know the caller really
    // is the guest in this room. The intercom session capability
    // token is that credential — the server verifies it against the
    // room's current stay. Without it the request is rejected.
    if (!sessionToken) {
      setStoreError("Please verify your stay before placing an order.");
      return;
    }

    setIsUploadingProof(true);
    setStoreError("");

    try {
      let paymentProofPath = "";
      if (isOnlinePaymentMethod(paymentMethod) && gcashFile) {
        const extension = gcashFile.name.match(/\.[a-z0-9]+$/i)?.[0].toLowerCase() ?? "";
        const proofRef = ref(storage, `store-orders/${roomNumber}/payment-proof/${crypto.randomUUID()}${extension}`);
        const uploadResult = await uploadBytes(proofRef, gcashFile);
        paymentProofPath = uploadResult.ref.fullPath;
      }

      const response = await fetch("/api/store/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: roomNumber,
          roomNumber,
          guestName,
          items: cart.map(({ item, quantity }) => ({ itemId: item.id, quantity })),
          paymentMethod,
          // Per RPT-17 / F08 (2026-10-22): the intercom session
          // capability token. The server re-verifies it against
          // this room's current stay before it accepts the order.
          sessionToken,
          paymentProofPath
        })
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || "Unable to place store order.");
      }

      setIsUploadingProof(false);
      const orderRef = result.data.orderRef;
      const total = result.data.totalAmount;
      const itemsText = cart.map(i => `${i.quantity}x ${i.item.name}`).join(", ");
      const paymentLabel = getPaymentLabel(paymentMethod);

      const newOrder: ActiveOrder = {
        orderId: result.data.orderId,
        orderRef,
        items: [...cart],
        totalAmount: total,
        paymentMethod: paymentLabel,
        paymentMethodKey: paymentMethod,
        status: "placed",
        estimatedDelivery: "15-20 mins"
      };

      setActiveOrders((prev) => [newOrder, ...prev.filter((o) => o.orderId !== newOrder.orderId)]);
      setSelectedOrderId(newOrder.orderId);
      setLastSubmittedOrder(newOrder);

      void sendGuestMessage(
        `Ordered items: ${itemsText}. Total: ${formatPrice(total)} via ${paymentLabel}. Ref: ${orderRef}`,
        { isStoreOrder: true, orderRef }
      );

      // Clean cart drawer and states, then open celebratory confirmation modal
      setCart([]);
      setGcashFile(null);
      setGcashPreview(null);
      setShowCartDrawer(false);
      setCheckoutStep("cart");
      setShowOrderSuccessModal(true);
    } catch (error: any) {
      console.error("Failed to place store order:", error);
      setStoreError(error.message || "Unable to place order. Please try again.");
      setIsUploadingProof(false);
    }
  };

  // Cancel order
  const handleCancelOrder = async (orderToCancel: ActiveOrder | null = selectedActiveOrder) => {
    if (!orderToCancel || orderToCancel.isSynthetic || orderToCancel.orderId === orderToCancel.orderRef || isCancellingOrder) return;

    setIsCancellingOrder(true);
    setStoreError("");

    try {
      const response = await fetch("/api/store/cancel-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: orderToCancel.orderId,
          orderRef: orderToCancel.orderRef,
          roomNumber,
          cancellationReason: "Guest cancelled from intercom"
        })
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || "Unable to cancel store order.");
      }

      setActiveOrders((prev) =>
        prev.map((o) => (o.orderId === orderToCancel.orderId ? { ...o, status: "cancelled" } : o))
      );

      void sendGuestMessage(`Cancelled Order Ref: ${orderToCancel.orderRef}`, {
        isStoreOrder: true,
        isCancelledOrder: true,
        orderRef: orderToCancel.orderRef
      });
    } catch (error: any) {
      console.error("Failed to cancel store order:", error);
      setStoreError(error.message || "Unable to cancel order. Please contact the front desk.");
    } finally {
      setIsCancellingOrder(false);
    }
  };

  const handleDismissOrder = (orderId: string) => {
    setActiveOrders((prev) => {
      const next = prev.filter((o) => o.orderId !== orderId);
      const persistable = next.filter((o) => !o.isSynthetic && o.orderId !== o.orderRef);
      if (activeOrdersStorageKey) {
        try {
          if (persistable.length === 0) {
            localStorage.removeItem(activeOrdersStorageKey);
          } else {
            localStorage.setItem(activeOrdersStorageKey, JSON.stringify(persistable));
          }
        } catch {
          // Ignore storage errors
        }
      }
      return next;
    });
  };

  const handleOpenOrderInShop = (orderId: string) => {
    setSelectedOrderId(orderId);
    handleTabChange("shop", "guest");
    window.setTimeout(() => {
      shopScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    }, 50);
  };

  const handleOpenOrderByRef = (orderRef: string) => {
    const existing = activeOrders.find((o) => o.orderRef === orderRef);
    if (existing) {
      handleOpenOrderInShop(existing.orderId);
      return;
    }
    const statusFromChat = orderStatusByRef.get(orderRef) || "placed";
    const syntheticOrder: ActiveOrder = {
      orderId: orderRef,
      orderRef,
      status: statusFromChat,
      items: [],
      totalAmount: 0,
      paymentMethod: "cod",
      estimatedDelivery: "15-20 mins",
      isSynthetic: true,
    };
    setActiveOrders((prev) =>
      prev.some((o) => o.orderRef === orderRef) ? prev : [syntheticOrder, ...prev]
    );
    handleOpenOrderInShop(orderRef);
  };

  const renderMessageTextWithOrderLinks = (text: string, isDarkBg: boolean) => {
    const parts = text.split(/(\bSO-\d{8}-\d+\b)/g);
    if (parts.length === 1) return text;
    return parts.map((part, idx) => {
      if (/^SO-\d{8}-\d+$/.test(part)) {
        return (
          <button
            key={`${part}-${idx}`}
            type="button"
            onClick={() => handleOpenOrderByRef(part)}
            className={`inline font-bold underline underline-offset-2 transition ${
              isDarkBg
                ? "text-white decoration-white/70 hover:decoration-white"
                : "text-primary decoration-primary/50 hover:decoration-primary"
            }`}
          >
            {part}
          </button>
        );
      }
      return part;
    });
  };

  const handleTrackOrderFromModal = () => {
    setShowOrderSuccessModal(false);
    shopScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleViewOrderInChat = () => {
    setShowOrderSuccessModal(false);
    handleTabChange("chat", "guest");
  };

  const displayMessages: Message[] = messages.length > 0
    ? messages
    : [
        {
          id: "local-welcome",
          sender: "front-desk",
          text: `Mabuhay${guestName ? ` ${guestName}` : ""}! You're connected to the front desk for Room ${roomNumber || roomId || "guest"}. How can we help?`,
          timestamp: getFormattedTime(),
          isRead: true
        }
      ];

  if (isRoomLoading) {
    return (
      <main className="h-[100dvh] bg-gray-100 flex justify-center items-stretch font-body">
        <div className="h-full w-full max-w-md bg-white shadow-2xl flex flex-col border-x border-gray-200">
          <div className="bg-gray-950 p-4 space-y-3">
            <div className="h-9 w-44 rounded bg-white/10 animate-pulse" />
            <div className="h-4 w-64 rounded bg-white/10 animate-pulse" />
          </div>
          <div className="flex-1 p-4 space-y-4">
            <div className="h-16 w-4/5 rounded-2xl bg-gray-100 animate-pulse" />
            <div className="h-14 w-2/3 rounded-2xl bg-gray-100 animate-pulse ml-auto" />
            <div className="h-16 w-3/4 rounded-2xl bg-gray-100 animate-pulse" />
          </div>
        </div>
      </main>
    );
  }

  // Per IFS-01 (2026-11-20, decision #318): when BOTH the chat and
  // the store are switched off, the in-room panel has nothing left to
  // offer — so the whole panel becomes the phone-only fallback card
  // instead of showing a set of tabs that lead nowhere.
  //
  // Per IFS-01 follow-up (2026-11-21, decision #335): the VOICE CALL
  // counts as a live in-room channel. If the call is still ON, the
  // panel must NOT collapse into the phone-only card — that card has no
  // header, so it would take the "Call Desk" button with it and the
  // guest would lose a channel the hotel deliberately left open. The
  // whole-panel fallback is therefore for "every in-room feature is
  // off", calls included. The rule itself lives in
  // `shared/utils/intercomFeatures.ts` so the panel and any future
  // surface can never disagree about it.
  const everyInRoomFeatureIsOff = everyInRoomFeatureIsOffResolver(
    intercomChatEnabled,
    intercomCallsEnabled,
    isStoreEnabled
  );

  // Per IFS-01 follow-up (2026-11-21, decision #335): what the CHAT TAB
  // shows for the current pair of switches — the thread, the in-room
  // call, or the phone-only fallback. The rule lives in
  // `shared/utils/intercomFeatures.ts` (one definition, shared).
  const inRoomChatTabSurface = resolveInRoomChatTabSurface(
    intercomChatEnabled,
    intercomCallsEnabled
  );

  if (!isValidRoom || everyInRoomFeatureIsOff) {
    const isVacantRoom = roomAccessError === "vacant";
    // Per IFS-01 (2026-11-20, decision #318): a third unavailable
    // state — the hotel switched every in-room feature off. It gets
    // its own copy; it is NOT "your QR code is broken".
    const headline = everyInRoomFeatureIsOff
      ? "Front desk service is unavailable"
      : isVacantRoom
        ? "Intercom not active yet"
        : "Invalid room QR code";
    const subcopy = everyInRoomFeatureIsOff
      ? "In-room chat, voice calls and the in-room store are switched off at the moment. Please call or visit the front desk so we can help you."
      : isVacantRoom
        ? "This room intercom opens after check-in. Please call or visit the front desk so we can help you."
        : "This intercom link does not match an active room. Please call or visit the front desk so we can help you.";
    return (
      <main className="h-[100dvh] bg-gray-100 flex justify-center items-center font-body p-6">
        <div className="w-full max-w-md rounded-card-lg bg-white p-6 text-center shadow-xl ring-1 ring-gray-200">
          <div className="mx-auto h-12 w-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center">
            <AlertCircle size={24} />
          </div>
          <h1 className="mt-4 font-heading text-2xl lowercase text-gray-950">
            {headline}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-gray-600">
            {subcopy}
          </p>
          <a
            href={`tel:${hotelContact.frontDeskPhone}`}
            className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-primary px-5 text-sm font-bold text-white"
          >
            Call Front Desk
          </a>
        </div>
      </main>
    );
  }

  return (
    <main className="h-[100dvh] bg-gray-100 flex justify-center items-stretch font-body">
      {/* Mobile viewport container */}
      <div className="h-full w-full max-w-md bg-white shadow-2xl flex flex-col justify-between relative overflow-hidden border-x border-gray-200">
        
        {/* Call Banner / Overlay */}
        {callState !== "idle" && (
          <div
            className="absolute inset-0 bg-gray-950/95 backdrop-blur-md z-50 flex flex-col justify-between px-8 py-6 text-white text-center"
            style={{
              paddingTop: "max(1.5rem, env(safe-area-inset-top))",
              paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))"
            }}
          >
            {/* Top row */}
            <div className="pt-8">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 text-xs font-semibold uppercase tracking-wider text-primary">
                <Sparkles size={12} />
                {config.brandName} Call
              </span>
              <p className="mt-6 text-xl font-heading tracking-tight lowercase">
                Room {roomNumber || roomId || "Guest"}
              </p>
            </div>

            {/* Middle status */}
            <div className="flex flex-col items-center gap-4 my-auto">
              <div className="relative flex items-center justify-center">
                {/* Ringing waves */}
                {(callState === "ringing" || callState === "requesting") && (
                  <div className="absolute h-32 w-32 rounded-full border border-primary/40 animate-ping" />
                )}
                <div className="h-24 w-24 rounded-full bg-primary flex items-center justify-center ring-4 ring-white/10 relative z-10 shadow-lg">
                  <Phone size={36} className="text-white" />
                </div>
              </div>
              
              <div className="mt-4 space-y-1">
                {callState === "requesting" && (
                  <p className="text-sm text-gray-400 font-semibold animate-pulse">Requesting media...</p>
                )}
                {callState === "ringing" && (
                  <p className="text-lg font-bold tracking-wide text-white animate-pulse">Ringing Front Desk...</p>
                )}
                {callState === "connected" && (
                  <>
                    <p className="text-lg font-bold tracking-wide text-green-400">Connected</p>
                    <p className="text-2xl font-mono mt-2 font-medium">
                      {Math.floor(callTimer / 60)}:{(callTimer % 60).toString().padStart(2, "0")}
                    </p>
                  </>
                )}
                {callState === "ended" && (
                  <p className="text-lg font-bold text-red-500">Call Ended</p>
                )}
              </div>
            </div>

            {/* Bottom Controls */}
            <div className="space-y-4">
              <div className="flex justify-center gap-6">
                {callState === "connected" && (
                  <button
                    onClick={toggleMute}
                    className={`h-14 w-14 rounded-full flex items-center justify-center shadow-md active:scale-95 transition ${
                      isMuted ? "bg-white text-gray-900" : "bg-white/10 text-white hover:bg-white/20"
                    }`}
                  >
                    {isMuted ? <MicOff size={20} /> : <Mic size={20} />}
                  </button>
                )}
                <button
                  onClick={handleEndCall}
                  className="h-14 w-14 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center shadow-md active:scale-95 transition"
                >
                  <PhoneOff size={20} />
                </button>
              </div>
              <p className="text-[10px] text-gray-500 font-medium">
                P2P Local Voice Connection
              </p>
            </div>
          </div>
        )}

        {/* Global Page Header */}
        <header className="bg-gray-950 text-white p-4 shadow-sm z-30 flex flex-col gap-3">
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 shrink-0 rounded-full bg-primary/20 border border-primary/40 flex items-center justify-center text-xs text-primary font-bold overflow-hidden">
                {roomNumber || "G"}
              </div>
              <div>
                <h1 className="font-bold text-sm leading-tight text-white">Room {roomNumber || roomId || "Guest"}</h1>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className={`h-1.5 w-1.5 rounded-full ${isOffline ? "bg-amber-400" : "bg-green-500 animate-pulse"}`} />
                  <span className="text-[10px] text-gray-400 font-semibold tracking-wide">
                    {isOffline ? "Offline - reconnecting" : "Connected to Front Desk"}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {/* Per IFS-01 (2026-11-20, decision #318): the voice
                  call is a hotel-wide switch. When it is off the
                  button is gone entirely — there is no dead control
                  to tap. */}
              {intercomCallsEnabled && (
                <button
                  onClick={handleStartCall}
                  className="h-9 px-3 flex items-center gap-1.5 rounded-lg bg-primary hover:bg-primary-dark active:scale-[0.98] text-xs font-semibold text-white shadow-sm transition"
                >
                  <Phone size={14} />
                  Call Desk
                </button>
              )}
            </div>
          </div>

          {/* Fallback error message if mic permission fails */}
          {callError && (
            <div className="rounded bg-red-950/80 border border-red-800 p-2.5 text-[11px] text-red-200 flex gap-2 items-start animate-fade-in">
              <AlertCircle size={14} className="shrink-0 text-red-400 mt-0.5" />
              <div>
                <p className="font-semibold">{callError}</p>
                {/*
                 * The ONE exception to "the phone belongs to the
                 * voice-call-OFF world" (decision #335): the intercom
                 * call is on but it FAILED (no mic permission, no
                 * answer). The direct line is the guest's recovery
                 * there — without it the guest would be stuck.
                 */}
                <p className="mt-1">
                  Direct Line:{" "}
                  <a href={`tel:${hotelContact.frontDeskPhone}`} className="underline font-bold text-white">
                    {hotelContact.frontDeskPhone}
                  </a>
                </p>
              </div>
            </div>
          )}

          {/* Navigation Tabs */}
          <div className="flex gap-2 border-t border-white/10 pt-3 mt-1">
            <button
              onClick={() => handleTabChange("chat", "guest")}
              className={`flex-1 min-h-[44px] rounded-lg text-center text-sm font-bold transition flex items-center justify-center gap-2 relative ${
                activeTab === "chat" 
                  ? "bg-primary text-white shadow-sm"
                  : "bg-white/5 text-gray-300 hover:bg-white/10 hover:text-white"
              }`}
            >
              <MessageSquare size={18} />
              Chat Support
              {unreadFromFrontDesk > 0 && activeTab !== "chat" && (
                <span className="absolute -top-1 right-2 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-red-500 text-[8px] font-bold text-white shadow-sm animate-pulse">
                  {unreadFromFrontDesk > 9 ? "9+" : unreadFromFrontDesk}
                </span>
              )}
            </button>
            {isStoreEnabled && (
              <button
                onClick={() => handleTabChange("shop", "guest")}
                className={`flex-1 min-h-[44px] rounded-lg text-center text-sm font-bold transition flex items-center justify-center gap-2 ${
                  activeTab === "shop"
                    ? "bg-primary text-white shadow-sm"
                    : "bg-white/5 text-gray-300 hover:bg-white/10 hover:text-white"
                }`}
              >
                <ShoppingBag size={18} />
                {config.storeName}
              </button>
            )}
          </div>
        </header>

        {/* Tab Page Contents */}
        <div className="flex-1 flex flex-col min-h-0 bg-gray-50 overflow-hidden relative">
          
          {/* Active Chat Tab */}
          {activeTab === "chat" && (
            // Per IFS-01 (2026-11-20, decision #318): when the hotel
            // switches the chat off, the Chat tab shows a fallback card
            // instead of the thread + composer. The tab itself stays
            // visible so the guest is not left wondering where the chat
            // went — the card explains it and offers the one action
            // that still works.
            //
            // Per IFS-01 follow-up (2026-11-21, decision #335): WHICH
            // action that is depends on the VOICE CALL switch:
            //
            //   call ON  → the in-room call IS the next step, so the
            //               card's primary action is the "Call Desk"
            //               button (the same handler as the header
            //               button) and the phone number is the
            //               quiet secondary line.
            //   call OFF → the phone-only fallback: "Call Front Desk"
            //               with the number. Both switches off means
            //               there is no in-room channel left at all.
            inRoomChatTabSurface === "chat" ? (
            <div className="flex-1 flex flex-col justify-between min-h-0">
              {/* Real-time pinned order tracker bar */}
              {activeOrders.length > 0 && (
                <ChatOrderTrackerBar
                  orders={activeOrders}
                  roomNumber={roomNumber || roomId || ""}
                  onSelectOrder={handleOpenOrderInShop}
                />
              )}

              {/* Message scroll thread */}
              <div className="flex-1 overflow-y-auto p-4 space-y-4 min-h-0 select-text">
                {isOffline && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                    You're offline. New messages will sync when your connection returns.
                  </div>
                )}

                {messageError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    {messageError}
                  </div>
                )}

                {!allMessagesLoaded && messages.length >= messageLimit && (
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    className="mx-auto block min-h-[32px] px-4 rounded-lg border border-gray-200 bg-white text-[10px] font-bold text-gray-500 hover:bg-gray-50 hover:text-primary transition"
                  >
                    Load earlier messages
                  </button>
                )}

                {displayMessages.map((msg) => {
                  const liveStatusForMsg = msg.orderStatus || (msg.orderRef ? orderStatusByRef.get(msg.orderRef) : undefined);
                  const statusBadgeMeta = liveStatusForMsg
                    ? getOrderStatusMeta(liveStatusForMsg, roomNumber || roomId || "", "15-20 mins")
                    : null;

                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col max-w-[85%] ${
                        msg.sender === "guest" ? "ml-auto items-end" : "mr-auto items-start"
                      }`}
                    >
                      {/* Message Bubble */}
                      <div
                        className={`rounded-2xl px-4 py-2.5 text-sm shadow-sm leading-relaxed ${
                          msg.sender === "guest"
                            ? msg.isStoreOrder
                              ? "bg-primary-light text-primary-dark border border-primary/20 rounded-tr-none font-medium"
                              : msg.isQuickRequest
                                ? "bg-primary-light text-primary-dark border border-primary/20 rounded-tr-none font-bold"
                                : msg.isCancelledOrder
                                  ? "bg-red-50 text-red-700 border border-red-200 rounded-tr-none font-medium"
                                  : "bg-primary text-white rounded-tr-none"
                            : msg.isOrderStatusUpdate
                              ? "bg-white text-gray-900 border border-primary/25 rounded-tl-none"
                              : "bg-white text-gray-900 border border-gray-200 rounded-tl-none"
                        }`}
                      >
                        {msg.isQuickRequest && (
                          <span className="mb-1 block text-[10px] uppercase tracking-wider opacity-70">Quick request</span>
                        )}
                        {(msg.isOrderStatusUpdate || (msg.isStoreOrder && statusBadgeMeta)) && (
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                              {msg.isOrderStatusUpdate ? "Order Update" : "Spark Essentials Order"}
                            </span>
                            {statusBadgeMeta && (
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${statusBadgeMeta.badgeClass}`}
                              >
                                {statusBadgeMeta.badgeLabel}
                              </span>
                            )}
                          </div>
                        )}
                        {renderMessageTextWithOrderLinks(
                          msg.text,
                          msg.sender === "guest" && !msg.isQuickRequest && !msg.isCancelledOrder && !msg.isStoreOrder
                        )}
                      </div>

                      {/* Timestamp */}
                      <span className="text-[10px] text-gray-400 font-medium mt-1 px-1">
                        {msg.timestamp}
                      </span>
                    </div>
                  );
                })}

                <div ref={messagesEndRef} />
              </div>

              {/* Chat footer with quick requests and free-text inputs */}
              <div className="bg-white border-t border-gray-150 p-3.5 space-y-3">
                
                {quickRequests.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">Quick Requests</p>
                    <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none snap-x">
                      {quickRequests.map((req) => (
                        <button
                          key={req}
                          onClick={() => handleQuickRequest(req)}
                          className="snap-start shrink-0 min-h-[32px] px-3.5 rounded-full border border-gray-250 bg-white hover:bg-gray-50 active:scale-95 text-[11px] font-semibold text-gray-700 shadow-sm transition"
                        >
                          {req}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Standard Free text form */}
                <form onSubmit={handleSendMessage} className="flex gap-2 items-center">
                  <input
                    type="text"
                    placeholder="Type your request here..."
                    value={typedMessage}
                    onChange={(e) => setTypedMessage(e.target.value)}
                    required
                    className="flex-1 min-h-[44px] rounded-lg border border-gray-200 bg-gray-50/50 py-2 px-3.5 text-sm font-medium text-gray-900 outline-none transition focus:border-primary focus:bg-white focus:ring-2 focus:ring-primary-light"
                  />
                  <button
                    type="submit"
                    className="min-h-[44px] w-12 rounded-lg bg-primary hover:bg-primary-dark active:scale-[0.98] text-white flex items-center justify-center shadow-sm transition shrink-0"
                  >
                    <Send size={18} />
                  </button>
                </form>
              </div>

            </div>
            ) : (
              // Per IFS-01 follow-up (2026-11-21, decision #335): the
              // hotel switched the CHAT off. What the guest gets next
              // depends on the VOICE CALL switch:
              //
              //   call ON  → the in-room call IS the next step, so the
              //               card's primary action is the "Call Desk"
              //               button (the same handler as the header
              //               button) and the phone number is the
              //               quiet secondary line.
              //   call OFF → the phone-only fallback: "Call Front Desk"
              //               with the number. Both switches off means
              //               there is no in-room channel left at all.
              <IntercomUnavailableCard
                phone={hotelContact.frontDeskPhone}
                title="Chat is unavailable"
                message={
                  inRoomChatTabSurface === "call"
                    ? "Chat support is switched off at the moment. Use Call Desk to reach the front desk by voice."
                    : "Chat support is switched off at the moment. Please call the front desk and we will be happy to help."
                }
                icon={inRoomChatTabSurface === "call" ? <Phone size={24} /> : undefined}
                onCallDesk={inRoomChatTabSurface === "call" ? handleStartCall : undefined}
              />
            )
          )}

          {/* Active Store Tab */}
          {activeTab === "shop" && (
            <div ref={shopScrollRef} className="flex-1 flex flex-col justify-between overflow-y-auto p-4 space-y-5">
              
              {/* Active Delivery Status Tracker (Single or Multi-order) */}
              {selectedActiveOrder && (
                <div className="shrink-0 space-y-2.5">
                  {activeOrders.length > 1 && (
                    <div
                      role="tablist"
                      aria-label="Your active orders"
                      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 scrollbar-none"
                    >
                      {activeOrders.map((order) => {
                        const isSelected = order.orderId === selectedActiveOrder.orderId;
                        const meta = getOrderStatusMeta(order.status, roomNumber || roomId || "", order.estimatedDelivery);
                        return (
                          <button
                            key={order.orderId}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            onClick={() => setSelectedOrderId(order.orderId)}
                            className={`inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[11px] font-semibold transition ${
                              isSelected
                                ? "bg-gray-950 text-white shadow-sm"
                                : "bg-white text-gray-700 ring-1 ring-inset ring-gray-200 hover:bg-gray-50"
                            }`}
                          >
                            <span className="font-mono">{order.orderRef.split("-").slice(-1)[0] || order.orderRef}</span>
                            <span className="opacity-60">·</span>
                            <span>{meta.badgeLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <ActiveOrderWidget
                    order={selectedActiveOrder}
                    roomNumber={roomNumber || roomId || ""}
                    isCancelling={isCancellingOrder}
                    onCancelOrder={
                      selectedActiveOrder.isSynthetic || selectedActiveOrder.orderId === selectedActiveOrder.orderRef
                        ? undefined
                        : () => void handleCancelOrder(selectedActiveOrder)
                    }
                    onDismiss={() => handleDismissOrder(selectedActiveOrder.orderId)}
                  />
                </div>
              )}

              {/* Shop Header Intro */}
              <div className="space-y-1.5">
                <h2 className="text-xl font-heading tracking-tight lowercase text-primary flex items-center gap-1.5">
                  <ShoppingBag size={20} />
                  {config.storeName}
                </h2>
                <p className="text-xs text-gray-600 leading-relaxed">
                  Browse amenities and local Bohol goods. Items will be delivered directly to Room {roomNumber || roomId || ""}.
                </p>
              </div>

              {/*
               * Decision #337 (owner-specified 2026-11-21): the shop tab
               * carries NO phone link. The front-desk phone lives on the
               * chat card — one place, one next step.
               */}

              {/* GSD-01: Catalog Discovery — search + category chips
                  + result count + clear-all. Hidden while the live
                  catalog is still empty so the unavailable/empty
                  empty-state copy stays the single source of truth
                  in that case. */}
              {storeItems.length > 0 && (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search
                      size={14}
                      aria-hidden="true"
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                    />
                    <input
                      type="search"
                      inputMode="search"
                      value={storeSearch}
                      onChange={(event) => setStoreSearch(event.target.value)}
                      placeholder="Search the shop"
                      aria-label="Search the shop"
                      className="w-full min-h-[44px] rounded-lg border border-gray-200 bg-white pl-9 pr-9 py-2 text-sm text-gray-900 placeholder:text-gray-400 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
                    />
                    {storeSearch.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setStoreSearch("")}
                        aria-label="Clear search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 hover:text-gray-700 transition"
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  {representedStoreCategories.length > 0 && (
                    <div
                      role="tablist"
                      aria-label="Filter shop by category"
                      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 scrollbar-none"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={storeCategoryFilter === "all"}
                        aria-pressed={storeCategoryFilter === "all"}
                        onClick={() => setStoreCategoryFilter("all")}
                        className={`min-h-[44px] shrink-0 rounded-full px-4 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                          storeCategoryFilter === "all"
                            ? "bg-primary text-white shadow-sm"
                            : "bg-white text-gray-700 ring-1 ring-inset ring-gray-200 hover:bg-gray-50"
                        }`}
                      >
                        All
                      </button>
                      {representedStoreCategories.map((category) => {
                        const isActive = storeCategoryFilter === category;
                        return (
                          <button
                            key={category}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            aria-pressed={isActive}
                            onClick={() => setStoreCategoryFilter(category)}
                            className={`min-h-[44px] shrink-0 rounded-full px-4 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                              isActive
                                ? "bg-primary text-white shadow-sm"
                                : "bg-white text-gray-700 ring-1 ring-inset ring-gray-200 hover:bg-gray-50"
                            }`}
                          >
                            {STORE_CATEGORY_LABELS[category]}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      aria-pressed={storeInStockOnly}
                      onClick={() => setStoreInStockOnly((prev) => !prev)}
                      className={`min-h-[44px] inline-flex items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                        storeInStockOnly
                          ? "border-primary bg-primary-light text-primary"
                          : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                      }`}
                    >
                      {storeInStockOnly && <Check size={13} aria-hidden="true" />}
                      In stock only
                    </button>

                    <div className="relative ml-auto flex items-center">
                      <ArrowUpDown
                        size={13}
                        aria-hidden="true"
                        className="pointer-events-none absolute left-3 text-gray-400"
                      />
                      <select
                        value={storeSort}
                        onChange={(event) => setStoreSort(event.target.value as GuestStoreSortOption)}
                        aria-label="Sort shop items"
                        className="min-h-[44px] rounded-lg border border-gray-200 bg-white pl-8 pr-3 text-xs font-semibold text-gray-700 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
                      >
                        {GUEST_STORE_SORT_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-gray-500">
                    <span aria-live="polite">
                      {filteredStoreItems.length === storeItems.length
                        ? `${storeItems.length} item${storeItems.length === 1 ? "" : "s"} available`
                        : `${filteredStoreItems.length} of ${storeItems.length} item${storeItems.length === 1 ? "" : "s"} match your filters`}
                    </span>
                    {hasActiveStoreFilters && (
                      <button
                        type="button"
                        onClick={clearStoreFilters}
                        className="min-h-[28px] rounded-md px-2 text-[11px] font-semibold text-primary hover:bg-primary-light/40 transition"
                      >
                        Clear filters
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Items Grid */}
              <div className="grid gap-4 sm:grid-cols-2">
                {storeError && (
                  <div className="sm:col-span-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    {storeError}
                  </div>
                )}

                {storeItems.length === 0 && !storeError && (
                  <div className="sm:col-span-2 rounded-card bg-white p-6 text-center shadow-sm ring-1 ring-gray-200">
                    <ShoppingBag size={28} className="mx-auto text-gray-300" />
                    <p className="mt-3 text-sm font-bold text-gray-900">The shop is currently unavailable.</p>
                    <p className="mt-1 text-xs text-gray-500">
                      {intercomChatEnabled
                        ? "Please send a chat message for anything you need."
                        : "Chat support is switched off at the moment — tap Chat Support to reach the front desk."}
                    </p>
                  </div>
                )}

                {/* GSD-01: distinct no-match state — only when the
                    catalog has items but the active filter pair
                    produces zero. Different copy + a focused
                    "Clear filters" action so the user has an
                    obvious next step back to the full catalog. */}
                {storeItems.length > 0 && filteredStoreItems.length === 0 && !storeError && (
                  <div className="sm:col-span-2 rounded-card bg-white p-6 text-center shadow-sm ring-1 ring-gray-200">
                    <Search size={28} className="mx-auto text-gray-300" aria-hidden="true" />
                    <p className="mt-3 text-sm font-bold text-gray-900">No items match your filters.</p>
                    <p className="mt-1 text-xs text-gray-500">Try a different search or category.</p>
                    <button
                      type="button"
                      onClick={clearStoreFilters}
                      className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-primary px-4 text-xs font-semibold text-white shadow-sm transition hover:bg-primary-dark active:scale-[0.98]"
                    >
                      Clear filters
                    </button>
                  </div>
                )}

                {filteredStoreItems.map((item) => {
                  const cartQty = cart.find(i => i.item.id === item.id)?.quantity || 0;
                  const isOutOfStock = item.stock === 0;

                  return (
                    <div
                      key={item.id}
                      className="rounded-card bg-white p-4 shadow-sm ring-1 ring-gray-200/80 flex flex-col justify-between gap-3 transition hover:shadow-md"
                    >
                      <div className="space-y-2.5">
                        {/* Item photo — the crop is the thumbnail, the tap
                            opens the full photo (decision #342). */}
                        <div className="h-32 w-full rounded-lg overflow-hidden bg-gray-100 border border-gray-100 relative">
                          {item.imageUrl ? (
                            <StoreItemImage name={item.name} imageUrl={item.imageUrl} />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center bg-primary-light text-primary">
                              <ShoppingBag size={24} />
                            </div>
                          )}
                          {/* The badge floats OVER the photo — it must not
                              swallow the tap that opens the full view. */}
                          <div className="pointer-events-none absolute top-2 left-2">
                            {isOutOfStock ? (
                              <span className="inline-flex items-center rounded-full bg-red-50/95 px-2 py-0.5 text-[10px] font-bold text-red-700 ring-1 ring-inset ring-red-600/15 shadow-sm">
                                Out of Stock
                              </span>
                            ) : item.stock !== null ? (
                              <span className="inline-flex items-center rounded-full bg-amber-50/95 px-2 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-inset ring-amber-600/15 shadow-sm">
                                {item.stock} Left
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-green-50/95 px-2 py-0.5 text-[10px] font-bold text-green-700 ring-1 ring-inset ring-green-600/15 shadow-sm">
                                Available
                              </span>
                            )}
                          </div>
                        </div>

                        <div>
                          <h3 className="text-sm font-bold text-gray-900 leading-snug">{item.name}</h3>
                          {item.description && (
                            <p className="text-xs text-gray-500 mt-1 leading-relaxed line-clamp-2">{item.description}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-gray-100 pt-3">
                        <span className="text-sm font-bold text-gray-950">
                          {formatPrice(item.price)}
                        </span>

                        {isOutOfStock ? (
                          <button
                            disabled
                            className="min-h-[36px] px-3.5 rounded-lg bg-gray-100 text-xs font-semibold text-gray-400 cursor-not-allowed"
                          >
                            Sold Out
                          </button>
                        ) : cartQty > 0 ? (
                          <div className="flex items-center gap-2 bg-primary-light px-1.5 py-1 rounded-lg border border-primary/20">
                            <button
                              type="button"
                              aria-label={`Decrease ${item.name} quantity`}
                              onClick={() => updateCartQuantity(item.id, -1)}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-primary-dark hover:bg-white/70 transition"
                            >
                              <Minus size={14} />
                            </button>
                            <span className="min-w-[1.25rem] text-center text-xs font-bold text-primary-dark">{cartQty}</span>
                            <button
                              type="button"
                              aria-label={`Increase ${item.name} quantity`}
                              onClick={() => addToCart(item)}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-primary-dark hover:bg-white/70 transition disabled:opacity-40"
                              disabled={item.stock !== null && cartQty >= item.stock}
                            >
                              <Plus size={14} />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="min-h-[36px] px-4 rounded-lg bg-primary hover:bg-primary-dark text-xs font-semibold text-white shadow-sm transition active:scale-95"
                          >
                            Add
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Bottom margin buffer */}
              <div className="h-14 shrink-0" />
            </div>
          )}

        </div>

        {/* Floating Cart Panel (Triggers Drawer) */}
        {activeTab === "shop" && getCartCount() > 0 && !showCartDrawer && (
          <div className="absolute bottom-4 left-4 right-4 bg-gray-950 text-white p-3.5 rounded-xl shadow-lg z-30 flex justify-between items-center animate-fade-in border border-white/10">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-lg bg-primary flex items-center justify-center relative">
                <ShoppingBag size={16} />
                <span className="absolute -top-1.5 -right-1.5 h-4 min-w-4 px-1 rounded-full bg-red-600 text-[9px] font-bold text-white flex items-center justify-center">
                  {getCartCount()}
                </span>
              </div>
              <div>
                <p className="text-xs font-semibold text-gray-300">My Basket</p>
                <p className="text-sm font-bold text-white mt-0.5">{formatPrice(getCartSubtotal())}</p>
              </div>
            </div>

            <button
              onClick={() => {
                setCheckoutStep("cart");
                setShowCartDrawer(true);
              }}
              className="min-h-[36px] px-4 rounded-lg bg-primary hover:bg-primary-dark active:scale-[0.98] text-xs font-semibold text-white shadow-sm transition flex items-center gap-1"
            >
              Checkout
              <ChevronRight size={14} />
            </button>
          </div>
        )}

        {/* Stay Verification Modal Prompt */}
        {showNamePrompt && (
          <div className="absolute inset-0 bg-gray-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-6">
            <div className="w-full bg-white rounded-card-lg p-6 shadow-2xl border border-gray-150 space-y-6">
              <div className="text-center space-y-1.5">
                <div className="h-12 w-12 rounded-full bg-primary-light flex items-center justify-center mx-auto text-primary">
                  <Sparkles size={24} />
                </div>
                <h2 className="font-heading text-2xl tracking-tight text-gray-950 mt-4 lowercase">
                  Welcome to {config.brandName}
                </h2>
                <p className="text-xs text-gray-600">
                  Enter the booking last name for Room {roomNumber || roomId || "guest"} to start your front desk session.
                </p>
              </div>

              <form onSubmit={handleNameSubmit} className="space-y-4">
                <label className="grid gap-2 text-xs font-semibold text-gray-700">
                  Booking last name
                  <input
                    type="text"
                    required
                    placeholder="e.g. Santos"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    disabled={isVerifyingGuest}
                    className="min-h-[44px] w-full rounded-lg border border-gray-200 bg-gray-50/50 py-2 px-3 text-sm font-medium text-gray-900 outline-none transition focus:border-primary focus:bg-white"
                  />
                </label>

                {verificationError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    {verificationError}
                  </div>
                )}

                <PrimaryButton type="submit" disabled={isVerifyingGuest} className="w-full text-sm font-semibold">
                  {isVerifyingGuest ? (
                    <span className="inline-flex items-center justify-center gap-2">
                      <Loader2 size={16} className="animate-spin" />
                      Verifying
                    </span>
                  ) : (
                    "Start Chatting"
                  )}
                </PrimaryButton>
              </form>
            </div>
          </div>
        )}

        {/* Shopping Cart Drawer Sheet */}
        {showCartDrawer && (
          <div className="absolute inset-0 bg-gray-950/50 backdrop-blur-sm z-40 flex items-end">
            <div className="w-full bg-white rounded-t-card-lg max-h-[85vh] overflow-y-auto flex flex-col justify-between shadow-2xl border-t border-gray-150">
              
              {/* Header */}
              <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-white border-b border-gray-150">
                <h3 className="font-bold text-sm text-gray-900">
                  {checkoutStep === "cart" ? "Your Basket" : "Payment & Checkout"}
                </h3>
                <button
                  type="button"
                  aria-label="Close basket"
                  onClick={() => setShowCartDrawer(false)}
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700 transition"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Step 1: Cart listing */}
              {checkoutStep === "cart" && (
                <div className="p-5 flex-1 overflow-y-auto space-y-4">
                  <div className="divide-y divide-gray-100">
                    {cart.map((item) => (
                      <div key={item.item.id} className="py-3.5 flex justify-between items-center gap-3">
                        <div className="space-y-0.5">
                          <p className="text-xs font-bold text-gray-900">{item.item.name}</p>
                          <p className="text-xs text-gray-500 font-medium">
                            {formatPrice(item.item.price)} each
                          </p>
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="flex items-center gap-2.5 bg-gray-100 px-2 py-1.5 rounded-lg border border-gray-200">
                            <button
                              type="button"
                              onClick={() => updateCartQuantity(item.item.id, -1)}
                              className="text-gray-500 hover:text-gray-950"
                            >
                              <Minus size={12} />
                            </button>
                            <span className="text-xs font-bold text-gray-800">{item.quantity}</span>
                            <button
                              type="button"
                              onClick={() => updateCartQuantity(item.item.id, 1)}
                              className="text-gray-500 hover:text-gray-950"
                              disabled={item.item.stock !== null && item.quantity >= item.item.stock}
                            >
                              <Plus size={12} />
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => removeFromCart(item.item.id)}
                            className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 transition"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="border-t border-gray-150 pt-4 space-y-3">
                    <div className="flex justify-between text-sm font-semibold">
                      <span className="text-gray-600">Total Items:</span>
                      <span className="text-gray-950">{getCartCount()}</span>
                    </div>
                    <div className="flex justify-between text-base font-bold">
                      <span className="text-gray-900 font-heading lowercase">Total to Pay:</span>
                      <span className="text-primary-dark">{formatPrice(getCartSubtotal())}</span>
                    </div>
                  </div>

                  <div className="pt-4">
                    <button
                      type="button"
                      onClick={() => setCheckoutStep("payment")}
                      className="w-full min-h-[44px] rounded-lg bg-primary hover:bg-primary-dark text-xs font-semibold text-white shadow-sm flex items-center justify-center gap-1.5 transition active:scale-95"
                    >
                      Choose Payment Method
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              )}

              {/* Step 2: Payment Selector */}
              {checkoutStep === "payment" && (
                <form onSubmit={handleCheckoutSubmit} className="p-5 flex-1 space-y-6">
                  {/* Payment selection list */}
                  <div className="space-y-3">
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Select Payment Option</p>

                    {storePaymentMethods.length === 0 ? (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-medium text-amber-800">
                        Store checkout is temporarily unavailable because no payment method is enabled. Please message the front desk.
                      </div>
                    ) : (
                      storePaymentMethods.map((method) => {
                        const helperText =
                          method.method === "cod"
                            ? "Pay cash when items are delivered."
                            : method.method === "add-to-bill"
                              ? "This will be added to your room bill and collected at checkout."
                              : `Send payment via ${method.label}, then upload your receipt screenshot.`;

                        return (
                          <label
                            key={method.method}
                            className={`block rounded-lg border p-3.5 cursor-pointer relative transition ${
                              paymentMethod === method.method
                                ? "border-primary bg-primary-light/10"
                                : "border-gray-250 hover:bg-gray-50"
                            }`}
                          >
                            <input
                              type="radio"
                              name="payment"
                              value={method.method}
                              checked={paymentMethod === method.method}
                              onChange={() => setPaymentMethod(method.method)}
                              className="sr-only"
                            />
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <p className="text-xs font-bold text-gray-900">{method.label}</p>
                                <p className="text-[10px] text-gray-500 font-medium mt-0.5">{helperText}</p>
                              </div>
                              {paymentMethod === method.method && <div className="h-4 w-4 rounded-full bg-primary border-2 border-white ring-2 ring-primary shrink-0" />}
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>

                  {/* Bill Warning banner */}
                  {paymentMethod === "add-to-bill" && (
                    <div className="rounded-lg bg-blue-50 border border-blue-200 p-3.5 text-[11px] text-blue-800 flex gap-2">
                      <Info size={16} className="text-blue-500 shrink-0 mt-0.5" />
                      <p>
                        This order will be registered to your room folio. Payment will be collected along with room taxes at the front desk when checking out.
                      </p>
                    </div>
                  )}

                  {/* Online payment details + screenshot upload —
                      shown for ANY non-`cod`/non-`add-to-bill` method
                      configured in Settings → Payment Methods. The
                      rendering is identical for every method: the
                      method's QR (if any) + its account name +
                      account number + a required screenshot. */}
                  {isOnlinePaymentMethod(paymentMethod) && currentPaymentMethodConfig && (
                    <div className="rounded-lg bg-gray-50 border border-gray-200 p-4 space-y-4">
                      <div className="space-y-2">
                        <p className="text-xs font-bold text-gray-700 text-center">
                          {currentPaymentMethodConfig.label} Transfer Details
                        </p>
                        {currentPaymentMethodConfig.qrUrl && (
                          /* Per decision #320 (2026-11-19): the QR is a
                             TILE — full-size view + download. */
                          <PaymentQrCode
                            method={currentPaymentMethodConfig.method}
                            label={currentPaymentMethodConfig.label}
                            qrUrl={currentPaymentMethodConfig.qrUrl}
                            imageClassName="h-36 w-36 rounded-lg border border-gray-200 bg-white object-contain p-2"
                          />
                        )}
                        <div className="text-[10px] text-gray-500 space-y-1">
                          {currentPaymentMethodConfig.accountName && (
                            <p>Account name: <span className="font-semibold text-gray-700">{currentPaymentMethodConfig.accountName}</span></p>
                          )}
                          {currentPaymentMethodConfig.accountNumber && (
                            <p>Account number: <span className="font-semibold text-gray-700">{currentPaymentMethodConfig.accountNumber}</span></p>
                          )}
                          {currentPaymentMethodConfig.accountInfo && (
                            <p>{currentPaymentMethodConfig.accountInfo}</p>
                          )}
                          {!currentPaymentMethodConfig.accountName && !currentPaymentMethodConfig.accountNumber && !currentPaymentMethodConfig.accountInfo && (
                            <p>Account: {config.legalName}</p>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2">
                        <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Upload Receipt screenshot</p>

                        {gcashPreview ? (
                          <div className="relative rounded-lg overflow-hidden border border-gray-200 max-h-36 flex justify-center bg-black">
                            <img src={gcashPreview} alt="Payment Proof" className="h-full object-contain" />
                            <button
                              type="button"
                              onClick={() => {
                                setGcashFile(null);
                                setGcashPreview(null);
                              }}
                              className="absolute top-2 right-2 h-7 w-7 rounded-full bg-red-600 text-white flex items-center justify-center shadow"
                            >
                              <X size={14} />
                            </button>
                          </div>
                        ) : (
                          <label className="flex flex-col items-center justify-center border-2 border-dashed border-gray-300 rounded-lg h-28 hover:bg-gray-100 cursor-pointer transition">
                            <div className="flex flex-col items-center justify-center pt-5 pb-6 text-center px-4">
                              <Upload size={20} className="text-gray-400 mb-1.5" />
                              <p className="text-xs font-semibold text-gray-600">Click to upload image</p>
                              <p className="text-[9px] text-gray-400 mt-0.5">JPG, PNG up to 5MB</p>
                            </div>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              className="hidden"
                              onChange={handleFileChange}
                              required
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Inline error inside payment drawer */}
                  {storeError && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700">
                      {storeError}
                    </div>
                  )}

                  {/* Action buttons */}
                  <div className="flex gap-3 pt-2">
                    <GhostButton 
                      type="button" 
                      onClick={() => setCheckoutStep("cart")}
                      className="flex-1 text-xs font-semibold border-gray-200 text-gray-700 hover:bg-gray-50 min-h-[44px]"
                    >
                      Back
                    </GhostButton>
                    <PrimaryButton
                      type="submit"
                      disabled={isUploadingProof || storePaymentMethods.length === 0}
                      className="flex-[2] text-xs font-semibold min-h-[44px]"
                    >
                      {isUploadingProof ? (
                        <span className="flex items-center justify-center gap-1.5">
                          <Loader2 className="animate-spin h-4 w-4" />
                          Submitting Order...
                        </span>
                      ) : (
                        `Place Order (${formatPrice(getCartSubtotal())})`
                      )}
                    </PrimaryButton>
                  </div>
                </form>
              )}

            </div>
          </div>
        )}

        {/* Order Submitted Success Modal */}
        <OrderSuccessModal
          order={lastSubmittedOrder || selectedActiveOrder}
          roomNumber={roomNumber || roomId || ""}
          open={showOrderSuccessModal}
          showChatAction={intercomChatEnabled}
          onTrackOrder={handleTrackOrderFromModal}
          onViewInChat={handleViewOrderInChat}
          onClose={() => setShowOrderSuccessModal(false)}
        />

      </div>
    </main>
  );
}
