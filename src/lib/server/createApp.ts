import crypto from 'node:crypto';
import fs from 'node:fs';
import type { OutgoingHttpHeaders } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import type {
  Category,
  CategorySlug,
  Offer,
  OutdatedReport,
  SourceRegistry,
} from '../../types/resource.ts';
import { generateDataQualityReport } from '../validation/offerValidator.ts';
import {
  escapeXml,
  hardenSetCookieHeader,
  hasPollutedQuery,
  isSafeExternalHttpsUrl,
  isSafeRedirectDestination,
  stripControlChars,
  validateSiteUrl,
  verifyBearerAdminToken,
} from './securityUtils.ts';
import {
  buildContentSecurityPolicy,
  extractInlineCspHashes,
} from './contentSecurityPolicy.ts';
import { injectHtmlMeta, resolveRouteMeta } from './htmlMeta.ts';
import { parseOffersQuery, toOffersApiPayload } from './offersQueryParams.ts';
import { buildRouteBootstrap, runOffersListQuery, serializeRouteBootstrap } from './routeBootstrap.ts';
import { OfferCatalogIndex } from './offerCatalogIndex.ts';
import { buildHomeSsrAsideHtml, buildRouteSsrSnapshot } from './ssrSnapshot.ts';
import {
  LIST_PAGE_SIZE,
  categoryPageCount,
  categoryPagePath,
  parseCategoryPagePath,
} from '../data/pagination.ts';
import { SEO_COLLECTIONS, getSeoCollectionBySlug } from '../seo/collections.ts';

export interface CreateAppOptions {
  rootDir?: string;
  isProduction?: boolean;
  siteUrl?: string;
  strictSiteUrl?: boolean;
  denyFraming?: boolean;
  reportsPath?: string;
  adminToken?: string;
  trustProxy?: boolean | number | string | string[];
  offers: Offer[];
  categories: Category[];
  sourceRegistry: SourceRegistry;
  enableRateLimits?: boolean;
  /** FreeStack is cookie-free by default; when false (default), accidental Set-Cookie headers are stripped. When true, cookies are hardened with HttpOnly/Secure/SameSite. */
  allowCookies?: boolean;
  /** Pre-rendered home React tree; injected by tests, loaded from disk in production builds. */
  homeSsrBody?: string;
}

/**
 * Express middleware enforcing a strict server-side cookie policy:
 * - By default (allowCookies=false), strips any accidental Set-Cookie headers across
 *   setHeader, append, and writeHead so no client-readable or unintended cookies are emitted.
 * - When allowCookies=true, enforces HttpOnly, Secure (in production), SameSite, and Path=/
 *   on every Set-Cookie value.
 */
export function createCookieGuardrailMiddleware(options: {
  allowCookies: boolean;
  isProduction: boolean;
}) {
  const { allowCookies, isProduction } = options;

  return (_req: Request, res: Response, next: NextFunction): void => {
    const sanitizeCookieHeaderValue = (
      val: number | string | readonly string[]
    ): string | string[] | null => {
      if (!allowCookies) return null;
      const list = Array.isArray(val) ? val.map(String) : [String(val)];
      const hardened = list
        .map((entry) =>
          hardenSetCookieHeader(entry, {
            isProduction,
            defaultSameSite: 'Lax',
          })
        )
        .filter(Boolean);
      if (hardened.length === 0) return null;
      return hardened.length === 1 ? hardened[0] : hardened;
    };

    const origSetHeader = res.setHeader.bind(res);
    res.setHeader = ((name: string, value: number | string | readonly string[]) => {
      if (name.toLowerCase() === 'set-cookie') {
        const nextVal = sanitizeCookieHeaderValue(value);
        if (nextVal === null) {
          res.removeHeader('Set-Cookie');
          return res;
        }
        return origSetHeader(name, nextVal);
      }
      return origSetHeader(name, value);
    }) as typeof res.setHeader;

    const origAppend = res.append.bind(res);
    res.append = ((field: string, val?: string[] | string) => {
      if (field.toLowerCase() === 'set-cookie') {
        if (!allowCookies || val === undefined) {
          res.removeHeader('Set-Cookie');
          return res;
        }
        const nextVal = sanitizeCookieHeaderValue(val);
        if (nextVal === null) {
          res.removeHeader('Set-Cookie');
          return res;
        }
        return origAppend(field, nextVal);
      }
      return origAppend(field, val);
    }) as typeof res.append;

    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = ((
      statusCode: number,
      statusMessageOrHeaders?: unknown,
      maybeHeaders?: unknown
    ) => {
      const sanitizeHeadersObject = (headersObj: unknown): unknown => {
        if (!headersObj || typeof headersObj !== 'object' || Array.isArray(headersObj)) {
          return headersObj;
        }
        const copy: Record<string, unknown> = { ...(headersObj as Record<string, unknown>) };
        for (const key of Object.keys(copy)) {
          if (key.toLowerCase() === 'set-cookie') {
            const raw = copy[key];
            const nextVal =
              raw !== undefined && raw !== null
                ? sanitizeCookieHeaderValue(raw as string | readonly string[])
                : null;
            if (nextVal === null) {
              delete copy[key];
            } else {
              copy[key] = nextVal;
            }
          }
        }
        return copy;
      };

      if (!allowCookies) {
        res.removeHeader('Set-Cookie');
      }

      if (typeof statusMessageOrHeaders === 'string') {
        return origWriteHead(
          statusCode,
          statusMessageOrHeaders,
          sanitizeHeadersObject(maybeHeaders) as OutgoingHttpHeaders | undefined
        );
      }
      if (statusMessageOrHeaders !== undefined) {
        return origWriteHead(
          statusCode,
          sanitizeHeadersObject(statusMessageOrHeaders) as OutgoingHttpHeaders | undefined
        );
      }
      return origWriteHead(statusCode);
    }) as typeof res.writeHead;

    next();
  };
}

const reportBodySchema = z
  .object({
    offerSlug: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]{1,120}$/)
      .nullable()
      .optional(),
    offerName: z
      .string()
      .transform((v) => stripControlChars(v).replace(/<[^>]*>/g, '').trim())
      .refine((v) => v.length >= 2 && v.length <= 160, {
        message: 'Resource name must be between 2 and 160 characters.',
      }),
    reportType: z.enum([
      'outdated_limit',
      'card_changed',
      'pricing_change',
      'card_required_change',
      'broken_link',
      'expired_offer',
      'new_resource',
      'other',
    ]),
    details: z
      .string()
      .transform((v) => stripControlChars(v).trim())
      .refine((v) => v.length >= 8 && v.length <= 2000, {
        message: 'Please provide between 8 and 2000 characters of factual details.',
      }),
    sourceUrl: z
      .string()
      .trim()
      .max(2048)
      .nullable()
      .optional(),
    website: z.string().max(200).optional(), // Honeypot field
  })
  .strict();

const MAX_REPORTS_FILE_BYTES = 2 * 1024 * 1024; // 2 MB cap
const DAILY_GLOBAL_REPORTS_CAP = 200;

function readReportsSafe(reportsPath: string): OutdatedReport[] {
  try {
    if (!fs.existsSync(reportsPath)) return [];
    const stat = fs.statSync(reportsPath);
    if (stat.size > MAX_REPORTS_FILE_BYTES) return [];
    const raw = fs.readFileSync(reportsPath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OutdatedReport[]) : [];
  } catch {
    return [];
  }
}

function writeReportsAtomic(reportsPath: string, reports: OutdatedReport[]): void {
  const dir = path.dirname(reportsPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const serialized = JSON.stringify(reports, null, 2);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_REPORTS_FILE_BYTES) {
    throw new Error('Reports queue storage cap reached');
  }
  const tmpPath = `${reportsPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmpPath, reportsPath);
}

function extractIpFromForwardedHeader(forwardedHeader: string | string[] | undefined): string | null {
  if (!forwardedHeader) return null;
  const raw = Array.isArray(forwardedHeader) ? forwardedHeader.join(',') : forwardedHeader;
  const hops = raw.split(',');
  // Read right-most hop added by our trusted proxy first so spoofed client prefixes cannot override it
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i];
    const match = /(?:^|;\s*)for=([^;\s]+)/i.exec(hop);
    if (!match) continue;
    let candidate = match[1].replace(/^"|"$/g, '').trim();
    if (candidate.startsWith('[')) {
      const closeIdx = candidate.indexOf(']');
      if (closeIdx > 1) {
        candidate = candidate.slice(1, closeIdx);
      }
    } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(candidate)) {
      candidate = candidate.replace(/:\d+$/, '');
    }
    if (net.isIP(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveClientIpFromRequest(req: Request): string {
  const trustProxySetting = req.app?.get('trust proxy');
  const trustsProxy =
    trustProxySetting !== false &&
    trustProxySetting !== 0 &&
    trustProxySetting !== undefined &&
    trustProxySetting !== null &&
    !(Array.isArray(trustProxySetting) && trustProxySetting.length === 0);

  // Only when a trusted proxy is explicitly configured is it safe to use a
  // forwarded address. Express has already applied the configured hop count /
  // CIDR list when computing req.ip.
  if (trustsProxy) {
    if (req.ip && net.isIP(req.ip)) {
      return req.ip;
    }
    const forwardedIp = extractIpFromForwardedHeader(req.headers.forwarded);
    if (forwardedIp) {
      return forwardedIp;
    }
  }

  // Secure default + fallback: the real TCP peer, which no header can forge.
  const peer = req.socket?.remoteAddress ?? req.ip ?? '127.0.0.1';
  return net.isIP(peer) ? peer : '127.0.0.1';
}

function buildSitemapXml(
  siteUrl: string,
  categories: Category[],
  offers: Offer[]
): string {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '');
  const staticRoutes = [
    '/',
    '/explore',
    '/collections',
    '/categories',
    '/learning',
    '/students',
    '/about',
    '/privacy',
    '/privacy-requests',
    '/terms',
  ];
  const isIsoDate = (value: string | undefined): value is string =>
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const latestUpdate = offers
    .map((o) => o.metadata?.updated_at)
    .filter(isIsoDate)
    .sort()
    .pop();
  const categoryLastmod = new Map<string, string>();
  for (const o of offers) {
    const updated = o.metadata?.updated_at;
    if (!isIsoDate(updated)) continue;
    const slug = o.classification.category;
    const previous = categoryLastmod.get(slug);
    if (!previous || updated > previous) categoryLastmod.set(slug, updated);
  }

  const categoryRoutes = categories
    .filter((c) => /^[a-z0-9-]+$/.test(c.slug))
    .map((c) => ({ path: `/category/${encodeURIComponent(c.slug)}`, slug: c.slug }));

  // Offers per category drive the crawlable page count for `/category/:slug/page/:n`.
  const categoryOfferCounts = new Map<string, number>();
  for (const o of offers) {
    const slug = o.classification.category;
    categoryOfferCounts.set(slug, (categoryOfferCounts.get(slug) ?? 0) + 1);
  }

  const urls: string[] = [];
  for (const route of staticRoutes) {
    const lastmod = latestUpdate ? `<lastmod>${escapeXml(latestUpdate)}</lastmod>` : '';
    urls.push(`  <url><loc>${escapeXml(`${cleanSiteUrl}${route}`)}</loc>${lastmod}</url>`);
  }
  for (const col of SEO_COLLECTIONS) {
    const updated =
      (col.parentCategory ? categoryLastmod.get(col.parentCategory) : undefined) ?? latestUpdate;
    const lastmod = updated ? `<lastmod>${escapeXml(updated)}</lastmod>` : '';
    urls.push(
      `  <url><loc>${escapeXml(`${cleanSiteUrl}/collections/${encodeURIComponent(col.slug)}`)}</loc>${lastmod}</url>`
    );
  }
  for (const { path, slug } of categoryRoutes) {
    const updated = categoryLastmod.get(slug) ?? latestUpdate;
    const lastmod = updated ? `<lastmod>${escapeXml(updated)}</lastmod>` : '';
    urls.push(`  <url><loc>${escapeXml(`${cleanSiteUrl}${path}`)}</loc>${lastmod}</url>`);
    const pageCount = categoryPageCount(categoryOfferCounts.get(slug) ?? 0);
    for (let page = 2; page <= pageCount; page += 1) {
      const pageLoc = escapeXml(`${cleanSiteUrl}${categoryPagePath(slug, page)}`);
      urls.push(`  <url><loc>${pageLoc}</loc>${lastmod}</url>`);
    }
  }

  for (const o of offers) {
    if (!/^[a-z0-9-]+$/.test(o.identity.slug)) continue;
    const loc = escapeXml(`${cleanSiteUrl}/offer/${encodeURIComponent(o.identity.slug)}`);
    const lastmod =
      o.metadata?.updated_at && /^\d{4}-\d{2}-\d{2}$/.test(o.metadata.updated_at)
        ? `<lastmod>${escapeXml(o.metadata.updated_at)}</lastmod>`
        : '';
    urls.push(`  <url><loc>${loc}</loc>${lastmod}</url>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join(
    '\n'
  )}\n</urlset>`;
}

export function createApp(options: CreateAppOptions) {
  const rootDir = options.rootDir ?? process.cwd();
  const isProd = options.isProduction ?? process.env.NODE_ENV === 'production';
  const strictSiteUrl = options.strictSiteUrl ?? process.env.STRICT_SITE_URL === 'true';
  const denyFraming = options.denyFraming ?? process.env.DENY_FRAMING === 'true';
  const explicitSiteUrl = Boolean(
    (options.siteUrl && options.siteUrl.trim()) ||
      (process.env.SITE_URL && process.env.SITE_URL.trim())
  );
  const siteUrl = validateSiteUrl(
    options.siteUrl ?? process.env.SITE_URL ?? process.env.APP_URL,
    isProd,
    strictSiteUrl
  );
  const ALLOWED_PUBLIC_CUSTOM_HOST_CANONICAL = new Map<string, string>([
    ['freestack.ai.studio', 'https://freestack.ai.studio'],
    ['www.freestack.ai.studio', 'https://freestack.ai.studio'],
    ['freestack.io', 'https://freestack.io'],
    ['www.freestack.io', 'https://freestack.io'],
    ['freestack.dev', 'https://freestack.dev'],
    ['www.freestack.dev', 'https://freestack.dev'],
  ]);
  const resolveRequestSiteUrl = (req: Request): string => {
    if (!explicitSiteUrl) {
      const rawHost = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
        .split(',')[0]
        .trim()
        .toLowerCase()
        .replace(/:\d+$/, '');
      const canonical = ALLOWED_PUBLIC_CUSTOM_HOST_CANONICAL.get(rawHost);
      if (canonical) {
        return canonical;
      }
    }
    return siteUrl;
  };
  const reportsPath =
    options.reportsPath ??
    process.env.REPORTS_PATH ??
    path.join(rootDir, 'data', 'reports.json');
  const adminToken = options.adminToken ?? process.env.ADMIN_TOKEN;
  const enableRateLimits = options.enableRateLimits ?? true;

  const { offers, categories, sourceRegistry } = options;
  const catalogIndex = new OfferCatalogIndex(offers, categories);
  const offerBySlug = catalogIndex.fullBySlug;
  const categoryBySlug = catalogIndex.categoryBySlug;
  let cachedQualityReport: ReturnType<typeof generateDataQualityReport> | null = null;
  const getQualityReport = () => {
    if (!cachedQualityReport) {
      cachedQualityReport = generateDataQualityReport(offers, categories);
    }
    return cachedQualityReport;
  };
  const cachedSitemapByOrigin = new Map<string, string>();
  const getSitemapXml = (origin: string) => {
    let xml = cachedSitemapByOrigin.get(origin);
    if (!xml) {
      xml = buildSitemapXml(origin, categories, offers);
      cachedSitemapByOrigin.set(origin, xml);
    }
    return xml;
  };
  const cachedRobotsByOrigin = new Map<string, string>();
  const getRobotsTxt = (origin: string) => {
    let txt = cachedRobotsByOrigin.get(origin);
    if (!txt) {
      const aiBots = [
        'OAI-SearchBot',
        'PerplexityBot',
        'ChatGPT-User',
        'anthropic-ai',
        'Claude-Web',
        'Perplexity-User',
        'Amazonbot',
        'MistralAI-User',
        'GPTBot',
        'Google-Extended',
        'ClaudeBot',
        'CCBot',
        'Applebot-Extended',
        'Bytespider',
        'Meta-ExternalAgent',
      ];
      const botBlocks = aiBots.flatMap((bot) => [
        `User-agent: ${bot}`,
        'Allow: /',
        'Content-Signal: search=yes, ai-input=yes, ai-train=no',
        '',
      ]);
      // Content-Signal is scoped per user-agent group: a bot with its own group never
      // reads the `*` group, so the directive is repeated in every group.
      txt = [
        'User-agent: *',
        'Allow: /',
        'Content-Signal: search=yes, ai-input=yes, ai-train=no',
        '',
        ...botBlocks,
        `Sitemap: ${origin}/sitemap.xml`,
        '',
      ].join('\n');
      cachedRobotsByOrigin.set(origin, txt);
    }
    return txt;
  };
  const cachedLlmsByOrigin = new Map<string, string>();
  const getLlmsTxt = (origin: string) => {
    let txt = cachedLlmsByOrigin.get(origin);
    if (!txt) {
      const categoryLines = categories.map(
        (c) =>
          `- [${c.name}](${origin}/category/${c.slug}): ${c.description} (${
            catalogIndex.categoryCounts[c.slug] ?? 0
          } verified offers)`
      );
      const collectionLines = SEO_COLLECTIONS.map(
        (col) =>
          `- [${col.name}](${origin}/collections/${col.slug}): ${col.description}`
      );
      txt = [
        '# FreeStack',
        '',
        `> FreeStack is a verified, account-free directory of ${offers.length.toLocaleString('en-US')} free developer tools, AI models, MCP servers, public APIs, cloud tiers, learning materials, and student packs with clear limits and payment card rules.`,
        '',
        '## Key Pages',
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
        '',
        '## Curated Free Collections',
        ...collectionLines,
        '',
        '## Categories',
        ...categoryLines,
        '',
      ].join('\n');
      cachedLlmsByOrigin.set(origin, txt);
    }
    return txt;
  };

  const cachedAiCatalogByOrigin = new Map<string, string>();
  const getAiCatalogJson = (origin: string): string => {
    let json = cachedAiCatalogByOrigin.get(origin);
    if (!json) {
      json = JSON.stringify({
        name: 'FreeStack',
        description:
          'Verified, account-free directory of free developer tools, AI models, MCP servers, public APIs, cloud tiers, learning materials, and student packs with clear payment card rules.',
        url: `${origin}/`,
        sitemap: `${origin}/sitemap.xml`,
        llms: `${origin}/llms.txt`,
        counts: {
          offers: offers.length,
          categories: categories.length,
          collections: SEO_COLLECTIONS.length,
        },
        collections: SEO_COLLECTIONS.map((col) => ({
          name: col.name,
          slug: col.slug,
          url: `${origin}/collections/${encodeURIComponent(col.slug)}`,
          description: col.description,
          offers: catalogIndex.fullOffers.filter((o) => col.matchesOffer(o)).length,
        })),
        categories: categories.map((c) => ({
          name: c.name,
          slug: c.slug,
          url: `${origin}/category/${encodeURIComponent(c.slug)}`,
          offers: catalogIndex.categoryCounts[c.slug] ?? 0,
          subcategories: c.subcategories.map((s) => s.name),
        })),
      });
      cachedAiCatalogByOrigin.set(origin, json);
    }
    return json;
  };

  const cachedArdByOrigin = new Map<string, string>();
  /**
   * ARD (Agentic Resource Discovery) manifest — the ARD-v0.91 shape Lighthouse validates.
   * Requirements: a root `entries` array, and per entry `identifier` (domain-anchored
   * `urn:air:` URN), `displayName`, `type` (IANA media type), exactly one of `url`/`data`,
   * plus 2-5 `representativeQueries` (a warning, not an error, when absent).
   */
  const getArdManifestJson = (origin: string): string => {
    let json = cachedArdByOrigin.get(origin);
    if (!json) {
      const originHost = new URL(origin).hostname;
      json = JSON.stringify({
        specVersion: '1.0',
        entries: [
          {
            identifier: `urn:air:${originHost}:catalog`,
            displayName: 'FreeStack Free Developer Resource Catalog',
            type: 'application/ai-catalog+json',
            url: `${origin}/.well-known/ai-catalog.json`,
            description: `Machine-readable catalog of ${offers.length.toLocaleString('en-US')} verified free developer resources across ${categories.length} categories and ${SEO_COLLECTIONS.length} curated collections, including quota limits, payment card requirements, and official HTTPS documentation sources.`,
            capabilities: [
              'CategoryBrowse',
              'CuratedCollections',
              'OfferSearch',
              'PricingModelFilter',
              'PaymentCardRules',
            ],
            representativeQueries: [
              'free AI and LLM APIs that do not require a credit card',
              'official and open-source MCP servers for Claude and Cursor',
              'free public REST APIs with no API key and CORS enabled',
              'always-free cloud hosting and PostgreSQL databases without credit card',
              'free student developer tools without a .edu email',
            ],
          },
        ],
      });
      cachedArdByOrigin.set(origin, json);
    }
    return json;
  };

  const cachedLlmsFullByOrigin = new Map<string, string>();
  const getLlmsFullTxt = (origin: string): string => {
    let txt = cachedLlmsFullByOrigin.get(origin);
    if (!txt) {
      const collectionLines = SEO_COLLECTIONS.map(
        (col) =>
          `- [${col.name}](${origin}/collections/${encodeURIComponent(col.slug)}): ${col.description}`
      );
      const sections = categories.map((c) => {
        const subNames = c.subcategories.slice(0, 25).map((s) => s.name).join(', ');
        return [
          `## ${c.name}`,
          `- URL: ${origin}/category/${encodeURIComponent(c.slug)}`,
          `- Verified offers: ${catalogIndex.categoryCounts[c.slug] ?? 0}`,
          `- Subcategories: ${subNames}`,
          '',
        ].join('\n');
      });
      txt = [
        '# FreeStack',
        '',
        `> A verified, account-free directory of ${offers.length.toLocaleString('en-US')} free developer resources across ${categories.length} categories and ${SEO_COLLECTIONS.length} curated free-tier collections.`,
        '',
        '## Key Pages',
        `- [Home](${origin}/)`,
        `- [Explore All Resources](${origin}/explore)`,
        `- [Curated Free Collections](${origin}/collections)`,
        `- [All Categories](${origin}/categories)`,
        `- [About & Verification Policy](${origin}/about)`,
        `- [Machine-readable catalog](${origin}/.well-known/ai-catalog.json)`,
        `- [XML Sitemap](${origin}/sitemap.xml)`,
        '',
        '## Curated Free Collections',
        ...collectionLines,
        '',
        ...sections,
      ].join('\n');
      cachedLlmsFullByOrigin.set(origin, txt);
    }
    return txt;
  };

  function sendCompressedPayload(
    req: Request,
    res: Response,
    contentType: string,
    rawBody: string | Buffer,
    options?: {
      status?: number;
      cacheControl?: string;
      etag?: string;
    }
  ): void {
    const status = options?.status ?? 200;
    const bodyBuf = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf-8') : rawBody;
    const etag =
      options?.etag ??
      `W/"${crypto.createHash('sha1').update(bodyBuf).digest('hex').slice(0, 20)}"`;

    if (options?.cacheControl) {
      res.setHeader('Cache-Control', options.cacheControl);
    }
    res.setHeader('ETag', etag);
    res.setHeader('Vary', 'Accept-Encoding');

    const ifNoneMatch = req.headers['if-none-match'];
    if (ifNoneMatch && ifNoneMatch.includes(etag) && status === 200) {
      res.status(304).end();
      return;
    }

    res.status(status).setHeader('Content-Type', contentType);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
    if (bodyBuf.byteLength >= 512) {
      if (/\bbr\b/.test(acceptEncoding)) {
        const compressed = zlib.brotliCompressSync(bodyBuf, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
          },
        });
        res.setHeader('Content-Encoding', 'br');
        res.send(compressed);
        return;
      }
      if (/\bgzip\b/.test(acceptEncoding)) {
        const compressed = zlib.gzipSync(bodyBuf, { level: 6 });
        res.setHeader('Content-Encoding', 'gzip');
        res.send(compressed);
        return;
      }
    }

    res.send(bodyBuf);
  }
  const app = express();
  app.disable('x-powered-by');
  const allowCookies = options.allowCookies === true;

  app.use(createCookieGuardrailMiddleware({ allowCookies, isProduction: isProd }));

  // Keep API JSON responses out of search engine indexes without blocking crawlers in robots.txt
  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  // ── SECURITY: trust proxy must default to FALSE ──────────────────────────
  // Trusting forwarding headers is only safe when a real proxy we control both
  // appends them AND strips/stops client-supplied values. Defaulting to a hop
  // count made req.ip attacker-controlled and let a spoofed X-Forwarded-For
  // reset every rate-limit bucket. Operators behind a proxy MUST opt in below.
  //   TRUST_PROXY=1                 -> trust exactly 1 proxy hop (Cloud Run/GCLB)
  //   TRUST_PROXY=10.0.0.0/8,::1    -> trust specific proxy IPs/CIDRs (preferred)
  //   TRUST_PROXY unset/""/false/0  -> do NOT trust forwarding headers (default)
  const rawTrustProxy = options.trustProxy ?? process.env.TRUST_PROXY;
  let trustProxyVal: boolean | number | string | string[] = false;

  if (rawTrustProxy !== undefined && rawTrustProxy !== '') {
    if (
      rawTrustProxy === false ||
      rawTrustProxy === 'false' ||
      rawTrustProxy === 0 ||
      rawTrustProxy === '0'
    ) {
      trustProxyVal = false;
    } else if (rawTrustProxy === true || rawTrustProxy === 'true') {
      // Never trust ALL hops: with `true`, Express returns the left-most (fully
      // client-controlled) XFF entry and express-rate-limit raises
      // ERR_ERL_PERMISSIVE_TRUST_PROXY. Refuse and fall back to 1 hop.
      console.warn(
        '[FreeStack] TRUST_PROXY=true is unsafe (client-controlled XFF). ' +
          'Falling back to 1 trusted hop; prefer an explicit hop count or CIDR list.'
      );
      trustProxyVal = 1;
    } else if (typeof rawTrustProxy === 'number') {
      trustProxyVal = rawTrustProxy;
    } else if (/^\d+$/.test(String(rawTrustProxy).trim())) {
      trustProxyVal = Number.parseInt(String(rawTrustProxy).trim(), 10);
    } else {
      // Comma-separated proxy IP / CIDR allowlist.
      trustProxyVal = String(rawTrustProxy)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  app.set('trust proxy', trustProxyVal);

  // Enforce HTTPS redirect in production when behind a TLS-terminating proxy
  if (isProd) {
    app.use((req, res, next) => {
      const forwardedProtoHeader = req.headers['x-forwarded-proto'];
      const forwardedHeader = String(req.headers.forwarded ?? '');
      const isHttpForwarded =
        forwardedProtoHeader === 'http' || /\bproto=http\b/i.test(forwardedHeader);
      if (isHttpForwarded) {
        const effectiveOrigin = resolveRequestSiteUrl(req);
        const expectedOrigin = new URL(effectiveOrigin).origin;
        let redirectTarget = `${expectedOrigin}/`;
        try {
          if (req.originalUrl.startsWith('/') && !req.originalUrl.startsWith('//') && !req.originalUrl.startsWith('/\\')) {
            const candidate = new URL(req.originalUrl, expectedOrigin);
            if (candidate.origin === expectedOrigin) {
              redirectTarget = `${expectedOrigin}${candidate.pathname}${candidate.search}`;
            }
          }
        } catch {
          redirectTarget = `${expectedOrigin}/`;
        }
        res.redirect(301, redirectTarget);
        return;
      }
      next();
    });
  }

  // Explicit Helmet Security Headers & Content Security Policy
  // Allows Google AI Studio preview iframe embedding by default while blocking arbitrary third-party clickjacking frames.
  app.use(
    helmet({
      // The CSP is emitted per response below so inline <style>/<script> blocks can be
      // allowed by SHA-256 hash instead of 'unsafe-inline', and so cached HTML keeps
      // a policy that matches its exact inline content.
      contentSecurityPolicy: false,
      strictTransportSecurity: isProd
        ? {
            maxAge: 15552000, // 6 months
            includeSubDomains: true,
            preload: false,
          }
        : false,
      xContentTypeOptions: true,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      xFrameOptions: denyFraming ? { action: 'deny' } : false,
      crossOriginOpenerPolicy: denyFraming ? { policy: 'same-origin' } : false,
      crossOriginResourcePolicy: { policy: denyFraming ? 'same-origin' : 'cross-origin' },
    })
  );

  // Baseline CSP for non-HTML responses (API, assets, redirects). HTML responses replace
  // this with a policy that carries the hashes of their inline style/script blocks.
  app.use((_req, res, next) => {
    res.setHeader(
      'Content-Security-Policy',
      buildContentSecurityPolicy({ isProduction: isProd, denyFraming })
    );
    next();
  });

  // Explicit Permissions-Policy header
  app.use((_req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()'
    );
    next();
  });

  // Block dotfiles, internal repo folders, and server source paths before any route/static handler
  app.use((req, res, next) => {
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(req.path);
    } catch {
      res.status(400).json({ error: 'Malformed URL path' });
      return;
    }

    if (decodedPath.includes('\0') || decodedPath.includes('..')) {
      res.status(404).json({ error: 'Not found' });
      return;
    }

    const lower = decodedPath.toLowerCase();
    const isAllowedWellKnown =
      lower === '/.well-known/security.txt' ||
      lower === '/.well-known/ai-catalog.json' ||
      lower === '/.well-known/ard.json';
    const isViteDevDep = !isProd && lower.startsWith('/node_modules/.vite/');
    const isViteDevDataImport =
      !isProd &&
      !lower.startsWith('/data/reports') &&
      (lower.startsWith('/data/offers/') ||
        lower === '/data/categories.json' ||
        lower === '/data/sources/registry.json') &&
      Object.prototype.hasOwnProperty.call(req.query, 'import');

    if (
      (!isAllowedWellKnown && !isViteDevDep && /(?:^|\/)\.[^/]+/.test(lower)) ||
      lower === '/server.ts' ||
      lower === '/server.js' ||
      lower === '/package.json' ||
      lower === '/package-lock.json' ||
      lower === '/tsconfig.json' ||
      lower === '/vite.config.ts' ||
      lower.startsWith('/data/reports') ||
      (!isViteDevDataImport && (lower.startsWith('/data/') || lower === '/data')) ||
      lower.startsWith('/scripts/') ||
      lower === '/scripts' ||
      lower.startsWith('/schema/') ||
      lower === '/schema' ||
      lower.startsWith('/dist-server/') ||
      lower === '/dist-server' ||
      (isProd && (lower.startsWith('/src/') || lower === '/src'))
    ) {
      res.status(404).json({ error: 'Not found' });
      return;
    }

    next();
  });

  // Rate-limit keys use the non-spoofable TCP peer by default; a forwarded
  // address is honored only when trust proxy is explicitly configured.
  const keyGenerator = (req: Request) => ipKeyGenerator(resolveClientIpFromRequest(req), 56);

  const globalLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 600,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    skip: (req) =>
      !enableRateLimits ||
      req.path.startsWith('/api/offers') ||
      req.path.startsWith('/logos/') ||
      req.path.startsWith('/fonts/') ||
      req.path.startsWith('/assets/') ||
      (!isProd &&
        (req.path.startsWith('/src/') ||
          req.path.startsWith('/node_modules/') ||
          req.path.startsWith('/@') ||
          Object.prototype.hasOwnProperty.call(req.query, 'import'))),
    handler: (_req, res) => {
      res.status(429).json({ error: 'Too many requests. Please try again in a minute.' });
    },
  });

  // Dedicated high-capacity rate limiter for /api/offers so typing & filtering never hit 429
  const offersApiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 1200,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    skip: () => !enableRateLimits,
    handler: (_req, res) => {
      res.status(429).json({ error: 'Too many search/filter requests. Please wait a moment.' });
    },
  });

  const reportsPostLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    skip: () => !enableRateLimits,
    handler: (_req, res) => {
      res.status(429).json({
        error: 'Rate limit exceeded for report submissions (max 5 per hour). Please try again later.',
      });
    },
  });

  const goRedirectLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    skip: () => !enableRateLimits,
    handler: (_req, res) => {
      res.status(429).json({ error: 'Too many outbound redirect requests. Please slow down.' });
    },
  });

  app.use(globalLimiter);

  // Strict 8kb JSON body parser
  app.use(express.json({ limit: '8kb', strict: true }));

  // Reject array/object query parameter pollution on /api/* and /go/*
  app.use(['/api', '/go'], (req, res, next) => {
    if (hasPollutedQuery(req.query as Record<string, unknown>, req.originalUrl)) {
      res.status(400).json({ error: 'Invalid query parameters: arrays and nested objects are not permitted.' });
      return;
    }
    next();
  });

  // Health & Readiness Endpoint
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      catalogLoaded: offers.length > 0,
      offersCount: offers.length,
      categoriesCount: categories.length,
    });
  });

  // Data Quality & Verification Summary Endpoint (includes verified, unverified, needs_review, expired counts)
  app.get('/api/quality-report', (_req, res) => {
    const qualityReport = getQualityReport();
    res.json({
      ...qualityReport,
      statusBreakdown: {
        verified: qualityReport.verifiedCount,
        unverified: qualityReport.unverifiedCount,
        needs_review: qualityReport.needsReviewCount,
        expired: qualityReport.expiredCount,
        unavailable: qualityReport.unavailableCount,
      },
      registeredSources: sourceRegistry.sources.length,
    });
  });

  // Public GET-only /api/offers with strict Zod validation and mandatory pagination (max 100)
  app.all('/api/offers', offersApiLimiter, (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD');
    next();
  });

  app.get('/api/offers', (req, res) => {
    const parsed = parseOffersQuery(req.query as Record<string, unknown>);
    if (!parsed.ok) {
      res.status(400).json({
        error: parsed.error,
        ...(parsed.issues ? { issues: parsed.issues } : {}),
      });
      return;
    }

    const payload = JSON.stringify(toOffersApiPayload(catalogIndex.query(parsed.options)));

    sendCompressedPayload(req, res, 'application/json; charset=utf-8', payload, {
      cacheControl: 'public, max-age=300, stale-while-revalidate=86400',
    });
  });

  // Public GET-only /api/offers/:slug for single offer detail + related offers on demand
  app.all('/api/offers/:slug', offersApiLimiter, (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD');
    next();
  });

  app.get('/api/offers/:slug', (req, res) => {
    const slug = req.params.slug;
    if (!slug || !/^[a-z0-9-]{1,120}$/.test(slug) || !Map.prototype.has.call(offerBySlug, slug)) {
      res.status(404).json({ error: 'Offer not found' });
      return;
    }
    const detail = catalogIndex.getOfferDetail(slug, 3);
    if (!detail) {
      res.status(404).json({ error: 'Offer not found' });
      return;
    }
    const payload = JSON.stringify(detail);
    sendCompressedPayload(req, res, 'application/json; charset=utf-8', payload, {
      cacheControl: 'public, max-age=300, stale-while-revalidate=86400',
    });
  });

  // Admin-authenticated GET /api/reports (disabled if ADMIN_TOKEN is unset or <32 chars)
  app.get('/api/reports', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    if (!adminToken || adminToken.trim().length < 32) {
      res.status(404).json({ error: 'Endpoint disabled' });
      return;
    }
    if (!verifyBearerAdminToken(req.headers.authorization, adminToken)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const items = readReportsSafe(reportsPath);
    res.json({ count: items.length, items });
  });

  // Same-origin, rate-limited, Zod-validated POST /api/reports
  app.post('/api/reports', reportsPostLimiter, (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    const contentType = req.headers['content-type'] ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      res.status(415).json({ error: 'Content-Type must be application/json' });
      return;
    }

    // Same-origin enforcement (accounting for AI Studio preview iframe where Origin matches host)
    const secFetchSite = req.headers['sec-fetch-site'];
    const originHeader = req.headers.origin?.replace(/\/+$/, '');
    const reqHost = req.headers.host;
    const isMatchingHostOrigin =
      originHeader &&
      (originHeader === siteUrl ||
        (reqHost &&
          (originHeader === `https://${reqHost}` || originHeader === `http://${reqHost}`)));

    if (
      secFetchSite &&
      secFetchSite !== 'same-origin' &&
      secFetchSite !== 'none' &&
      !isMatchingHostOrigin
    ) {
      res.status(403).json({ error: 'Cross-origin report submissions are not permitted.' });
      return;
    }
    if (originHeader && isProd && !isMatchingHostOrigin) {
      res.status(403).json({ error: 'Origin mismatch' });
      return;
    }

    const parsed = reportBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid report payload',
      });
      return;
    }

    const { offerSlug, offerName, reportType, details, sourceUrl, website } = parsed.data;

    // Honeypot check
    if (website && website.trim().length > 0) {
      res.status(400).json({ error: 'Invalid submission' });
      return;
    }

    // Validate offerSlug exists in catalog when provided (or when reporting on an existing resource)
    let resolvedSlug: string | null = null;
    if (offerSlug) {
      if (!Map.prototype.has.call(offerBySlug, offerSlug)) {
        res.status(400).json({ error: 'Specified offerSlug does not exist in the catalog.' });
        return;
      }
      resolvedSlug = offerSlug;
    } else if (reportType !== 'new_resource') {
      const byName = offers.find(
        (o) =>
          o.identity.slug === offerName.toLowerCase() ||
          o.identity.name.toLowerCase() === offerName.toLowerCase()
      );
      if (byName) {
        resolvedSlug = byName.identity.slug;
      }
    }

    // Validate optional sourceUrl with strict HTTPS / no-credentials / no-private-IP validator
    let cleanSourceUrl: string | null = null;
    if (sourceUrl && sourceUrl.length > 0) {
      if (!isSafeExternalHttpsUrl(sourceUrl, { rejectTrackingParams: false })) {
        res.status(400).json({
          error:
            'Source URL must be a valid public https:// URL without credentials, IP literals, localhost, or URL shorteners.',
        });
        return;
      }
      cleanSourceUrl = sourceUrl;
    }

    const existing = readReportsSafe(reportsPath);
    const todayPrefix = new Date().toISOString().slice(0, 10);

    // Daily global cap check
    const todayCount = existing.filter((r) => (r.createdAt ?? '').startsWith(todayPrefix)).length;
    if (todayCount >= DAILY_GLOBAL_REPORTS_CAP) {
      res.status(429).json({
        error: 'Daily report queue capacity reached. Please open a GitHub issue instead.',
      });
      return;
    }

    const normalizedReportType: OutdatedReport['reportType'] =
      reportType === 'pricing_change'
        ? 'outdated_limit'
        : reportType === 'card_required_change'
        ? 'card_changed'
        : reportType === 'expired_offer'
        ? 'other'
        : reportType;

    // Content deduplication check
    const normalizedDetails = details.toLowerCase();
    const normalizedName = offerName.toLowerCase();
    const isDuplicate = existing.some(
      (r) =>
        r.reportType === normalizedReportType &&
        r.offerName.toLowerCase() === normalizedName &&
        r.details.toLowerCase() === normalizedDetails
    );
    if (isDuplicate) {
      res.status(409).json({ error: 'An identical report is already in the verification queue.' });
      return;
    }

    const report: OutdatedReport = {
      id: `rep_${crypto.randomBytes(8).toString('hex')}`,
      offerSlug: resolvedSlug,
      offerName,
      reportType: normalizedReportType,
      details,
      sourceUrl: cleanSourceUrl,
      createdAt: new Date().toISOString(),
    };

    try {
      existing.unshift(report);
      writeReportsAtomic(reportsPath, existing.slice(0, 500));
    } catch {
      res.status(503).json({ error: 'Unable to persist report at this time.' });
      return;
    }

    res.status(201).json({ status: 'queued', report });
  });

  // Safe Outbound Redirect Handler (/go/:slug)
  app.get('/go/:slug', goRedirectLimiter, (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    const slug = req.params.slug;
    if (!slug || !/^[a-z0-9-]{1,120}$/.test(slug)) {
      res.status(404).json({ error: 'Resource link not found' });
      return;
    }

    // Reject unknown query keys on /go/:slug
    const queryKeys = Object.keys(req.query);
    if (queryKeys.some((k) => k !== 'target')) {
      res.status(400).json({ error: 'Unsupported query parameter on redirect route' });
      return;
    }

    const rawTarget = req.query.target;
    const targetKind = rawTarget === undefined ? 'official' : String(rawTarget);
    if (!['official', 'signup', 'docs', 'pricing'].includes(targetKind)) {
      res.status(400).json({ error: 'Invalid redirect target kind' });
      return;
    }

    const offer = Map.prototype.get.call(offerBySlug, slug) as Offer | undefined;
    if (!offer) {
      res.status(404).json({ error: 'Resource link not found' });
      return;
    }

    let destination: string | null = offer.links.official;
    if (targetKind === 'signup') destination = offer.links.signup ?? offer.links.official;
    else if (targetKind === 'docs') destination = offer.links.documentation ?? offer.links.official;
    else if (targetKind === 'pricing') destination = offer.links.pricing ?? offer.links.official;

    if (!isSafeRedirectDestination(destination, offer)) {
      res.status(404).json({ error: 'Destination link unavailable' });
      return;
    }

    res.redirect(302, destination!);
  });

  // Cached robots.txt, llms.txt & sitemap.xml using validated SITE_URL (never untrusted Host header)
  app.get('/robots.txt', (req, res) => {
    const effectiveOrigin = resolveRequestSiteUrl(req);
    sendCompressedPayload(req, res, 'text/plain; charset=utf-8', getRobotsTxt(effectiveOrigin), {
      cacheControl: 'public, max-age=3600',
    });
  });

  app.get('/llms.txt', (req, res) => {
    const effectiveOrigin = resolveRequestSiteUrl(req);
    sendCompressedPayload(req, res, 'text/plain; charset=utf-8', getLlmsTxt(effectiveOrigin), {
      cacheControl: 'public, max-age=3600',
    });
  });

  app.get('/llms-full.txt', (req, res) => {
    const effectiveOrigin = resolveRequestSiteUrl(req);
    sendCompressedPayload(req, res, 'text/plain; charset=utf-8', getLlmsFullTxt(effectiveOrigin), {
      cacheControl: 'public, max-age=3600',
    });
  });

  app.get('/.well-known/ai-catalog.json', (req, res) => {
    const effectiveOrigin = resolveRequestSiteUrl(req);
    sendCompressedPayload(
      req,
      res,
      'application/json; charset=utf-8',
      getAiCatalogJson(effectiveOrigin),
      { cacheControl: 'public, max-age=3600' }
    );
  });

  app.get('/.well-known/ard.json', (req, res) => {
    const effectiveOrigin = resolveRequestSiteUrl(req);
    // CORS is required for agent/registry consumers to read the manifest cross-origin.
    res.setHeader('Access-Control-Allow-Origin', '*');
    sendCompressedPayload(
      req,
      res,
      'application/json; charset=utf-8',
      getArdManifestJson(effectiveOrigin),
      { cacheControl: 'public, max-age=3600' }
    );
  });

  app.get('/sitemap.xml', (req, res) => {
    const effectiveOrigin = resolveRequestSiteUrl(req);
    sendCompressedPayload(req, res, 'application/xml; charset=utf-8', getSitemapXml(effectiveOrigin), {
      cacheControl: 'public, max-age=3600',
    });
  });

  // Serve /.well-known/security.txt
  app.get('/.well-known/security.txt', (_req, res) => {
    const secTxtPath = path.join(rootDir, 'public', '.well-known', 'security.txt');
    if (fs.existsSync(secTxtPath)) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.type('text/plain; charset=utf-8').send(fs.readFileSync(secTxtPath, 'utf-8'));
      return;
    }
    res.status(404).type('text/plain; charset=utf-8').send('Not found');
  });

  // Unknown /api/* routes return 404 JSON
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Serve /logos and /fonts with long-lived immutable cache headers in both dev and prod
  const publicLogosPath = path.join(rootDir, 'public', 'logos');
  if (fs.existsSync(publicLogosPath)) {
    app.use(
      '/logos',
      express.static(publicLogosPath, {
        dotfiles: 'ignore',
        index: false,
        redirect: false,
        maxAge: '365d',
        immutable: true,
      }),
      (_req, res) => {
        res.status(404).type('text/plain; charset=utf-8').send('Logo not found');
      }
    );
  }

  const publicFontsPath = path.join(rootDir, 'public', 'fonts');
  if (fs.existsSync(publicFontsPath)) {
    app.use(
      '/fonts',
      express.static(publicFontsPath, {
        dotfiles: 'ignore',
        index: false,
        redirect: false,
        maxAge: '365d',
        immutable: true,
      }),
      (_req, res) => {
        res.status(404).type('text/plain; charset=utf-8').send('Font not found');
      }
    );
  }

  // Production static asset & SPA route handler
  if (isProd) {
    // dist/index.html is the untemplated Vite shell: same title as /, no H1,
    // no canonical, no robots meta. Never expose it as an indexable page.
    app.get('/index.html', (_req, res) => {
      res.redirect(301, '/');
    });

    const distPath = path.join(rootDir, 'dist');
    const assetsPath = path.join(distPath, 'assets');

    if (fs.existsSync(assetsPath)) {
      const resolvedAssetsRoot = path.resolve(assetsPath);
      // Serve precompressed .br / .gz assets when available
      app.use('/assets', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }
        const relPath = req.path.replace(/^\/+/, '');
        if (!relPath || relPath.includes('..') || relPath.includes('\0')) {
          next();
          return;
        }
        const origFile = path.resolve(resolvedAssetsRoot, relPath);
        if (!origFile.startsWith(`${resolvedAssetsRoot}${path.sep}`)) {
          next();
          return;
        }
        const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
        res.setHeader('Vary', 'Accept-Encoding');

        const ext = path.extname(relPath).toLowerCase();
        const mimeMap: Record<string, string> = {
          '.js': 'application/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.svg': 'image/svg+xml; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
        };
        const contentType = mimeMap[ext];
        if (!contentType) {
          next();
          return;
        }

        if (/\bbr\b/.test(acceptEncoding) && fs.existsSync(`${origFile}.br`)) {
          res.setHeader('Content-Type', contentType);
          res.setHeader('Content-Encoding', 'br');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.sendFile(`${origFile}.br`);
          return;
        }
        if (/\bgzip\b/.test(acceptEncoding) && fs.existsSync(`${origFile}.gz`)) {
          res.setHeader('Content-Type', contentType);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.sendFile(`${origFile}.gz`);
          return;
        }
        next();
      });

      app.use(
        '/assets',
        express.static(assetsPath, {
          dotfiles: 'ignore',
          index: false,
          redirect: false,
          maxAge: '365d',
          immutable: true,
        }),
        (_req, res) => {
          res.status(404).type('text/plain; charset=utf-8').send('Asset not found');
        }
      );
    }

    if (fs.existsSync(distPath)) {
      app.use(
        express.static(distPath, {
          dotfiles: 'ignore',
          index: false,
          redirect: false,
          maxAge: '1h',
        })
      );
    }

    const indexHtmlPath = path.join(distPath, 'index.html');
    const cachedTemplateHtml = fs.existsSync(indexHtmlPath)
      ? fs.readFileSync(indexHtmlPath, 'utf-8')
      : '<!doctype html><html lang="en"><head><title>FreeStack</title><meta name="description" content="" /><meta property="og:title" content="" /><meta property="og:description" content="" /></head><body><div id="root"></div></body></html>';

    // Load build-time pre-rendered Home React SSR tree + supplementary SEO context once at boot
    // so Hero <h1> and LCP <p> paint immediately in initial HTML without runtime .tsx imports.
    let cachedHomeSsrBody: string | null = options.homeSsrBody?.trim() || null;
    const homeSsrCandidates = [
      path.join(distPath, 'home-ssr.html'),
      path.join(rootDir, 'src', 'lib', 'server', 'homeSsrBody.html'),
    ];
    for (const candidatePath of homeSsrCandidates) {
      if (!cachedHomeSsrBody && fs.existsSync(candidatePath)) {
        const rawSsr = fs.readFileSync(candidatePath, 'utf-8').trim();
        if (rawSsr.length > 0) {
          cachedHomeSsrBody = rawSsr;
          break;
        }
      }
    }
    const cachedHomeSsrAside = buildHomeSsrAsideHtml({
      categories,
      offers: catalogIndex.fullOffers,
    });

    interface CachedHtmlEntry {
      status: number;
      cacheControl: string;
      etag: string;
      csp: string;
      rawBuf: Buffer;
      brBuf: Buffer | null;
      gzBuf: Buffer | null;
    }

    const htmlResponseCache = new Map<string, CachedHtmlEntry>();
    const MAX_HTML_CACHE_ENTRIES = 500;
    const HOME_FONT_PRELOAD_LINK =
      '</fonts/plus-jakarta-sans-latin-wght-normal.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin, </fonts/inter-latin-wght-normal.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin';

    const buildAndCompressHtmlEntry = (
      pathname: string,
      hasQuery: boolean,
      effectiveOrigin: string
    ): CachedHtmlEntry => {
      const meta = resolveRouteMeta(
        pathname,
        hasQuery,
        effectiveOrigin,
        offerBySlug,
        categoryBySlug,
        catalogIndex.fullOffers
      );

      // Inline the route's own data so the client's first render paints real content instead
      // of a skeleton, which is what produced the offer/category layout shift. Only emitted
      // for query-less URLs: the payload is keyed to the client's default query string, and
      // those are the only URLs served from the cache and linked canonically.
      let routeDataJson: string | null = null;
      if (!hasQuery) {
        const bootstrap = buildRouteBootstrap({ pathname, offerBySlug, catalogIndex });
        if (bootstrap) routeDataJson = serializeRouteBootstrap(bootstrap);
      }

      // Crawlable page window: the same relevance-ordered slice the client renders for
      // this page number, so the SSR `<a href>` list and the visible grid agree.
      let pageOffers: Offer[] | undefined;
      if (!hasQuery) {
        const categoryLocation = parseCategoryPagePath(pathname);
        if (categoryLocation && categoryBySlug.has(categoryLocation.slug as CategorySlug)) {
          const window = runOffersListQuery(catalogIndex, {
            queryString: `category=${categoryLocation.slug}&sort=relevance`,
            limit: LIST_PAGE_SIZE,
            offset: (Math.max(1, categoryLocation.page) - 1) * LIST_PAGE_SIZE,
          });
          if (window) pageOffers = window.items;
        } else if (pathname.startsWith('/collections/')) {
          const colSlug = pathname.slice('/collections/'.length).replace(/\/+$/, '');
          const col = getSeoCollectionBySlug(colSlug);
          if (col) {
            const window = runOffersListQuery(catalogIndex, {
              queryString: col.apiQueryString,
              limit: 24,
              offset: 0,
            });
            if (window) pageOffers = window.items;
          }
        }
      }

      const isHomeRoute = pathname === '/' || pathname === '';
      let renderedHtml: string;
      if (isHomeRoute && cachedHomeSsrBody) {
        renderedHtml = injectHtmlMeta(cachedTemplateHtml, meta, cachedHomeSsrBody, {
          isHomeSsr: true,
          ssrAsideHtml: cachedHomeSsrAside,
          ...(routeDataJson ? { routeDataJson } : {}),
        });
      } else {
        const ssrSnapshot = buildRouteSsrSnapshot({
          pathname,
          categories,
          offers: catalogIndex.fullOffers,
          offerBySlug,
          categoryBySlug,
          categoryCounts: catalogIndex.categoryCounts,
          ...(pageOffers ? { pageOffers } : {}),
        });
        renderedHtml = injectHtmlMeta(cachedTemplateHtml, meta, ssrSnapshot, {
          ...(routeDataJson ? { routeDataJson } : {}),
        });
      }
      const rawBuf = Buffer.from(renderedHtml, 'utf-8');
      const inlineHashes = extractInlineCspHashes(renderedHtml);
      const csp = buildContentSecurityPolicy({
        isProduction: isProd,
        denyFraming,
        scriptHashes: inlineHashes.scriptHashes,
        styleHashes: inlineHashes.styleHashes,
      });
      const etag = `W/"${crypto.createHash('sha1').update(rawBuf).digest('hex').slice(0, 20)}"`;
      const isEdgeCacheable =
        meta.status === 200 && meta.robots === 'index, follow' && !hasQuery;
      const cacheControl = isEdgeCacheable
        ? 'public, max-age=60, s-maxage=300, stale-while-revalidate=86400'
        : 'no-cache';

      const brBuf =
        rawBuf.byteLength >= 512
          ? zlib.brotliCompressSync(rawBuf, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
            })
          : null;
      const gzBuf =
        rawBuf.byteLength >= 512 ? zlib.gzipSync(rawBuf, { level: 6 }) : null;

      return {
        status: meta.status,
        cacheControl,
        etag,
        csp,
        rawBuf,
        brBuf,
        gzBuf,
      };
    };

    const getCachedHtmlEntry = (pathname: string, effectiveOrigin: string): CachedHtmlEntry => {
      const normalizedPath = pathname === '' ? '/' : pathname;
      const cacheKey = `${effectiveOrigin}|${normalizedPath}`;
      const existing = htmlResponseCache.get(cacheKey);
      if (existing) {
        return existing;
      }
      const entry = buildAndCompressHtmlEntry(normalizedPath, false, effectiveOrigin);
      if (entry.status === 200) {
        if (htmlResponseCache.size >= MAX_HTML_CACHE_ENTRIES) {
          const oldestKey = htmlResponseCache.keys().next().value;
          if (oldestKey) htmlResponseCache.delete(oldestKey);
        }
        htmlResponseCache.set(cacheKey, entry);
      }
      return entry;
    };

    // Pre-warm Home HTML + precompressed buffers at startup so the first request pays 0ms compute
    getCachedHtmlEntry('/', siteUrl);
    if (!explicitSiteUrl && siteUrl !== 'https://freestack.ai.studio') {
      getCachedHtmlEntry('/', 'https://freestack.ai.studio');
    }

    app.get('*', (req, res) => {
      // Duplicate-URL guard: page routes are canonical WITHOUT a trailing slash, so
      // `/offer/x/` and `/explore/` must 301 rather than serve a second indexable copy.
      if (req.path.length > 1 && req.path.endsWith('/')) {
        const search = req.originalUrl.slice(req.path.length);
        res.redirect(301, `${req.path.replace(/\/+$/, '')}${search}`);
        return;
      }

      // `/page/1` duplicates the category hub, which is the page-1 canonical.
      const pageOneMatch = /^(\/category\/[a-z0-9-]{1,80})\/page\/1$/.exec(req.path);
      if (pageOneMatch) {
        const search = req.originalUrl.slice(req.path.length);
        res.redirect(301, `${pageOneMatch[1]}${search}`);
        return;
      }

      const hasQuery = Object.keys(req.query).length > 0;
      const effectiveOrigin = resolveRequestSiteUrl(req);
      const entry = hasQuery
        ? buildAndCompressHtmlEntry(req.path, true, effectiveOrigin)
        : getCachedHtmlEntry(req.path, effectiveOrigin);

      if (req.path === '/' || req.path === '') {
        res.setHeader('Link', HOME_FONT_PRELOAD_LINK);
      }
      res.setHeader('Cache-Control', entry.cacheControl);
      res.setHeader('ETag', entry.etag);
      res.setHeader('Content-Security-Policy', entry.csp);
      res.setHeader('Vary', 'Accept-Encoding');

      const ifNoneMatch = req.headers['if-none-match'];
      if (ifNoneMatch && ifNoneMatch.includes(entry.etag) && entry.status === 200) {
        res.status(304).end();
        return;
      }

      res.status(entry.status).setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
      if (entry.brBuf && /\bbr\b/.test(acceptEncoding)) {
        res.setHeader('Content-Encoding', 'br');
        res.send(entry.brBuf);
        return;
      }
      if (entry.gzBuf && /\bgzip\b/.test(acceptEncoding)) {
        res.setHeader('Content-Encoding', 'gzip');
        res.send(entry.gzBuf);
        return;
      }

      res.send(entry.rawBuf);
    });
  }

  // Central error handler: generic JSON, no stack traces or internal paths leaked
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (
      err &&
      typeof err === 'object' &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.too.large'
    ) {
      res.status(413).json({ error: 'Request payload too large (max 8kb).' });
      return;
    }
    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({ error: 'Malformed JSON in request body.' });
      return;
    }
    res.status(500).json({ error: 'Internal server error' });
  });

  return {
    app,
    siteUrl,
    resolveRequestSiteUrl,
    offerBySlug,
    categoryBySlug,
    catalogIndex,
    get qualityReport() {
      return getQualityReport();
    },
  };
}
