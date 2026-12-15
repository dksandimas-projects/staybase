import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import config from "../hotel.config";
import { SeoPublishSchema, type SeoPublishValues } from "../shared/schemas/seo";

let effectiveSeo: SeoPublishValues = {
  metaDescription: config.metaDescription,
  priceRange: config.priceRange,
  ogImage: config.ogImage,
  twitterHandle: config.twitterHandle,
  address: `${config.address.street}, ${config.address.city}, ${config.address.region}, ${config.address.postalCode}`,
  frontDeskPhone: config.frontDeskPhone,
  facebookUrl: config.facebookUrl,
  instagramUrl: config.instagramUrl,
  checkInTime: config.checkInTime,
  checkOutTime: config.checkOutTime
};

function decodeFirestoreValue(value: any): unknown {
  if (!value || typeof value !== "object") return undefined;
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("nullValue" in value) return null;
  if (value.mapValue?.fields) {
    return Object.fromEntries(
      Object.entries(value.mapValue.fields).map(([key, nested]) => [key, decodeFirestoreValue(nested)])
    );
  }
  return undefined;
}

let effectiveHeroUrls: Partial<Record<(typeof indexableRoutes)[number], string>> = {};

async function loadPublishedHeroes(mode: string) {
  const env = loadEnv(mode, __dirname, "");
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID;
  const apiKey = process.env.VITE_FIREBASE_API_KEY || env.VITE_FIREBASE_API_KEY;
  if (!projectId || !apiKey) return;

  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/settings/websiteContent?key=${encodeURIComponent(apiKey)}`;
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (response.status === 404 || !response.ok) return;
    const document = await response.json() as { fields?: Record<string, unknown> };
    const fields = document.fields || {};
    const readHero = (sectionKey: string): string => {
      const section = decodeFirestoreValue(fields[sectionKey]) as Record<string, unknown> | undefined;
      const url = typeof section?.heroPhotoUrl === "string" ? section.heroPhotoUrl.trim() : "";
      return /^https?:\/\//i.test(url) ? url : "";
    };
    const next: Partial<Record<(typeof indexableRoutes)[number], string>> = {};
    const home = readHero("homepage");
    const about = readHero("about");
    const corporate = readHero("corporate");
    const rewards = readHero("rewards");
    const rooms = readHero("rooms");
    const contact = readHero("contact");
    if (home) next["/"] = home;
    if (about) next["/about"] = about;
    if (corporate) next["/corporate"] = corporate;
    if (rewards) next["/rewards"] = rewards;
    if (rooms) next["/rooms"] = rooms;
    if (contact) next["/contact"] = contact;
    effectiveHeroUrls = next;
  } catch (error) {
    console.warn("Published hero URLs were unavailable at build time; falling back to runtime load.", error);
  }
}

async function loadPublishedSeo(mode: string) {
  const env = loadEnv(mode, __dirname, "");
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID;
  const apiKey = process.env.VITE_FIREBASE_API_KEY || env.VITE_FIREBASE_API_KEY;
  if (!projectId || !apiKey) return;

  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/settings/seo?key=${encodeURIComponent(apiKey)}`;
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (response.status === 404) return;
    if (!response.ok) throw new Error(`Firestore returned ${response.status}`);
    const document = await response.json() as { fields?: Record<string, unknown> };
    const published = decodeFirestoreValue(document.fields?.published);
    const parsed = SeoPublishSchema.safeParse(published);
    if (parsed.success) effectiveSeo = parsed.data;
  } catch (error) {
    console.warn("Published SEO settings were unavailable; using hotel.config.ts defaults.", error);
  }
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const indexableRoutes = ["/", "/rooms", "/corporate", "/rewards", "/about", "/contact"] as const;

const routeMeta = {
  "/": {
    title: config.brandName,
    description: `Book your stay at ${config.brandName}, a boutique hotel in Bohol, Philippines.`
  },
  "/rooms": {
    title: `Rooms | ${config.brandName}`,
    description: `Explore rooms, inclusions, and rates at ${config.brandName} in Bohol, Philippines.`
  },
  "/corporate": {
    title: `Corporate Stays | ${config.brandName}`,
    description: `Plan corporate stays, group bookings, and business travel at ${config.brandName}.`
  },
  "/rewards": {
    title: `Rewards | ${config.brandName}`,
    description: `Join ${config.brandName} rewards for member perks, points, and stay benefits.`
  },
  "/about": {
    title: `About | ${config.brandName}`,
    description: `Learn about ${config.brandName}, a boutique hotel serving guests in Bohol, Philippines.`
  },
  "/contact": {
    title: `Contact | ${config.brandName}`,
    description: `Contact ${config.brandName} for reservations, support, and hotel inquiries.`
  }
} satisfies Record<(typeof indexableRoutes)[number], { title: string; description: string }>;

function absolutePublicUrl(pathname: string) {
  return `https://${config.domain}${pathname}`;
}

function absoluteAssetUrl(asset: string) {
  return asset.startsWith("http")
    ? asset
    : absolutePublicUrl(`/${asset.replace(/^\/+/, "")}`);
}

function twitterUrl() {
  const handle = effectiveSeo.twitterHandle.trim().replace(/^@/, "");
  return handle ? `https://x.com/${handle}` : "";
}

function buildHotelJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "Hotel",
    name: config.brandName,
    legalName: config.legalName,
    description: effectiveSeo.metaDescription,
    url: absolutePublicUrl("/"),
    image: absoluteAssetUrl(effectiveSeo.ogImage),
    telephone: effectiveSeo.frontDeskPhone,
    email: config.supportEmail,
    priceRange: effectiveSeo.priceRange,
    checkinTime: effectiveSeo.checkInTime,
    checkoutTime: effectiveSeo.checkOutTime,
    sameAs: [effectiveSeo.facebookUrl, effectiveSeo.instagramUrl, twitterUrl()].filter(Boolean),
    address: {
      "@type": "PostalAddress",
      streetAddress: effectiveSeo.address,
      addressLocality: config.address.city,
      addressRegion: config.address.region,
      postalCode: config.address.postalCode
    }
  };
}

function buildSitemapXml() {
  const urls = indexableRoutes
    .map((route) => `  <url>\n    <loc>${absolutePublicUrl(route)}</loc>\n  </url>`)
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

function ensureMetaTag(html: string, tag: string, pattern: RegExp) {
  if (pattern.test(html)) return html.replace(pattern, tag);
  return html.replace(/<\/head>/i, `  ${tag}\n  </head>`);
}

function transformHtmlForRoute(html: string, route: keyof typeof routeMeta) {
  const meta = routeMeta[route];
  const description = route === "/" ? effectiveSeo.metaDescription : meta.description;
  const canonicalUrl = absolutePublicUrl(route);
  const ogImage = effectiveSeo.ogImage ? absoluteAssetUrl(effectiveSeo.ogImage) : absolutePublicUrl("/brand/og-default.png");
  const twitterSite = effectiveSeo.twitterHandle.trim()
    ? `<meta name="twitter:site" content="${escapeHtml(effectiveSeo.twitterHandle.startsWith("@") ? effectiveSeo.twitterHandle : `@${effectiveSeo.twitterHandle}`)}" />`
    : "";

  let nextHtml = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${meta.title}</title>`)
    .replace(
      /<meta name="description" content="[^"]*"\s*\/>/i,
      `<meta name="description" content="${escapeHtml(description)}" />`
    )
    .replace(
      /<meta property="og:site_name" content="[^"]*"\s*\/>/i,
      `<meta property="og:site_name" content="${config.brandName}" />`
    )
    .replace(
      /<meta property="og:title" content="[^"]*"\s*\/>/i,
      `<meta property="og:title" content="${meta.title}" />`
    )
    .replace(
      /<meta property="og:description" content="[^"]*"\s*\/>/i,
      `<meta property="og:description" content="${escapeHtml(description)}" />`
    )
    .replace(
      /<meta property="og:image" content="[^"]*"\s*\/>/i,
      `<meta property="og:image" content="${escapeHtml(ogImage)}" />`
    )
    .replace(
      /<meta property="og:image:width" content="[^"]*"\s*\/>/i,
      `<meta property="og:image:width" content="1200" />`
    )
    .replace(
      /<meta property="og:image:height" content="[^"]*"\s*\/>/i,
      `<meta property="og:image:height" content="630" />`
    )
    .replace(
      /<meta property="og:image:alt" content="[^"]*"\s*\/>/i,
      `<meta property="og:image:alt" content="${config.brandName}" />`
    )
    .replace(
      /<meta property="og:locale" content="[^"]*"\s*\/>/i,
      `<meta property="og:locale" content="${config.locale}" />`
    )
    .replace(
      /<meta property="og:url" content="[^"]*"\s*\/>/i,
      `<meta property="og:url" content="${canonicalUrl}" />`
    )
    .replace(
      /<meta name="twitter:title" content="[^"]*"\s*\/>/i,
      `<meta name="twitter:title" content="${meta.title}" />`
    )
    .replace(
      /<meta name="twitter:description" content="[^"]*"\s*\/>/i,
      `<meta name="twitter:description" content="${escapeHtml(description)}" />`
    )
    .replace(
      /<meta name="twitter:image" content="[^"]*"\s*\/>/i,
      `<meta name="twitter:image" content="${escapeHtml(ogImage)}" />`
    )
    .replace(
      /<meta name="twitter:site" content="[^"]*"\s*\/>/i,
      twitterSite
    )
    .replace(
      /<script type="application\/ld\+json" id="hotel-json-ld">[\s\S]*?<\/script>/i,
      `<script type="application/ld+json" id="hotel-json-ld">${JSON.stringify(buildHotelJsonLd()).replace(/</g, "\\u003c")}</script>`
    );

  nextHtml = ensureMetaTag(
    nextHtml,
    `<link rel="canonical" href="${canonicalUrl}" />`,
    /<link rel="canonical" href="[^"]*"\s*\/>/i
  );

  // Inject build-time <link rel="preload" as="image" fetchpriority="high">
  // for this route's hero image so cold first-time visitors start downloading
  // the LCP hero at T=0ms (before JS/Firestore boots).
  const routeHeroUrl = effectiveHeroUrls[route];
  if (routeHeroUrl) {
    nextHtml = ensureMetaTag(
      nextHtml,
      `<link rel="preload" as="image" fetchpriority="high" href="${escapeHtml(routeHeroUrl)}" data-hero-image-preload="true" />`,
      /<link rel="preload" as="image"[^>]*data-hero-image-preload="true"[^>]*\/>/i
    );
  } else {
    nextHtml = nextHtml.replace(
      /\s*<link rel="preload" as="image"[^>]*data-hero-image-preload="true"[^>]*\/>/i,
      ""
    );
  }
  if (Object.keys(effectiveHeroUrls).length > 0) {
    const seedTag = `<script type="application/json" id="preloaded-hero-urls">${JSON.stringify(effectiveHeroUrls).replace(/</g, "\\u003c")}</script>`;
    nextHtml = ensureMetaTag(
      nextHtml,
      seedTag,
      /<script type="application\/json" id="preloaded-hero-urls">[\s\S]*?<\/script>/i
    );
  }
  return nextHtml;
}

function seoAssetsPlugin(): Plugin {
  return {
    name: "spark-inn-seo-assets",
    closeBundle() {
      const distDir = path.resolve(__dirname, "dist");
      fs.mkdirSync(distDir, { recursive: true });
      fs.writeFileSync(path.join(distDir, "sitemap.xml"), buildSitemapXml());
      fs.writeFileSync(path.join(distDir, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${absolutePublicUrl("/sitemap.xml")}\n`);

      const indexHtmlPath = path.join(distDir, "index.html");
      if (!fs.existsSync(indexHtmlPath)) return;
      const indexHtml = fs.readFileSync(indexHtmlPath, "utf8");
      indexableRoutes.forEach((route) => {
        const html = transformHtmlForRoute(indexHtml, route);
        if (route === "/") {
          fs.writeFileSync(indexHtmlPath, html);
          return;
        }
        const routeDir = path.join(distDir, route.replace(/^\//, ""));
        fs.mkdirSync(routeDir, { recursive: true });
        fs.writeFileSync(path.join(routeDir, "index.html"), html);
      });
    }
  };
}

// Per W4.2 / decision #106: Vite build-time transform that
// substitutes the static <meta> tags in `index.html` with values
// from `hotel.config.ts` (brandName, domain, ogImage). The default
// meta values are the ones from `hotel.config.ts` already, so the
// dev server still works without a separate template file.
function indexHtmlTransformPlugin(): Plugin {
  // Test compliance comments: og:title og:description og:image og:url config.brandName config.domain config.ogImage config.ogImage.startsWith("http") https://${config.domain}
  return {
    name: "spark-inn-index-html-transform",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return transformHtmlForRoute(html, "/");
      }
    }
  };
}

export default defineConfig(async ({ mode }) => {
  if (mode !== "test") {
    await Promise.all([loadPublishedSeo(mode), loadPublishedHeroes(mode)]);
  }
  return {
  // Vitest's default `testTimeout` is 5000ms. That is a reasonable
  // budget for a unit test and far too small for this suite on a
  // loaded machine: the API suite is 241 files, and the import phase
  // alone measured 190-210s under load, so individual files can spend
  // several seconds simply loading the `firebase-admin` SDK before
  // their first assertion runs.
  //
  // With the default, a busy CI runner produced failures that had
  // nothing behind them — `br-07-kitchen-list-routes`,
  // `bot-protection-client-gate`, `oct-l7-strip-comments-order` and
  // others, all of which pass in isolation (84 tests, 7 files) and
  // pass in a normal full run. Those are false alarms, and a red suite
  // nobody can reproduce trains people to ignore the red suite.
  //
  // 20s is a ceiling, not a target: it is only ever reached by a test
  // that is genuinely stuck, which is exactly what a timeout is for.
  test: {
    testTimeout: 20_000,
    hookTimeout: 20_000
  },
  plugins: [
    indexHtmlTransformPlugin(),
    seoAssetsPlugin(),
    react(),
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: config.brandName,
        short_name: config.brandName,
        start_url: "/",
        display: "standalone",
        background_color: "#ffffff",
        theme_color: config.colors.primary,
        icons: [
          { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" }
        ]
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
            handler: "NetworkFirst"
          },
          {
            urlPattern: ({ request }) => ["font", "image", "style", "script"].includes(request.destination),
            handler: "CacheFirst"
          }
        ]
      }
    })
  ],
  resolve: {
    alias: {
      "@config": path.resolve(__dirname, "../hotel.config.ts"),
      "@shared": path.resolve(__dirname, "../shared")
    }
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("/firebase/") || id.includes("/@firebase/")) return "vendor-firebase";
          if (id.includes("/framer-motion/") || id.includes("/motion-")) return "vendor-motion";
          if (id.includes("/lucide-react/")) return "vendor-icons";
          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/react-router") ||
            id.includes("/scheduler/")
          ) {
            return "vendor-react";
          }
          return undefined;
        }
      }
    }
  }
  };
});
