// Per AOP-05 (Add-On Advance Prep, decision #348):
// Admin Dashboard homepage widget surfacing upcoming non-breakfast add-ons
// (`Today`, `Next 3 Days` default, `Next 7 Days`) grouped by urgency bucket
// with a 3-state prep workflow (`To Prepare` -> `Arranged` -> `Done`) and a
// generic staff-only logistics note (`prepNote`, max 300 chars).

import { useMemo, useState } from "react";
import { ClipboardList, Check, Loader2, StickyNote, X } from "lucide-react";
import {
  selectUpcomingAddOnPrepItems,
  OTHER_ADD_ON_PREP_STATUS_LABELS,
  MAX_OTHER_ADD_ON_PREP_NOTE_LENGTH,
  type OtherAddOnPrepStatus,
  type UpcomingAddOnPrepBucket,
  type UpcomingAddOnPrepItem
} from "@spark-inn/shared";
import { useAdmin, type Booking } from "../context/AdminContext";
import { useToast } from "./Toast";

type WindowDaysOption = 0 | 3 | 7;

const WINDOW_OPTIONS: Array<{ value: WindowDaysOption; label: string; emptyCopy: string }> = [
  { value: 0, label: "Today", emptyCopy: "No add-ons to prepare today." },
  { value: 3, label: "Next 3 Days", emptyCopy: "No add-ons to prepare in the next 3 days." },
  { value: 7, label: "Next 7 Days", emptyCopy: "No add-ons to prepare in the next 7 days." }
];

const BUCKET_META: Record<
  UpcomingAddOnPrepBucket,
  { label: string; badgeClass: string; rowClass: string }
> = {
  today: {
    label: "Today",
    badgeClass: "bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-200",
    rowClass: "border-amber-200 bg-amber-50/40"
  },
  tomorrow: {
    label: "Tomorrow",
    badgeClass: "bg-sky-100 text-sky-800 ring-1 ring-inset ring-sky-200",
    rowClass: "border-gray-200 bg-white"
  },
  upcoming: {
    label: "Upcoming",
    badgeClass: "bg-gray-100 text-gray-700 ring-1 ring-inset ring-gray-200",
    rowClass: "border-gray-200 bg-white"
  }
};

const PREP_STATUSES: OtherAddOnPrepStatus[] = ["pending", "arranged", "done"];

function statusPillClasses(status: OtherAddOnPrepStatus, active: boolean): string {
  if (!active) {
    return "border border-gray-200 bg-white text-gray-600 hover:bg-gray-50";
  }
  switch (status) {
    case "pending":
      return "border border-amber-300 bg-amber-100 text-amber-900";
    case "arranged":
      return "border border-sky-300 bg-sky-100 text-sky-900";
    case "done":
      return "border border-emerald-300 bg-emerald-100 text-emerald-900";
  }
}

export interface UpcomingAddOnPrepWidgetProps {
  bookings: Booking[];
  todayKey: string;
  onOpenBooking: (bookingId: string) => void;
  embedded?: boolean;
}

export function UpcomingAddOnPrepWidget({
  bookings,
  todayKey,
  onOpenBooking,
  embedded = false
}: UpcomingAddOnPrepWidgetProps) {
  const { updateOtherAddOnPrep } = useAdmin();
  const toast = useToast();

  const [windowDays, setWindowDays] = useState<WindowDaysOption>(3);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editingNoteKey, setEditingNoteKey] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");

  const items = useMemo(
    () => selectUpcomingAddOnPrepItems(bookings, todayKey, windowDays),
    [bookings, todayKey, windowDays]
  );

  const pendingCount = useMemo(
    () => items.filter((item) => item.status === "pending").length,
    [items]
  );

  const grouped = useMemo(() => {
    const map: Record<UpcomingAddOnPrepBucket, UpcomingAddOnPrepItem[]> = {
      today: [],
      tomorrow: [],
      upcoming: []
    };
    for (const item of items) {
      map[item.bucket].push(item);
    }
    return map;
  }, [items]);

  const activeWindowMeta = WINDOW_OPTIONS.find((opt) => opt.value === windowDays) || WINDOW_OPTIONS[1];

  const handleStatusChange = async (
    item: UpcomingAddOnPrepItem,
    nextStatus: OtherAddOnPrepStatus
  ) => {
    if (item.status === nextStatus) return;
    const rowId = `${item.bookingId}:${item.selectionKey}`;
    setBusyKey(rowId);
    const res = await updateOtherAddOnPrep({
      bookingId: item.bookingId,
      selectionKey: item.selectionKey,
      status: nextStatus,
      note: item.note
    });
    setBusyKey(null);
    if (!res.success) {
      toast.error(res.error || "Failed to update add-on prep status.");
    }
  };

  const openNoteEditor = (item: UpcomingAddOnPrepItem) => {
    const rowId = `${item.bookingId}:${item.selectionKey}`;
    setEditingNoteKey(rowId);
    setNoteDraft(item.note || "");
  };

  const handleSaveNote = async (item: UpcomingAddOnPrepItem) => {
    const rowId = `${item.bookingId}:${item.selectionKey}`;
    setBusyKey(rowId);
    const res = await updateOtherAddOnPrep({
      bookingId: item.bookingId,
      selectionKey: item.selectionKey,
      status: item.status,
      note: noteDraft
    });
    setBusyKey(null);
    if (!res.success) {
      toast.error(res.error || "Failed to save logistics note.");
      return;
    }
    setEditingNoteKey(null);
    toast.success("Logistics note saved.");
  };

  const bucketsToRender = (["today", "tomorrow", "upcoming"] as UpcomingAddOnPrepBucket[]).filter(
    (bucket) => grouped[bucket].length > 0
  );

  return (
    <div
      data-testid="dashboard-upcoming-addons-widget"
      className={
        embedded
          ? ""
          : `rounded-card shadow-sm ring-1 ${
              items.length > 0 ? "bg-white p-4 ring-gray-200" : "bg-gray-50 px-4 py-3 ring-gray-200"
            }`
      }
    >
      <div
        className={`flex flex-wrap items-center justify-between gap-2 ${
          items.length > 0 ? "mb-3" : "mb-1.5"
        }`}
      >
        {!embedded && (
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-heading text-gray-950 lowercase tracking-tight">
              <ClipboardList size={18} className="text-primary" aria-hidden="true" />
              upcoming add-ons to prepare
            </h2>
            <span
              data-testid="upcoming-addons-pending-badge"
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                pendingCount > 0
                  ? "bg-amber-100 text-amber-800"
                  : "bg-gray-100 text-gray-500"
              }`}
            >
              {pendingCount} to prepare
            </span>
          </div>
        )}
        {embedded && (
          <span
            data-testid="upcoming-addons-pending-badge"
            className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
              pendingCount > 0
                ? "bg-amber-100 text-amber-800"
                : "bg-gray-100 text-gray-500"
            }`}
          >
            {pendingCount} to prepare
          </span>
        )}

        <div
          className="inline-flex items-center gap-1 rounded-lg bg-gray-100 p-1"
          role="group"
          aria-label="Add-on prep lookahead window"
        >
          {WINDOW_OPTIONS.map((opt) => {
            const selected = windowDays === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                data-testid={`upcoming-addons-window-${opt.value}`}
                onClick={() => setWindowDays(opt.value)}
                aria-pressed={selected}
                className={`min-h-[36px] rounded-md px-2.5 text-xs font-bold transition ${
                  selected
                    ? "bg-white text-gray-950 shadow-sm"
                    : "text-gray-600 hover:text-gray-900"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {items.length === 0 ? (
        <p
          data-testid="upcoming-addons-empty"
          className="text-xs font-semibold text-gray-500"
        >
          {activeWindowMeta.emptyCopy}
        </p>
      ) : (
        <div className="space-y-4">
          {bucketsToRender.map((bucket) => {
            const meta = BUCKET_META[bucket];
            const bucketItems = grouped[bucket];
            return (
              <div key={bucket} data-testid={`upcoming-addons-bucket-${bucket}`}>
                <div className="mb-2 flex items-center gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${meta.badgeClass}`}
                  >
                    {meta.label}
                  </span>
                  <span className="text-[11px] font-semibold text-gray-400">
                    {bucketItems.length} item{bucketItems.length === 1 ? "" : "s"}
                  </span>
                </div>

                <div className="space-y-2">
                  {bucketItems.map((item) => {
                    const rowId = `${item.bookingId}:${item.selectionKey}`;
                    const isBusy = busyKey === rowId;
                    const isEditingNote = editingNoteKey === rowId;
                    return (
                      <div
                        key={rowId}
                        data-testid={`upcoming-addon-row-${item.bookingId}-${item.selectionKey}`}
                        className={`rounded-lg border p-3 ${meta.rowClass}`}
                      >
                        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-bold text-gray-700">
                                {item.serviceDate}
                              </span>
                              <span className="text-sm font-bold text-gray-950">
                                {item.addOnName} × {item.quantity}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-600">
                              <span className="font-semibold text-gray-800">
                                Room {item.roomNumber || "TBD"}
                              </span>
                              <span>·</span>
                              <span className="truncate">{item.guestName}</span>
                              <span>·</span>
                              <button
                                type="button"
                                onClick={() => onOpenBooking(item.bookingId)}
                                className="font-bold text-primary hover:underline"
                              >
                                {item.bookingRef || item.bookingId}
                              </button>
                              {item.updatedByName ? (
                                <>
                                  <span>·</span>
                                  <span className="text-[11px] text-gray-400">
                                    by {item.updatedByName}
                                  </span>
                                </>
                              ) : null}
                            </div>

                            {item.note && !isEditingNote ? (
                              <p
                                data-testid={`upcoming-addon-note-preview-${item.bookingId}-${item.selectionKey}`}
                                className="flex items-start gap-1.5 rounded-md bg-white/80 px-2 py-1 text-xs text-gray-700 ring-1 ring-gray-200"
                              >
                                <StickyNote
                                  size={13}
                                  className="mt-0.5 shrink-0 text-amber-600"
                                  aria-hidden="true"
                                />
                                <span className="break-words">{item.note}</span>
                              </p>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <div
                              className="inline-flex items-center gap-1"
                              role="group"
                              aria-label={`Prep status for ${item.addOnName}`}
                            >
                              {PREP_STATUSES.map((st) => {
                                const active = item.status === st;
                                return (
                                  <button
                                    key={st}
                                    type="button"
                                    disabled={isBusy}
                                    data-testid={`upcoming-addon-status-${st}-${item.bookingId}-${item.selectionKey}`}
                                    onClick={() => handleStatusChange(item, st)}
                                    aria-pressed={active}
                                    className={`inline-flex min-h-[44px] items-center justify-center rounded-lg px-2.5 text-xs font-bold transition disabled:opacity-50 ${statusPillClasses(
                                      st,
                                      active
                                    )}`}
                                  >
                                    {isBusy && active ? (
                                      <Loader2
                                        size={12}
                                        className="mr-1 animate-spin"
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                    {OTHER_ADD_ON_PREP_STATUS_LABELS[st]}
                                  </button>
                                );
                              })}
                            </div>

                            <button
                              type="button"
                              disabled={isBusy}
                              data-testid={`upcoming-addon-note-btn-${item.bookingId}-${item.selectionKey}`}
                              onClick={() =>
                                isEditingNote
                                  ? setEditingNoteKey(null)
                                  : openNoteEditor(item)
                              }
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                            >
                              <StickyNote size={13} aria-hidden="true" />
                              {item.note ? "Edit note" : "Add note"}
                            </button>
                          </div>
                        </div>

                        {isEditingNote ? (
                          <div className="mt-3 flex flex-col gap-2 border-t border-gray-200 pt-2.5 sm:flex-row sm:items-center">
                            <input
                              type="text"
                              value={noteDraft}
                              maxLength={MAX_OTHER_ADD_ON_PREP_NOTE_LENGTH}
                              onChange={(e) => setNoteDraft(e.target.value)}
                              placeholder="Staff logistics note (e.g. Flight PR2773, ETA 2:15 PM, Driver: Ben)"
                              data-testid={`upcoming-addon-note-input-${item.bookingId}-${item.selectionKey}`}
                              className="min-h-[44px] flex-1 rounded-lg border border-gray-300 bg-white px-3 text-xs text-gray-900 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                            />
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleSaveNote(item)}
                                data-testid={`upcoming-addon-note-save-${item.bookingId}-${item.selectionKey}`}
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-primary px-3 text-xs font-bold text-white hover:bg-primary-dark disabled:opacity-50"
                              >
                                <Check size={13} aria-hidden="true" />
                                Save
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setEditingNoteKey(null)}
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
                              >
                                <X size={13} aria-hidden="true" />
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
