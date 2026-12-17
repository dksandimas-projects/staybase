import React, { useMemo, useState } from "react";
import { Copy, Edit2, Image as ImageIcon, Link2, Pause, Play, Plus, Sparkles, Tag, Trash2, X } from "lucide-react";
import {
  getDateKeyInTimezone,
  getDerivedPromotionStatus,
  isPromotionUsageAvailable,
  slugifyPromotionName,
  type Promotion,
  type PromotionPricingType,
  type PromotionStatus,
  type PromotionWriteInput,
} from "@spark-inn/shared";
import config from "@config";
import { useAdmin } from "../context/AdminContext";
import { Modal } from "./Modal";
import { useToast } from "./Toast";

const STATUS_BADGE: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-800",
  scheduled: "bg-blue-100 text-blue-800",
  paused: "bg-amber-100 text-amber-800",
  draft: "bg-gray-100 text-gray-700",
  ended: "bg-gray-100 text-gray-500",
};

function emptyFormState(todayIso: string): PromotionWriteInput {
  return {
    name: "",
    slug: "",
    tagline: "",
    badgeLabel: "Promo Rate",
    termsText: "",
    posterImageUrl: "",
    status: "draft",
    showOnHomepage: true,
    applicationMode: "auto",
    bookingStartDate: todayIso,
    bookingEndDate: todayIso,
    stayStartDate: todayIso,
    stayEndDate: todayIso,
    pricingType: "fixed_rate",
    rateByRoomType: {},
    discountValue: undefined,
    applicableRoomTypes: [],
    extraBedRateOverride: null,
    includedBreakfastGuestsPerRoom: 0,
    allowVoucherStacking: false,
    allowMemberDiscountStacking: false,
    allowWalkIn: true,
    beatsSeasonalOverride: true,
    repriceOnRescheduleOutsideWindow: true,
    priority: 0,
    minNights: null,
    applicableDaysOfWeek: [],
    blackoutDates: [],
    usageCap: null,
  };
}

const WEEKDAY_LABELS: Array<{ day: number; short: string }> = [
  { day: 0, short: "Sun" },
  { day: 1, short: "Mon" },
  { day: 2, short: "Tue" },
  { day: 3, short: "Wed" },
  { day: 4, short: "Thu" },
  { day: 5, short: "Fri" },
  { day: 6, short: "Sat" },
];

export function PromotionsManagerSection() {
  const {
    promotions,
    roomTypes,
    hotelConfig,
    currentUser,
    createPromotion,
    updatePromotion,
    deletePromotion,
    uploadPromotionPoster,
  } = useAdmin();
  const toast = useToast();

  const isAdmin = currentUser?.role === "admin";
  const todayIso = getDateKeyInTimezone(String(hotelConfig?.timezone || "Asia/Manila"));

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingPromo, setEditingPromo] = useState<Promotion | null>(null);
  const [form, setForm] = useState<PromotionWriteInput>(() => emptyFormState(todayIso));
  const [slugTouched, setSlugTouched] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingPoster, setIsUploadingPoster] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [blackoutDateDraft, setBlackoutDateDraft] = useState("");

  const sortedPromos = useMemo(() => {
    return [...promotions].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.bookingStartDate.localeCompare(a.bookingStartDate);
    });
  }, [promotions]);

  if (!isAdmin) return null;

  const openCreate = () => {
    setEditingPromo(null);
    setForm(emptyFormState(todayIso));
    setSlugTouched(false);
    setIsModalOpen(true);
  };

  const openEdit = (promo: Promotion) => {
    setEditingPromo(promo);
    setForm({
      name: promo.name,
      slug: promo.slug,
      tagline: promo.tagline,
      badgeLabel: promo.badgeLabel,
      termsText: promo.termsText,
      posterImageUrl: promo.posterImageUrl || "",
      status: promo.status,
      showOnHomepage: promo.showOnHomepage,
      applicationMode: promo.applicationMode,
      bookingStartDate: promo.bookingStartDate,
      bookingEndDate: promo.bookingEndDate,
      stayStartDate: promo.stayStartDate,
      stayEndDate: promo.stayEndDate,
      pricingType: promo.pricingType,
      rateByRoomType: { ...promo.rateByRoomType },
      discountValue: promo.discountValue,
      applicableRoomTypes: [...promo.applicableRoomTypes],
      extraBedRateOverride: promo.extraBedRateOverride ?? null,
      includedBreakfastGuestsPerRoom: promo.includedBreakfastGuestsPerRoom,
      allowVoucherStacking: promo.allowVoucherStacking,
      allowMemberDiscountStacking: promo.allowMemberDiscountStacking,
      allowWalkIn: promo.allowWalkIn,
      beatsSeasonalOverride: promo.beatsSeasonalOverride,
      repriceOnRescheduleOutsideWindow: promo.repriceOnRescheduleOutsideWindow,
      priority: promo.priority,
      minNights: promo.minNights ?? null,
      applicableDaysOfWeek: [...(promo.applicableDaysOfWeek ?? [])],
      blackoutDates: [...(promo.blackoutDates ?? [])],
      usageCap: promo.usageCap ?? null,
    });
    setBlackoutDateDraft("");
    setSlugTouched(true);
    setIsModalOpen(true);
  };

  const handleDuplicate = async (promo: Promotion) => {
    const res = await createPromotion({
      name: `${promo.name} (Copy)`,
      slug: `${promo.slug}-copy-${Date.now().toString(36).slice(-4)}`,
      tagline: promo.tagline,
      badgeLabel: promo.badgeLabel,
      termsText: promo.termsText,
      posterImageUrl: promo.posterImageUrl || "",
      status: "draft",
      showOnHomepage: false,
      applicationMode: promo.applicationMode,
      bookingStartDate: promo.bookingStartDate,
      bookingEndDate: promo.bookingEndDate,
      stayStartDate: promo.stayStartDate,
      stayEndDate: promo.stayEndDate,
      pricingType: promo.pricingType,
      rateByRoomType: { ...promo.rateByRoomType },
      discountValue: promo.discountValue,
      applicableRoomTypes: [...promo.applicableRoomTypes],
      extraBedRateOverride: promo.extraBedRateOverride ?? null,
      includedBreakfastGuestsPerRoom: promo.includedBreakfastGuestsPerRoom,
      allowVoucherStacking: promo.allowVoucherStacking,
      allowMemberDiscountStacking: promo.allowMemberDiscountStacking,
      allowWalkIn: promo.allowWalkIn,
      beatsSeasonalOverride: promo.beatsSeasonalOverride,
      repriceOnRescheduleOutsideWindow: promo.repriceOnRescheduleOutsideWindow,
      priority: promo.priority,
      minNights: promo.minNights ?? null,
      applicableDaysOfWeek: [...(promo.applicableDaysOfWeek ?? [])],
      blackoutDates: [...(promo.blackoutDates ?? [])],
      usageCap: promo.usageCap ?? null,
    });
    if (res.success) {
      toast.success("Promotion duplicated", "Saved as a draft campaign.");
    } else {
      toast.error("Duplicate failed", res.error || "Could not duplicate promotion.");
    }
  };

  const handleTogglePause = async (promo: Promotion) => {
    const nextStatus: PromotionStatus = promo.status === "active" ? "paused" : "active";
    const res = await updatePromotion(promo.id, { status: nextStatus });
    if (res.success) {
      toast.success(nextStatus === "active" ? "Promotion activated" : "Promotion paused", promo.name);
    } else {
      toast.error("Status update failed", res.error || "Could not update promotion.");
    }
  };

  const handleDelete = async (promo: Promotion) => {
    if (confirmDeleteId !== promo.id) {
      setConfirmDeleteId(promo.id);
      return;
    }
    const res = await deletePromotion(promo.id);
    setConfirmDeleteId(null);
    if (res.success) {
      toast.success("Promotion deleted", promo.name);
    } else {
      toast.error("Cannot delete promotion", res.error || "Delete failed.");
    }
  };

  const handlePosterFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingPoster(true);
    try {
      const folderId = editingPromo?.id || `draft-${Date.now().toString(36)}`;
      const url = await uploadPromotionPoster(folderId, file);
      setForm((prev) => ({ ...prev, posterImageUrl: url }));
      toast.success("Poster uploaded", "Save the campaign to apply.");
    } catch (err: any) {
      toast.error("Poster upload failed", err?.message || "Could not upload image.");
    } finally {
      setIsUploadingPoster(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const payload: PromotionWriteInput = {
        ...form,
        slug: form.slug || slugifyPromotionName(form.name),
      };
      const res = editingPromo
        ? await updatePromotion(editingPromo.id, payload)
        : await createPromotion(payload);
      if (res.success) {
        toast.success(editingPromo ? "Promotion updated" : "Promotion created", payload.name);
        setIsModalOpen(false);
      } else {
        toast.error("Validation error", res.error || "Please check the promotion details.");
      }
    } finally {
      setIsSaving(false);
    }
  };

  const formatPricingSummary = (promo: Promotion) => {
    if (promo.pricingType === "fixed_rate") {
      const entries = Object.entries(promo.rateByRoomType);
      if (entries.length === 0) return "Fixed rates";
      return entries
        .slice(0, 3)
        .map(([rt, rate]) => `${rt}: ${config.currencySymbol}${Number(rate).toLocaleString()}`)
        .join(" · ");
    }
    if (promo.pricingType === "percent_off") {
      return `${promo.discountValue ?? 0}% off`;
    }
    return `${config.currencySymbol}${Number(promo.discountValue ?? 0).toLocaleString()} off`;
  };

  return (
    <section className="rounded-card bg-white p-6 shadow-sm ring-1 ring-gray-200 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-heading text-gray-950 lowercase tracking-tight flex items-center gap-1.5">
            <Sparkles size={18} className="text-primary" />
            Promotional Campaigns
          </h2>
          <p className="mt-1 text-[11px] text-gray-500">
            Configure time-bound promotional rates with separate booking and stay windows, complimentary breakfast quotas, and homepage banners.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-semibold text-white transition hover:bg-primary-dark"
        >
          <Plus size={15} />
          New Promotion
        </button>
      </div>

      {sortedPromos.length === 0 ? (
        <div className="rounded-lg border border-dashed border-gray-200 bg-gray-50/50 p-6 text-center text-xs text-gray-500">
          No promotional campaigns yet. Click <strong>New Promotion</strong> to launch a seasonal offer or flash sale.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-150">
          <table className="min-w-full divide-y divide-gray-100 text-left text-xs">
            <thead className="bg-gray-50 text-[10px] font-bold uppercase tracking-wider text-gray-500">
              <tr>
                <th className="px-4 py-3">Campaign</th>
                <th className="px-4 py-3">Booking Window</th>
                <th className="px-4 py-3">Stay Window</th>
                <th className="px-4 py-3">Rates & Perks</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {sortedPromos.map((promo) => {
                const derived = getDerivedPromotionStatus(promo, todayIso);
                return (
                  <tr key={promo.id} className="hover:bg-gray-50/60">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-gray-900">{promo.name}</div>
                      <div className="text-[11px] text-gray-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className="font-mono text-[10px] text-gray-400">/{promo.slug}</span>
                        {promo.showOnHomepage && (
                          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                            Homepage Banner
                          </span>
                        )}
                        {!promo.allowWalkIn && (
                          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-600">
                            Online-only
                          </span>
                        )}
                        {promo.applicationMode === "link_only" && (
                          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                            Link-only
                          </span>
                        )}
                        {promo.minNights && promo.minNights > 1 ? (
                          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-600">
                            Min {promo.minNights} nights
                          </span>
                        ) : null}
                        {promo.usageCap && promo.usageCap > 0 ? (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                            {promo.usageCount ?? 0} / {promo.usageCap} used
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                      {promo.bookingStartDate} → {promo.bookingEndDate}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                      {promo.stayStartDate} → {promo.stayEndDate}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-gray-800">{formatPricingSummary(promo)}</div>
                      {promo.includedBreakfastGuestsPerRoom > 0 && (
                        <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                          <Tag size={10} />
                          Breakfast for {promo.includedBreakfastGuestsPerRoom}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {derived === "active" && !isPromotionUsageAvailable(promo) ? (
                        <span className="inline-flex rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-rose-800">
                          Cap Reached
                        </span>
                      ) : (
                        <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${STATUS_BADGE[derived] || STATUS_BADGE.draft}`}>
                          {derived}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleTogglePause(promo)}
                          title={promo.status === "active" ? "Pause promotion" : "Activate promotion"}
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
                        >
                          {promo.status === "active" ? <Pause size={14} /> : <Play size={14} />}
                        </button>
                        {promo.applicationMode === "link_only" ? (
                          <button
                            type="button"
                            onClick={() => {
                              const host = String(config.domain || "").replace(/^https?:\/\//i, "").replace(/\/+$/, "");
                              const origin = host
                                ? `https://${host.startsWith("www.") ? host : `www.${host}`}`
                                : window.location.origin;
                              const url = `${origin}/book?promo=${encodeURIComponent(promo.slug)}`;
                              void navigator.clipboard?.writeText(url);
                              toast.success("Promo link copied", url);
                            }}
                            title={`Copy link-only URL (?promo=${promo.slug})`}
                            className="min-h-[36px] px-2 inline-flex items-center justify-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                          >
                            <Link2 size={13} />
                            Link
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => openEdit(promo)}
                          title="Edit promotion"
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
                        >
                          <Edit2 size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDuplicate(promo)}
                          title="Duplicate as draft"
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
                        >
                          <Copy size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(promo)}
                          title={confirmDeleteId === promo.id ? "Click again to confirm delete" : "Delete promotion"}
                          className={`min-h-[36px] px-2.5 inline-flex items-center justify-center gap-1 rounded-lg border text-[11px] font-semibold ${
                            confirmDeleteId === promo.id
                              ? "border-red-300 bg-red-600 text-white"
                              : "border-gray-200 text-red-600 hover:bg-red-50"
                          }`}
                        >
                          <Trash2 size={14} />
                          {confirmDeleteId === promo.id ? "Confirm" : ""}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingPromo ? `Edit Promotion — ${editingPromo.name}` : "Create Promotional Campaign"}
        className="max-w-3xl"
      >
        <form onSubmit={handleSubmit} className="space-y-5 text-xs">
          {/* Campaign Details */}
          <div className="space-y-3">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Campaign Details</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Campaign Name *
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    setForm((prev) => ({
                      ...prev,
                      name,
                      slug: slugTouched ? prev.slug : slugifyPromotionName(name),
                    }));
                  }}
                  placeholder="Book Now, Stay Until March 2027"
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                URL Slug *
                <input
                  type="text"
                  required
                  value={form.slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    const nextSlug = e.target.value
                      .toLowerCase()
                      .replace(/[^a-z0-9-]+/g, "-")
                      .replace(/-{2,}/g, "-");
                    setForm((prev) => ({ ...prev, slug: nextSlug }));
                  }}
                  onBlur={() => {
                    setForm((prev) => ({ ...prev, slug: slugifyPromotionName(prev.slug) }));
                  }}
                  placeholder="stay-until-mar-2027"
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 font-mono text-gray-900"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1 font-semibold text-gray-700 sm:col-span-2">
                Tagline / Subtitle
                <input
                  type="text"
                  value={form.tagline}
                  onChange={(e) => setForm((prev) => ({ ...prev, tagline: e.target.value }))}
                  placeholder="Lock in special rates with breakfast for 2"
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Badge Label
                <input
                  type="text"
                  value={form.badgeLabel}
                  onChange={(e) => setForm((prev) => ({ ...prev, badgeLabel: e.target.value }))}
                  placeholder="Promo Rate"
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
            </div>
            <label className="flex flex-col gap-1 font-semibold text-gray-700">
              Terms & Fine Print
              <textarea
                rows={2}
                value={form.termsText}
                onChange={(e) => setForm((prev) => ({ ...prev, termsText: e.target.value }))}
                placeholder="Breakfast included for 2 persons only."
                className="rounded-lg border border-gray-200 p-3 text-gray-900"
              />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 items-end">
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Status
                <select
                  value={form.status}
                  onChange={(e) => setForm((prev) => ({ ...prev, status: e.target.value as PromotionStatus }))}
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                >
                  <option value="draft">Draft</option>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Priority (higher wins ties)
                <input
                  type="number"
                  value={form.priority}
                  onChange={(e) => setForm((prev) => ({ ...prev, priority: Number(e.target.value) || 0 }))}
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
              <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3">
                <input
                  type="checkbox"
                  checked={form.showOnHomepage}
                  onChange={(e) => setForm((prev) => ({ ...prev, showOnHomepage: e.target.checked }))}
                  className="h-4 w-4 accent-primary"
                />
                <span className="font-semibold text-gray-800">Show on Homepage</span>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 text-xs font-semibold text-gray-700 hover:bg-gray-100">
                <ImageIcon size={15} />
                {isUploadingPoster ? "Uploading poster..." : "Upload Poster Image"}
                <input type="file" accept="image/*" onChange={handlePosterFile} className="hidden" disabled={isUploadingPoster} />
              </label>
              {form.posterImageUrl && (
                <div className="flex items-center gap-2.5">
                  <img
                    src={form.posterImageUrl}
                    alt="Promo poster"
                    className="h-16 w-auto max-w-[120px] rounded-lg border border-gray-200 bg-gray-50 object-contain"
                  />
                  <button
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, posterImageUrl: "" }))}
                    className="text-[11px] font-semibold text-red-600 hover:underline"
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Date Windows */}
          <div className="border-t border-gray-100 pt-4 space-y-3">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Date Windows</h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Booking Start *
                <input
                  type="date"
                  required
                  value={form.bookingStartDate}
                  onChange={(e) => setForm((prev) => ({ ...prev, bookingStartDate: e.target.value }))}
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Booking End *
                <input
                  type="date"
                  required
                  value={form.bookingEndDate}
                  onChange={(e) => setForm((prev) => ({ ...prev, bookingEndDate: e.target.value }))}
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Stay Start *
                <input
                  type="date"
                  required
                  value={form.stayStartDate}
                  onChange={(e) => setForm((prev) => ({ ...prev, stayStartDate: e.target.value }))}
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Stay End *
                <input
                  type="date"
                  required
                  value={form.stayEndDate}
                  onChange={(e) => setForm((prev) => ({ ...prev, stayEndDate: e.target.value }))}
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
            </div>
          </div>

          {/* Pricing & Perks */}
          <div className="border-t border-gray-100 pt-4 space-y-3">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Pricing & Perks</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Pricing Mode
                <select
                  value={form.pricingType}
                  onChange={(e) => setForm((prev) => ({ ...prev, pricingType: e.target.value as PromotionPricingType }))}
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                >
                  <option value="fixed_rate">Fixed rate per room type</option>
                  <option value="percent_off">Percent off</option>
                  <option value="amount_off">Amount off</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Extra Bed Rate Override ({config.currencySymbol})
                <input
                  type="number"
                  min={0}
                  value={form.extraBedRateOverride ?? ""}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      extraBedRateOverride: e.target.value === "" ? null : Number(e.target.value),
                    }))
                  }
                  placeholder="Inherit room type rate"
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Complimentary Breakfast Guests / Room
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={form.includedBreakfastGuestsPerRoom}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      includedBreakfastGuestsPerRoom: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                    }))
                  }
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
            </div>

            {form.pricingType === "fixed_rate" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {roomTypes.map((rt) => (
                  <label key={rt.value} className="flex flex-col gap-1 font-semibold text-gray-700">
                    {rt.label} ({config.currencySymbol}/night)
                    <input
                      type="number"
                      min={0}
                      value={form.rateByRoomType[rt.value] ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setForm((prev) => {
                          const nextRates = { ...prev.rateByRoomType };
                          if (raw === "") {
                            delete nextRates[rt.value];
                          } else {
                            nextRates[rt.value] = Number(raw);
                          }
                          return { ...prev, rateByRoomType: nextRates };
                        });
                      }}
                      placeholder={`Regular ${config.currencySymbol}${rt.pricePerNight}`}
                      className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                    />
                  </label>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 font-semibold text-gray-700">
                  {form.pricingType === "percent_off" ? "Discount Percentage (1–99%)" : `Discount Amount (${config.currencySymbol})`}
                  <input
                    type="number"
                    min={1}
                    max={form.pricingType === "percent_off" ? 99 : undefined}
                    required
                    value={form.discountValue ?? ""}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        discountValue: e.target.value === "" ? undefined : Number(e.target.value),
                      }))
                    }
                    className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                  />
                </label>
                <div className="flex flex-col gap-1">
                  <span className="font-semibold text-gray-700">Applicable Room Types (empty = all)</span>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {roomTypes.map((rt) => {
                      const checked = form.applicableRoomTypes.includes(rt.value);
                      return (
                        <label key={rt.value} className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 text-[11px] font-medium text-gray-700">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setForm((prev) => ({
                                ...prev,
                                applicableRoomTypes: checked
                                  ? prev.applicableRoomTypes.filter((v) => v !== rt.value)
                                  : [...prev.applicableRoomTypes, rt.value],
                              }))
                            }
                            className="accent-primary"
                          />
                          {rt.shortLabel || rt.label}
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Phase 2: Eligibility, Application Mode & Booking Cap (PRM-09..11) */}
          <div className="border-t border-gray-100 pt-4 space-y-3" data-testid="promo-phase2-constraints">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-gray-400">
              Eligibility &amp; Campaign Limits
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Application Mode
                <select
                  value={form.applicationMode}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      applicationMode: e.target.value === "link_only" ? "link_only" : "auto",
                    }))
                  }
                  data-testid="promo-application-mode-select"
                  className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-3 text-gray-900"
                >
                  <option value="auto">Auto-apply (public)</option>
                  <option value="link_only">Link-only (?promo=slug)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Min Nights (optional)
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={form.minNights ?? ""}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    setForm((prev) => ({
                      ...prev,
                      minNights: raw === "" ? null : Math.max(1, Math.floor(Number(raw) || 1)),
                    }));
                  }}
                  placeholder="No minimum"
                  data-testid="promo-min-nights-input"
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>

              <label className="flex flex-col gap-1 font-semibold text-gray-700">
                Booking Usage Cap (optional)
                <input
                  type="number"
                  min={1}
                  max={1000000}
                  value={form.usageCap ?? ""}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    setForm((prev) => ({
                      ...prev,
                      usageCap: raw === "" ? null : Math.max(1, Math.floor(Number(raw) || 1)),
                    }));
                  }}
                  placeholder="Unlimited"
                  data-testid="promo-usage-cap-input"
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
              </label>
            </div>

            {form.applicationMode === "link_only" && (
              <p className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] text-indigo-800">
                Link-only campaigns stay hidden from public storefront pages and activate when guests open{" "}
                <code className="font-mono font-bold">/book?promo={form.slug || "your-slug"}</code>.
              </p>
            )}

            <div className="space-y-1.5">
              <span className="block font-semibold text-gray-700">
                Applicable Stay Nights (leave all unchecked for every day)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_LABELS.map(({ day, short }) => {
                  const selected = (form.applicableDaysOfWeek ?? []).includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      data-testid={`promo-weekday-${day}`}
                      aria-pressed={selected}
                      onClick={() =>
                        setForm((prev) => {
                          const current = prev.applicableDaysOfWeek ?? [];
                          const next = selected
                            ? current.filter((d) => d !== day)
                            : [...current, day].sort((a, b) => a - b);
                          return { ...prev, applicableDaysOfWeek: next };
                        })
                      }
                      className={`min-h-[36px] rounded-lg border px-3 text-xs font-bold transition ${
                        selected
                          ? "border-primary bg-primary text-white"
                          : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                      }`}
                    >
                      {short}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block font-semibold text-gray-700">
                Blackout Stay Dates (excluded from promo)
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  value={blackoutDateDraft}
                  onChange={(e) => setBlackoutDateDraft(e.target.value)}
                  data-testid="promo-blackout-date-input"
                  className="min-h-[44px] rounded-lg border border-gray-200 px-3 text-gray-900"
                />
                <button
                  type="button"
                  data-testid="promo-blackout-date-add"
                  onClick={() => {
                    const d = blackoutDateDraft.trim();
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
                    setForm((prev) => {
                      const current = prev.blackoutDates ?? [];
                      if (current.includes(d)) return prev;
                      return { ...prev, blackoutDates: [...current, d].sort() };
                    });
                    setBlackoutDateDraft("");
                  }}
                  className="min-h-[44px] rounded-lg border border-gray-200 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Add blackout date
                </button>
              </div>
              {(form.blackoutDates ?? []).length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {(form.blackoutDates ?? []).map((date) => (
                    <span
                      key={date}
                      className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-[11px] font-semibold text-gray-700"
                    >
                      {date}
                      <button
                        type="button"
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            blackoutDates: (prev.blackoutDates ?? []).filter((d) => d !== date),
                          }))
                        }
                        aria-label={`Remove blackout date ${date}`}
                        className="rounded-full p-0.5 text-gray-500 hover:bg-gray-200 hover:text-gray-800"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Rules & Precedence */}
          <div className="border-t border-gray-100 pt-4 space-y-2">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Rules & Precedence</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {[
                { key: "allowVoucherStacking", label: "Allow voucher stacking" },
                { key: "allowMemberDiscountStacking", label: "Allow Spark Rewards member discount" },
                { key: "allowWalkIn", label: "Available for walk-in / front desk bookings" },
                { key: "beatsSeasonalOverride", label: "Override seasonal / holiday rates" },
                { key: "repriceOnRescheduleOutsideWindow", label: "Reprice if rescheduled outside stay window" },
              ].map((toggle) => (
                <label
                  key={toggle.key}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between gap-2 rounded-lg border border-gray-200 px-3 py-2"
                >
                  <span className="font-medium text-gray-800">{toggle.label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean((form as any)[toggle.key])}
                    onChange={(e) => setForm((prev) => ({ ...prev, [toggle.key]: e.target.checked }))}
                    className="h-4 w-4 accent-primary"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-gray-100 pt-4">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="min-h-[44px] rounded-lg border border-gray-200 px-4 font-semibold text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving || isUploadingPoster}
              className="min-h-[44px] rounded-lg bg-primary px-5 font-semibold text-white hover:bg-primary-dark disabled:opacity-50"
            >
              {isSaving ? "Saving..." : editingPromo ? "Save Changes" : "Create Promotion"}
            </button>
          </div>
        </form>
      </Modal>
    </section>
  );
}
