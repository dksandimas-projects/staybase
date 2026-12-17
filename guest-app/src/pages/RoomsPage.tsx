import { motion, useReducedMotion } from "framer-motion";
import { ChevronLeft, ChevronRight, ImageOff, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { fadeUp, staggerContainer } from "@spark-inn/shared";
import { Footer } from "../components/Footer";
import { Modal } from "../components/Modal";
import { Navbar } from "../components/Navbar";
import { PrimaryButton } from "../components/PrimaryButton";
import { RoomTypeCard } from "../components/RoomTypeCard";
import { useRoomTypes } from "../hooks/useRoomTypes";
import { formatPrice } from "../utils/format";
import { getDateKeyInTimezone, resolvePromoNightlyRate } from "@spark-inn/shared";
import config from "@config";
import { usePublicHotelConfig } from "../hooks/usePublicHotelConfig";
import { usePublicSiteContent } from "../hooks/usePublicSiteContent";

// Catalog-only rooms page. Renders one card per room type from
// `settings/hotelConfig.roomTypes[]` (with the `DEFAULT_ROOM_TYPES`
// fallback from `@spark-inn/shared`). No filters, no availability
// surface, no date handling — that's all the booking flow's job now.
// Per `plan/features/ROOMS-PAGE.md`.
//
// The homepage availability checker's "Search" button now navigates
// straight to `/book` (see `HomePage.tsx`), so this page is the
// "browse all our types" entry point from the navbar / footer.
export function RoomsPage() {
  const shouldReduceMotion = useReducedMotion();
  const { roomsCatalog } = usePublicSiteContent();
  const { roomTypes, loading } = useRoomTypes();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedTypeValue, setSelectedTypeValue] = useState<string | null>(null);
  const [selectedPhotoIndex, setSelectedPhotoIndex] = useState(0);
  const [photoLoadState, setPhotoLoadState] = useState<"loading" | "loaded" | "error">("loading");
  const [photoRetryNonce, setPhotoRetryNonce] = useState(0);
  const carouselImgRef = useRef<HTMLImageElement | null>(null);

  const typeParam = searchParams.get("type");

  useEffect(() => {
    if (typeParam && roomTypes.length > 0) {
      const match = roomTypes.find((t) => t.value === typeParam);
      if (match) {
        setSelectedTypeValue(match.value);
      }
    }
  }, [typeParam, roomTypes]);

  const selectedTypeEntry = selectedTypeValue
    ? roomTypes.find((t) => t.value === selectedTypeValue) ?? null
    : null;
  const selectedPhotos = selectedTypeEntry?.imageUrls.filter(Boolean) ?? [];
  const selectedPhoto = selectedPhotos[selectedPhotoIndex] ?? null;

  useEffect(() => {
    setSelectedPhotoIndex(0);
  }, [selectedTypeValue]);

  useEffect(() => {
    if (!selectedPhoto) {
      setPhotoLoadState("loaded");
      return;
    }
    const img = carouselImgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.currentSrc) {
      setPhotoLoadState("loaded");
    } else {
      setPhotoLoadState("loading");
    }
  }, [selectedPhoto, photoRetryNonce]);

  useEffect(() => {
    if (!selectedTypeEntry || selectedPhotos.length <= 1) return;
    const prevIdx = (selectedPhotoIndex - 1 + selectedPhotos.length) % selectedPhotos.length;
    const nextIdx = (selectedPhotoIndex + 1) % selectedPhotos.length;
    const preloadUrls = Array.from(new Set([selectedPhotos[prevIdx], selectedPhotos[nextIdx]].filter(Boolean)));
    preloadUrls.forEach((url) => {
      const preloader = new Image();
      preloader.src = url;
    });
  }, [selectedTypeEntry, selectedPhotoIndex, selectedPhotos]);

  const handleCloseModal = () => {
    setSelectedTypeValue(null);
    if (searchParams.has("type")) {
      const newParams = new URLSearchParams(searchParams);
      newParams.delete("type");
      setSearchParams(newParams);
    }
  };

  // Use `animate="visible"` rather than `whileInView="visible"` with
  // `viewport: { once: true }`: the grid is above the fold and holds dynamic
  // room-type cards. With `whileInView` + `once: true`, any card mounted after
  // the viewport trigger fires (e.g. a cache-bust refetch) inherits
  // `initial="hidden"` and stays stuck at `opacity: 0` as an empty grid gap.
  const entranceProps = shouldReduceMotion
    ? {}
    : {
        initial: "hidden",
        animate: "visible"
      };

  const { config: publicHotelConfig } = usePublicHotelConfig();
  const activePromos = publicHotelConfig?.activePromotions ?? [];
  const roomsTodayIso = getDateKeyInTimezone(config.timezone || "Asia/Manila");
  const getBestRoomPromo = (roomType: string, baseRate: number) => {
    let best: { rate: number; badge: string; breakfast: number } | null = null;
    for (const promo of activePromos) {
      if (promo.applicationMode !== "auto") continue;
      if (roomsTodayIso < promo.bookingStartDate || roomsTodayIso > promo.bookingEndDate) continue;
      const rate = resolvePromoNightlyRate(promo, roomType, baseRate);
      if (rate === null) continue;
      if (!best || rate < best.rate) {
        const baseBadge = promo.badgeLabel || "Promo Rate";
        best = {
          rate,
          badge:
            promo.minNights && promo.minNights > 1
              ? `${baseBadge} · Min. ${promo.minNights} nights`
              : baseBadge,
          breakfast: promo.includedBreakfastGuestsPerRoom || 0,
        };
      }
    }
    return best;
  };

  return (
    <main className="min-h-screen bg-gray-50 font-body text-gray-900">
      <Navbar />

      <section className="mx-auto max-w-7xl px-4 pb-10 pt-12 sm:px-6 lg:px-8">
        <motion.div
          animate="visible"
          className="grid gap-3"
          initial={shouldReduceMotion ? false : "hidden"}
          variants={fadeUp}
        >
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">
            {roomsCatalog?.heroEyebrow || "Rooms & rates"}
          </p>
          <h1 className="font-heading text-4xl text-gray-950 sm:text-5xl">
            {roomsCatalog?.heroHeading || "Our rooms"}
          </h1>
          <p className="max-w-2xl leading-7 text-gray-600">
            {roomsCatalog?.heroSubtext || "Browse every room type we offer, then pick your dates in the next step."}
          </p>
        </motion.div>
      </section>

      <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        {loading ? (
          <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="animate-pulse overflow-hidden rounded-card bg-white shadow-sm ring-1 ring-gray-200">
                <div className="aspect-[4/3] bg-gray-200" />
                <div className="p-5 space-y-4">
                  <div className="h-4 bg-gray-200 rounded w-1/4" />
                  <div className="h-6 bg-gray-200 rounded w-3/4" />
                  <div className="space-y-2">
                    <div className="h-4 bg-gray-200 rounded w-full" />
                    <div className="h-4 bg-gray-200 rounded w-5/6" />
                  </div>
                  <div className="h-4 bg-gray-200 rounded w-1/2" />
                  <div className="flex justify-between items-center pt-2">
                    <div className="h-6 bg-gray-200 rounded w-1/4" />
                    <div className="h-10 bg-gray-200 rounded w-1/3" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : roomTypes.length > 0 ? (
          <motion.div
            className="grid gap-6 md:grid-cols-2 xl:grid-cols-3"
            variants={staggerContainer}
            {...entranceProps}
          >
            {roomTypes.map((type) => {
              const bestPromo = getBestRoomPromo(type.value, type.pricePerNight);
              return (
                <RoomTypeCard
                  key={type.value}
                  type={type}
                  promoRate={bestPromo?.rate ?? null}
                  promoBadge={bestPromo?.badge ?? null}
                  includedBreakfastGuests={
                    bestPromo && bestPromo.breakfast > 0 ? bestPromo.breakfast : null
                  }
                  onDetails={() => setSelectedTypeValue(type.value)}
                />
              );
            })}
          </motion.div>
        ) : (
          <div className="rounded-card bg-white p-8 text-center shadow-sm ring-1 ring-gray-200">
            <h2 className="text-xl font-semibold text-gray-950">No room types available right now</h2>
            <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-gray-600">
              Our room catalog is being updated. Please check back in a few minutes, or contact us for help.
            </p>
          </div>
        )}
      </section>

      <Modal
        title={selectedTypeEntry?.label ?? "Room type details"}
        open={Boolean(selectedTypeEntry)}
        onClose={handleCloseModal}
      >
        {selectedTypeEntry ? (
          <div className="space-y-6">
            <div className="overflow-hidden rounded-card bg-section-bg">
              {selectedPhoto ? (
                <div className="relative h-72 w-full bg-gray-100">
                  {photoLoadState === "loading" && (
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid="carousel-loading-indicator"
                      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-gray-100/90 text-gray-500"
                    >
                      <Loader2 className="h-7 w-7 animate-spin text-primary" aria-hidden="true" />
                      <span className="text-xs font-medium">Loading photo...</span>
                    </div>
                  )}
                  {photoLoadState === "error" ? (
                    <div
                      data-testid="carousel-error-state"
                      className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gray-100 px-4 text-center text-gray-500"
                    >
                      <ImageOff className="h-7 w-7 text-gray-400" aria-hidden="true" />
                      <p className="text-xs font-medium">Photo failed to load</p>
                      <button
                        type="button"
                        onClick={() => {
                          setPhotoLoadState("loading");
                          setPhotoRetryNonce((n) => n + 1);
                        }}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 text-xs font-semibold text-gray-700 shadow-sm transition hover:border-primary hover:text-primary"
                      >
                        <RefreshCw size={14} aria-hidden="true" />
                        Retry
                      </button>
                    </div>
                  ) : (
                    <img
                      ref={carouselImgRef}
                      key={`${selectedPhoto}-${photoRetryNonce}`}
                      src={selectedPhoto}
                      alt={`${selectedTypeEntry.label} photo ${selectedPhotoIndex + 1}`}
                      onLoad={() => setPhotoLoadState("loaded")}
                      onError={() => setPhotoLoadState("error")}
                      className={`h-72 w-full object-cover transition-opacity duration-200 ${
                        photoLoadState === "loaded" ? "opacity-100" : "opacity-0"
                      }`}
                    />
                  )}
                  {selectedPhotos.length > 1 && (
                    <>
                      <span
                        data-testid="carousel-counter"
                        className="absolute right-3 top-3 z-20 rounded-full bg-gray-900/70 px-2.5 py-1 text-xs font-semibold text-white"
                      >
                        {selectedPhotoIndex + 1} / {selectedPhotos.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedPhotoIndex((index) => (index - 1 + selectedPhotos.length) % selectedPhotos.length)}
                        className="absolute left-3 top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-gray-900 shadow-sm transition hover:bg-white"
                        aria-label="Previous room photo"
                      >
                        <ChevronLeft size={20} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedPhotoIndex((index) => (index + 1) % selectedPhotos.length)}
                        className="absolute right-3 top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-gray-900 shadow-sm transition hover:bg-white"
                        aria-label="Next room photo"
                      >
                        <ChevronRight size={20} />
                      </button>
                      <div className="absolute bottom-3 left-0 right-0 z-20 flex justify-center gap-2">
                        {selectedPhotos.map((photo, index) => (
                          <button
                            key={`${photo}-${index}`}
                            type="button"
                            onClick={() => setSelectedPhotoIndex(index)}
                            className={`h-2.5 w-2.5 rounded-full transition ${index === selectedPhotoIndex ? "bg-white" : "bg-white/50"}`}
                            aria-label={`Show room photo ${index + 1}`}
                          />
                        ))}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div
                  className="flex h-72 w-full items-center justify-center text-xs uppercase tracking-wider text-gray-400"
                  aria-label={`No photo for ${selectedTypeEntry.label}`}
                >
                  Photo coming soon
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="rounded-full bg-primary-light px-3 py-1 text-xs font-semibold text-primary">
                {selectedTypeEntry.shortLabel}
              </span>
            </div>
            <p className="leading-7 text-gray-600">{selectedTypeEntry.description || "—"}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg bg-gray-50 p-4">
                <p className="text-xs uppercase tracking-wide text-gray-500">Beds</p>
                <p className="mt-1 font-semibold text-gray-950">{selectedTypeEntry.bedDefinition || "—"}</p>
              </div>
              <div className="rounded-lg bg-gray-50 p-4">
                <p className="text-xs uppercase tracking-wide text-gray-500">Capacity</p>
                <p className="mt-1 font-semibold text-gray-950">Up to {selectedTypeEntry.maxCapacity ?? "—"}</p>
              </div>
              <div className="rounded-lg bg-gray-50 p-4">
                <p className="text-xs uppercase tracking-wide text-gray-500">Weekend</p>
                <p className="mt-1 font-semibold text-gray-950">{formatPrice(selectedTypeEntry.weekendRate)}</p>
              </div>
            </div>
            <div>
              <h3 className="font-semibold text-gray-950">Amenities</h3>
              <div className="mt-3 flex flex-wrap gap-2">
                {selectedTypeEntry.amenities.map((amenity) => (
                  <span key={amenity} className="rounded-full bg-gray-100 px-3 py-1 text-sm text-gray-600">
                    {amenity}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex items-end justify-between gap-4 border-t border-gray-200 pt-5">
              <div>
                <p className="text-xs uppercase tracking-wide text-gray-500">From</p>
                <p className="text-2xl font-semibold text-gray-950">{formatPrice(selectedTypeEntry.pricePerNight)}</p>
              </div>
              <PrimaryButton to="/book">Book this type</PrimaryButton>
            </div>
          </div>
        ) : null}
      </Modal>

      <Footer />
    </main>
  );
}
