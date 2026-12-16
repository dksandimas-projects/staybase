import { VERSION, slideInLeft } from "@spark-inn/shared";
import { useEffect, useMemo, useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Award,
  BarChart3,
  BedDouble,
  CalendarCheck,
  CalendarDays,
  ChefHat,
  Home,
  MessageSquare,
  QrCode,
  Settings,
  ShoppingBag,
  Tag,
  Users,
  X
} from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import config from "@config";
import { brandAsset } from "../utils/brand";
import { useAdmin } from "../context/AdminContext";
import { cn } from "../utils/cn";
import { useBreakpoint } from "../utils/useBreakpoint";
import { useFocusTrap } from "../utils/useFocusTrap";

// Top-level navigation grouped by daily frequency & role.
// Per-staff audio routing moved to a sub-flow off /intercom
// (the page that owns the audible behaviour audio controls) —
// see the Intercom inbox header's "Audio settings" link for
// the entry point. The /audio route is still reachable for
// direct-bookmark navigation.
const navSections = [
  {
    id: "operations" as const,
    label: "Operations",
    items: [
      { label: "Dashboard", to: "/", icon: Home },
      { label: "Bookings", to: "/bookings", icon: CalendarCheck },
      { label: "Calendar", to: "/calendar", icon: CalendarDays },
      { label: "Intercom", to: "/intercom", icon: MessageSquare },
      { label: "Store", to: "/store", icon: ShoppingBag },
      { label: "Kitchen List", to: "/kitchen-list", icon: ChefHat }
    ]
  },
  {
    id: "property" as const,
    label: "Property",
    items: [
      { label: "Rooms", to: "/rooms", icon: BedDouble },
      { label: "Rates", to: "/rates", icon: Tag },
      { label: "Room QRs", to: "/qr", icon: QrCode }
    ]
  },
  {
    id: "business" as const,
    label: "Business",
    items: [
      { label: "Corporate", to: "/corporate", icon: Users },
      { label: "Members", to: "/members", icon: Award },
      { label: "Reports", to: "/reports", icon: BarChart3 }
    ]
  },
  {
    id: "admin" as const,
    label: undefined as string | undefined,
    items: [
      { label: "Settings", to: "/settings", icon: Settings }
    ]
  }
];

const navItems = navSections.flatMap((section) => section.items);

type NavItem = (typeof navItems)[number];
export type NavSection = {
  id: (typeof navSections)[number]["id"];
  label?: string;
  items: NavItem[];
};

// Admin-only destinations. These mirror the route guard in
// `AdminLayout.tsx` (`restrictedPaths`): a front-desk account gets
// "ACCESS DENIED — administrative clearance required" on every one
// of them, so the nav must not advertise them (QA-2026-10-23
// §3.11 — the desk was shown three links that were dead ends).
const ADMIN_ONLY_NAV_PATHS = ["/rates", "/members", "/settings"];

/**
 * QA-2026-10-23 §3.11 — the nav destinations a staff role may
 * actually use. Admin keeps the full list; front-desk staff lose
 * the admin-only destinations their route guard refuses anyway.
 */
export function visibleNavItemsForRole(role: string | null | undefined): NavItem[] {
  if (role === "admin") return navItems;
  return navItems.filter((item) => !ADMIN_ONLY_NAV_PATHS.includes(item.to));
}

/**
 * Grouped nav sections filtered by role. Empty sections (e.g. the
 * admin-only pinned Settings section for front-desk staff) are omitted
 * so no orphan divider or header renders.
 */
export function visibleNavSectionsForRole(role: string | null | undefined): NavSection[] {
  const allowed = new Set(visibleNavItemsForRole(role).map((item) => item.to));
  return navSections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => allowed.has(item.to))
    }))
    .filter((section) => section.items.length > 0);
}

interface SidebarProps {
  isOpen?: boolean;
  onClose?: () => void;
}

interface NavContentProps {
  unreadIntercomCount: number;
  activeStoreOrderCount: number;
  onClose?: () => void;
  showCloseButton: boolean;
  compact: boolean;
  sections: NavSection[];
}

function renderNavLink(
  item: NavItem,
  compact: boolean,
  unreadIntercomCount: number,
  activeStoreOrderCount: number
) {
  const Icon = item.icon;
  return (
    <NavLink
      key={item.to}
      to={item.to}
      title={compact ? item.label : undefined}
      className={({ isActive }) =>
        cn(
          "flex min-h-11 items-center rounded-lg text-sm font-medium transition",
          compact ? "relative justify-center px-2" : "gap-3 px-3",
          isActive ? "bg-primary text-white" : "text-gray-300 hover:bg-white/10 hover:text-white"
        )
      }
    >
      <Icon size={18} aria-hidden="true" />
      {!compact && <span className="flex-1">{item.label}</span>}
      {!compact && item.to === "/intercom" && unreadIntercomCount > 0 && (
        <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold leading-none text-white ring-1 ring-white/20">
          {unreadIntercomCount > 99 ? "99+" : unreadIntercomCount}
        </span>
      )}
      {compact && item.to === "/intercom" && unreadIntercomCount > 0 && (
        <span className="absolute right-1.5 top-1.5 inline-flex h-2 w-2 rounded-full bg-primary ring-2 ring-sidebar" />
      )}
      {!compact && item.to === "/store" && activeStoreOrderCount > 0 && (
        <span
          data-testid="sidebar-store-orders-badge"
          className="inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold leading-none text-white ring-1 ring-white/20"
        >
          {activeStoreOrderCount > 99 ? "99+" : activeStoreOrderCount}
        </span>
      )}
      {compact && item.to === "/store" && activeStoreOrderCount > 0 && (
        <span className="absolute right-1.5 top-1.5 inline-flex h-2 w-2 rounded-full bg-primary ring-2 ring-sidebar" />
      )}
    </NavLink>
  );
}

function NavContent({ unreadIntercomCount, activeStoreOrderCount, onClose, showCloseButton, compact, sections }: NavContentProps) {
  const mainSections = sections.filter((section) => section.id !== "admin");
  const pinnedSection = sections.find((section) => section.id === "admin");

  return (
    <>
      <div className={cn("flex shrink-0 items-center", compact ? "justify-center" : "justify-start")}>
        <img
          src={brandAsset(compact ? config.logos.icon : config.logos.white)}
          alt={config.brandName}
          className={cn("object-contain", compact ? "h-8 w-8" : "h-14 w-auto")}
        />
        {showCloseButton && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation menu"
            className="ml-auto flex min-h-11 min-w-11 items-center justify-center rounded-lg text-gray-300 hover:bg-white/10 hover:text-white"
          >
            <X size={20} />
          </button>
        )}
      </div>

      <nav className={cn("mt-6 flex min-h-0 flex-1 flex-col", compact && "mt-5")}>
        <div className={cn("min-h-0 flex-1 overflow-y-auto", compact ? "space-y-3" : "space-y-5 pr-0.5")}>
          {mainSections.map((section, index) => (
            <div key={section.id} data-nav-section={section.id}>
              {!compact && section.label && (
                <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                  {section.label}
                </p>
              )}
              {compact && index > 0 && (
                <div className="mx-2 mb-3 border-t border-white/10" aria-hidden="true" />
              )}
              <div className="grid gap-1">
                {section.items.map((item) =>
                  renderNavLink(item, compact, unreadIntercomCount, activeStoreOrderCount)
                )}
              </div>
            </div>
          ))}
        </div>

        {pinnedSection && (
          <div
            data-nav-section={pinnedSection.id}
            className={cn("mt-4 shrink-0 border-t border-white/10 pt-3", compact && "mt-3 pt-3")}
          >
            <div className="grid gap-1">
              {pinnedSection.items.map((item) =>
                renderNavLink(item, compact, unreadIntercomCount, activeStoreOrderCount)
              )}
            </div>
          </div>
        )}
      </nav>

      {!compact && (
        <p className="mt-4 shrink-0 px-3 text-xs text-gray-400">{config.brandName} v{VERSION}</p>
      )}
    </>
  );
}

export function Sidebar({ isOpen = false, onClose }: SidebarProps = {}) {
  const { intercoms, storeOrders, currentUser } = useAdmin();
  const { isMobile, isTablet } = useBreakpoint();
  const location = useLocation();
  const prefersReducedMotion = !!useReducedMotion();
  const prevPathnameRef = useRef(location.pathname);
  const trapRef = useFocusTrap<HTMLElement>(isOpen, () => onClose?.());

  // QA-2026-10-23 §3.11: front-desk staff must not be shown the
  // admin-only destinations — every one of them answers "ACCESS
  // DENIED" for that role.
  const visibleNavSections = useMemo(
    () => visibleNavSectionsForRole(currentUser?.role),
    [currentUser?.role]
  );

  const unreadIntercomCount = useMemo(
    () => Object.values(intercoms)
      .flat()
      .filter((message) => message.sender === "guest" && !message.isRead)
      .length,
    [intercoms]
  );

  const activeStoreOrderCount = useMemo(
    () => (storeOrders || []).filter(
      (order) => order.status === "placed" || order.status === "confirmed" || order.status === "out-for-delivery"
    ).length,
    [storeOrders]
  );

  useEffect(() => {
    if (!isMobile || !isOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [isMobile, isOpen]);

  useEffect(() => {
    if (location.pathname === prevPathnameRef.current) return;
    prevPathnameRef.current = location.pathname;
    onClose?.();
  }, [location.pathname, onClose]);

  if (isMobile) {
    return (
      <AnimatePresence>
        {isOpen && (
          <>
            <motion.div
              key="sidebar-backdrop"
              initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={onClose}
              // Backdrop shares z-50 with the sidebar panel below it; DOM
              // order (backdrop rendered first, panel rendered after)
              // keeps the panel on top of its own backdrop. The Modal
              // tier (z-[60]) sits above if a modal opens on top of this
              // sidebar — see ROADMAP §MBZ and
              // plan/admin-app/CLAUDE.md §Z-Index Scale. /60 matches the
              // Modal + Drawer backdrop for visual consistency.
              className="fixed inset-0 z-50 bg-gray-950/60 backdrop-blur-sm"
              aria-hidden="true"
            />
            <motion.aside
              key="sidebar-panel"
              ref={trapRef}
              variants={prefersReducedMotion ? undefined : slideInLeft}
              initial="hidden"
              animate="visible"
              exit="exit"
              id="admin-sidebar"
              className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col bg-sidebar px-4 py-5 text-white shadow-xl"
              role="dialog"
              aria-modal="true"
              aria-label="Main navigation"
            >
              <NavContent
                unreadIntercomCount={unreadIntercomCount}
                activeStoreOrderCount={activeStoreOrderCount}
                onClose={onClose}
                showCloseButton
                compact={false}
                sections={visibleNavSections}
              />
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    );
  }

  if (isTablet) {
    return (
      <aside
        id="admin-sidebar"
        className="sticky top-0 flex h-screen w-16 shrink-0 flex-col bg-sidebar px-2 py-5 text-white"
        aria-label="Main navigation"
      >
        <NavContent
          unreadIntercomCount={unreadIntercomCount}
          activeStoreOrderCount={activeStoreOrderCount}
          onClose={onClose}
          showCloseButton={false}
          compact
          sections={visibleNavSections}
        />
      </aside>
    );
  }

  return (
    <aside
      id="admin-sidebar"
      className="sticky top-0 flex h-screen w-60 shrink-0 flex-col bg-sidebar px-4 py-5 text-white"
      aria-label="Main navigation"
    >
      <NavContent
        unreadIntercomCount={unreadIntercomCount}
        activeStoreOrderCount={activeStoreOrderCount}
        onClose={onClose}
        showCloseButton={false}
        compact={false}
        sections={visibleNavSections}
      />
    </aside>
  );
}
