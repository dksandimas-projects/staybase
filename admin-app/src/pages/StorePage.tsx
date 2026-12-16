import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowUpDown,
  BedDouble,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Download,
  Eye,
  FlaskConical,
  Image as ImageIcon,
  Loader2,
  Package,
  Pencil,
  Plus,
  Search,
  Settings,
  ShoppingBag,
  Trash2,
  X
} from "lucide-react";
import {
  compressImageFile,
  doesStorePaymentMethodRequireReference
} from "@spark-inn/shared";
import { useAdmin, type StoreItem, type StoreOrder } from "../context/AdminContext";
import { DataTable, type DataTableColumn } from "../components/DataTable";
import { StatusBadge } from "../components/StatusBadge";
import { Drawer } from "../components/Drawer";
import { Modal } from "../components/Modal";
import { ConfirmForm } from "../components/ConfirmForm";
import { CreateStoreOrderModal } from "../components/CreateStoreOrderModal";
import {
  StoreOrderPaymentConfirmModal,
  type StoreOrderPaymentConfirmationPayload,
  type StoreOrderPaymentModalMode
} from "../components/StoreOrderPaymentConfirmModal";
import { useToast } from "../components/Toast";
import { formatPrice } from "../utils/format";
import {
  buildStoreOrdersCsv,
  getNextStoreOrderAction,
  triggerCsvDownload
} from "../utils/bookingsExport";
import {
  STORE_ADVANCED_FILTER_PARAM_KEYS,
  STORE_FILTER_PARAM_KEYS,
  clearFilterParams
} from "../utils/listFilterParams";
import {
  ADMIN_STORE_SORT_OPTIONS,
  ADMIN_STORE_STATUS_OPTIONS,
  ADMIN_STORE_STOCK_OPTIONS,
  filterAndSortAdminStoreItems,
  hasActiveAdminStoreFilters,
  type AdminStoreSortOption,
  type AdminStoreStatusFilter,
  type AdminStoreStockFilter
} from "../utils/storeCatalogView";

type StorePageTab = "orders" | "inventory";
type StoreCategory = StoreItem["category"];
type StoreQuickView =
  | "all"
  | "needs-action"
  | "placed"
  | "preparing"
  | "out-for-delivery"
  | "delivered-today"
  | "add-to-bill"
  | "payment-pending"
  | "cancelled";

const STORE_ORDER_STATUS_FILTER_OPTIONS = [
  { value: "placed", label: "Placed" },
  { value: "confirmed", label: "Confirmed" },
  { value: "out-for-delivery", label: "Out for delivery" },
  { value: "delivered", label: "Delivered" },
  { value: "cancelled", label: "Cancelled" }
];

const storeCategories: { value: StoreCategory; label: string }[] = [
  { value: "drinks", label: "Drinks" },
  { value: "snacks", label: "Snacks" },
  { value: "toiletries", label: "Toiletries" },
  { value: "rentals", label: "Rentals" },
  { value: "other", label: "Other" }
];

export function StorePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const {
    currentUser,
    bookings,
    rooms,
    paymentMethods,
    storeConfig,
    storeItems,
    storeOrders,
    testRuns,
    addStoreItem,
    updateStoreItem,
    deleteStoreItem,
    createStoreOrder,
    updateStoreOrderStatus,
    billStoreOrder
  } = useAdmin();

  const readParam = (key: string, fallback = "") => searchParams.get(key) ?? fallback;
  const writeParams = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(updates)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    setSearchParams(next, { replace: true });
  };

  const activeTab: StorePageTab = readParam("tab", "orders") === "inventory" ? "inventory" : "orders";
  const setActiveTab = (tab: StorePageTab) => writeParams({ tab: tab === "orders" ? null : tab });

  const today = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, []);

  const lowStockThreshold = Number(storeConfig?.lowStockThreshold ?? 3);

  // =========================================================================
  // ORDERS STATE & FILTERS (synced to URL)
  // =========================================================================
  const storeQuickView = readParam("sqv", "all") as StoreQuickView;
  const setStoreQuickView = (v: StoreQuickView) => writeParams({ sqv: v === "all" ? null : v, ss: null });
  const storeSearch = readParam("sq", "");
  const setStoreSearch = (v: string) => writeParams({ sq: v || null });
  const storeStatusFilter = readParam("ss", "all");
  const setStoreStatusFilter = (v: string) =>
    writeParams(v === "all" ? { ss: null } : { ss: v, sqv: null });

  const sDateFrom = readParam("sdf", "");
  const setSDateFrom = (v: string) => writeParams({ sdf: v || null });
  const sDateTo = readParam("sdt", "");
  const setSDateTo = (v: string) => writeParams({ sdt: v || null });
  const sRoom = readParam("sr", "");
  const setSRoom = (v: string) => writeParams({ sr: v || null });
  const sPaymentMethod = readParam("spm", "");
  const setSPaymentMethod = (v: string) => writeParams({ spm: v || null });
  const sBilling = readParam("sbl", "");
  const setSBilling = (v: string) => writeParams({ sbl: v || null });
  const sBilled = readParam("sbd", "");
  const setSBilled = (v: string) => writeParams({ sbd: v || null });
  const sPayProof = readParam("spp", "");
  const setSPayProof = (v: string) => writeParams({ spp: v || null });

  const [showStoreFilters, setShowStoreFilters] = useState(false);
  const [pageSize, setPageSize] = useState<number>(25);
  const [storePage, setStorePage] = useState<number>(1);
  const [quickAdvancingOrderId, setQuickAdvancingOrderId] = useState<string | null>(null);
  const [showCreateStoreOrderModal, setShowCreateStoreOrderModal] = useState(false);
  const [storePaymentModal, setStorePaymentModal] = useState<{
    order: StoreOrder;
    mode: StoreOrderPaymentModalMode;
    targetStatus: "confirmed" | "delivered";
  } | null>(null);
  const [isConfirmingStorePayment, setIsConfirmingStorePayment] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<StoreOrder | null>(null);
  const [isOrderDrawerOpen, setIsOrderDrawerOpen] = useState(false);
  const [showOrderCancelForm, setShowOrderCancelForm] = useState(false);
  const [imagePreview, setImagePreview] = useState<{ title: string; url: string } | null>(null);

  const clearStoreOrderFilters = () =>
    writeParams(clearFilterParams(STORE_FILTER_PARAM_KEYS));
  const clearStoreAdvancedFilters = () =>
    writeParams(clearFilterParams(STORE_ADVANCED_FILTER_PARAM_KEYS));

  // Keep selectedOrder synced when storeOrders updates in real time
  useEffect(() => {
    if (!selectedOrder) return;
    const fresh = storeOrders.find((o) => o.id === selectedOrder.id);
    if (fresh && fresh !== selectedOrder) {
      setSelectedOrder(fresh);
    }
  }, [storeOrders, selectedOrder]);

  useEffect(() => {
    setShowOrderCancelForm(false);
  }, [selectedOrder?.id]);

  // Deep-link handling: ?orderRef=... -> sq=...; ?orderId=... opens drawer
  const processedDeepLinkRef = useRef<string>("");
  useEffect(() => {
    const serialized = Array.from(searchParams.entries()).sort().join("&");
    if (serialized === processedDeepLinkRef.current) return;
    processedDeepLinkRef.current = serialized;

    const orderRef = searchParams.get("orderRef");
    if (orderRef && !searchParams.get("sq")) {
      writeParams({ sq: orderRef, orderRef: null });
      return;
    }

    const orderId = searchParams.get("orderId");
    if (orderId) {
      const match = storeOrders.find((order) => order.id === orderId);
      if (match) {
        setSelectedOrder(match);
        setIsOrderDrawerOpen(true);
      }
    }
  }, [searchParams, storeOrders]);

  const onsitePaymentMethodOptions = useMemo(() => {
    const seen = new Set<string>();
    return (paymentMethods || []).filter((pm) => {
      const key = (pm.method || "").trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [paymentMethods]);

  const getStorePaymentLabel = (methodKey: string) => {
    const matched = paymentMethods.find((entry) => entry.method.trim() === methodKey);
    if (matched?.label) return matched.label;
    if (methodKey === "add-to-bill") return "Room Bill";
    if (methodKey === "cod") return "Cash on Delivery";
    return methodKey;
  };

  const getStoreOrderRequiredModal = (
    order: StoreOrder,
    nextStatus: StoreOrder["status"]
  ): { mode: StoreOrderPaymentModalMode; targetStatus: "confirmed" | "delivered" } | null => {
    const total = Number(order.totalAmount || 0);
    if (total <= 0) return null;

    if (nextStatus === "delivered" && order.paymentMethod === "cod") {
      return { mode: "cod-deliver", targetStatus: "delivered" };
    }

    if (
      (nextStatus === "confirmed" || nextStatus === "delivered") &&
      !order.paymentReferenceNumber &&
      doesStorePaymentMethodRequireReference(order.paymentMethod, paymentMethods)
    ) {
      return { mode: "reference-confirm", targetStatus: nextStatus };
    }

    return null;
  };

  const handleConfirmStorePaymentModal = async (payload: StoreOrderPaymentConfirmationPayload) => {
    if (!storePaymentModal) return;
    const { order, mode, targetStatus } = storePaymentModal;
    setIsConfirmingStorePayment(true);
    try {
      await updateStoreOrderStatus(order.id, targetStatus, "", payload);

      const nowIso = new Date().toISOString();
      const cashChange = mode === "cod-deliver" && typeof payload.amountReceived === "number"
        ? Math.max(0, Math.round((payload.amountReceived - Number(order.totalAmount || 0)) * 100) / 100)
        : null;

      setSelectedOrder((prev) => {
        if (!prev || prev.id !== order.id) return prev;
        return {
          ...prev,
          status: targetStatus,
          ...(targetStatus === "delivered" ? { deliveredAt: nowIso } : {}),
          ...(mode === "cod-deliver"
            ? {
                cashAmountReceived: payload.amountReceived ?? null,
                cashChangeAmount: cashChange,
                paymentConfirmedAt: nowIso
              }
            : {}),
          ...(payload.paymentReferenceNumber
            ? {
                paymentReferenceNumber: payload.paymentReferenceNumber,
                paymentConfirmedAt: nowIso
              }
            : {})
        };
      });

      if (mode === "cod-deliver") {
        const changeNote = cashChange && cashChange > 0
          ? ` Received ${formatPrice(payload.amountReceived || 0)} · Change: ${formatPrice(cashChange)}.`
          : " Exact cash received.";
        toast.success("Cash payment confirmed & delivered", `${order.orderRef} marked delivered.${changeNote}`);
      } else if (targetStatus === "delivered") {
        toast.success("Payment verified & delivered", `${order.orderRef} delivered with ref ${payload.paymentReferenceNumber}.`);
      } else {
        toast.success("Order confirmed", `${order.orderRef} confirmed with payment ref ${payload.paymentReferenceNumber}.`);
      }

      setStorePaymentModal(null);
    } finally {
      setIsConfirmingStorePayment(false);
    }
  };

  const handleCancelOrder = async (reason: string) => {
    if (!selectedOrder) return;
    try {
      await updateStoreOrderStatus(selectedOrder.id, "cancelled", reason);
      setSelectedOrder((prev) => (prev ? { ...prev, status: "cancelled", cancellationReason: reason } : null));
      toast.success("Order cancelled", reason ? `Reason: ${reason}` : `Order ${selectedOrder.orderRef} cancelled.`);
      setShowOrderCancelForm(false);
    } catch (error) {
      toast.error("Could not cancel the order", error instanceof Error ? error.message : String(error));
    }
  };

  const storeQuickViewPredicate = (order: any, qv: StoreQuickView): boolean => {
    switch (qv) {
      case "needs-action":
        return order.status === "placed" || (order.paymentProofUrl && order.status === "payment-uploaded");
      case "placed":
        return order.status === "placed";
      case "preparing":
        return order.status === "confirmed";
      case "out-for-delivery":
        return order.status === "out-for-delivery";
      case "delivered-today":
        return order.status === "delivered" && (order.deliveredAt || "").startsWith(today);
      case "add-to-bill":
        return order.status === "delivered" && !order.billedToRoom && !order.isBilled;
      case "payment-pending":
        return Boolean(order.paymentProofUrl && order.status === "payment-uploaded");
      case "cancelled":
        return order.status === "cancelled";
      default:
        return true;
    }
  };

  const matchesStoreAdvanced = (order: any): boolean => {
    if (sRoom && order.roomNumber !== sRoom) return false;
    if (sPaymentMethod && order.paymentMethod !== sPaymentMethod) return false;
    if (sBilling === "direct" && order.paymentMethod === "add-to-bill") return false;
    if (sBilling === "add-to-bill" && order.paymentMethod !== "add-to-bill") return false;
    if (sBilled === "billed" && !order.isBilled) return false;
    if (sBilled === "unbilled" && order.isBilled) return false;
    if (sPayProof === "uploaded" && !order.paymentProofUrl) return false;
    if (sPayProof === "verified" && order.status !== "payment-confirmed") return false;
    if (sDateFrom && (order.createdAt || "") < sDateFrom) return false;
    if (sDateTo && (order.createdAt || "") > sDateTo) return false;
    return true;
  };

  const filteredOrders = useMemo(() => {
    const rows = storeOrders.filter((order) => {
      const s = storeSearch.toLowerCase().trim();
      const matchesSearch =
        !s ||
        order.guestName?.toLowerCase().includes(s) ||
        order.orderRef?.toLowerCase().includes(s) ||
        order.roomNumber?.includes(s) ||
        (order.bookingId || "").toLowerCase().includes(s) ||
        (order.notes || "").toLowerCase().includes(s) ||
        (order.items || []).some((i: any) => (i.name || "").toLowerCase().includes(s));
      const matchesStatus = storeStatusFilter === "all" || order.status === storeStatusFilter;
      const matchesQV = storeQuickView === "all" || storeQuickViewPredicate(order, storeQuickView);
      const matchesAdvanced = matchesStoreAdvanced(order);
      return matchesSearch && matchesStatus && matchesQV && matchesAdvanced;
    });
    rows.sort((a: any, b: any) => {
      const aAction = storeQuickViewPredicate(a, "needs-action") ? 0 : 1;
      const bAction = storeQuickViewPredicate(b, "needs-action") ? 0 : 1;
      if (aAction !== bAction) return aAction - bAction;
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });
    return rows;
  }, [
    storeOrders,
    storeSearch,
    storeStatusFilter,
    storeQuickView,
    sRoom,
    sPaymentMethod,
    sBilling,
    sBilled,
    sPayProof,
    sDateFrom,
    sDateTo,
    today
  ]);

  const storeQuickViews: { id: StoreQuickView; label: string; desc: string }[] = [
    { id: "all", label: "All orders", desc: "All store orders" },
    { id: "needs-action", label: "Needs action", desc: "Requires attention" },
    { id: "placed", label: "Placed", desc: "Awaiting confirmation" },
    { id: "preparing", label: "Preparing", desc: "Confirmed, in progress" },
    { id: "out-for-delivery", label: "Out for delivery", desc: "On the way" },
    { id: "delivered-today", label: "Delivered today", desc: "Completed today" },
    { id: "add-to-bill", label: "Add to room bill", desc: "Not yet billed" },
    { id: "payment-pending", label: "Payment pending", desc: "Proof uploaded" },
    { id: "cancelled", label: "Cancelled", desc: "Cancelled orders" }
  ];

  const quickViewCount = (qvId: StoreQuickView): number =>
    qvId === "all"
      ? storeOrders.length
      : storeOrders.filter((o) => storeQuickViewPredicate(o, qvId)).length;

  const activeOrderChips: Array<{ id: string; label: string; onRemove: () => void }> = [];
  if (storeQuickView !== "all") {
    const def = storeQuickViews.find((q) => q.id === storeQuickView);
    activeOrderChips.push({
      id: `qv-${storeQuickView}`,
      label: def?.label || storeQuickView,
      onRemove: () => setStoreQuickView("all")
    });
  }
  if (storeSearch) {
    activeOrderChips.push({
      id: "search",
      label: `Search: "${storeSearch}"`,
      onRemove: () => setStoreSearch("")
    });
  }
  if (storeStatusFilter !== "all") {
    const storeStatusLabel =
      STORE_ORDER_STATUS_FILTER_OPTIONS.find((o) => o.value === storeStatusFilter)?.label ||
      storeStatusFilter;
    activeOrderChips.push({
      id: "status",
      label: `Status: ${storeStatusLabel}`,
      onRemove: () => setStoreStatusFilter("all")
    });
  }
  if (sRoom) activeOrderChips.push({ id: "sRoom", label: `Room: ${sRoom}`, onRemove: () => setSRoom("") });
  if (sPaymentMethod) activeOrderChips.push({ id: "sPaymentMethod", label: `Method: ${sPaymentMethod}`, onRemove: () => setSPaymentMethod("") });
  if (sBilling) activeOrderChips.push({ id: "sBilling", label: sBilling === "direct" ? "Direct pay" : "Add to bill", onRemove: () => setSBilling("") });
  if (sBilled) activeOrderChips.push({ id: "sBilled", label: sBilled === "billed" ? "Billed" : "Unbilled", onRemove: () => setSBilled("") });
  if (sPayProof) activeOrderChips.push({ id: "sPayProof", label: `Proof: ${sPayProof}`, onRemove: () => setSPayProof("") });
  if (sDateFrom || sDateTo) {
    activeOrderChips.push({
      id: "sDate",
      label: `Dates: ${sDateFrom || "any"} – ${sDateTo || "any"}`,
      onRemove: () => writeParams({ sdf: null, sdt: null })
    });
  }

  const advancedCount = [
    storeStatusFilter !== "all" ? storeStatusFilter : "",
    sRoom,
    sPaymentMethod,
    sBilling,
    sBilled,
    sPayProof,
    sDateFrom || sDateTo ? "dates" : ""
  ].filter(Boolean).length;

  const activeStoreOrderCount = useMemo(
    () =>
      storeOrders.filter(
        (o) => o.status === "placed" || o.status === "confirmed" || o.status === "out-for-delivery"
      ).length,
    [storeOrders]
  );

  const storeTotalPages = Math.max(1, Math.ceil(filteredOrders.length / pageSize));
  const safeStorePage = Math.min(storePage, storeTotalPages);
  const paginatedStoreOrders = useMemo(
    () => filteredOrders.slice((safeStorePage - 1) * pageSize, safeStorePage * pageSize),
    [filteredOrders, safeStorePage, pageSize]
  );

  const handleExportFilteredCsv = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const csv = buildStoreOrdersCsv(filteredOrders);
    triggerCsvDownload(csv, `store-orders-${stamp}.csv`);
    toast.success(
      "CSV exported",
      `Downloaded ${filteredOrders.length} store order${filteredOrders.length === 1 ? "" : "s"}.`
    );
  };

  const handleOrderRowClick = (row: StoreOrder) => {
    setSelectedOrder(row);
    setIsOrderDrawerOpen(true);
  };

  const storeColumns: Array<DataTableColumn<StoreOrder>> = [
    {
      key: "orderRef",
      header: "Order Ref",
      render: (row) => (
        <span className="inline-flex items-center gap-1.5">
          {row.orderRef}
          {row.isTestData && (
            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">
              TEST
            </span>
          )}
        </span>
      )
    },
    {
      key: "roomNumber",
      header: "Room",
      render: (row) => {
        if (row.roomNumber === "WALK-IN" || row.roomId === "walk-in") {
          return (
            <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold text-gray-700">
              Walk-in
            </span>
          );
        }
        const linkedBooking = bookings.find(
          (b) =>
            (row.bookingId && b.id === row.bookingId) ||
            (b.roomNumber === row.roomNumber && ["checked-in", "confirmed", "payment-confirmed"].includes(b.status))
        );
        if (!linkedBooking) {
          return <span>{row.roomNumber}</span>;
        }
        return (
          <button
            type="button"
            data-testid={`store-jump-booking-${row.orderRef}`}
            onClick={(e) => {
              e.stopPropagation();
              navigate(`/bookings?bookingId=${encodeURIComponent(linkedBooking.id)}`);
            }}
            title={`Open booking ${linkedBooking.bookingRef}`}
            className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-primary hover:underline"
          >
            Room {row.roomNumber}
          </button>
        );
      }
    },
    { key: "guestName", header: "Guest" },
    {
      key: "itemsSummary",
      header: "Items Ordered",
      render: (row) => (
        <span className="text-xs text-gray-500">
          {row.items.map((i) => `${i.name} x${i.quantity}`).join(", ")}
        </span>
      )
    },
    {
      key: "totalAmount",
      header: "Total",
      align: "end",
      render: (row) => <strong className="font-bold">{formatPrice(row.totalAmount)}</strong>
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusBadge
          label={row.status.replace("-", " ")}
          status={row.status === "delivered" ? "confirmed" : row.status === "cancelled" ? "dirty" : "pending"}
        />
      )
    },
    {
      key: "action",
      header: "Actions",
      align: "end",
      render: (row) => {
        const nextAction = getNextStoreOrderAction(row.status);
        const isAdvancing = quickAdvancingOrderId === row.id;
        return (
          <div className="inline-flex items-center gap-1.5">
            {nextAction && (
              <button
                type="button"
                data-testid={`store-quick-advance-${row.orderRef}`}
                disabled={isAdvancing}
                onClick={async (e) => {
                  e.stopPropagation();
                  const modalSpec = getStoreOrderRequiredModal(row, nextAction.nextStatus);
                  if (modalSpec) {
                    setStorePaymentModal({ order: row, ...modalSpec });
                    return;
                  }
                  setQuickAdvancingOrderId(row.id);
                  try {
                    await updateStoreOrderStatus(row.id, nextAction.nextStatus);
                    if (nextAction.nextStatus === "delivered" && row.paymentMethod === "add-to-bill" && row.bookingId) {
                      toast.success(
                        "Order delivered & billed to folio",
                        `${row.orderRef} (${formatPrice(row.totalAmount)}) was automatically added to Room ${row.roomNumber}'s folio.`
                      );
                    } else {
                      toast.success("Order updated", `${row.orderRef} marked ${nextAction.nextStatus.replace(/-/g, " ")}.`);
                    }
                  } catch (error) {
                    toast.error("Could not update order", error instanceof Error ? error.message : String(error));
                  } finally {
                    setQuickAdvancingOrderId(null);
                  }
                }}
                className="min-h-[36px] px-3 inline-flex items-center gap-1 rounded-lg bg-primary hover:bg-primary-dark text-xs font-semibold text-white transition disabled:opacity-50"
              >
                {isAdvancing ? <Loader2 size={12} className="animate-spin" /> : null}
                {nextAction.label}
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSelectedOrder(row);
                setIsOrderDrawerOpen(true);
              }}
              className="min-h-[36px] px-3.5 inline-flex items-center gap-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700 transition"
            >
              <Eye size={12} />
              Details
            </button>
          </div>
        );
      }
    }
  ];

  const renderOrderCard = (row: StoreOrder) => (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-gray-700">
            REF: {row.orderRef}
          </span>
          {row.isTestData && (
            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">
              TEST
            </span>
          )}
        </span>
        <StatusBadge
          label={row.status.replace("-", " ")}
          status={row.status === "delivered" ? "confirmed" : row.status === "cancelled" ? "dirty" : "pending"}
        />
      </div>
      <p className="text-base font-bold text-gray-900">{row.guestName}</p>
      <p className="flex items-center gap-1 text-xs text-gray-600">
        <BedDouble size={12} className="text-gray-400" aria-hidden="true" />
        {row.roomNumber === "WALK-IN" || row.roomId === "walk-in" ? "Walk-in / Counter" : `Room ${row.roomNumber}`}
      </p>
      <p className="line-clamp-2 text-xs text-gray-500">
        {row.items.map((i) => `${i.quantity}x ${i.name}`).join(", ")}
      </p>
      <p className="text-lg font-bold text-primary-dark">{formatPrice(row.totalAmount)}</p>
    </div>
  );

  // =========================================================================
  // INVENTORY STATE & HANDLERS
  // =========================================================================
  const [editingStoreItemId, setEditingStoreItemId] = useState<string | null>(null);
  const [pendingDeleteStoreItemId, setPendingDeleteStoreItemId] = useState<string | null>(null);
  const [isStoreItemModalOpen, setIsStoreItemModalOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [storeCategoryFilter, setStoreCategoryFilter] = useState<StoreCategory | "all">("all");
  const [catalogStatusFilter, setCatalogStatusFilter] = useState<AdminStoreStatusFilter>("all");
  const [catalogStockFilter, setCatalogStockFilter] = useState<AdminStoreStockFilter>("all");
  const [catalogSort, setCatalogSort] = useState<AdminStoreSortOption>("name-asc");
  const [storeItemPhotoDataUrl, setStoreItemPhotoDataUrl] = useState("");
  const [storeItemPhotoFile, setStoreItemPhotoFile] = useState<File | null>(null);
  const [storeItemPhotoStatus, setStoreItemPhotoStatus] = useState("");

  useEffect(() => {
    if (!pendingDeleteStoreItemId) return;
    const timer = setTimeout(() => setPendingDeleteStoreItemId(null), 3000);
    return () => clearTimeout(timer);
  }, [pendingDeleteStoreItemId]);

  const editingStoreItem = storeItems.find((item) => item.id === editingStoreItemId) ?? null;

  const filteredStoreItems = useMemo(
    () =>
      filterAndSortAdminStoreItems(storeItems, {
        search: catalogSearch,
        category: storeCategoryFilter,
        status: catalogStatusFilter,
        stock: catalogStockFilter,
        sort: catalogSort,
        lowStockThreshold
      }),
    [storeItems, catalogSearch, storeCategoryFilter, catalogStatusFilter, catalogStockFilter, catalogSort, lowStockThreshold]
  );

  const lowStockCount = useMemo(
    () =>
      storeItems.filter(
        (item) => item.isActive && item.stock !== null && item.stock <= lowStockThreshold
      ).length,
    [storeItems, lowStockThreshold]
  );

  const hasActiveCatalogFilters = hasActiveAdminStoreFilters({
    search: catalogSearch,
    category: storeCategoryFilter,
    status: catalogStatusFilter,
    stock: catalogStockFilter
  });

  const clearCatalogFilters = () => {
    setCatalogSearch("");
    setStoreCategoryFilter("all");
    setCatalogStatusFilter("all");
    setCatalogStockFilter("all");
  };

  const selectedStoreCategoryLabel =
    storeCategoryFilter === "all"
      ? "All items"
      : storeCategories.find((category) => category.value === storeCategoryFilter)?.label ?? "All items";

  const openStoreItemModal = (itemId: string | null = null) => {
    const item = storeItems.find((storeItem) => storeItem.id === itemId);
    setEditingStoreItemId(itemId);
    setStoreItemPhotoDataUrl(item?.imageUrl ?? "");
    setStoreItemPhotoFile(null);
    setStoreItemPhotoStatus("");
    setIsStoreItemModalOpen(true);
  };

  const closeStoreItemModal = () => {
    setIsStoreItemModalOpen(false);
    setEditingStoreItemId(null);
    setStoreItemPhotoDataUrl("");
    setStoreItemPhotoFile(null);
    setStoreItemPhotoStatus("");
  };

  const getStoreStockLabel = (item: StoreItem) => {
    if (item.stock === null) return "Unlimited";
    if (item.stock === 0) return "Out of stock";
    if (item.stock <= lowStockThreshold) return `Low stock: ${item.stock}`;
    return `${item.stock} in stock`;
  };

  const getStoreStockClass = (item: StoreItem) => {
    if (item.stock === null) return "bg-blue-50 text-blue-700 border-blue-100";
    if (item.stock === 0) return "bg-red-50 text-red-700 border-red-100";
    if (item.stock <= lowStockThreshold) return "bg-orange-50 text-orange-700 border-orange-100";
    return "bg-emerald-50 text-emerald-700 border-emerald-100";
  };

  const handleStorePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      setStoreItemPhotoStatus("Compressing image...");
      const image = await compressImageFile(file, { maxWidth: 1200, maxHeight: 1200, quality: 0.84 });
      setStoreItemPhotoDataUrl(image.dataUrl);
      setStoreItemPhotoFile(image.file);
      setStoreItemPhotoStatus(
        `Compressed to ${Math.max(1, Math.round(image.compressedSize / 1024))} KB at ${image.width}x${image.height}. It will upload to Storage on save.`
      );
    } catch (error) {
      setStoreItemPhotoStatus(error instanceof Error ? error.message : "Unable to process image.");
    }
  };

  const handleStoreItemSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const formData = new FormData(form);
    const hasUnlimitedStock = formData.get("stockMode") === "unlimited";
    const stockValue = Number(formData.get("stock") || 0);
    const itemData = {
      name: String(formData.get("name") || "").trim(),
      category: String(formData.get("category") || "other") as StoreCategory,
      description: String(formData.get("description") || "").trim(),
      price: Number(formData.get("price") || 0),
      stock: hasUnlimitedStock ? null : Math.max(0, stockValue),
      imageUrl: storeItemPhotoDataUrl,
      imageFile: storeItemPhotoFile,
      isActive: formData.get("isActive") === "on"
    };

    // Per RPT-18 (2026-10-27): ₱0 is allowed for complimentary items; refuse NaN / negative.
    if (!itemData.name) return;
    if (!Number.isFinite(itemData.price) || itemData.price < 0) {
      toast.error("Invalid price", "The price must be zero or a positive number.");
      return;
    }
    if (itemData.price === 0) {
      toast.warning(
        "Store item priced at ₱0",
        `"${itemData.name}" is complimentary — guests will not be charged for it.`
      );
    }

    if (editingStoreItem) {
      updateStoreItem(editingStoreItem.id, itemData);
      closeStoreItemModal();
    } else {
      addStoreItem(itemData);
      closeStoreItemModal();
    }

    form.reset();
  };

  return (
    <>
      <div className="space-y-8 font-body">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="font-heading text-3xl text-gray-950 lowercase font-medium">store</h1>
            <p className="text-xs text-gray-500 mt-1">
              Process guest and counter orders, and manage store catalog inventory.
            </p>
          </div>
          {testRuns.filter((r) => r.status === "active").length > 0 && (
            <div className="col-span-full rounded-lg bg-amber-50 border border-amber-300 px-4 py-3 text-xs text-amber-900 flex items-center gap-2.5">
              <FlaskConical size={14} className="shrink-0" />
              <span>
                Active test run: <strong>{testRuns.find((r) => r.status === "active")?.name}</strong>. New store orders are tagged as test data.
              </span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {currentUser?.role === "admin" && (
              <button
                type="button"
                data-testid="store-settings-link"
                onClick={() => navigate("/settings?tab=store")}
                className="min-h-[44px] px-3.5 inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-250 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-700 transition"
              >
                <Settings size={14} aria-hidden="true" />
                Store Settings
              </button>
            )}
            {activeTab === "orders" ? (
              <button
                type="button"
                data-testid="new-store-order-btn"
                onClick={() => setShowCreateStoreOrderModal(true)}
                className="min-h-[44px] px-5 inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary hover:bg-primary-dark active:scale-[0.98] text-sm font-semibold text-white shadow-sm transition"
              >
                <Plus size={16} />
                New Store Order
              </button>
            ) : (
              <button
                type="button"
                data-testid="add-store-item-btn"
                onClick={() => openStoreItemModal()}
                className="min-h-[44px] px-5 inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary hover:bg-primary-dark active:scale-[0.98] text-sm font-semibold text-white shadow-sm transition"
              >
                <Plus size={16} />
                Add Item
              </button>
            )}
          </div>
        </header>

        {storeConfig?.isEnabled === false && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              The guest in-room store is currently <strong>disabled</strong>. Guests cannot place new orders until it is re-enabled.
            </span>
            {currentUser?.role === "admin" && (
              <button
                type="button"
                onClick={() => navigate("/settings?tab=store")}
                className="font-bold text-amber-950 underline"
              >
                Enable in Store Settings
              </button>
            )}
          </div>
        )}

        {/* Main tabs: Orders | Inventory */}
        <div className="flex gap-2 border-b border-gray-200 pb-3" role="tablist" aria-label="Store sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "orders"}
            data-testid="tab-store-orders"
            onClick={() => setActiveTab("orders")}
            className={`min-h-[44px] px-4 py-1.5 rounded-lg text-xs font-bold transition inline-flex items-center gap-1.5 ${
              activeTab === "orders"
                ? "bg-primary text-white shadow-sm"
                : "text-gray-650 hover:bg-gray-150 hover:text-gray-900"
            }`}
          >
            <ShoppingBag size={14} aria-hidden="true" />
            Orders
            {activeStoreOrderCount > 0 && (
              <span
                data-testid="store-orders-tab-badge"
                className={`ml-0.5 inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                  activeTab === "orders"
                    ? "bg-white/25 text-white"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {activeStoreOrderCount}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "inventory"}
            data-testid="tab-store-inventory"
            onClick={() => setActiveTab("inventory")}
            className={`min-h-[44px] px-4 py-1.5 rounded-lg text-xs font-bold transition inline-flex items-center gap-1.5 ${
              activeTab === "inventory"
                ? "bg-primary text-white shadow-sm"
                : "text-gray-650 hover:bg-gray-150 hover:text-gray-900"
            }`}
          >
            <Package size={14} aria-hidden="true" />
            Inventory
            {lowStockCount > 0 && (
              <span
                data-testid="store-inventory-low-stock-badge"
                className={`ml-0.5 inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                  activeTab === "inventory"
                    ? "bg-white/25 text-white"
                    : "bg-orange-100 text-orange-800"
                }`}
              >
                {lowStockCount}
              </span>
            )}
          </button>
        </div>

        {/* =================================================================
            TAB 1: ORDERS
           ================================================================= */}
        {activeTab === "orders" && (
          <div className="space-y-6">
            {/* Quick-view chips */}
            <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
              <div className="flex items-center gap-1.5 pb-1 sm:flex-wrap sm:pb-0" role="tablist" aria-label="Quick views">
                {storeQuickViews.map((qv) => {
                  const active = storeQuickView === qv.id;
                  const count = quickViewCount(qv.id);
                  return (
                    <button
                      key={qv.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setStoreQuickView(qv.id)}
                      className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition sm:shrink ${
                        active
                          ? "bg-primary text-white shadow-sm"
                          : "bg-gray-100 text-gray-650 hover:bg-gray-200 hover:text-gray-900"
                      }`}
                    >
                      <span className="truncate">{qv.label}</span>
                      <span
                        className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1 py-0 text-[10px] font-bold leading-tight ${
                          active ? "bg-white/20 text-white" : "bg-gray-200 text-gray-600"
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Toolbar */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <input
                  type="text"
                  placeholder="Search by guest, ref, room, item, booking ref..."
                  value={storeSearch}
                  onChange={(e) => setStoreSearch(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-gray-50/50 py-2 pl-9 pr-3 text-sm outline-none transition focus:border-primary focus:bg-white"
                />
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="hidden text-xs text-gray-500 sm:inline">
                  {filteredOrders.length === storeOrders.length
                    ? `${storeOrders.length} records`
                    : `${filteredOrders.length} of ${storeOrders.length}`}
                </span>
                {advancedCount > 0 && (
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary-dark">
                    {advancedCount} active filters
                  </span>
                )}
                <label className="hidden sm:block">
                  <span className="sr-only">Order status</span>
                  <select
                    value={storeStatusFilter}
                    onChange={(e) => setStoreStatusFilter(e.target.value)}
                    className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-2 text-xs font-semibold text-gray-700 outline-none transition hover:bg-gray-50 focus:border-primary"
                  >
                    <option value="all">All statuses</option>
                    {STORE_ORDER_STATUS_FILTER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => setShowStoreFilters(true)}
                  className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Filters{advancedCount > 0 && ` (${advancedCount})`}
                </button>
                <button
                  type="button"
                  data-testid="export-filtered-csv-btn"
                  onClick={handleExportFilteredCsv}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                >
                  <Download size={14} aria-hidden="true" />
                  Export CSV
                </button>
              </div>
            </div>

            {/* Active filter chips */}
            {activeOrderChips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {activeOrderChips.map((chip) => (
                  <span
                    key={chip.id}
                    className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary-light/60 px-2.5 py-1 text-[11px] font-semibold text-primary-dark"
                  >
                    {chip.label}
                    <button
                      type="button"
                      onClick={chip.onRemove}
                      aria-label={`Remove ${chip.label} filter`}
                      className="rounded-full p-0.5 hover:bg-primary/15"
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ))}
                <button
                  type="button"
                  onClick={clearStoreOrderFilters}
                  className="text-xs font-semibold text-primary hover:underline px-2 py-1"
                >
                  Clear all
                </button>
              </div>
            )}

            {/* Advanced filters popover */}
            {showStoreFilters && (
              <div className="relative">
                <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-lg">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">
                      Advanced filters — store orders
                    </h3>
                    <button
                      type="button"
                      onClick={() => setShowStoreFilters(false)}
                      className="min-h-[36px] rounded-lg border border-gray-250 px-3 text-xs font-semibold text-gray-600 hover:bg-gray-50"
                    >
                      Close
                    </button>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                      Order status
                      <select
                        value={storeStatusFilter}
                        onChange={(e) => setStoreStatusFilter(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs"
                      >
                        <option value="all">All statuses</option>
                        {STORE_ORDER_STATUS_FILTER_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                      From
                      <input
                        type="date"
                        value={sDateFrom}
                        onChange={(e) => setSDateFrom(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                      To
                      <input
                        type="date"
                        value={sDateTo}
                        onChange={(e) => setSDateTo(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                      Room
                      <select
                        value={sRoom}
                        onChange={(e) => setSRoom(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs"
                      >
                        <option value="">Any</option>
                        {rooms.map((r) => (
                          <option key={r.id} value={r.roomNumber}>
                            {r.roomNumber}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                      Payment method
                      <select
                        value={sPaymentMethod}
                        onChange={(e) => setSPaymentMethod(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs"
                      >
                        <option value="">Any</option>
                        {onsitePaymentMethodOptions.map((m) => (
                          <option key={m.method} value={m.method}>
                            {m.label || m.method}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                      Billing type
                      <select
                        value={sBilling}
                        onChange={(e) => setSBilling(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs"
                      >
                        <option value="">Any</option>
                        <option value="direct">Direct pay</option>
                        <option value="add-to-bill">Add to room bill</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                      Billed state
                      <select
                        value={sBilled}
                        onChange={(e) => setSBilled(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs"
                      >
                        <option value="">Any</option>
                        <option value="billed">Billed to room</option>
                        <option value="unbilled">Not yet billed</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-[10px] font-semibold text-gray-600">
                      Payment proof
                      <select
                        value={sPayProof}
                        onChange={(e) => setSPayProof(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-gray-200 px-2 text-xs"
                      >
                        <option value="">Any</option>
                        <option value="uploaded">Uploaded</option>
                        <option value="verified">Verified</option>
                      </select>
                    </label>
                  </div>
                  <div className="mt-4 flex items-center justify-end gap-2 border-t border-gray-100 pt-3">
                    <button
                      type="button"
                      onClick={clearStoreAdvancedFilters}
                      className="min-h-[36px] rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-600 hover:bg-gray-50"
                    >
                      Clear all
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowStoreFilters(false)}
                      className="min-h-[36px] rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark"
                    >
                      Apply filters
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Orders DataTable */}
            <DataTable
              columns={storeColumns}
              rows={paginatedStoreOrders}
              onRowClick={handleOrderRowClick}
              renderMobileCard={renderOrderCard}
              emptyMessage="No orders match the current filters."
            />

            {filteredOrders.length > 0 && (
              <div
                data-testid="table-pagination"
                className="flex flex-col gap-3 rounded-card border border-gray-200 bg-white px-4 py-3 text-xs text-gray-600 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-center gap-3">
                  <span>
                    Showing {(safeStorePage - 1) * pageSize + 1}–{Math.min(safeStorePage * pageSize, filteredOrders.length)} of {filteredOrders.length}
                  </span>
                  <label className="inline-flex items-center gap-1.5">
                    <span className="text-gray-400">Per page</span>
                    <select
                      aria-label="Rows per page"
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setStorePage(1);
                      }}
                      className="min-h-[36px] rounded border border-gray-250 bg-white px-2 text-xs font-semibold text-gray-700"
                    >
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                  </label>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safeStorePage <= 1}
                    onClick={() => setStorePage((p) => Math.max(1, p - 1))}
                    className="min-h-[44px] inline-flex items-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                    Prev
                  </button>
                  <span className="font-semibold text-gray-700">
                    Page {safeStorePage} of {storeTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeStorePage >= storeTotalPages}
                    onClick={() => setStorePage((p) => Math.min(storeTotalPages, p + 1))}
                    className="min-h-[44px] inline-flex items-center gap-1 rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                  >
                    Next
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* =================================================================
            TAB 2: INVENTORY
           ================================================================= */}
        {activeTab === "inventory" && (
          <div className="space-y-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="text-xs text-gray-400 font-bold uppercase tracking-wider">
                  Spark Essentials Catalog
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-gray-500">
                  Manage item names, photos, descriptions, pricing, and stock counts shown in the guest store.
                </p>
              </div>
              <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-1 text-xs font-bold text-gray-600">
                <Package size={13} aria-hidden="true" />
                {filteredStoreItems.length} of {storeItems.length} items
              </span>
            </div>

            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
                <div className="relative sm:col-span-2 lg:col-span-1">
                  <Search
                    size={14}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                  />
                  <input
                    type="search"
                    inputMode="search"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    placeholder="Search catalog by name or description"
                    aria-label="Search store catalog"
                    className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white pl-9 pr-9 text-xs text-gray-900 placeholder:text-gray-400 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
                  />
                  {catalogSearch.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCatalogSearch("")}
                      aria-label="Clear catalog search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-full text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  )}
                </div>

                <select
                  value={catalogStatusFilter}
                  onChange={(e) => setCatalogStatusFilter(e.target.value as AdminStoreStatusFilter)}
                  aria-label="Filter catalog by status"
                  className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
                >
                  {ADMIN_STORE_STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>

                <select
                  value={catalogStockFilter}
                  onChange={(e) => setCatalogStockFilter(e.target.value as AdminStoreStockFilter)}
                  aria-label="Filter catalog by stock"
                  className="min-h-[44px] rounded-lg border border-gray-250 bg-white px-3 text-xs font-semibold text-gray-700 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
                >
                  {ADMIN_STORE_STOCK_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>

                <div className="relative flex items-center">
                  <ArrowUpDown
                    size={13}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 text-gray-400"
                  />
                  <select
                    value={catalogSort}
                    onChange={(e) => setCatalogSort(e.target.value as AdminStoreSortOption)}
                    aria-label="Sort store catalog"
                    className="min-h-[44px] w-full rounded-lg border border-gray-250 bg-white pl-8 pr-3 text-xs font-semibold text-gray-700 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary-light"
                  >
                    {ADMIN_STORE_SORT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    aria-pressed={storeCategoryFilter === "all"}
                    className={`min-h-[36px] rounded-full border px-3 text-[11px] font-bold transition ${
                      storeCategoryFilter === "all"
                        ? "border-primary bg-primary-light text-primary"
                        : "border-gray-200 bg-white text-gray-600 hover:border-primary"
                    }`}
                    onClick={() => setStoreCategoryFilter("all")}
                  >
                    All Items
                  </button>
                  {storeCategories.map((category) => (
                    <button
                      key={category.value}
                      type="button"
                      aria-pressed={storeCategoryFilter === category.value}
                      className={`min-h-[36px] rounded-full border px-3 text-[11px] font-bold transition ${
                        storeCategoryFilter === category.value
                          ? "border-primary bg-primary-light text-primary"
                          : "border-gray-200 bg-white text-gray-600 hover:border-primary"
                      }`}
                      onClick={() => setStoreCategoryFilter(category.value)}
                    >
                      {category.label}
                    </button>
                  ))}
                </div>

                {hasActiveCatalogFilters && (
                  <button
                    type="button"
                    onClick={clearCatalogFilters}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-bold text-primary transition hover:bg-primary-light/50"
                  >
                    <X size={12} aria-hidden="true" />
                    Clear filters
                  </button>
                )}
              </div>
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              {filteredStoreItems.map((item) => (
                <div key={item.id} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
                  <div className="flex gap-3">
                    <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-100">
                      {item.imageUrl ? (
                        <img src={item.imageUrl} alt={item.name} className="h-full w-full object-cover" />
                      ) : (
                        <ImageIcon size={22} className="text-gray-400" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-bold text-gray-950">{item.name}</h3>
                          <span className="mt-1 inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-gray-500">
                            {storeCategories.find((category) => category.value === item.category)?.label ?? "Other"}
                          </span>
                          <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-gray-500">{item.description}</p>
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                            item.isActive
                              ? "border-emerald-100 bg-emerald-50 text-emerald-700"
                              : "border-gray-200 bg-gray-100 text-gray-500"
                          }`}
                        >
                          {item.isActive ? "Active" : "Inactive"}
                        </span>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-gray-950">{formatPrice(item.price)}</span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide ${getStoreStockClass(item)}`}
                        >
                          {getStoreStockLabel(item)}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 flex justify-end gap-2 border-t border-gray-100 pt-3">
                    <button
                      type="button"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-gray-250 px-3 text-xs font-bold text-gray-700 transition hover:bg-gray-50"
                      onClick={() => openStoreItemModal(item.id)}
                    >
                      <Pencil size={13} />
                      Edit
                    </button>
                    <button
                      type="button"
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 text-xs font-bold transition ${
                        pendingDeleteStoreItemId === item.id
                          ? "border-red-300 bg-red-600 text-white"
                          : "border-red-100 text-red-650 hover:bg-red-50"
                      }`}
                      onClick={() => {
                        if (pendingDeleteStoreItemId === item.id) {
                          deleteStoreItem(item.id);
                          if (editingStoreItemId === item.id) setEditingStoreItemId(null);
                          setPendingDeleteStoreItemId(null);
                        } else {
                          setPendingDeleteStoreItemId(item.id);
                        }
                      }}
                    >
                      <Trash2 size={13} />
                      {pendingDeleteStoreItemId === item.id ? "Click to confirm" : "Delete"}
                    </button>
                  </div>
                </div>
              ))}
              {filteredStoreItems.length === 0 && (
                <div className="rounded-xl border border-dashed border-gray-250 bg-gray-50 p-8 text-center lg:col-span-2">
                  {storeItems.length > 0 && hasActiveCatalogFilters ? (
                    <>
                      <Search size={24} className="mx-auto text-gray-400" aria-hidden="true" />
                      <h3 className="mt-3 text-sm font-bold text-gray-900">No items match your filters</h3>
                      <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-gray-500">
                        Try a different search term or reset your active category, status, and stock filters.
                      </p>
                      <button
                        type="button"
                        onClick={clearCatalogFilters}
                        className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-primary px-4 text-xs font-bold text-white shadow-sm transition hover:bg-primary-dark"
                      >
                        Clear filters
                      </button>
                    </>
                  ) : (
                    <>
                      <Package size={24} className="mx-auto text-gray-400" />
                      <h3 className="mt-3 text-sm font-bold text-gray-900">
                        No {selectedStoreCategoryLabel.toLowerCase()} yet
                      </h3>
                      <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-gray-500">
                        Add an item in this category or switch back to all items to view the full catalog.
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Create Store Order Modal */}
      <CreateStoreOrderModal
        open={showCreateStoreOrderModal}
        onClose={() => setShowCreateStoreOrderModal(false)}
        bookings={bookings}
        rooms={rooms}
        storeItems={storeItems}
        paymentMethods={paymentMethods}
        initialBooking={null}
        onCreateOrder={async (input) => {
          const result = await createStoreOrder(input);
          toast.success(
            "Store order created",
            `${result.orderRef} (${formatPrice(result.totalAmount ?? 0)}) is now in the order queue.`
          );
          return result;
        }}
      />

      {/* Store Order Payment Confirmation Modal */}
      <StoreOrderPaymentConfirmModal
        open={Boolean(storePaymentModal)}
        order={storePaymentModal?.order ?? null}
        mode={storePaymentModal?.mode ?? "cod-deliver"}
        targetStatus={storePaymentModal?.targetStatus ?? "delivered"}
        paymentMethodLabel={storePaymentModal ? getStorePaymentLabel(storePaymentModal.order.paymentMethod) : ""}
        isSubmitting={isConfirmingStorePayment}
        onConfirm={handleConfirmStorePaymentModal}
        onClose={() => setStorePaymentModal(null)}
      />

      {/* Store Order Detail Drawer */}
      <Drawer
        title={selectedOrder ? `Order Reference: ${selectedOrder.orderRef}` : ""}
        open={isOrderDrawerOpen}
        onClose={() => setIsOrderDrawerOpen(false)}
        className="max-w-[760px]"
      >
        {selectedOrder && (
          <div className="space-y-8 text-sm">
            {/* Status & Payment Info */}
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 flex justify-between items-center">
              <div>
                <span className="text-[10px] uppercase font-bold text-gray-400">Order Status</span>
                <div className="mt-1">
                  <StatusBadge
                    label={selectedOrder.status.replace("-", " ")}
                    status={
                      selectedOrder.status === "delivered"
                        ? "confirmed"
                        : selectedOrder.status === "cancelled"
                          ? "dirty"
                          : "pending"
                    }
                  />
                </div>
              </div>
              <div>
                <p className="text-[10px] uppercase font-bold text-gray-400 text-right">Settlement Method</p>
                <p className="text-xs font-bold text-gray-900 mt-1 uppercase text-right">
                  {selectedOrder.paymentMethod === "add-to-bill" ? "Room Bill" : selectedOrder.paymentMethod}
                </p>
              </div>
            </div>

            {/* Room stay details */}
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Delivery Destination</h3>
              <div className="rounded-lg border border-gray-200 bg-white p-4 space-y-2 text-xs">
                <div className="flex justify-between items-center">
                  <span className="font-bold text-gray-900">
                    {selectedOrder.roomNumber === "WALK-IN" || selectedOrder.roomId === "walk-in"
                      ? "Walk-in / Counter"
                      : `Room ${selectedOrder.roomNumber}`}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-gray-655">
                    {selectedOrder.guestName}
                    {selectedOrder.isTestData && (
                      <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-700">
                        TEST
                      </span>
                    )}
                  </span>
                </div>
                {selectedOrder.notes && (
                  <div className="border-t border-gray-100 pt-2 mt-2">
                    <span className="font-bold text-gray-700">Delivery Instructions:</span>
                    <p className="text-gray-500 italic mt-0.5">{selectedOrder.notes}</p>
                  </div>
                )}
              </div>
            </div>

            {/* Items Ordered List */}
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Ordered Items</h3>
              <div className="divide-y divide-gray-150 border border-gray-200 rounded-lg p-3 bg-white space-y-2">
                {selectedOrder.items.map((item, idx) => (
                  <div key={idx} className="pt-2 first:pt-0 flex justify-between items-center text-xs">
                    <div>
                      <p className="font-semibold text-gray-800">{item.name}</p>
                      <p className="text-[9px] text-gray-400">
                        {formatPrice(item.price)} each • Quantity: {item.quantity}
                      </p>
                    </div>
                    <span className="font-bold text-gray-900">{formatPrice(item.price * item.quantity)}</span>
                  </div>
                ))}
                <div className="flex justify-between border-t border-gray-200 pt-2.5 text-sm font-bold text-gray-955 font-heading">
                  <span>Grand Total:</span>
                  <span className="text-primary-dark">{formatPrice(selectedOrder.totalAmount)}</span>
                </div>
              </div>
            </div>

            {/* Billing status information if room billing is active */}
            {selectedOrder.paymentMethod === "add-to-bill" && (
              <div className="rounded-lg border border-gray-150 p-4 space-y-2 bg-gray-50/50">
                <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider flex items-center gap-1.5">
                  <CreditCard size={12} className="text-primary" />
                  Room Charge Processing
                </span>
                {selectedOrder.isBilled ? (
                  <p className="text-xs text-green-700 font-bold">
                    ✓ Billed to Room {selectedOrder.roomNumber} guest folio at{" "}
                    {new Date(selectedOrder.billedAt || "").toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit"
                    })}
                  </p>
                ) : (
                  <p className="text-xs text-gray-500 leading-relaxed font-semibold">
                    This order will be automatically added to the guest&apos;s room folio when marked delivered.
                  </p>
                )}
              </div>
            )}

            {/* Recorded COD cash confirmation summary */}
            {selectedOrder.paymentMethod === "cod" && typeof selectedOrder.cashAmountReceived === "number" && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 space-y-1.5">
                <span className="text-[10px] text-emerald-700 font-bold uppercase tracking-wider">
                  Cash Payment Confirmed
                </span>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950">
                  <span>
                    Received: <strong>{formatPrice(selectedOrder.cashAmountReceived)}</strong>
                  </span>
                  <span>
                    Change: <strong>{formatPrice(selectedOrder.cashChangeAmount || 0)}</strong>
                  </span>
                </div>
              </div>
            )}

            {/* Recorded online payment reference number */}
            {selectedOrder.paymentReferenceNumber && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 space-y-1">
                <span className="text-[10px] text-emerald-700 font-bold uppercase tracking-wider">
                  Verified Payment Reference
                </span>
                <p className="font-mono text-xs font-bold text-emerald-950">
                  {selectedOrder.paymentReferenceNumber}
                </p>
              </div>
            )}

            {selectedOrder.paymentMethod !== "cod" &&
              selectedOrder.paymentMethod !== "add-to-bill" &&
              selectedOrder.paymentProofUrl && (
                <div className="space-y-3">
                  <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                    {getStorePaymentLabel(selectedOrder.paymentMethod)} Proof of Remittance
                  </h3>
                  <div className="rounded-lg border border-gray-200 bg-white p-4">
                    <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
                      <button
                        type="button"
                        onClick={() =>
                          setImagePreview({
                            title: `Payment proof for ${selectedOrder.orderRef}`,
                            url: selectedOrder.paymentProofUrl!
                          })
                        }
                        className="block overflow-hidden rounded-lg border border-gray-200 bg-gray-50"
                      >
                        <img
                          src={selectedOrder.paymentProofUrl}
                          alt={`Payment proof for ${selectedOrder.orderRef}`}
                          className="h-44 w-full object-cover"
                        />
                      </button>
                      <div className="flex flex-col justify-center gap-2 text-xs text-gray-600">
                        <p>Review the uploaded store payment screenshot before confirming this order.</p>
                        <a
                          href={selectedOrder.paymentProofUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[36px] w-fit items-center justify-center gap-1.5 rounded-lg border border-gray-250 px-3 text-[10px] font-bold text-gray-700 transition hover:bg-gray-50"
                        >
                          <Eye size={13} />
                          Open Full Size
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            setImagePreview({
                              title: `Payment proof for ${selectedOrder.orderRef}`,
                              url: selectedOrder.paymentProofUrl!
                            })
                          }
                          className="inline-flex min-h-[36px] w-fit items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-[10px] font-bold text-white transition hover:bg-primary-dark"
                        >
                          <Eye size={13} />
                          Preview
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

            {/* Order status actions */}
            <div className="pt-4 border-t border-gray-150 flex flex-col gap-2">
              {selectedOrder.status === "placed" &&
                (showOrderCancelForm ? (
                  <ConfirmForm
                    title="Cancel this order?"
                    message={`Order ${selectedOrder.orderRef} will be marked as cancelled. The guest will be notified by email.`}
                    reasonRequired={true}
                    reasonLabel="Cancellation reason (required)"
                    reasonPlaceholder="e.g. out of stock, guest requested, wrong address"
                    confirmLabel="Cancel order"
                    cancelLabel="Back"
                    variant="danger"
                    onConfirm={(reason) => void handleCancelOrder(reason)}
                    onCancel={() => setShowOrderCancelForm(false)}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        const modalSpec = getStoreOrderRequiredModal(selectedOrder, "confirmed");
                        if (modalSpec) {
                          setStorePaymentModal({ order: selectedOrder, ...modalSpec });
                          return;
                        }
                        try {
                          await updateStoreOrderStatus(selectedOrder.id, "confirmed");
                          setSelectedOrder((prev) => (prev ? { ...prev, status: "confirmed" } : null));
                          toast.success("Order confirmed", "The guest was notified and the stock was reserved.");
                        } catch (error) {
                          toast.error("Could not confirm the order", error instanceof Error ? error.message : String(error));
                        }
                      }}
                      className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-green-600 hover:bg-green-700 text-xs font-bold text-white shadow-sm transition active:scale-95"
                    >
                      Confirm & Prepare Order
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowOrderCancelForm(true)}
                      className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-red-50 hover:bg-red-100 text-xs font-bold text-red-600 transition"
                    >
                      Cancel Order
                    </button>
                  </>
                ))}

              {selectedOrder.status === "confirmed" &&
                (showOrderCancelForm ? (
                  <ConfirmForm
                    title="Cancel this order?"
                    message={`Order ${selectedOrder.orderRef} will be marked as cancelled. The guest will be notified by email.`}
                    reasonRequired={true}
                    reasonLabel="Cancellation reason (required)"
                    reasonPlaceholder="e.g. out of stock, guest requested, wrong address"
                    confirmLabel="Cancel order"
                    cancelLabel="Back"
                    variant="danger"
                    onConfirm={(reason) => void handleCancelOrder(reason)}
                    onCancel={() => setShowOrderCancelForm(false)}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await updateStoreOrderStatus(selectedOrder.id, "out-for-delivery");
                          setSelectedOrder((prev) => (prev ? { ...prev, status: "out-for-delivery" } : null));
                          toast.success("Out for delivery", "The guest was notified.");
                        } catch (error) {
                          toast.error("Could not dispatch the order", error instanceof Error ? error.message : String(error));
                        }
                      }}
                      className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-primary hover:bg-primary-dark text-xs font-bold text-white shadow-sm transition active:scale-95"
                    >
                      Dispatch Out for Delivery
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowOrderCancelForm(true)}
                      className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-red-50 hover:bg-red-100 text-xs font-bold text-red-650 transition"
                    >
                      Cancel Order
                    </button>
                  </>
                ))}

              {selectedOrder.status === "out-for-delivery" && (
                <button
                  type="button"
                  onClick={async () => {
                    const modalSpec = getStoreOrderRequiredModal(selectedOrder, "delivered");
                    if (modalSpec) {
                      setStorePaymentModal({ order: selectedOrder, ...modalSpec });
                      return;
                    }
                    try {
                      await updateStoreOrderStatus(selectedOrder.id, "delivered");
                      const nowIso = new Date().toISOString();
                      const autoBilled =
                        selectedOrder.paymentMethod === "add-to-bill" && Boolean(selectedOrder.bookingId);
                      setSelectedOrder((prev) =>
                        prev
                          ? {
                              ...prev,
                              status: "delivered",
                              deliveredAt: nowIso,
                              ...(autoBilled ? { isBilled: true, billedAt: nowIso } : {})
                            }
                          : null
                      );
                      if (autoBilled) {
                        toast.success(
                          "Order delivered & billed to folio",
                          `${formatPrice(selectedOrder.totalAmount)} was automatically added to Room ${selectedOrder.roomNumber}'s folio.`
                        );
                      } else {
                        toast.success(
                          "Order delivered",
                          "The delivery and direct-payment tender were recorded together."
                        );
                      }
                    } catch (error) {
                      toast.error(
                        "Could not complete delivery",
                        error instanceof Error ? error.message : String(error)
                      );
                    }
                  }}
                  className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-gray-900 hover:bg-black text-xs font-bold text-white shadow-sm transition active:scale-95"
                >
                  Confirm Room Delivered
                </button>
              )}

              {selectedOrder.status === "delivered" &&
                selectedOrder.paymentMethod === "add-to-bill" &&
                !selectedOrder.isBilled && (
                  <button
                    type="button"
                    onClick={() => {
                      void billStoreOrder(selectedOrder.id);
                      setSelectedOrder((prev) =>
                        prev ? { ...prev, isBilled: true, billedAt: new Date().toISOString() } : null
                      );
                      toast.success(
                        "Order charged to folio",
                        `${formatPrice(selectedOrder.totalAmount)} added to Room ${selectedOrder.roomNumber}`
                      );
                    }}
                    className="min-h-[44px] w-full inline-flex items-center justify-center rounded-lg bg-primary hover:bg-primary-dark text-xs font-bold text-white shadow-sm transition active:scale-95"
                  >
                    Charge to Guest Folio
                  </button>
                )}
            </div>
          </div>
        )}
      </Drawer>

      {/* Add / Edit Store Item Modal */}
      <Modal
        title={editingStoreItem ? "Edit Store Item" : "Add Store Item"}
        open={isStoreItemModalOpen}
        onClose={closeStoreItemModal}
      >
        <form onSubmit={handleStoreItemSubmit} className="space-y-4 text-xs">
          <p className="text-[10px] leading-relaxed text-gray-500">
            Uploads are compressed in-browser before previewing and sent to Firebase Storage on save.
          </p>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
              Item Name
              <input
                key={`modal-name-${editingStoreItem?.id ?? "new"}`}
                name="name"
                type="text"
                required
                defaultValue={editingStoreItem?.name ?? ""}
                placeholder="Bohol Peanut Kisses"
                className="min-h-[44px] w-full rounded border border-gray-250 bg-white px-3 text-sm font-medium focus:bg-white"
              />
            </label>

            <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
              Category
              <select
                key={`modal-category-${editingStoreItem?.id ?? "new"}`}
                name="category"
                defaultValue={editingStoreItem?.category ?? (storeCategoryFilter === "all" ? "snacks" : storeCategoryFilter)}
                className="min-h-[44px] w-full rounded border border-gray-250 bg-white px-3 text-sm font-medium focus:bg-white"
              >
                {storeCategories.map((category) => (
                  <option key={category.value} value={category.value}>
                    {category.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
              Price
              <input
                key={`modal-price-${editingStoreItem?.id ?? "new"}`}
                name="price"
                type="number"
                min="0"
                step="0.01"
                required
                defaultValue={editingStoreItem?.price ?? ""}
                placeholder="80"
                className="min-h-[44px] w-full rounded border border-gray-250 bg-white px-3 text-sm font-medium focus:bg-white"
              />
              <span className="text-[10px] font-normal text-gray-500">
                Use 0 for a complimentary item (no charge to the guest).
              </span>
            </label>

            <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
              Stock Quantity
              <input
                key={`modal-stock-${editingStoreItem?.id ?? "new"}`}
                name="stock"
                type="number"
                min="0"
                defaultValue={editingStoreItem?.stock ?? 0}
                className="min-h-[44px] w-full rounded border border-gray-250 bg-white px-3 text-sm font-medium focus:bg-white"
              />
            </label>
          </div>

          <label className="flex flex-col gap-2 text-xs font-semibold text-gray-700">
            Description
            <textarea
              key={`modal-description-${editingStoreItem?.id ?? "new"}`}
              name="description"
              rows={3}
              defaultValue={editingStoreItem?.description ?? ""}
              placeholder="Short guest-facing description."
              className="w-full rounded border border-gray-250 bg-white p-3 text-sm font-medium focus:bg-white"
            />
          </label>

          <div className="grid gap-4 sm:grid-cols-[120px_1fr]">
            <div className="flex h-28 w-full items-center justify-center overflow-hidden rounded-lg border border-gray-200 bg-gray-100">
              {storeItemPhotoDataUrl ? (
                <img src={storeItemPhotoDataUrl} alt="Store item preview" className="h-full w-full object-cover" />
              ) : (
                <ImageIcon size={24} className="text-gray-400" />
              )}
            </div>
            <label className="flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-gray-250 bg-white px-4 py-5 text-center transition hover:border-primary hover:bg-primary-light/30">
              <ImageIcon size={20} className="text-primary" />
              <span className="mt-2 text-xs font-bold text-gray-800">Upload item photo</span>
              <span className="mt-1 text-[10px] leading-relaxed text-gray-500">
                JPG, PNG, or WebP. Compressed automatically for efficient storage.
              </span>
              <input
                key={`modal-image-${editingStoreItem?.id ?? "new"}`}
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(event) => {
                  void handleStorePhotoUpload(event.currentTarget.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
            </label>
          </div>
          {storeItemPhotoStatus ? (
            <p className="rounded-lg bg-gray-50 px-3 py-2 text-[10px] font-semibold text-gray-600">
              {storeItemPhotoStatus}
            </p>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex min-h-[44px] items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-xs font-bold text-gray-700">
              <input
                key={`modal-stock-mode-${editingStoreItem?.id ?? "new"}`}
                name="stockMode"
                type="checkbox"
                value="unlimited"
                defaultChecked={editingStoreItem?.stock === null}
                className="h-4 w-4 accent-primary"
              />
              Unlimited stock
            </label>

            <label className="flex min-h-[44px] items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-xs font-bold text-gray-700">
              <input
                key={`modal-active-${editingStoreItem?.id ?? "new"}`}
                name="isActive"
                type="checkbox"
                defaultChecked={editingStoreItem?.isActive ?? true}
                className="h-4 w-4 accent-primary"
              />
              Active in guest store
            </label>
          </div>

          <div className="flex flex-col gap-2 border-t border-gray-150 pt-4 sm:flex-row sm:justify-end">
            <button
              type="button"
              className="min-h-[44px] rounded-lg border border-gray-250 px-5 text-xs font-semibold text-gray-700 transition hover:bg-gray-50"
              onClick={closeStoreItemModal}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-primary px-5 text-xs font-semibold text-white shadow-sm transition hover:bg-primary-dark active:scale-95"
            >
              <Plus size={14} />
              {editingStoreItem ? "Save Changes" : "Add Store Item"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Payment Proof Preview Modal */}
      <Modal
        title={imagePreview?.title || "Payment proof"}
        open={Boolean(imagePreview)}
        onClose={() => setImagePreview(null)}
      >
        {imagePreview && (
          <div className="space-y-4">
            <img
              src={imagePreview.url}
              alt={imagePreview.title}
              className="max-h-[70vh] w-full rounded-lg object-contain bg-gray-50"
            />
            <div className="flex justify-end">
              <a
                href={imagePreview.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-white hover:bg-primary-dark"
              >
                Open Full Size
              </a>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}

export default StorePage;
