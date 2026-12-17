import { BedDouble, Car, ChevronDown, Coffee, Gift, MapPin, Maximize2, Minus, Palmtree, Plus, Search, Sparkles, Star, Users, Wifi, X } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { fadeUp, formatHotelAddress, getDateKeyInTimezone, selectHomepageBannerPromotion, staggerChild, staggerContainer } from "@spark-inn/shared";
import { usePublicHotelConfig } from "../hooks/usePublicHotelConfig";
import config from "@config";
import { DateRangePicker } from "../components/DateRangePicker";
import { Footer } from "../components/Footer";
import { GhostButton } from "../components/GhostButton";
import { HeroImage } from "../components/HeroImage";
import { HeroSkeleton } from "../components/HeroSkeleton";
import { Navbar } from "../components/Navbar";
import { PrimaryButton } from "../components/PrimaryButton";
import { RoomCard } from "../components/RoomCard";
import { useRooms } from "../hooks/useRooms";
import { getRoomTypeImages, getRoomTypeRates, useRoomTypes } from "../hooks/useRoomTypes";
import { usePublicSiteContent } from "../hooks/usePublicSiteContent";
import { useGuestAuth } from "../context/GuestAuthContext";
import { MAX_FEATURED_TYPES } from "@spark-inn/shared";
import { HOMEPAGE_HERO_LQIP } from "../data/homepage";

const amenityIcons = [BedDouble, MapPin, Users, Sparkles, Wifi, Coffee];

function resolveIcon(name: string | undefined, fallbackIndex: number) {
  const iconMap: Record<string, typeof BedDouble> = {
    bed: BedDouble,
    map: MapPin,
    pin: MapPin,
    users: Users,
    people: Users,
    sparkles: Sparkles,
    star: Star,
    wifi: Wifi,
    coffee: Coffee,
    car: Car,
    palmtree: Palmtree,
    gift: Gift
  };
  if (name && iconMap[name]) return iconMap[name];
  return amenityIcons[fallbackIndex % amenityIcons.length];
}

function sectionTitle(eyebrow: string, title: string, description: string) {
  return (
    <div className="mx-auto max-w-3xl text-center">
      <p className="text-sm font-semibold uppercase tracking-wide text-primary">{eyebrow}</p>
      <h2 className="mt-3 font-heading text-3xl text-gray-950 sm:text-4xl">{title}</h2>
      <p className="mt-4 text-base leading-7 text-gray-600">{description}</p>
    </div>
  );
}

export function HomePage() {
  const navigate = useNavigate();
  const shouldReduceMotion = useReducedMotion();
  const { rooms, loading } = useRooms();
  const { roomTypes } = useRoomTypes();
  const { homepage, contact } = usePublicSiteContent();
  const { user, memberProfile } = useGuestAuth();
  const [checkIn, setCheckIn] = useState(() => getDateKeyInTimezone(config.timezone, 1));
  const [checkOut, setCheckOut] = useState(() => getDateKeyInTimezone(config.timezone, 2));
  // Per CHD-13 (2026-08-04, per decision #187): the
  // homepage "Guests" field is now a popover with two
  // steppers (Adults + Children) instead of a flat
  // 1-6 `<select>`. The split matches the `/book` picker
  // shape so the first-contact widget agrees with the
  // booking flow's pre-fill. Defaults mirror the
  // spec: Adults min 1 max 10 default 2, Children min 0
  // max 10 default 0. Per CHD-11.5 (2026-08-05, per
  // decision #196): the URL contract is now
  // `?adults=N&children=N` (replaces `?guests=N&children=N`).
  // The `/book` URL reader accepts both shapes.
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  // Popover open/close + the click-outside / Escape
  // dismissal (mirrors the Navbar dropdown pattern at
  // `Navbar.tsx:65-75`).
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [posterLightboxOpen, setPosterLightboxOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!popoverOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        popoverRef.current
        && !popoverRef.current.contains(e.target as Node)
        && triggerRef.current
        && !triggerRef.current.contains(e.target as Node)
      ) {
        setPopoverOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopoverOpen(false);
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKey);
    };
  }, [popoverOpen]);

  // Resolve `featuredTypeValues` to a list of physical rooms
  // for the "Stay with us" section. Each type value is matched
  // against the first *active* room of that type — the card
  // content (image, price, bed, amenities, description) all
  // comes from the type via `RoomCard` props, so the room ID is
  // only used for the `key` and the Book-Now deep link.
  //
  // - A type that has no active rooms is skipped silently (we
  //   don't render an empty card).
  // - An empty `featuredTypeValues` falls back to the first
  //   `MAX_FEATURED_TYPES` distinct types that have at least
  //   one active room. The previous model fell back to
  //   `rooms.slice(0, 3)` which could pick multiple rooms of
  //   the same type and miss others entirely.
  const { config: publicHotelConfig } = usePublicHotelConfig();
  const homeTodayIso = getDateKeyInTimezone(config.timezone || "Asia/Manila");
  const bannerPromo = useMemo(
    () => selectHomepageBannerPromotion(publicHotelConfig?.activePromotions ?? [], homeTodayIso),
    [publicHotelConfig?.activePromotions, homeTodayIso]
  );
  const formatPromoDate = (iso: string) => {
    const parsed = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return iso;
    return parsed.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    });
  };

  const featured = useMemo(() => {
    const typeValues = homepage.featuredTypeValues;
    const orderedTypes: string[] =
      typeValues.length > 0
        ? typeValues
        : (() => {
            const seen = new Set<string>();
            const out: string[] = [];
            for (const r of rooms) {
              if (r.isActive && !seen.has(r.type)) {
                seen.add(r.type);
                out.push(r.type);
                if (out.length >= MAX_FEATURED_TYPES) break;
              }
            }
            return out;
          })();

    const resolved: typeof rooms = [];
    for (const typeValue of orderedTypes) {
      if (resolved.length >= MAX_FEATURED_TYPES) break;
      const candidate = rooms.find((r) => r.type === typeValue && r.isActive);
      if (candidate) resolved.push(candidate);
    }
    return resolved;
  }, [rooms, homepage.featuredTypeValues]);

  // `homepage.heroPhotoUrl` is empty during the initial Firestore
  // load (skeleton shown below) and resolves to either the
  // admin's custom upload or the static `homepageHeroImage`
  // fallback once the hook finishes. The OR was previously
  // needed for the loading phase, but the hook now leaves the
  // field empty during load so the page never flashes the
  // fallback before the custom image arrives.
  const heroPhoto = homepage.heroPhotoUrl;
  const visibleServices = homepage.services.filter((s) => s.isEnabled !== false);
  const sparkRewardsVisible = homepage.sparkRewards.isEnabled !== false;
  const visibleRewards = sparkRewardsVisible
    ? homepage.sparkRewards.perks.filter((p) => p.isEnabled !== false)
    : [];
  const isRewardsMember = !!user && !!memberProfile?.isMember;
  const memberName = memberProfile?.fullName?.split(" ")[0] || user?.displayName?.split(" ")[0] || "there";

  function searchAvailability() {
    // Per CHD-11.5 (2026-08-05, per decision #196): the
    // URL contract is now `?adults=N&children=N` (the new
    // contract). The pre-CHD-11.5 contract was
    // `?guests=N&children=N` (the total). The /book
    // URL reader accepts both shapes (reads `?adults=N`
    // first, falls back to `?guests=N`). The homepage
    // widget has separate Adults + Children steppers
    // (per CHD-13) — the URL now writes the split
    // directly.
    const params = new URLSearchParams({
      checkIn,
      checkOut,
      adults: String(adults),
      // Per CHD-13 (2026-08-04, per decision #187): the
      // children's count is part of the URL contract.
      children: String(children)
    });
    // Per the catalog-only /rooms refactor: the rooms page no longer
    // surfaces date-aware availability, so the homepage checker's
    // Search button sends guests straight into the booking flow with
    // the dates they just picked. The /rooms page is the
    // "browse all room types" entry point (navbar / footer).
    navigate(`/book?${params.toString()}`);
  }

  // Per HC-01 (decision #328): the map pin uses the RUNTIME
  // address the admin set in Settings → Hotel Info, with the
  // deploy-time config as the fallback.
  const address = contact?.address || formatHotelAddress(config.address);
  const mapQuery = encodeURIComponent(address);
  const entranceProps = shouldReduceMotion
    ? {}
    : {
        initial: "hidden",
        whileInView: "visible",
        viewport: { once: true, margin: "-80px" }
      };

  useEffect(() => {
    if (!posterLightboxOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPosterLightboxOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [posterLightboxOpen]);

  return (
    <main className="min-h-screen bg-white font-body text-gray-900">
      <Navbar overHero />

      <section className="relative -mt-20 flex min-h-screen items-center justify-center overflow-hidden px-4 pt-20 text-center">
        {heroPhoto ? (
          <HeroImage
            src={heroPhoto}
            alt="Warm boutique hotel pool surrounded by calm tropical greenery"
            placeholder={HOMEPAGE_HERO_LQIP}
          />
        ) : (
          <HeroSkeleton />
        )}
        {/* Stronger, directional gradient: light at the top so the
            photo + navbar read well, heavier through the middle
            and bottom so the centered text always pops. The old
            flat `bg-gray-950/45` was easy to read on dark photos
            but disappeared on lighter / high-contrast uploads. */}
        <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/55 to-black/70" />
        <motion.div
          animate="visible"
          className="relative z-10 mx-auto max-w-4xl pt-20 pb-20"
          initial={shouldReduceMotion ? false : "hidden"}
          variants={fadeUp}
        >
          {/* `drop-shadow-*` adds a soft glow behind the text so it
              reads on any background. lg on the headline, md on
              the supporting copy. */}
          <p className="font-heading text-lg italic text-white/90 drop-shadow-md sm:text-2xl">
            {homepage.heroEyebrow || config.tagline}
          </p>
          <h1 className="mt-6 font-heading text-5xl leading-tight text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.65)] sm:text-7xl">
            {homepage.heroHeading}
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-base leading-7 text-white/90 drop-shadow-md sm:text-lg">
            {homepage.heroSubtext}
          </p>
          <div className="mt-10 flex flex-col justify-center gap-3 sm:flex-row">
            <PrimaryButton to="/book" className="shadow-lg drop-shadow-md">
              Book your stay
            </PrimaryButton>
            <GhostButton to="/rooms" className="border-white text-white drop-shadow-sm hover:bg-white/10">
              View rooms
            </GhostButton>
          </div>
        </motion.div>
      </section>

      <section className="relative z-20 mx-auto -mt-20 max-w-5xl px-4 sm:px-6 lg:px-8">
        <motion.div
          animate="visible"
          className="rounded-card-lg bg-white p-4 shadow-xl ring-1 ring-gray-200 sm:p-6"
          initial={shouldReduceMotion ? false : "hidden"}
          variants={fadeUp}
        >
          <div className="grid gap-4 lg:grid-cols-[1fr_auto] lg:items-end">
            <DateRangePicker
              checkIn={checkIn}
              checkOut={checkOut}
              onCheckInChange={setCheckIn}
              onCheckOutChange={setCheckOut}
              orientation="horizontal"
            />
            {/* Per CHD-13 (2026-08-04, per decision #187):
                the "Guests" field is now a popover with
                two steppers (Adults + Children) instead
                of a flat 1-6 `<select>`. The trigger
                shows the current split; the popover
                holds the two stepper rows + a "Done"
                button. The split is sent on Search via
                `guests=adults+children` + `children=N`
                (the `/book` page already reads both —
                `BookingPage.tsx:214` and `:220`). The
                popover dismisses on outside click
                (mousedown) and Escape key (mirrors
                the Navbar dropdown pattern at
                `Navbar.tsx:65-75`). The trigger's
                `aria-haspopup="dialog"` +
                `aria-expanded` + `aria-controls`
                pattern is the standard popover
                contract; the popover's
                `role="dialog"` + `aria-labelledby`
                gives screen readers a name. */}
            <div className="relative grid gap-2 text-sm font-medium text-gray-700 lg:min-w-36">
              <span id="guests-popover-title">Guests</span>
              <button
                ref={triggerRef}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={popoverOpen}
                aria-controls="guests-popover"
                onClick={() => setPopoverOpen((open) => !open)}
                data-testid="guests-trigger"
                className="flex min-h-11 items-center justify-between rounded-lg border border-gray-200 bg-white px-3 text-gray-950 outline-none transition hover:border-gray-300 focus:border-primary focus:ring-2 focus:ring-primary-light"
              >
                <span>
                  {adults} {adults === 1 ? "adult" : "adults"}
                  {children > 0
                    ? `, ${children} ${children === 1 ? "child" : "children"}`
                    : ""}
                </span>
                <ChevronDown
                  size={16}
                  className={`ml-2 shrink-0 text-gray-500 transition ${popoverOpen ? "rotate-180" : ""}`}
                />
              </button>
              {popoverOpen ? (
                <div
                  ref={popoverRef}
                  id="guests-popover"
                  role="dialog"
                  aria-labelledby="guests-popover-title"
                  data-testid="guests-popover"
                  className="absolute left-0 top-full z-30 mt-2 w-72 rounded-card-lg bg-white p-4 shadow-xl ring-1 ring-gray-200 sm:w-80"
                >
                  <div className="space-y-3">
                    <div
                      className="flex items-center justify-between gap-3"
                      data-testid="adults-stepper"
                    >
                      <label
                        htmlFor="adults-stepper-input"
                        className="text-sm font-medium text-gray-700"
                      >
                        Adults
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-label="Decrease adults count"
                          className="flex h-11 w-11 items-center justify-center rounded-lg bg-gray-100 text-gray-600 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                          disabled={adults <= 1}
                          onClick={() => setAdults(Math.max(1, adults - 1))}
                        >
                          <Minus size={16} />
                        </button>
                        <span
                          id="adults-stepper-input"
                          aria-live="polite"
                          aria-label="Adults count"
                          className="min-w-8 text-center text-sm font-semibold text-gray-950"
                        >
                          {adults}
                        </span>
                        <button
                          type="button"
                          aria-label="Increase adults count"
                          className="flex h-11 w-11 items-center justify-center rounded-lg bg-gray-100 text-gray-600 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                          disabled={adults >= 10}
                          onClick={() => setAdults(Math.min(10, adults + 1))}
                        >
                          <Plus size={16} />
                        </button>
                      </div>
                    </div>
                    <div
                      className="flex items-center justify-between gap-3"
                      data-testid="children-stepper"
                    >
                      <label
                        htmlFor="children-stepper-input"
                        className="text-sm font-medium text-gray-700"
                      >
                        Children (0–11)
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-label="Decrease children count"
                          className="flex h-11 w-11 items-center justify-center rounded-lg bg-gray-100 text-gray-600 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                          disabled={children <= 0}
                          onClick={() => setChildren(Math.max(0, children - 1))}
                        >
                          <Minus size={16} />
                        </button>
                        <span
                          id="children-stepper-input"
                          aria-live="polite"
                          aria-label="Children count"
                          className="min-w-8 text-center text-sm font-semibold text-gray-950"
                        >
                          {children}
                        </span>
                        <button
                          type="button"
                          aria-label="Increase children count"
                          className="flex h-11 w-11 items-center justify-center rounded-lg bg-gray-100 text-gray-600 transition hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                          disabled={children >= 10}
                          onClick={() => setChildren(Math.min(10, children + 1))}
                        >
                          <Plus size={16} />
                        </button>
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPopoverOpen(false)}
                    data-testid="guests-popover-done"
                    className="mt-4 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white transition hover:bg-primary-dark"
                  >
                    Done
                  </button>
                </div>
              ) : null}
            </div>
            <PrimaryButton type="button" className="lg:min-w-48" onClick={searchAvailability}>
              <Search size={18} />
              Search
            </PrimaryButton>
          </div>
        </motion.div>
      </section>

      {bannerPromo && (
        <section className="mx-auto max-w-7xl px-4 pt-14 sm:px-6 lg:px-8">
          <div className="overflow-hidden rounded-card bg-white shadow-sm ring-1 ring-primary/20">
            <div className="grid lg:grid-cols-12">
              {bannerPromo.posterImageUrl && (
                <div className="flex items-center justify-center bg-gray-50/80 p-3 sm:p-4 lg:col-span-5">
                  <button
                    type="button"
                    onClick={() => setPosterLightboxOpen(true)}
                    aria-label={`View full ${bannerPromo.name} poster`}
                    className="group relative block w-full overflow-hidden rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <img
                      src={bannerPromo.posterImageUrl}
                      alt={bannerPromo.name}
                      className="mx-auto h-auto max-h-[540px] w-full object-contain transition duration-300 group-hover:scale-[1.01]"
                    />
                    <span className="pointer-events-none absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-gray-950/75 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-sm opacity-90 transition group-hover:opacity-100">
                      <Maximize2 size={12} />
                      View full poster
                    </span>
                  </button>
                </div>
              )}
              <div className={`flex flex-col justify-center p-6 sm:p-8 space-y-4 ${bannerPromo.posterImageUrl ? "lg:col-span-7" : "lg:col-span-12"}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                    <Sparkles size={13} />
                    {bannerPromo.badgeLabel || "Promo Rate"}
                  </span>
                  <span className="inline-flex items-center rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800">
                    Book until {formatPromoDate(bannerPromo.bookingEndDate)}
                  </span>
                  {bannerPromo.includedBreakfastGuestsPerRoom > 0 && (
                    <span className="inline-flex items-center rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
                      Breakfast for {bannerPromo.includedBreakfastGuestsPerRoom} included
                    </span>
                  )}
                </div>
                <div>
                  <h2 className="font-heading text-2xl font-semibold text-gray-950 sm:text-3xl">
                    {bannerPromo.name}
                  </h2>
                  {bannerPromo.tagline && (
                    <p className="mt-1 text-sm text-gray-600">{bannerPromo.tagline}</p>
                  )}
                  <p className="mt-2 text-xs text-gray-500">
                    Valid for stays from {formatPromoDate(bannerPromo.stayStartDate)} to {formatPromoDate(bannerPromo.stayEndDate)}.
                  </p>
                </div>
                {bannerPromo.pricingType === "fixed_rate" && Object.keys(bannerPromo.rateByRoomType).length > 0 && (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {Object.entries(bannerPromo.rateByRoomType).map(([rtKey, rate]) => {
                      const matchedRt = roomTypes.find((rt) => rt.value === rtKey);
                      const rtLabel = matchedRt?.label || rtKey;
                      const regularRate = Number(matchedRt?.pricePerNight || 0);
                      const promoRateNum = Number(rate);
                      return (
                        <div
                          key={rtKey}
                          className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 bg-gray-50/80 px-3.5 py-2.5"
                        >
                          <span className="text-xs font-medium text-gray-700">{rtLabel}</span>
                          <div className="flex items-baseline gap-1.5 whitespace-nowrap">
                            {regularRate > promoRateNum && (
                              <span className="text-[11px] text-gray-400 line-through">
                                {config.currencySymbol}{regularRate.toLocaleString()}
                              </span>
                            )}
                            <span className="text-sm font-bold text-gray-950">
                              {config.currencySymbol}{promoRateNum.toLocaleString()}
                            </span>
                            <span className="text-[11px] text-gray-500">/night</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {(bannerPromo.pricingType === "percent_off" || bannerPromo.pricingType === "amount_off") &&
                  Number(bannerPromo.discountValue || 0) > 0 && (
                    <div className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3.5 py-2.5 text-sm font-bold text-primary-dark">
                      <span>
                        {bannerPromo.pricingType === "percent_off"
                          ? `${bannerPromo.discountValue}% OFF nightly room rates`
                          : `${config.currencySymbol}${Number(bannerPromo.discountValue).toLocaleString()} OFF per night`}
                      </span>
                      {bannerPromo.minNights && bannerPromo.minNights > 1 && (
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-gray-700 ring-1 ring-gray-200">
                          Min. {bannerPromo.minNights} nights
                        </span>
                      )}
                    </div>
                  )}
                {bannerPromo.termsText && (
                  <p className="text-xs text-gray-500">{bannerPromo.termsText}</p>
                )}
                <div className="pt-1">
                  <PrimaryButton type="button" onClick={() => navigate("/book")}>
                    Book This Offer
                  </PrimaryButton>
                </div>
              </div>
            </div>
          </div>
          {posterLightboxOpen && bannerPromo.posterImageUrl && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${bannerPromo.name} poster`}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
              onClick={() => setPosterLightboxOpen(false)}
            >
              <button
                type="button"
                onClick={() => setPosterLightboxOpen(false)}
                aria-label="Close poster preview"
                className="fixed right-4 top-4 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <X size={22} />
              </button>
              <img
                src={bannerPromo.posterImageUrl}
                alt={bannerPromo.name}
                onClick={(e) => e.stopPropagation()}
                className="max-h-[90vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
              />
            </div>
          )}
        </section>
      )}

      <section className="px-4 pb-16 pt-28 sm:px-6 lg:px-8">
        {sectionTitle(
          homepage.sectionHeaders?.roomsEyebrow || "Stay with us",
          homepage.sectionHeaders?.roomsHeading || "Unassuming comfort, carefully kept",
          homepage.sectionHeaders?.roomsSubtext || "Rooms are intentionally simple: good rest, easy amenities, and the calm you want after exploring Bohol."
        )}
        {loading ? (
          <div className="mx-auto mt-12 grid max-w-7xl gap-6 lg:grid-cols-3">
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
        ) : (
          <motion.div
            className="mx-auto mt-12 grid max-w-7xl gap-6 lg:grid-cols-3"
            variants={staggerContainer}
            {...entranceProps}
          >
            {featured.map((room) => (
              <RoomCard
                key={room.id}
                room={room}
                typeImageUrls={getRoomTypeImages(roomTypes, room.type)}
                typeMaxCapacity={getRoomTypeRates(roomTypes, room.type)?.maxCapacity}
                typePricePerNight={getRoomTypeRates(roomTypes, room.type)?.pricePerNight}
                typeBedDefinition={roomTypes.find((t) => t.value === room.type)?.bedDefinition}
                typeDescription={roomTypes.find((t) => t.value === room.type)?.description}
                typeAmenities={roomTypes.find((t) => t.value === room.type)?.amenities}
                showStatusBadge={false}
              />
            ))}
          </motion.div>
        )}
      </section>

      <section className="bg-section-bg px-4 py-16 sm:px-6 lg:px-8">
        {sectionTitle(
          homepage.sectionHeaders?.amenitiesEyebrow || "Amenities",
          homepage.sectionHeaders?.amenitiesHeading || "Everything important, nothing fussy",
          homepage.sectionHeaders?.amenitiesSubtext || "A boutique hotel should make the basics feel graceful. These are the details we keep steady."
        )}
        <motion.div
          className="mx-auto mt-12 grid max-w-6xl gap-4 sm:grid-cols-2 lg:grid-cols-4"
          variants={staggerContainer}
          {...entranceProps}
        >
          {homepage.amenities.map((amenity, index) => {
            const Icon = resolveIcon(amenity.icon, index);

            return (
              <motion.article
                key={amenity.title}
                className="rounded-card bg-white p-5 shadow-sm ring-1 ring-gray-200"
                variants={staggerChild}
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-primary-light text-primary">
                  <Icon size={20} />
                </span>
                <h3 className="mt-5 text-lg font-semibold text-gray-950">{amenity.title}</h3>
                <p className="mt-2 text-sm leading-6 text-gray-600">{amenity.description}</p>
              </motion.article>
            );
          })}
        </motion.div>
      </section>

      {visibleServices.length > 0 && (
        <section className="px-4 py-16 sm:px-6 lg:px-8">
          {sectionTitle(
            homepage.sectionHeaders?.servicesEyebrow || "Services",
            homepage.sectionHeaders?.servicesHeading || "Plans made easier",
            homepage.sectionHeaders?.servicesSubtext || "For tours and transportation, our team can help coordinate the next step. No pressure, no hidden urgency."
          )}
          <motion.div
            className="mx-auto mt-12 grid max-w-5xl gap-6 md:grid-cols-2"
            variants={staggerContainer}
            {...entranceProps}
          >
            {visibleServices.map((service, index) => {
              const Icon = resolveIcon(service.icon, index);

              return (
                <motion.article
                  key={service.title}
                  className="rounded-card-lg bg-white p-6 shadow-sm ring-1 ring-gray-200"
                  variants={staggerChild}
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary-light text-primary">
                    <Icon size={22} />
                  </span>
                  <h3 className="mt-5 text-xl font-semibold text-gray-950">{service.title}</h3>
                  <p className="mt-3 text-sm leading-6 text-gray-600">{service.description}</p>
                  <GhostButton to="/contact" className="mt-6">
                    Contact us
                  </GhostButton>
                </motion.article>
              );
            })}
          </motion.div>
        </section>
      )}

      {sparkRewardsVisible && visibleRewards.length > 0 && (
        <section className="bg-sidebar px-4 py-16 text-white sm:px-6 lg:px-8">
          <motion.div
            className="mx-auto grid max-w-6xl gap-10 md:grid-cols-[1fr_1.1fr] md:items-center"
            variants={fadeUp}
            {...entranceProps}
          >
            <div>
              <p className="text-sm font-semibold uppercase tracking-wide text-primary">{config.rewardsName}</p>
              <h2 className="mt-3 font-heading text-3xl sm:text-4xl">
                {isRewardsMember ? `Welcome back, ${memberName}` : homepage.sparkRewards.heading}
              </h2>
              <p className="mt-4 max-w-xl leading-7 text-gray-300">
                {isRewardsMember
                  ? "Your member perks and points are ready whenever you are."
                  : homepage.sparkRewards.description}
              </p>
              <PrimaryButton to={isRewardsMember ? "/account/rewards" : "/rewards"} className="mt-8">
                <Gift size={18} />
                {isRewardsMember ? "View My Rewards" : `Join ${config.rewardsName}`}
              </PrimaryButton>
            </div>
            {!isRewardsMember && (
            <motion.div className="grid gap-3" variants={staggerContainer}>
              {visibleRewards.map((perk) => {
                const Icon = resolveIcon(perk.icon, 0);
                return (
                  <motion.div
                    key={perk.title}
                    className="flex items-center gap-3 rounded-card bg-white/10 p-4 ring-1 ring-white/10"
                    variants={staggerChild}
                  >
                    <Icon size={18} className="text-primary" />
                    <div>
                      <p className="font-medium">{perk.title}</p>
                      {perk.description && (
                        <p className="text-sm text-gray-300">{perk.description}</p>
                      )}
                    </div>
                  </motion.div>
                );
              })}
            </motion.div>
            )}
          </motion.div>
        </section>
      )}

      <section className="px-4 py-16 sm:px-6 lg:px-8">
        <motion.div
          className="mx-auto grid max-w-7xl gap-8 lg:grid-cols-[0.8fr_1.2fr] lg:items-center"
          variants={fadeUp}
          {...entranceProps}
        >
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-primary">Location</p>
            <h2 className="mt-3 font-heading text-3xl text-gray-950 sm:text-4xl">A practical base in Tagbilaran</h2>
            <p className="mt-4 leading-7 text-gray-600">
              Find us at {address}. Easy to reach, simple to return to, and close to the everyday routes guests need.
            </p>
          </div>
          <div className="overflow-hidden rounded-card-lg bg-gray-100 shadow-sm ring-1 ring-gray-200">
            <iframe
              title={`${config.brandName} map`}
              src={`https://www.google.com/maps?q=${mapQuery}&output=embed`}
              className="h-80 w-full border-0"
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
            />
          </div>
        </motion.div>
      </section>

      <Footer />
    </main>
  );
}
