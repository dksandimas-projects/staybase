import { useEffect, useState } from "react";
import { Minus, Plus, RotateCcw, Users } from "lucide-react";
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
    // Seed draft from the current distributed rooms, ensuring every room
    // has at least 1 adult as a clean starting point.
    setDraft(
      rooms.map((room) => ({
        ...room,
        numAdults: Math.max(1, room.numAdults),
        numChildren: Math.max(0, room.numChildren),
        extraBedCount: Math.max(0, room.extraBedCount)
      }))
    );
  }, [open, rooms]);

  const validations = draft.map((room) =>
    validateCustomRoomSplit(room, roomTypes.find((t) => t.value === room.roomType))
  );
  const allRoomsValid = draft.length > 0 && validations.every((v) => v.valid);

  const totalDraftAdults = draft.reduce((sum, r) => sum + r.numAdults, 0);
  const totalDraftChildren = draft.reduce((sum, r) => sum + r.numChildren, 0);
  const totalDraftGuests = totalDraftAdults + totalDraftChildren;
  const originalTotalGuests = currentTotalAdults + currentTotalChildren;
  const groupChanged =
    totalDraftAdults !== currentTotalAdults || totalDraftChildren !== currentTotalChildren;

  function updateRoomDraft(
    index: number,
    patch: Partial<Pick<BookingRoomCartItem, "numAdults" | "numChildren" | "extraBedCount">>,
    autoSyncExtraBeds = false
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
        let nextExtraBeds = Math.max(0, Math.min(patch.extraBedCount ?? room.extraBedCount, maxExtraBeds));

        if (autoSyncExtraBeds) {
          const overflow = requiredExtraBedsFor({
            numAdults: nextAdults,
            numChildren: nextChildren,
            maxCapacity,
            maxChildren
          });
          // Automatically match required extra beds when incrementing/decrementing
          // adults or children so guests don't get stuck on a two-step dance.
          nextExtraBeds = Math.min(overflow.requiredExtraBeds, maxExtraBeds);
        }

        return {
          ...room,
          numAdults: nextAdults,
          numChildren: nextChildren,
          extraBedCount: nextExtraBeds
        };
      })
    );
  }

  return (
    <Modal open={open} onClose={onClose} title="Customize guest split" size="md">
      <div className="space-y-4">
        <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-xs text-gray-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-semibold text-gray-900">
              <Users size={15} className="text-primary" aria-hidden="true" />
              {totalDraftGuests} guest{totalDraftGuests === 1 ? "" : "s"} across {draft.length} rooms
              <span className="font-normal text-gray-500">
                ({totalDraftAdults} adult{totalDraftAdults === 1 ? "" : "s"}
                {totalDraftChildren > 0
                  ? ` · ${totalDraftChildren} child${totalDraftChildren === 1 ? "" : "ren"}`
                  : ""})
              </span>
            </span>
            {isCustomActive && (
              <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                Custom split active
              </span>
            )}
          </div>
          {groupChanged && (
            <p className="mt-1.5 text-[11px] text-amber-700">
              Saving will update your group size from {originalTotalGuests} to {totalDraftGuests} guest{totalDraftGuests === 1 ? "" : "s"} ({totalDraftAdults} adult{totalDraftAdults === 1 ? "" : "s"}, {totalDraftChildren} child{totalDraftChildren === 1 ? "" : "ren"}).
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

            const canAddAdult = (() => {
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

            const canAddChild = (() => {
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
                  <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-semibold text-gray-700">
                    {roomGuests} guest{roomGuests === 1 ? "" : "s"}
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
                        onClick={() => updateRoomDraft(index, { numAdults: room.numAdults - 1 }, true)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Minus size={14} />
                      </button>
                      <span className="w-6 text-center text-sm font-semibold tabular-nums text-gray-950">
                        {room.numAdults}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase adults in Room ${index + 1}`}
                        disabled={!canAddAdult}
                        onClick={() => updateRoomDraft(index, { numAdults: room.numAdults + 1 }, true)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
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
                        onClick={() => updateRoomDraft(index, { numChildren: room.numChildren - 1 }, true)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Minus size={14} />
                      </button>
                      <span className="w-6 text-center text-sm font-semibold tabular-nums text-gray-950">
                        {room.numChildren}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase children in Room ${index + 1}`}
                        disabled={!canAddChild}
                        onClick={() => updateRoomDraft(index, { numChildren: room.numChildren + 1 }, true)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>
                </div>

                {maxExtraBeds > 0 && (
                  <div className="mt-2.5 flex min-h-[44px] items-center justify-between rounded-lg border border-gray-200 bg-gray-50/70 px-3 py-1.5">
                    <div>
                      <span className="block text-xs font-medium text-gray-700">Extra persons</span>
                      <span className="block text-[10px] text-gray-500">
                        {formatPrice(extraBedRate)} / person / night
                        {validation.requiredExtraBeds > 0
                          ? ` · ${validation.requiredExtraBeds} needed for current split`
                          : ""}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label={`Decrease extra persons in Room ${index + 1}`}
                        disabled={room.extraBedCount <= validation.requiredExtraBeds}
                        onClick={() => updateRoomDraft(index, { extraBedCount: room.extraBedCount - 1 }, false)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-white text-gray-700 ring-1 ring-gray-200 transition hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Minus size={14} />
                      </button>
                      <span className="w-6 text-center text-sm font-semibold tabular-nums text-gray-950">
                        {room.extraBedCount}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase extra persons in Room ${index + 1}`}
                        disabled={room.extraBedCount >= maxExtraBeds}
                        onClick={() => updateRoomDraft(index, { extraBedCount: room.extraBedCount + 1 }, false)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-white text-gray-700 ring-1 ring-gray-200 transition hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>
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
              disabled={!allRoomsValid}
              onClick={() => {
                if (!allRoomsValid) return;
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
