import { VERSION, formatHotelAddress } from "@spark-inn/shared";
import { Facebook, Instagram, Mail, MapPin, MessageCircle, Phone, Twitter } from "lucide-react";
import { Link } from "react-router-dom";
import config from "@config";
import { resolveLogo } from "../utils/brand";
import { usePublicSiteContent } from "../hooks/usePublicSiteContent";

const footerLinks = [
  { label: "About", to: "/about" },
  { label: "Rooms", to: "/rooms" },
  { label: "Corporate", to: "/corporate" },
  { label: "Rewards", to: "/rewards" },
  { label: "My Booking", to: "/my-booking" },
  { label: "Contact", to: "/contact" },
  { label: "Privacy", to: "/privacy" },
  { label: "Terms", to: "/terms" }
];

export function Footer() {
  const { branding, contact } = usePublicSiteContent();
  // Per Phase 11.8 PR 3: the contact block is admin-editable
  // from Settings → Hotel Info. The hook value wins when set; the
  // deploy-time `hotel.config.ts` is the safe fallback for required
  // contact details. Social values use nullish fallback so an explicit
  // empty string remains empty and hides that icon.
  // Per HC-01 (decision #328): the deploy-time fallback address goes
  // through the SHARED formatter, so it renders in the same shape as
  // the runtime string the admin typed (`street, city, region,
  // postalCode`).
  const address = contact?.address || formatHotelAddress(config.address);
  const phone = contact?.frontDeskPhone || config.frontDeskPhone;
  const email = contact?.supportEmail || config.supportEmail;
  const facebook = contact?.facebookUrl ?? config.facebookUrl;
  const messenger = contact?.messengerUrl ?? config.messengerUrl;
  const instagram = contact?.instagramUrl ?? config.instagramUrl;
  const twitterHandle = contact?.twitterHandle ?? config.twitterHandle;
  const twitterUrl = twitterHandle.startsWith("http")
    ? twitterHandle
    : twitterHandle.trim()
      ? `https://x.com/${twitterHandle.trim().replace(/^@/, "")}`
      : "";
  const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
  const phoneHref = `tel:${phone.replace(/[^\d+]/g, "")}`;
  const footerLogoSrc = resolveLogo(branding.logoFooter, config.logos.white);

  return (
    <footer className="bg-sidebar text-white">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr] lg:px-8">
        <div>
          <img src={footerLogoSrc} alt={config.brandName} className="h-16 w-auto object-contain" />
          <p className="mt-5 max-w-md text-sm leading-6 text-gray-300">{config.brandPromise}</p>
          <p className="mt-5 text-xs text-gray-400">{config.brandName} v{VERSION}</p>
        </div>

        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-primary">Explore</h2>
          <div className="mt-4 grid gap-3 text-sm text-gray-300">
            {footerLinks.map((item) => (
              <Link key={item.to} to={item.to} className="transition hover:text-primary-light">
                {item.label}
              </Link>
            ))}
          </div>
        </div>

        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-primary">Contact</h2>
          <div className="mt-4 grid gap-3 text-sm text-gray-300">
            <a className="flex gap-3 transition hover:text-primary-light" href={mapsUrl} target="_blank" rel="noreferrer">
              <MapPin className="mt-0.5 shrink-0 text-primary" size={16} />
              {address}
            </a>
            <a className="flex gap-3 transition hover:text-primary-light" href={phoneHref}>
              <Phone className="mt-0.5 shrink-0 text-primary" size={16} />
              {phone}
            </a>
            <a className="flex gap-3 transition hover:text-primary-light" href={`mailto:${email}`}>
              <Mail className="mt-0.5 shrink-0 text-primary" size={16} />
              {email}
            </a>
          </div>
          <div className="mt-5 flex gap-3 text-gray-300">
            {facebook && <a
              aria-label={`${config.brandName} on Facebook`}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/10 transition hover:border-primary hover:text-primary-light"
              href={facebook}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Facebook size={18} />
            </a>}
            {messenger && <a
              data-testid="footer-messenger-link"
              aria-label={`Message ${config.brandName} on Messenger`}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/10 transition hover:border-primary hover:text-primary-light"
              href={messenger}
              target="_blank"
              rel="noopener noreferrer"
            >
              <MessageCircle size={18} />
            </a>}
            {instagram && <a
              aria-label={`${config.brandName} on Instagram`}
              className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-white/10 transition hover:border-primary hover:text-primary-light"
              href={instagram}
              target="_blank"
              rel="noreferrer"
            >
              <Instagram size={18} />
            </a>}
            {twitterUrl && <a
              aria-label={`${config.brandName} on X`}
              className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-white/10 transition hover:border-primary hover:text-primary-light"
              href={twitterUrl}
              target="_blank"
              rel="noreferrer"
            >
              <Twitter size={18} />
            </a>}
          </div>
        </div>
      </div>
    </footer>
  );
}
