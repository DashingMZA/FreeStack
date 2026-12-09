/**
 * FreeStack on Cloudflare Workers — native fetch handler (no Express, no Node APIs).
 *
 * Routing mirrors the Express server (`src/lib/server/createApp.ts`):
 * API routes first, then the `/go/:slug` redirect, then SEO text responses, then
 * static assets, then the SPA shell with per-route meta injection. The Vite
 * `dist/` output is served as Workers Static Assets through the `ASSETS` binding.
 *
 * Catalog data comes from `dist/catalog/` (see `scripts/build-worker-catalog.ts`),
 * loaded through `ASSETS` and cached per isolate.
 *
 * Deliberate differences from Express (see CLOUDFLARE.md for the full list):
 * - No SSR snapshot body in served HTML (client mounts on the empty root; the
 *   inlined route bootstrap still gives the first render its data).
 * - `POST /api/reports` is 503 (no disk on Workers); `GET /api/reports` is 404.
 * - Rate limits are a per-isolate backstop only; enforce real limits with
 *   Cloudflare dashboard Rate Limiting / WAF rules.
 * - Responses are not Brotli/Gzip-compressed by the Worker itself; the
 *   Cloudflare edge compresses them.
 */
import type { Env } from "./env.ts";
import {
  loadCards,
  loadFullOffer,
  loadMeta,
} from "./catalog.ts";
import {
  buildRouteBootstrap,
  getOfferDetail,
  parseOffersQuery,
  runOffersQuery,
  serializeRouteBootstrap,
} from "./query.ts";
import { injectHtmlMeta, resolveRouteMeta } from "./meta.ts";
import {
  buildAiCatalogJson,
  buildArdManifestJson,
  buildLlmsFullTxt,
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapXml,
} from "./seo.ts";
import {
  buildContentSecurityPolicy,
  extractInlineCspHashes,
  hasPollutedQuery,
  isSafeRedirectDestination,
} from "./security.ts";

const PERMISSIONS_POLICY =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()";

/** Per-isolate rate-limit buckets (backstop only — see CLOUDFLARE.md). */
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function isRateLimited(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

function baseHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers({
    "Strict-Transport-Security": "max-age=15552000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
    "Content-Security-Policy": buildContentSecurityPolicy({}),
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  if (extra) {
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  }
  return headers;
}

async function sha1Etag(body: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", body as BufferSource);
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `W/"${hex.slice(0, 20)}"`;
}

interface SendOptions {
  status?: number;
  contentType?: string;
  cacheControl?: string;
  etag?: string;
  extraHeaders?: Record<string, string>;
}

/** Sends a body with ETag / 304 / HEAD handling, like Express `sendCompressedPayload`. */
async function sendBody(
  request: Request,
  body: string | Uint8Array,
  options: SendOptions = {},
): Promise<Response> {
  const status = options.status ?? 200;
  const bytes =
    typeof body === "string" ? new TextEncoder().encode(body) : body;
  const etag = options.etag ?? (await sha1Etag(bytes));
  const headers = baseHeaders(options.extraHeaders);
  if (options.contentType) headers.set("Content-Type", options.contentType);
  if (options.cacheControl) headers.set("Cache-Control", options.cacheControl);
  headers.set("ETag", etag);
  headers.set("Vary", "Accept-Encoding");

  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch.includes(etag) && status === 200) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status, headers });
  }
  return new Response(bytes as BodyInit, { status, headers });
}

function sendJson(
  request: Request,
  data: unknown,
  options: SendOptions = {},
): Promise<Response> {
  const headers = { ...(options.extraHeaders ?? {}), "X-Robots-Tag": "noindex, nofollow" };
  return sendBody(request, JSON.stringify(data), {
    ...options,
    contentType: "application/json; charset=utf-8",
    extraHeaders: headers,
  });
}

function jsonError(request: Request, status: number, error: string): Promise<Response> {
  return sendJson(request, { error }, { status });
}

/** Blocked paths, mirroring the Express dotfile / internal-path guard. */
function isBlockedPath(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  if (decoded.includes("\0") || decoded.includes("..")) return true;
  const lower = decoded.toLowerCase();
  const isAllowedWellKnown =
    lower === "/.well-known/security.txt" ||
    lower === "/.well-known/ai-catalog.json" ||
    lower === "/.well-known/ard.json";
  if (
    (!isAllowedWellKnown && /(?:^|\/)\.[^/]+/.test(lower)) ||
    lower === "/server.ts" ||
    lower === "/server.js" ||
    lower === "/package.json" ||
    lower === "/package-lock.json" ||
    lower === "/tsconfig.json" ||
    lower === "/vite.config.ts" ||
    lower.startsWith("/data/reports") ||
    lower.startsWith("/data/") ||
    lower === "/data" ||
    lower.startsWith("/scripts/") ||
    lower === "/scripts" ||
    lower.startsWith("/schema/") ||
    lower === "/schema" ||
    lower.startsWith("/dist-server/") ||
    lower === "/dist-server" ||
    lower.startsWith("/src/") ||
    lower === "/src"
  ) {
    return true;
  }
  return false;
}

const ASSET_PREFIXES = ["/assets/", "/logos/", "/fonts/", "/catalog/"];
const ASSET_FILES = new Set(["/favicon.svg", "/favicon.ico", "/og-image.png"]);

function isAssetPath(pathname: string): boolean {
  return (
    ASSET_PREFIXES.some((p) => pathname.startsWith(p)) || ASSET_FILES.has(pathname)
  );
}

async function serveAsset(request: Request, env: Env): Promise<Response> {
  const res = await env.ASSETS.fetch(request);
  if (!res.ok) {
    return new Response("Asset not found", {
      status: 404,
      headers: baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
    });
  }
  const headers = baseHeaders();
  res.headers.forEach((value, key) => {
    // Keep the asset's own content/caching headers; security headers come from us.
    if (!["content-security-policy", "strict-transport-security"].includes(key.toLowerCase())) {
      headers.set(key, value);
    }
  });
  return new Response(res.body, { status: res.status, headers });
}

async function handleApi(
  request: Request,
  env: Env,
  url: URL,
  pathname: string,
): Promise<Response | null> {
  const ip = clientIp(request);

  if (pathname === "/api/health") {
    const meta = await loadMeta(env);
    return sendJson(request, {
      status: "ok",
      catalogLoaded: meta.totalCatalog > 0,
      offersCount: meta.totalCatalog,
      categoriesCount: meta.categories.length,
    }, { extraHeaders: { "Cache-Control": "no-store" } });
  }

  if (pathname === "/api/quality-report") {
    const meta = await loadMeta(env);
    const q = meta.qualityReport;
    return sendJson(request, {
      ...q,
      statusBreakdown: {
        verified: q.verifiedCount,
        unverified: q.unverifiedCount,
        needs_review: q.needsReviewCount,
        expired: q.expiredCount,
        unavailable: q.unavailableCount,
      },
      registeredSources: meta.registeredSources,
    });
  }

  if (pathname === "/api/offers" || pathname.startsWith("/api/offers/")) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return sendJson(request, { error: "Method not allowed" }, {
        status: 405,
        extraHeaders: { Allow: "GET, HEAD" },
      });
    }
    if (isRateLimited(`offers:${ip}`, 1200, 60_000)) {
      return jsonError(request, 429, "Too many search/filter requests. Please wait a moment.");
    }
    const meta = await loadMeta(env);
    const cards = await loadCards(env);

    if (pathname === "/api/offers") {
      const parsed = parseOffersQuery(url.searchParams);
      if (!parsed.ok) {
        return sendJson(request, {
          error: parsed.error,
          ...(parsed.issues ? { issues: parsed.issues } : {}),
        }, { status: 400 });
      }
      const payload = await runOffersQuery(env, meta, cards, parsed.options, parsed.includeFacets);
      return sendJson(request, payload, {
        cacheControl: "public, max-age=300, stale-while-revalidate=86400",
        extraHeaders: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD",
        },
      });
    }

    const slug = pathname.slice("/api/offers/".length);
    if (!slug || !/^[a-z0-9-]{1,120}$/.test(slug) || slug.includes("/")) {
      return jsonError(request, 404, "Offer not found");
    }
    const detail = await getOfferDetail(env, slug);
    if (!detail) return jsonError(request, 404, "Offer not found");
    return sendJson(request, detail, {
      cacheControl: "public, max-age=300, stale-while-revalidate=86400",
      extraHeaders: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD",
      },
    });
  }

  if (pathname === "/api/reports") {
    if (request.method === "POST") {
      // No durable store exists on Workers: never pretend the report was queued.
      return sendJson(request, {
        error:
          "Report submissions are not stored on the Cloudflare Worker build. Please open a GitHub issue instead: https://github.com/DashingMZA/FreeStack/issues/new",
      }, { status: 503 });
    }
    return jsonError(request, 404, "Endpoint disabled");
  }

  if (pathname.startsWith("/api")) {
    return jsonError(request, 404, "API endpoint not found");
  }
  return null;
}

async function handleGo(request: Request, env: Env, url: URL, pathname: string): Promise<Response | null> {
  if (!pathname.startsWith("/go/")) return null;
  const ip = clientIp(request);
  if (isRateLimited(`go:${ip}`, 60, 60_000)) {
    return jsonError(request, 429, "Too many outbound redirect requests. Please slow down.");
  }
  const slug = pathname.slice("/go/".length);
  if (!slug || !/^[a-z0-9-]{1,120}$/.test(slug) || slug.includes("/")) {
    return jsonError(request, 404, "Resource link not found");
  }
  const queryKeys = [...url.searchParams.keys()];
  if (queryKeys.some((k) => k !== "target")) {
    return jsonError(request, 400, "Unsupported query parameter on redirect route");
  }
  const targetKind = url.searchParams.get("target") ?? "official";
  if (!["official", "signup", "docs", "pricing"].includes(targetKind)) {
    return jsonError(request, 400, "Invalid redirect target kind");
  }
  const offer = await loadFullOffer(env, slug);
  if (!offer) return jsonError(request, 404, "Resource link not found");

  let destination: string | null = offer.links.official;
  if (targetKind === "signup") destination = offer.links.signup ?? offer.links.official;
  else if (targetKind === "docs") destination = offer.links.documentation ?? offer.links.official;
  else if (targetKind === "pricing") destination = offer.links.pricing ?? offer.links.official;

  if (!destination || !isSafeRedirectDestination(destination, offer)) {
    return jsonError(request, 404, "Destination link unavailable");
  }

  const headers = baseHeaders({
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Robots-Tag": "noindex, nofollow",
    Location: destination,
  });
  return new Response(null, { status: 302, headers });
}

async function handleSeo(
  request: Request,
  env: Env,
  url: URL,
  pathname: string,
): Promise<Response | null> {
  const origin = url.origin;
  const meta = await loadMeta(env);
  const text = async (body: string, contentType: string) =>
    sendBody(request, body, {
      contentType,
      cacheControl: "public, max-age=3600",
    });

  switch (pathname) {
    case "/robots.txt":
      return text(buildRobotsTxt(origin), "text/plain; charset=utf-8");
    case "/llms.txt":
      return text(buildLlmsTxt(origin, meta), "text/plain; charset=utf-8");
    case "/llms-full.txt":
      return text(buildLlmsFullTxt(origin, meta), "text/plain; charset=utf-8");
    case "/sitemap.xml": {
      const cards = await loadCards(env);
      return text(buildSitemapXml(origin, meta, cards), "application/xml; charset=utf-8");
    }
    case "/.well-known/ai-catalog.json": {
      const cards = await loadCards(env);
      return text(buildAiCatalogJson(origin, meta, cards), "application/json; charset=utf-8");
    }
    case "/.well-known/ard.json": {
      const headers = { "Access-Control-Allow-Origin": "*" };
      return sendBody(request, buildArdManifestJson(origin, meta), {
        contentType: "application/json; charset=utf-8",
        cacheControl: "public, max-age=3600",
        extraHeaders: headers,
      });
    }
    case "/.well-known/security.txt": {
      const res = await env.ASSETS.fetch(request);
      if (!res.ok) {
        return new Response("Not found", {
          status: 404,
          headers: baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
        });
      }
      return text(await res.text(), "text/plain; charset=utf-8");
    }
    default:
      return null;
  }
}

async function handleSpa(request: Request, env: Env, url: URL, pathname: string): Promise<Response> {
  const origin = url.origin;
  const hasQuery = [...url.searchParams.keys()].length > 0;
  const meta = await loadMeta(env);
  const cards = await loadCards(env);
  const routeMeta = await resolveRouteMeta(env, meta, cards, pathname, hasQuery, origin);

  let routeDataJson: string | undefined;
  if (!hasQuery) {
    const bootstrap = await buildRouteBootstrap(env, meta, cards, pathname);
    if (bootstrap) routeDataJson = serializeRouteBootstrap(bootstrap);
  }

  const shell = await env.ASSETS.fetch(new Request("http://assets.local/index.html"));
  if (!shell.ok) {
    return new Response("FreeStack is not built yet. Run `npm run build:cf` first.", {
      status: 500,
      headers: baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
    });
  }
  const html = injectHtmlMeta(await shell.text(), routeMeta, {
    ...(routeDataJson ? { routeDataJson } : {}),
  });

  const hashes = await extractInlineCspHashes(html);
  const headers = baseHeaders();
  headers.set(
    "Content-Security-Policy",
    buildContentSecurityPolicy({
      scriptHashes: hashes.scriptHashes,
      styleHashes: hashes.styleHashes,
    }),
  );
  const isEdgeCacheable =
    routeMeta.status === 200 && routeMeta.robots === "index, follow" && !hasQuery;
  const cacheControl = isEdgeCacheable
    ? "public, max-age=60, s-maxage=300, stale-while-revalidate=86400"
    : "no-cache";
  headers.set("Cache-Control", cacheControl);
  if (pathname === "/") {
    headers.set(
      "Link",
      "</fonts/plus-jakarta-sans-latin-wght-normal.woff2>; rel=preload; as=font; type=\"font/woff2\"; crossorigin, </fonts/inter-latin-wght-normal.woff2>; rel=preload; as=font; type=\"font/woff2\"; crossorigin",
    );
  }

  const bytes = new TextEncoder().encode(html);
  const etag = await sha1Etag(bytes);
  headers.set("ETag", etag);
  headers.set("Vary", "Accept-Encoding");
  headers.set("Content-Type", "text/html; charset=utf-8");

  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch.includes(etag) && routeMeta.status === 200) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: routeMeta.status, headers });
  }
  return new Response(bytes as BodyInit, { status: routeMeta.status, headers });
}

async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;

  if (isBlockedPath(pathname)) {
    return jsonError(request, 404, "Not found");
  }

  // Query-pollution guard on /api/* and /go/* (Express `hasPollutedQuery`).
  if (pathname.startsWith("/api") || pathname.startsWith("/go")) {
    if (hasPollutedQuery(url.search.slice(1))) {
      return jsonError(request, 400, "Invalid query parameters: arrays and nested objects are not permitted.");
    }
  }

  // Global rate limit (Express skips the offers API, logos, fonts and assets here).
  if (
    !pathname.startsWith("/api/offers") &&
    !pathname.startsWith("/logos/") &&
    !pathname.startsWith("/fonts/") &&
    !pathname.startsWith("/assets/")
  ) {
    if (isRateLimited(`global:${clientIp(request)}`, 600, 60_000)) {
      return jsonError(request, 429, "Too many requests. Please try again in a minute.");
    }
  }

  if (pathname.startsWith("/api")) {
    const res = await handleApi(request, env, url, pathname);
    if (res) return res;
  }

  const go = await handleGo(request, env, url, pathname);
  if (go) return go;

  const seo = await handleSeo(request, env, url, pathname);
  if (seo) return seo;

  // Duplicate-URL guards (Express prod handler).
  if (pathname === "/index.html") {
    return Response.redirect(`${url.origin}/`, 301);
  }
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return Response.redirect(
      `${url.origin}${pathname.replace(/\/+$/, "")}${url.search}`,
      301,
    );
  }
  const pageOneMatch = /^(\/category\/[a-z0-9-]{1,80})\/page\/1$/.exec(pathname);
  if (pageOneMatch) {
    return Response.redirect(`${url.origin}${pageOneMatch[1]}${url.search}`, 301);
  }

  if (isAssetPath(pathname)) {
    return serveAsset(request, env);
  }

  return handleSpa(request, env, url, pathname);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch (err) {
      console.error("[FreeStack Worker] Unhandled error:", err instanceof Error ? err.message : err);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500,
        headers: baseHeaders({ "Content-Type": "application/json; charset=utf-8" }),
      });
    }
  },
};
