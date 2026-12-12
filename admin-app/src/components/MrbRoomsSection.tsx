import type { ReactNode } from "react";
import {
  BedDouble,
  Check,
  ClipboardCheck,
  LayoutDashboard,
  MoreHorizontal,
  Sparkles,
  Users,
  Utensils
} from "lucide-react";
import type { Booking } from "../context/AdminContext";
import { BookingProvenanceLine } from "./BookingProvenanceLine";
import { StatusBadge } from "./StatusBadge";
import { formatPrice } from "../utils/format";
import { cn } from "../utils/cn";

export type MrbRoomTab = "overview" | "check-in" | "breakfast" | "addons" | "actions";

export interface MrbRoomsSectionProps {
  rooms: Booking[];
  selectedRoom: Booking;
  onSelectRoom: (room: Booking) => void;
  activeTab: MrbRoomTab;
  onTabChange: (tab: MrbRoomTab) => void;
  cancellationLiabilitySlot?: ReactNode;
  children: ReactNode;
}

const ROOM_TABS: Array<{
  id: MrbRoomTab;
  desktopLabel: string;
  mobileLabel: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: "overview", desktopLabel: "Overview", mobileLabel: "Summary", icon: LayoutDashboard },
  { id: "check-in", desktopLabel: "Check-in", mobileLabel: "Check-in", icon: ClipboardCheck },
  { id: "breakfast", desktopLabel: "Breakfast", mobileLabel: "Breakfast", icon: Utensils },
  { id: "addons", desktopLabel: "Other Add-Ons", mobileLabel: "Add-Ons", icon: Sparkles },
  { id: "actions", desktopLabel: "Room Actions", mobileLabel: "Actions", icon: MoreHorizontal }
];

function formatShortStayDate(dateStr: string | undefined | null): string {
  if (!dateStr) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return dateStr;
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function getLifecycleIndex(status: Booking["status"]) {
  if (status === "checked-out") return 3;
  if (status === "checked-in") return 2;
  if (status === "confirmed" || status === "payment-confirmed") return 1;
  return 0;
}

export function MrbRoomsSection({
  rooms,
  selectedRoom,
  onSelectRoom,
  activeTab,
  onTabChange,
  cancellationLiabilitySlot,
  children
}: MrbRoomsSectionProps) {
  const lifecycleIndex = getLifecycleIndex(selectedRoom.status);
  const approvedEarlyCheckInTime =
    selectedRoom.earlyCheckIn?.confirmedTime || selectedRoom.earlyCheckIn?.requestedTime;
  const hasApprovedEarlyCheckIn =
    selectedRoom.earlyCheckIn?.status === "approved" && Boolean(approvedEarlyCheckInTime);
  const breakfastMealCount = selectedRoom.breakfastSelections
    ? Object.keys(selectedRoom.breakfastSelections).length
    : 0;
  const addOnSelectionCount = selectedRoom.otherAddOnSelections
    ? Object.keys(selectedRoom.otherAddOnSelections).length
    : 0;
  const hasRegistrationCaptured = Boolean(selectedRoom.guestRegistration);

  const hasAdults = typeof selectedRoom.numAdults === "number" && Number.isFinite(selectedRoom.numAdults);
  const hasChildren = typeof selectedRoom.numChildren === "number" && Number.isFinite(selectedRoom.numChildren);
  const hasExtra = typeof selectedRoom.extraBedCount === "number" && Number.isFinite(selectedRoom.extraBedCount);
  const adults = hasAdults ? selectedRoom.numAdults! : Math.max(0, Number(selectedRoom.numGuests || 0));
  const childrenCount = hasChildren ? selectedRoom.numChildren! : 0;
  const extraPersons = hasExtra ? selectedRoom.extraBedCount! : 0;
  const roomSubtotal =
    (Number(selectedRoom.totalPrice) || 0) + Math.max(0, Number(selectedRoom.otherAddOnTotal) || 0);

  const handleRoomTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % ROOM_TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + ROOM_TABS.length) % ROOM_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = ROOM_TABS.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = ROOM_TABS[nextIndex].id;
    onTabChange(nextTab);
    window.requestAnimationFrame(() => {
      document.getElementById(`mrb-room-tab-${nextTab}`)?.focus();
    });
  };

  return (
    <section
      data-testid="mrb-rooms-section"
      aria-label="Reservation rooms"
      className="overflow-hidden rounded-card border border-gray-200 bg-white shadow-sm"
    >
      {/* Room selector header bar */}
      <div className="border-b border-gray-200 bg-gray-50/90 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
            Rooms ({rooms.length})
          </span>
          <span className="text-[10px] font-medium text-gray-400">
            Room-specific stay details &amp; actions
          </span>
        </div>

        <div
          className="mt-2 flex gap-1.5 overflow-x-auto pb-0.5"
          role="tablist"
          aria-label="Rooms in reservation"
        >
          {rooms.map((sibling) => {
            const isCurrent = sibling.id === selectedRoom.id;
            const isCancelled = sibling.status === "cancelled";
            const dotColor =
              sibling.status === "checked-in"
                ? "bg-emerald-500"
                : sibling.status === "confirmed" || sibling.status === "payment-confirmed"
                  ? "bg-sky-500"
                  : isCancelled
                    ? "bg-red-400"
                    : sibling.status === "checked-out"
                      ? "bg-gray-400"
                      : "bg-amber-400";
            const siblingTypeLabel = sibling.roomType
              ? sibling.roomType.replace(/-/g, " ")
              : "";
            return (
              <button
                key={sibling.id}
                type="button"
                role="tab"
                aria-selected={isCurrent}
                aria-current={isCurrent ? "true" : undefined}
                data-testid={`mrb-room-pill-${sibling.roomNumber}`}
                onClick={() => onSelectRoom(sibling)}
                title={`Room ${sibling.roomNumber} (${sibling.status.replace(/-/g, " ")})`}
                className={cn(
                  "inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition",
                  isCurrent
                    ? "bg-primary text-white shadow-sm"
                    : isCancelled
                      ? "bg-white/70 text-gray-400 ring-1 ring-gray-200 hover:bg-gray-100"
                      : "bg-white text-gray-700 ring-1 ring-gray-200 hover:bg-gray-100"
                )}
              >
                <span
                  className={cn("h-2 w-2 rounded-full", isCurrent ? "bg-white" : dotColor)}
                  aria-hidden="true"
                />
                <span className={cn(isCancelled && !isCurrent && "line-through")}>
                  Room {sibling.roomNumber}
                </span>
                {siblingTypeLabel && (
                  <span
                    className={cn(
                      "capitalize text-[10px]",
                      isCurrent ? "text-white/80" : "text-gray-400"
                    )}
                  >
                    · {siblingTypeLabel}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Active room workspace */}
      <div className="space-y-4 p-3.5 sm:p-4">
        {cancellationLiabilitySlot}

        {/* Compact Room Sub-Header (100% room-scoped) */}
        <div
          data-testid="mrb-room-subheader"
          className="rounded-lg border border-gray-200/80 bg-gray-50/50 p-3.5 space-y-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-sm font-bold text-gray-950">
                  <BedDouble size={15} className="text-primary" aria-hidden="true" />
                  Room {selectedRoom.roomNumber}
                </span>
                <span className="text-xs capitalize text-gray-500">
                  {selectedRoom.roomType.replace(/-/g, " ")}
                </span>
                <StatusBadge
                  label={selectedRoom.status.replace(/-/g, " ")}
                  status={selectedRoom.status}
                />
                {hasApprovedEarlyCheckIn && (
                  <span
                    data-testid="booking-drawer-approved-early-checkin-badge"
                    title={`Early check-in approved for ${approvedEarlyCheckInTime}`}
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200"
                  >
                    <Check size={10} aria-hidden="true" />
                    early {approvedEarlyCheckInTime}
                  </span>
                )}
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600">
                <span title={`${selectedRoom.checkIn} to ${selectedRoom.checkOut}`}>
                  {formatShortStayDate(selectedRoom.checkIn)} → {formatShortStayDate(selectedRoom.checkOut)}
                </span>
                <span>
                  {selectedRoom.numNights} night{selectedRoom.numNights === 1 ? "" : "s"}
                </span>
                <span>
                  {breakfastMealCount > 0
                    ? `${breakfastMealCount} meal${breakfastMealCount === 1 ? "" : "s"}`
                    : "No breakfast"}
                </span>
              </div>

              <BookingProvenanceLine booking={selectedRoom} />
            </div>

            <div className="flex flex-wrap items-stretch gap-2">
              <div
                data-testid="booking-guest-breakdown-card"
                className="rounded-lg border border-gray-200/80 bg-white px-3 py-2"
              >
                <p className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide text-gray-400">
                  <Users size={11} className="text-primary" aria-hidden="true" />
                  Guests
                </p>
                <div className="mt-1 flex items-center gap-3 text-xs">
                  <span>
                    <strong data-testid="breakdown-adults" className="font-bold text-gray-900">{adults}</strong>{" "}
                    <span className="text-[10px] text-gray-400">Ad</span>
                  </span>
                  <span>
                    <strong data-testid="breakdown-children" className="font-bold text-gray-900">{childrenCount}</strong>{" "}
                    <span className="text-[10px] text-gray-400">Ch</span>
                  </span>
                  <span>
                    <strong data-testid="breakdown-extra" className="font-bold text-gray-900">{extraPersons}</strong>{" "}
                    <span className="text-[10px] text-gray-400">Ex</span>
                  </span>
                </div>
              </div>

              <div
                data-testid="mrb-room-subtotal"
                className="rounded-lg border border-gray-200/80 bg-white px-3 py-2 text-right"
              >
                <p className="text-[9px] font-bold uppercase tracking-wide text-gray-400">
                  Room subtotal
                </p>
                <p className="mt-1 text-sm font-bold text-gray-950">
                  {formatPrice(roomSubtotal)}
                </p>
              </div>
            </div>
          </div>

          <div className="border-t border-gray-200/70 pt-2.5" aria-label="Room lifecycle">
            {selectedRoom.status === "cancelled" ? (
              <div className="rounded-lg bg-red-50 px-3 py-1.5 text-center text-[10px] font-bold uppercase tracking-wide text-red-700">
                Room {selectedRoom.roomNumber} cancelled
              </div>
            ) : (
              <ol className="grid grid-cols-4 gap-1">
                {["Pending", "Confirmed", "Checked in", "Checked out"].map((label, index) => {
                  const complete = index < lifecycleIndex;
                  const current = index === lifecycleIndex;
                  return (
                    <li key={label} className="relative text-center">
                      <div
                        className={cn(
                          "mx-auto flex h-5 w-5 items-center justify-center rounded-full border text-[9px] font-bold",
                          complete && "border-primary bg-primary text-white",
                          current && "border-primary bg-primary-light text-primary-dark",
                          !complete && !current && "border-gray-200 bg-white text-gray-400"
                        )}
                      >
                        {complete ? <Check size={11} aria-hidden="true" /> : index + 1}
                      </div>
                      <p
                        className={cn(
                          "mt-1 text-[9px] font-semibold",
                          current ? "text-primary-dark" : complete ? "text-gray-700" : "text-gray-400"
                        )}
                      >
                        {label}
                      </p>
                      {index < 3 && (
                        <span
                          className={cn(
                            "absolute left-[calc(50%+0.75rem)] right-[calc(-50%+0.75rem)] top-2.5 h-px",
                            index < lifecycleIndex ? "bg-primary" : "bg-gray-200"
                          )}
                          aria-hidden="true"
                        />
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </div>

        {/* 5 Room Sub-Tabs */}
        <nav
          className="overflow-x-auto rounded-card border border-gray-200/80 bg-gray-100/90 p-1"
          aria-label={`Room ${selectedRoom.roomNumber} sections`}
        >
          <div className="flex min-w-full w-max items-center gap-1" role="tablist">
            {ROOM_TABS.map(({ id, desktopLabel, mobileLabel, icon: Icon }, index) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`mrb-room-tab-${id}`}
                  tabIndex={active ? 0 : -1}
                  aria-selected={active}
                  onClick={() => onTabChange(id)}
                  onKeyDown={(event) => handleRoomTabKeyDown(event, index)}
                  className={cn(
                    "group inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[11px] font-bold transition sm:text-xs",
                    active
                      ? "bg-white text-primary-dark shadow-sm ring-1 ring-gray-200/90"
                      : "text-gray-600 hover:bg-white/60 hover:text-gray-900"
                  )}
                >
                  <Icon
                    size={14}
                    aria-hidden="true"
                    className={cn(
                      "shrink-0 transition-colors",
                      active ? "text-primary" : "text-gray-400 group-hover:text-gray-600"
                    )}
                  />
                  <span className="sm:hidden">{mobileLabel}</span>
                  <span className="hidden sm:inline">{desktopLabel}</span>
                  {id === "breakfast" && breakfastMealCount > 0 && (
                    <span
                      data-testid="tab-badge-breakfast"
                      className={cn(
                        "inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none",
                        active ? "bg-primary-light text-primary-dark" : "bg-gray-200/90 text-gray-700"
                      )}
                    >
                      {breakfastMealCount}
                    </span>
                  )}
                  {id === "addons" && addOnSelectionCount > 0 && (
                    <span
                      data-testid="tab-badge-addons"
                      className={cn(
                        "inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none",
                        active ? "bg-primary-light text-primary-dark" : "bg-gray-200/90 text-gray-700"
                      )}
                    >
                      {addOnSelectionCount}
                    </span>
                  )}
                  {id === "check-in" && hasRegistrationCaptured && (
                    <Check
                      size={12}
                      data-testid="tab-badge-checkin"
                      className="text-emerald-600"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        {/* Active room tab content */}
        <div className="space-y-4">{children}</div>
      </div>
    </section>
  );
}
