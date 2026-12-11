import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildPublicHotelConfig } from "../../server/lib/publicHotelConfig";

describe("Complimentary Enhancements & Marketing Bonuses (Dec 2026) — Guest & API", () => {
  describe("Item #8 — Booking page room photo landscape layout", () => {
    const bookingPageSrc = readFileSync(
      resolve(__dirname, "../../src/pages/BookingPage.tsx"),
      "utf8"
    );

    it("uses a stacked landscape container (aspect-[16/9]) instead of the portrait 280px side column", () => {
      expect(bookingPageSrc).toMatch(/data-testid="booking-room-photo"/);
      expect(bookingPageSrc).toMatch(/aspect-\[16\/9\]/);
      expect(bookingPageSrc).not.toMatch(/className="grid md:grid-cols-\[280px_1fr\]"/);
    });
  });

  describe("Item #9 — Messenger link in public projection, Footer, and ContactPage", () => {
    it("projects messengerUrl in PublicHotelConfig", () => {
      const projected = buildPublicHotelConfig({
        facebookUrl: "https://www.facebook.com/sparkinnbohol",
        messengerUrl: "https://m.me/sparkinnbohol"
      });
      expect(projected.messengerUrl).toBe("https://m.me/sparkinnbohol");
    });

    it("renders Messenger icon beside Facebook in Footer.tsx and ContactPage.tsx", () => {
      const footerSrc = readFileSync(resolve(__dirname, "../../src/components/Footer.tsx"), "utf8");
      const contactSrc = readFileSync(resolve(__dirname, "../../src/pages/ContactPage.tsx"), "utf8");
      expect(footerSrc).toMatch(/data-testid="footer-messenger-link"/);
      expect(footerSrc).toMatch(/MessageCircle/);
      expect(contactSrc).toMatch(/data-testid="contact-messenger-link"/);
      expect(contactSrc).toMatch(/MessageCircle/);
    });
  });

  describe("Item #12 — Lowercase noreply@sparkinnbohol.com sender & configurable Reply-To", () => {
    it("defaults outbound sender fallback to noreply@sparkinnbohol.com and uses loadEmailReplyTo()", () => {
      const emailSrc = readFileSync(resolve(__dirname, "../../server/handlers/email.ts"), "utf8");
      const routerSrc = readFileSync(resolve(__dirname, "../../server/apiRouter.ts"), "utf8");
      const hotelContactSrc = readFileSync(resolve(__dirname, "../../server/lib/hotelContact.ts"), "utf8");
      const hotelConfigSrc = readFileSync(resolve(__dirname, "../../../hotel.config.ts"), "utf8");

      expect(emailSrc).toMatch(/process\.env\.RESEND_FROM_EMAIL \|\| "noreply@sparkinnbohol\.com"/);
      expect(emailSrc).toMatch(/const replyToAddress = await loadEmailReplyTo\(\);/);
      expect(routerSrc).toMatch(/process\.env\.RESEND_FROM_EMAIL \|\| "noreply@sparkinnbohol\.com"/);
      expect(hotelContactSrc).toMatch(/export async function loadEmailReplyTo/);
      expect(hotelConfigSrc).toMatch(/replyToEmail:\s*"sparkinn\.reservations@gmail\.com"/);
    });
  });

  describe("Bonus A — Social Share Readiness (Open Graph image)", () => {
    it("points og:image and twitter:image in guest-app/index.html to /og-image.png", () => {
      const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
      expect(html).toContain('property="og:image" content="https://www.sparkinnbohol.com/og-image.png"');
      expect(html).toContain('name="twitter:image" content="https://www.sparkinnbohol.com/og-image.png"');
      expect(existsSync(resolve(__dirname, "../../public/og-image.png"))).toBe(true);
    });
  });

  describe("Bonus B — AI Search Readiness (/llms.txt)", () => {
    it("publishes guest-app/public/llms.txt with hotel overview, location, rooms, and direct booking link", () => {
      const llmsPath = resolve(__dirname, "../../public/llms.txt");
      expect(existsSync(llmsPath)).toBe(true);
      const content = readFileSync(llmsPath, "utf8");
      expect(content).toContain("# Spark Inn Bohol");
      expect(content).toContain("Tagbilaran City, Bohol");
      expect(content).toContain("https://www.sparkinnbohol.com/book");
      expect(content).toContain("sparkinn.reservations@gmail.com");
    });
  });
});
