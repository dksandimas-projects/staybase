import { useEffect, useState } from "react";
import { CheckCircle2, Minus, Plus, RotateCcw, Users } from "lucide-react";
import {
  requiredExtraBedsFor,
  type RoomTypeEntry
} from "@spark-inn/shared";
import { formatPrice } from "../utils/format";
import {
  validateCustomRoomSplit,
  type BookingRoomCartItem
} from "../utils/bookingRoomCart";
import { Modal } from "./Modal";

export interface CustomizeGuestSplitModalProps {
  open: boolean;
  onClose: () => void;
  rooms: BookingRoomCartItem[];
  roomTypes: RoomTypeEntry[];
  currentTotalAdults: number;
  currentTotalChildren: number;
  isCustomActive: boolean;
  onSave: (nextRooms: BookingRoomCartItem[]) => void;
  onResetAuto: () => void;
}

export function CustomizeGuestSplitModal({
  open,
  onClose,
  rooms,
  roomTypes,
  currentTotalAdults,
  currentTotalChildren,
  isCustomActive,
  onSave,
  onResetAuto
}: CustomizeGuestSplitModalProps) {
  const [draft, setDraft] = useState<BookingRoomCartItem[]>([]);

  useEffect(() => {
    if (!open) return;
    // Seed draft from the current distributed rooms, deriving each room's
    // `extraBedCount` directly from its occupancy overflow so stale or
    // unnecessary extra-person counts never carry over.
    setDraft(
      rooms.map((room) => {
        const type = roomTypes.find((t) => t.value === room.roomType);
        const maxCapacity = Math.max(0, Number(type?.maxCapacity) || 0);
        const maxChildren = Math.max(0, Number(type?.maxChildren) || 0);
        const maxExtraBeds = Math.max(0, Number(type?.maxExtraBeds) || 0);
        const safeAdults = Math.max(1, room.numAdults);
        const safeChildren = Math.max(0, room.numChildren);
        const overflow = requiredExtraBedsFor({
          numAdults: safeAdults,
          numChildren: safeChildren,
          maxCapacity,
          maxChildren
        });
        return {
          ...room,
          numAdults: safeAdults,
          numChildren: safeChildren,
          extraBedCount: Math.min(overflow.requiredExtraBeds, maxExtraBeds)
        };
      })
    );
  }, [open, rooms, roomTypes]);

  const validations = draft.map((room) =>
    validateCustomRoomSplit(room, roomTypes.find((t) => t.value === room.roomType))
  );
  const allRoomsValid = draft.length > 0 && validations.every((v) => v.valid);

  const totalDraftAdults = draft.reduce((sum, r) => sum + r.numAdults, 0);
  const totalDraftChildren = draft.reduce((sum, r) => sum + r.numChildren, 0);
  const totalDraftGuests = totalDraftAdults + totalDraftChildren;
  const targetTotalGuests = currentTotalAdults + currentTotalChildren;
  const remainingAdults = currentTotalAdults - totalDraftAdults;
  const remainingChildren = currentTotalChildren - totalDraftChildren;
  const exactGroupMatch = remainingAdults === 0 && remainingChildren === 0;
  const canSave = allRoomsValid && exactGroupMatch;

  function updateRoomDraft(
    index: number,
    patch: Partial<Pick<BookingRoomCartItem, "numAdults" | "numChildren">>
  ) {
    setDraft((current) =>
      current.map((room, idx) => {
        if (idx !== index) return room;
        const type = roomTypes.find((t) => t.value === room.roomType);
        const maxCapacity = Math.max(0, Number(type?.maxCapacity) || 0);
        const maxChildren = Math.max(0, Number(type?.maxChildren) || 0);
        const maxExtraBeds = Math.max(0, Number(type?.maxExtraBeds) || 0);
        const nextAdults = Math.max(1, patch.numAdults ?? room.numAdults);
        const nextChildren = Math.max(0, patch.numChildren ?? room.numChildren);
        const overflow = requiredExtraBedsFor({
          numAdults: nextAdults,
          numChildren: nextChildren,
          maxCapacity,
          maxChildren
        });
        return {
          ...room,
          numAdults: nextAdults,
          numChildren: nextChildren,
          extraBedCount: Math.min(overflow.requiredExtraBeds, maxExtraBeds)
        };
      })
    );
  }

  return (
    <Modal open={open} onClose={onClose} title="Customize guest split" size="md">
      <div className="space-y-4">
        {/* Live locked-target assignment status bar */}
        <div
          className={`rounded-lg border px-4 py-3 text-xs ${
            exactGroupMatch
              ? "border-emerald-200 bg-emerald-50/70 text-emerald-900"
              : "border-amber-200 bg-amber-50/70 text-amber-900"
          }`}
          role="status"
          aria-live="polite"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-semibold">
              {exactGroupMatch ? (
                <CheckCircle2 size={15} className="text-emerald-600" aria-hidden="true" />
              ) : (
                <Users size={15} className="text-amber-600" aria-hidden="true" />
              )}
              {exactGroupMatch
                ? `All ${targetTotalGuests} guests assigned across ${draft.length} rooms`
                : `${totalDraftGuests} of ${targetTotalGuests} guests assigned`}
            </span>
            <span className="text-[11px] font-medium">
              {totalDraftAdults}/{currentTotalAdults} adult{currentTotalAdults === 1 ? "" : "s"}
              {currentTotalChildren > 0
                ? ` · ${totalDraftChildren}/${currentTotalChildren} child${currentTotalChildren === 1 ? "" : "ren"}`
                : ""}
            </span>
          </div>

          {!exactGroupMatch && (
            <p className="mt-1.5 text-[11px] font-medium text-amber-800">
              {remainingAdults > 0 && remainingChildren > 0
                ? `${remainingAdults} adult${remainingAdults === 1 ? "" : "s"} and ${remainingChildren} child${remainingChildren === 1 ? "" : "ren"} left to assign.`
                : remainingAdults > 0
                  ? `${remainingAdults} adult${remainingAdults === 1 ? "" : "s"} left to assign.`
                  : remainingChildren > 0
                    ? `${remainingChildren} child${remainingChildren === 1 ? "" : "ren"} left to assign.`
                    : "Total guests exceed your selected group size — reduce a room to match."}
            </p>
          )}
          {exactGroupMatch && isCustomActive && (
            <p className="mt-1 text-[11px] text-emerald-800">
              To move a guest between rooms, tap &minus; on one room and + on another.
            </p>
          )}
        </div>

        <div className="space-y-3">
          {draft.map((room, index) => {
            const type = roomTypes.find((t) => t.value === room.roomType);
            const validation = validations[index];
            const roomGuests = room.numAdults + room.numChildren;
            const maxCapacity = Math.max(0, Number(type?.maxCapacity) || 0);
            const maxChildren = Math.max(0, Number(type?.maxChildren) || 0);
            const maxExtraBeds = Math.max(0, Number(type?.maxExtraBeds) || 0);
            const extraBedRate = Math.max(0, Number(type?.extraBedRate) || 0);
            const isAtMax = validation.effectiveMax > 0 && roomGuests >= validation.effectiveMax;

            const roomCanFitAnotherAdult = (() => {
              if (validation.maxTotalGuests !== null && roomGuests >= validation.maxTotalGuests) {
                return false;
              }
              const nextOverflow = requiredExtraBedsFor({
                numAdults: room.numAdults + 1,
                numChildren: room.numChildren,
                maxCapacity,
                maxChildren
              });
              return nextOverflow.requiredExtraBeds <= maxExtraBeds;
            })();

            const roomCanFitAnotherChild = (() => {
              if (validation.maxTotalGuests !== null && roomGuests >= validation.maxTotalGuests) {
                return false;
              }
              const nextOverflow = requiredExtraBedsFor({
                numAdults: room.numAdults,
                numChildren: room.numChildren + 1,
                maxCapacity,
                maxChildren
              });
              return nextOverflow.requiredExtraBeds <= maxExtraBeds;
            })();

            const canAddAdult = roomCanFitAnotherAdult && remainingAdults > 0;
            const canAddChild = roomCanFitAnotherChild && remainingChildren > 0;

            const addAdultTitle = !roomCanFitAnotherAdult
              ? `Room ${index + 1} is at max capacity (${validation.effectiveMax})`
              : remainingAdults <= 0
                ? "All adults are assigned — reduce another room first"
                : `Increase adults in Room ${index + 1}`;

            const addChildTitle = !roomCanFitAnotherChild
              ? `Room ${index + 1} is at max capacity (${validation.effectiveMax})`
              : remainingChildren <= 0
                ? "All children are assigned — reduce another room first"
                : `Increase children in Room ${index + 1}`;

            return (
              <div
                key={room.bookingId}
                className="rounded-card border border-gray-200 bg-white p-4"
                data-testid={`custom-split-room-${index}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-gray-950">
                      Room {index + 1} · {type?.label || room.roomType}
                    </p>
                    <p className="text-[11px] text-gray-500">
                      Up to {maxCapacity} adult{maxCapacity === 1 ? "" : "s"} + {maxChildren} child{maxChildren === 1 ? "" : "ren"}
                      {maxExtraBeds > 0 ? ` · +${maxExtraBeds} extra` : ""}
                      {validation.maxTotalGuests !== null
                        ? ` · Max ${validation.maxTotalGuests} total`
                        : ""}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      isAtMax
                        ? "bg-amber-100 text-amber-800"
                        : "bg-gray-100 text-gray-700"
                    }`}
                  >
                    {roomGuests} / {validation.effectiveMax} guest{validation.effectiveMax === 1 ? "" : "s"}
                    {isAtMax ? " · Max" : ""}
                  </span>
                </div>

                <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                  <div className="flex min-h-[44px] items-center justify-between rounded-lg border border-gray-200 px-3 py-1.5">
                    <span className="text-xs font-medium text-gray-700">Adults</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label={`Decrease adults in Room ${index + 1}`}
                        disabled={room.numAdults <= 1}
                        onClick={() => updateRoomDraft(index, { numAdults: room.numAdults - 1 })}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Minus size={14} />
                      </button>
                      <span className="w-6 text-center text-sm font-semibold tabular-nums text-gray-950">
                        {room.numAdults}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase adults in Room ${index + 1}`}
                        title={addAdultTitle}
                        disabled={!canAddAdult}
                        onClick={() => updateRoomDraft(index, { numAdults: room.numAdults + 1 })}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="flex min-h-[44px] items-center justify-between rounded-lg border border-gray-200 px-3 py-1.5">
                    <span className="text-xs font-medium text-gray-700">Children (0–11)</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label={`Decrease children in Room ${index + 1}`}
                        disabled={room.numChildren <= 0}
                        onClick={() => updateRoomDraft(index, { numChildren: room.numChildren - 1 })}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Minus size={14} />
                      </button>
                      <span className="w-6 text-center text-sm font-semibold tabular-nums text-gray-950">
                        {room.numChildren}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase children in Room ${index + 1}`}
                        title={addChildTitle}
                        disabled={!canAddChild}
                        onClick={() => updateRoomDraft(index, { numChildren: room.numChildren + 1 })}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Auto-derived extra person surcharge summary (read-only) */}
                {room.extraBedCount > 0 && (
                  <div className="mt-2.5 flex items-center justify-between rounded-lg border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                    <span className="font-medium">
                      +{room.extraBedCount} extra person{room.extraBedCount === 1 ? "" : "s"} applied
                    </span>
                    <span className="font-semibold">
                      +{formatPrice(room.extraBedCount * extraBedRate)} / night
                    </span>
                  </div>
                )}

                {isAtMax && !validation.error && (
                  <p className="mt-2 text-[11px] font-medium text-amber-700">
                    Room is at max capacity ({roomGuests}/{validation.effectiveMax}) — reduce a guest here to swap, or assign to another room.
                  </p>
                )}

                {validation.error && (
                  <p className="mt-2 text-xs font-medium text-red-700" role="alert">
                    {validation.error}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-gray-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            onClick={() => {
              onResetAuto();
              onClose();
            }}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[8px] px-3 text-xs font-semibold text-gray-600 transition hover:bg-gray-100 hover:text-gray-900"
          >
            <RotateCcw size={14} aria-hidden="true" />
            Reset to auto-split
          </button>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] flex-1 rounded-[8px] border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-700 transition hover:bg-gray-50 sm:flex-initial"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSave}
              onClick={() => {
                if (!canSave) return;
                onSave(draft);
                onClose();
              }}
              className="min-h-[44px] flex-1 rounded-[8px] bg-primary px-5 text-sm font-semibold text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-initial"
            >
              Save guest split
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
