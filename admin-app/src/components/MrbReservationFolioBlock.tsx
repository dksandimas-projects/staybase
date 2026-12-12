import type { ReactNode } from "react";
import {
  ChevronDown,
  CreditCard,
  History,
  MoreHorizontal,
  Wallet
} from "lucide-react";
import { formatPrice } from "../utils/format";
import { cn } from "../utils/cn";

export type MrbReservationTab = "folio" | "history" | "actions";

export interface MrbReservationFolioBlockProps {
  roomCount: number;
  reservationTotal: number;
  reservationPaid: number;
  reservationBalance: number;
  needsPaymentReview: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  activeTab: MrbReservationTab;
  onTabChange: (tab: MrbReservationTab) => void;
  children: ReactNode;
}

const RESERVATION_TABS: Array<{
  id: MrbReservationTab;
  desktopLabel: string;
  mobileLabel: string;
  icon: typeof CreditCard;
}> = [
  { id: "folio", desktopLabel: "Folio", mobileLabel: "Folio", icon: CreditCard },
  { id: "history", desktopLabel: "History", mobileLabel: "History", icon: History },
  { id: "actions", desktopLabel: "Group Actions & Emails", mobileLabel: "Group", icon: MoreHorizontal }
];

export function MrbReservationFolioBlock({
  roomCount,
  reservationTotal,
  reservationPaid,
  reservationBalance,
  needsPaymentReview,
  expanded,
  onToggleExpanded,
  activeTab,
  onTabChange,
  children
}: MrbReservationFolioBlockProps) {
  const hasBalance = reservationBalance > 0;
  const isOverpaid = reservationBalance < 0;

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % RESERVATION_TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + RESERVATION_TABS.length) % RESERVATION_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = RESERVATION_TABS.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = RESERVATION_TABS[nextIndex].id;
    onTabChange(nextTab);
    window.requestAnimationFrame(() => {
      document.getElementById(`mrb-res-tab-${nextTab}`)?.focus();
    });
  };

  return (
    <section
      data-testid="mrb-reservation-folio-block"
      aria-label="Reservation folio and group workspace"
      className={cn(
        "overflow-hidden rounded-card border shadow-sm transition-colors",
        needsPaymentReview
          ? "border-amber-300 bg-amber-50/40"
          : "border-gray-200 bg-white"
      )}
    >
      <button
        type="button"
        data-testid="mrb-reservation-folio-toggle"
        aria-expanded={expanded}
        onClick={onToggleExpanded}
        className="flex min-h-[48px] w-full flex-wrap items-center justify-between gap-2.5 px-4 py-3 text-left transition hover:bg-gray-50/70"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Wallet size={15} className="shrink-0 text-primary" aria-hidden="true" />
          <span className="text-xs font-bold text-gray-950">Reservation Folio</span>
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-gray-600">
            All {roomCount} rooms
          </span>
          {needsPaymentReview && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
              Proof pending
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            data-testid="reservation-strip-money"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-gray-50 px-2.5 py-1 text-[11px] ring-1 ring-inset ring-gray-200"
            aria-label="Reservation money"
          >
            <span className="text-gray-600">
              Total <strong className="font-bold text-gray-900">{formatPrice(reservationTotal)}</strong>
            </span>
            <span className="text-gray-600">
              Paid <strong className="font-bold text-emerald-700">{formatPrice(reservationPaid)}</strong>
            </span>
            <span className="text-gray-600">
              {hasBalance ? "Balance " : isOverpaid ? "Overpaid " : "Settled "}
              <strong
                className={cn(
                  "font-bold",
                  hasBalance
                    ? "text-red-600"
                    : isOverpaid
                      ? "text-amber-700"
                      : "text-emerald-700"
                )}
              >
                {formatPrice(Math.abs(reservationBalance))}
              </strong>
            </span>
          </div>

          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-primary-dark">
            {expanded ? "Collapse" : "Expand"}
            <ChevronDown
              size={14}
              aria-hidden="true"
              className={cn("transition-transform duration-150", expanded && "rotate-180")}
            />
          </span>
        </div>
      </button>

      {expanded && (
        <div className="border-t border-gray-200 bg-gray-50/40 p-3.5 sm:p-4 space-y-4">
          <nav
            className="overflow-x-auto rounded-card border border-gray-200/80 bg-gray-100/90 p-1"
            aria-label="Reservation sections"
          >
            <div className="flex min-w-full w-max items-center gap-1" role="tablist">
              {RESERVATION_TABS.map(({ id, desktopLabel, mobileLabel, icon: Icon }, index) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`mrb-res-tab-${id}`}
                    tabIndex={active ? 0 : -1}
                    aria-selected={active}
                    onClick={() => onTabChange(id)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                    className={cn(
                      "inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[11px] font-bold transition sm:text-xs",
                      active
                        ? "bg-white text-primary-dark shadow-sm ring-1 ring-gray-200/90"
                        : "text-gray-600 hover:bg-white/60 hover:text-gray-900"
                    )}
                  >
                    <Icon
                      size={14}
                      aria-hidden="true"
                      className={cn("shrink-0", active ? "text-primary" : "text-gray-400")}
                    />
                    <span className="sm:hidden">{mobileLabel}</span>
                    <span className="hidden sm:inline">{desktopLabel}</span>
                    {id === "folio" && (hasBalance || needsPaymentReview) && (
                      <span
                        data-testid="tab-badge-folio"
                        title={needsPaymentReview ? "Payment proof waiting" : "Balance due"}
                        className="h-2 w-2 rounded-full bg-red-500 ring-2 ring-red-500/20"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </nav>

          <div>{children}</div>
        </div>
      )}
    </section>
  );
}
