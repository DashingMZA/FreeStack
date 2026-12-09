/**
 * SEO text responses, ported from the generators inside Express `createApp.ts`.
 * The Worker builds them at request time from the catalog, using the request
 * origin as the canonical origin — the same origin-aware behaviour as Express
 * (which never trusts the Host header for a fixed SITE_URL either; here the
 * origin is the Worker's own public URL, so it is always correct).
 *
 * Responses are cached per origin in module scope (one entry per origin).
 */
import type { Offer } from "../../src/types/resource.ts";
import {
  categoryPageCount,
  categoryPagePath,
} from "../../src/lib/data/pagination.ts";
import { SEO_COLLECTIONS } from "../../src/lib/seo/collections.ts";
import { escapeXml } from "./security.ts";
import type { WorkerCatalogMeta } from "./catalog.ts";

const AI_BOTS = [
  "OAI-SearchBot",
  "PerplexityBot",
  "ChatGPT-User",
  "anthropic-ai",
  "Claude-Web",
  "Perplexity-User",
  "Amazonbot",
  "MistralAI-User",
  "GPTBot",
  "Google-Extended",
  "ClaudeBot",
  "CCBot",
  "Applebot-Extended",
  "Bytespider",
  "Meta-ExternalAgent",
];

const cache = new Map<string, string>();

function cached(key: string, build: () => string): string {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const value = build();
  if (cache.size > 50) cache.clear();
  cache.set(key, value);
  return value;
}

export function buildSitemapXml(
  origin: string,
  meta: WorkerCatalogMeta,
  cards: Offer[],
): string {
  return cached(`sitemap:${origin}`, () => {
    const cleanSiteUrl = origin.replace(/\/+$/, "");
    const staticRoutes = [
      "/",
      "/explore",
      "/collections",
      "/categories",
      "/learning",
      "/students",
      "/about",
      "/privacy",
      "/privacy-requests",
      "/terms",
    ];
    const latestUpdate = meta.latestUpdatedAt ?? undefined;

    const urls: string[] = [];
    for (const route of staticRoutes) {
      const lastmod = latestUpdate ? `<lastmod>${escapeXml(latestUpdate)}</lastmod>` : "";
      urls.push(`  <url><loc>${escapeXml(`${cleanSiteUrl}${route}`)}</loc>${lastmod}</url>`);
    }
    for (const col of SEO_COLLECTIONS) {
      const updated =
        (col.parentCategory ? meta.categoryLastmod[col.parentCategory] : undefined) ??
        latestUpdate;
      const lastmod = updated ? `<lastmod>${escapeXml(updated)}</lastmod>` : "";
      urls.push(
        `  <url><loc>${escapeXml(`${cleanSiteUrl}/collections/${encodeURIComponent(col.slug)}`)}</loc>${lastmod}</url>`,
      );
    }
    for (const category of meta.categories) {
      if (!/^[a-z0-9-]+$/.test(category.slug)) continue;
      const updated = meta.categoryLastmod[category.slug] ?? latestUpdate;
      const lastmod = updated ? `<lastmod>${escapeXml(updated)}</lastmod>` : "";
      urls.push(
        `  <url><loc>${escapeXml(`${cleanSiteUrl}/category/${encodeURIComponent(category.slug)}`)}</loc>${lastmod}</url>`,
      );
      const pageCount = categoryPageCount(meta.categoryCounts[category.slug as keyof typeof meta.categoryCounts] ?? 0);
      for (let page = 2; page <= pageCount; page += 1) {
        const pageLoc = escapeXml(`${cleanSiteUrl}${categoryPagePath(category.slug, page)}`);
        urls.push(`  <url><loc>${pageLoc}</loc>${lastmod}</url>`);
      }
    }
    // Offer URLs in Express `fullOffers` order (name-sorted), not the
    // Worker's relevance-ranked card order — same set, byte-identical file.
    const cardBySlug = new Map(cards.map((o) => [o.identity.slug, o]));
    const orderedSlugs = meta.offerOrder ?? cards.map((o) => o.identity.slug);
    for (const slug of orderedSlugs) {
      if (!/^[a-z0-9-]+$/.test(slug)) continue;
      const o = cardBySlug.get(slug);
      const loc = escapeXml(`${cleanSiteUrl}/offer/${encodeURIComponent(slug)}`);
      const lastmod =
        o?.metadata?.updated_at && /^\d{4}-\d{2}-\d{2}$/.test(o.metadata.updated_at)
          ? `<lastmod>${escapeXml(o.metadata.updated_at)}</lastmod>`
          : "";
      urls.push(`  <url><loc>${loc}</loc>${lastmod}</url>`);
    }
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>`;
  });
}

export function buildRobotsTxt(origin: string): string {
  return cached(`robots:${origin}`, () => {
    const botBlocks = AI_BOTS.flatMap((bot) => [
      `User-agent: ${bot}`,
      "Allow: /",
      "Content-Signal: search=yes, ai-input=yes, ai-train=no",
      "",
    ]);
    return [
      "User-agent: *",
      "Allow: /",
      "Content-Signal: search=yes, ai-input=yes, ai-train=no",
      "",
      ...botBlocks,
      `Sitemap: ${origin}/sitemap.xml`,
      "",
    ].join("\n");
  });
}

export function buildLlmsTxt(origin: string, meta: WorkerCatalogMeta): string {
  return cached(`llms:${origin}`, () => {
    const categoryLines = meta.categories.map(
      (c) =>
        `- [${c.name}](${origin}/category/${c.slug}): ${c.description} (${
          meta.categoryCounts[c.slug as keyof typeof meta.categoryCounts] ?? 0
        } verified offers)`,
    );
    const collectionLines = SEO_COLLECTIONS.map(
      (col) =>
        `- [${col.name}](${origin}/collections/${col.slug}): ${col.description}`,
    );
    return [
      "# FreeStack",
      "",
      `> FreeStack is a verified, account-free directory of ${meta.totalCatalog.toLocaleString("en-US")} free developer tools, AI models, MCP servers, public APIs, cloud tiers, learning materials, and student packs with clear limits and payment card rules.`,
      "",
      "## Key Pages",
      `- [Home](${origin}/)`,
      `- [Explore All Resources](${origin}/explore)`,
      `- [Curated Free Developer Collections](${origin}/collections)`,
      `- [All Categories](${origin}/categories)`,
      `- [Free Learning Hub](${origin}/learning)`,
      `- [Student Benefits & Packs](${origin}/students)`,
      `- [About & Verification Policy](${origin}/about)`,
      `- [Full Category & Subcategory Map](${origin}/llms-full.txt)`,
      `- [Machine-readable catalog](${origin}/.well-known/ai-catalog.json)`,
      `- [XML Sitemap](${origin}/sitemap.xml)`,
      "",
      "## Curated Free Collections",
      ...collectionLines,
      "",
      "## Categories",
      ...categoryLines,
      "",
    ].join("\n");
  });
}

export function buildLlmsFullTxt(origin: string, meta: WorkerCatalogMeta): string {
  return cached(`llms-full:${origin}`, () => {
    const sections = meta.categories.map((c) => {
      const subNames = c.subcategories.slice(0, 25).map((s) => s.name).join(", ");
      return [
        `## ${c.name}`,
        `- URL: ${origin}/category/${encodeURIComponent(c.slug)}`,
        `- Verified offers: ${meta.categoryCounts[c.slug as keyof typeof meta.categoryCounts] ?? 0}`,
        `- Subcategories: ${subNames}`,
        "",
      ].join("\n");
    });
    const collectionLines = SEO_COLLECTIONS.map(
      (col) =>
        `- [${col.name}](${origin}/collections/${encodeURIComponent(col.slug)}): ${col.description}`,
    );
    return [
      "# FreeStack",
      "",
      `> A verified, account-free directory of ${meta.totalCatalog.toLocaleString("en-US")} free developer resources across ${meta.categories.length} categories and ${SEO_COLLECTIONS.length} curated free-tier collections.`,
      "",
      "## Key Pages",
      `- [Home](${origin}/)`,
      `- [Explore All Resources](${origin}/explore)`,
      `- [Curated Free Collections](${origin}/collections)`,
      `- [All Categories](${origin}/categories)`,
      `- [About & Verification Policy](${origin}/about)`,
      `- [Machine-readable catalog](${origin}/.well-known/ai-catalog.json)`,
      `- [XML Sitemap](${origin}/sitemap.xml)`,
      "",
      "## Curated Free Collections",
      ...collectionLines,
      "",
      ...sections,
    ].join("\n");
  });
}

export function buildAiCatalogJson(
  origin: string,
  meta: WorkerCatalogMeta,
  cards: Offer[],
): string {
  return cached(`ai-catalog:${origin}`, () =>
    JSON.stringify({
      name: "FreeStack",
      description:
        "Verified, account-free directory of free developer tools, AI models, MCP servers, public APIs, cloud tiers, learning materials, and student packs with clear payment card rules.",
      url: `${origin}/`,
      sitemap: `${origin}/sitemap.xml`,
      llms: `${origin}/llms.txt`,
      counts: {
        offers: meta.totalCatalog,
        categories: meta.categories.length,
        collections: SEO_COLLECTIONS.length,
      },
      collections: SEO_COLLECTIONS.map((col) => ({
        name: col.name,
        slug: col.slug,
        url: `${origin}/collections/${encodeURIComponent(col.slug)}`,
        description: col.description,
        offers: cards.filter((o) => col.matchesOffer(o)).length,
      })),
      categories: meta.categories.map((c) => ({
        name: c.name,
        slug: c.slug,
        url: `${origin}/category/${encodeURIComponent(c.slug)}`,
        offers: meta.categoryCounts[c.slug as keyof typeof meta.categoryCounts] ?? 0,
        subcategories: c.subcategories.map((s) => s.name),
      })),
    }),
  );
}

export function buildArdManifestJson(origin: string, meta: WorkerCatalogMeta): string {
  return cached(`ard:${origin}`, () => {
    const originHost = new URL(origin).hostname;
    return JSON.stringify({
      specVersion: "1.0",
      entries: [
        {
          identifier: `urn:air:${originHost}:catalog`,
          displayName: "FreeStack Free Developer Resource Catalog",
          type: "application/ai-catalog+json",
          url: `${origin}/.well-known/ai-catalog.json`,
          description: `Machine-readable catalog of ${meta.totalCatalog.toLocaleString("en-US")} verified free developer resources across ${meta.categories.length} categories and ${SEO_COLLECTIONS.length} curated collections, including quota limits, payment card requirements, and official HTTPS documentation sources.`,
          capabilities: [
            "CategoryBrowse",
            "CuratedCollections",
            "OfferSearch",
            "PricingModelFilter",
            "PaymentCardRules",
          ],
          representativeQueries: [
            "free AI and LLM APIs that do not require a credit card",
            "official and open-source MCP servers for Claude and Cursor",
            "free public REST APIs with no API key and CORS enabled",
            "always-free cloud hosting and PostgreSQL databases without credit card",
            "free student developer tools without a .edu email",
          ],
        },
      ],
    });
  });
}
