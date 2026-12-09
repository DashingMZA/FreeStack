import type { Category, Offer } from '../../types/resource.ts';
import {
  escapeHtmlAttr,
  escapeHtmlText,
  safeJsonLdSerialize,
} from './securityUtils.ts';
import { EDITORIAL_POLICY } from '../verification/editorialPolicy.ts';
import {
  categoryPageCount,
  categoryPagePath,
  parseCategoryPagePath,
} from '../data/pagination.ts';

export interface RouteMetaResult {
  status: 200 | 404;
  title: string;
  description: string;
  canonicalUrl: string;
  robots: 'index, follow' | 'noindex, follow';
  jsonLd: Record<string, unknown> | null;
  /** `<link rel="prev">` target for paginated collection pages. */
  prevUrl?: string;
  /** `<link rel="next">` target for paginated collection pages. */
  nextUrl?: string;
}

const STATIC_ROUTES: Record<string, { title: string; description: string; noindex?: boolean }> = {
  '/': {
    title: 'FreeStack — Free Developer Tools, AI Models, MCP & APIs',
    description:
      'Discover 7,800+ free AI models, MCP servers, APIs, cloud tiers, courses, and student packs with clear limits and payment card rules.',
  },
  '/explore': {
    title: 'Explore Free Developer Tools, AI & APIs — FreeStack',
    description:
      'Filter and compare 7,800+ free AI models, MCP servers, APIs, cloud hosting, databases, and dev tools by card rules and pricing model.',
  },
  '/search': {
    title: 'Search Free Developer Resources — FreeStack',
    description:
      'Search the FreeStack catalog of verified free AI models, MCP servers, APIs, cloud tiers, databases, courses, and student developer packs.',
    noindex: true,
  },
  '/categories': {
    title: 'All 11 Free Developer Tool Categories — FreeStack',
    description:
      'Browse all 11 verified categories in FreeStack, from AI models, MCP servers, and APIs to cloud hosting, databases, security, and student packs.',
  },
  '/learning': {
    title: 'Free Coding Courses, Books & Roadmaps — FreeStack',
    description:
      'Curated free computer science lectures, interactive web curriculums, technical e-books, interview practice, and roadmaps with zero paywalls.',
  },
  '/students': {
    title: 'Free Student Developer Packs & Credits — FreeStack',
    description:
      'Verified free cloud credits, pro IDEs, design tools, domains, and AI plans for students, clearly labeled by Student ID and .edu requirements.',
  },
  '/saved': {
    title: 'Saved Free Developer Stack — FreeStack',
    description:
      'Review your locally saved free developer tools, AI models, APIs, cloud tiers, and learning guides stored privately in your browser.',
    noindex: true,
  },
  '/about': {
    title: 'About FreeStack & Verification Policy — FreeStack',
    description:
      'Learn how FreeStack reviews 7,800+ free developer tools, usage quotas, payment card rules, and official HTTPS documentation sources.',
  },
  '/privacy': {
    title: 'Privacy Policy (GDPR, CCPA & DPDP) — FreeStack',
    description:
      'Read FreeStack privacy practices, local-first zero-account storage architecture, and data protection rights under GDPR, CCPA, and India DPDP.',
  },
  '/privacy-requests': {
    title: 'Privacy Requests & Data Controls — FreeStack',
    description:
      'Inspect, export, or erase local FreeStack browser preferences and saved bookmarks anytime with full local-first privacy controls.',
  },
  '/terms': {
    title: 'Terms of Service & Disclaimers — FreeStack',
    description:
      'Read FreeStack AGPL-3.0 terms of use, independent directory disclaimers, third-party trademark notices, and quota verification notes.',
  },
  '/design-system': {
    title: 'FreeStack UI Design System & Tokens — FreeStack',
    description:
      'Explore the color tokens, typography scale, accessible focus styles, and tactile card primitives powering the FreeStack directory.',
    // Internal style reference: real page but thin prose, so it must not compete in the index.
    noindex: true,
  },
};

/**
 * schema.org `applicationCategory` only accepts a fixed vocabulary; the internal
 * category slugs are not valid values (they previously produced an invalid
 * SoftwareApplication node). Map each catalog category to the closest accepted term.
 */
const SCHEMA_APPLICATION_CATEGORY: Record<string, string> = {
  'ai-ml': 'DeveloperApplication',
  mcp: 'DeveloperApplication',
  'cloud-hosting': 'DeveloperApplication',
  'developer-tools': 'DeveloperApplication',
  'databases-backend': 'DeveloperApplication',
  'apis-integrations': 'DeveloperApplication',
  'security-networking': 'SecurityApplication',
  'design-creative': 'DesignApplication',
  learning: 'EducationalApplication',
  'student-benefits': 'EducationalApplication',
  'productivity-collaboration': 'BusinessApplication',
};

function clampText(input: string, maxLen: number): string {
  const clean = input.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  const base = lastSpace > Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${base.replace(/[.,;:\-–—]+$/, '').trimEnd()}…`;
}

function buildClampedTitle(prefix: string, suffix: string, maxLen = 60): string {
  const full = `${prefix}${suffix}`;
  if (full.length <= maxLen) return full;
  const available = Math.max(12, maxLen - suffix.length);
  return `${clampText(prefix, available)}${suffix}`;
}

/**
 * Builds an offer title in <= 60 chars without ever cutting mid-phrase.
 * Order: full name + richest fitting suffix, full name alone, name without a
 * trailing parenthetical + suffix, that base alone, then the untouched name.
 * Never appends "Free Limits" to a name that already says "Free".
 */
function buildOfferTitle(name: string): string {
  const clean = name.replace(/\s+/g, ' ').trim();
  const alreadyFree = /\bFree\b/i.test(clean);
  const suffixes = alreadyFree
    ? [' — Limits & Card Rules | FreeStack', ' — Limits | FreeStack', ' | FreeStack']
    : [
        ' — Free Limits & Card Rules | FreeStack',
        ' — Free Tier Limits | FreeStack',
        ' — Free Limits | FreeStack',
        ' | FreeStack',
      ];
  const shortest = suffixes[suffixes.length - 1];

  if (clean.length + shortest.length <= 60) {
    for (const suffix of suffixes) {
      if (clean.length + suffix.length <= 60) return `${clean}${suffix}`;
    }
  }
  if (clean.length <= 60) return clean;

  const parenIdx = clean.indexOf(' (');
  if (parenIdx >= 3) {
    const prefix = clean.slice(0, parenIdx).trim();
    const closing = clean.lastIndexOf(')');
    const inner = closing > parenIdx ? clean.slice(parenIdx + 2, closing) : '';
    const words = inner.split(/\s+/).filter(Boolean);
    // Keep the tail of the parenthetical: it usually carries the distinguishing
    // detail (e.g. "S3 Object Storage" vs "S3 Cloud Storage") that a bare prefix
    // would drop, producing duplicate titles for distinct offers.
    for (let keep = Math.min(3, words.length); keep > 0; keep--) {
      const base = `${prefix} (${words.slice(-keep).join(' ')})`;
      for (const suffix of suffixes) {
        if (base.length + suffix.length <= 60) return `${base}${suffix}`;
      }
    }
    for (const suffix of suffixes) {
      if (prefix.length + suffix.length <= 60) return `${prefix}${suffix}`;
    }
    if (prefix.length <= 60) return prefix;
  }

  return clean;
}

export function resolveRouteMeta(
  pathname: string,
  hasQueryParams: boolean,
  siteUrl: string,
  offerBySlug: Map<string, Offer>,
  categoryBySlug: Map<string, Category>,
  offers?: Offer[]
): RouteMetaResult {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '');
  const normalizedPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');

  if (Object.prototype.hasOwnProperty.call(STATIC_ROUTES, normalizedPath)) {
    const spec = STATIC_ROUTES[normalizedPath];
    const shouldNoIndex = Boolean(spec.noindex) || (normalizedPath === '/explore' && hasQueryParams);
    return {
      status: 200,
      title: spec.title,
      description: spec.description,
      canonicalUrl: `${cleanSiteUrl}${normalizedPath}`,
      robots: shouldNoIndex ? 'noindex, follow' : 'index, follow',
      jsonLd:
        normalizedPath === '/'
          ? {
              '@context': 'https://schema.org',
              '@graph': [
                {
                  '@type': 'WebSite',
                  name: 'FreeStack',
                  url: `${cleanSiteUrl}/`,
                  description: spec.description,
                },
                {
                  '@type': 'Organization',
                  name: 'FreeStack',
                  url: `${cleanSiteUrl}/`,
                  logo: `${cleanSiteUrl}/og-image.png`,
                },
              ],
            }
          : normalizedPath === '/about'
            ? {
                '@context': 'https://schema.org',
                '@type': 'WebPage',
                name: spec.title,
                url: `${cleanSiteUrl}/about`,
                dateModified: EDITORIAL_POLICY.lastReviewed,
                author: {
                  '@type': 'Person',
                  name: EDITORIAL_POLICY.editor.name,
                  url: EDITORIAL_POLICY.editor.profileUrl,
                },
                about: { '@type': 'Organization', name: 'FreeStack' },
              }
            : null,
    };
  }

  const categoryLocation = parseCategoryPagePath(normalizedPath);
  if (categoryLocation) {
    const cat = Map.prototype.get.call(categoryBySlug, categoryLocation.slug) as Category | undefined;
    if (cat) {
      const itemCount =
        offers?.filter((o) => o.classification.category === cat.slug).length ?? 0;
      const totalPages = categoryPageCount(itemCount);
      if (categoryLocation.page <= totalPages) {
        const page = categoryLocation.page;
        const canonicalUrl = `${cleanSiteUrl}${categoryPagePath(cat.slug, page)}`;
        const categorySuffix =
          cat.name.length <= 16
            ? ' — Free Developer Tools | FreeStack'
            : ' — Free Tools | FreeStack';
        const title =
          page <= 1
            ? buildClampedTitle(cat.name, categorySuffix, 60)
            : buildClampedTitle(`${cat.name} — Page ${page}`, ' of Free Tools | FreeStack', 60);
        const description = clampText(
          page <= 1
            ? `${cat.description} Compare verified free ${cat.name.toLowerCase()} quotas, card rules, and official sources on FreeStack.`
            : `${cat.description} Page ${page} of ${totalPages} listing verified free ${cat.name.toLowerCase()} tools, quotas, card rules, and official sources on FreeStack.`,
          156
        );
        const breadcrumb: Array<Record<string, unknown>> = [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${cleanSiteUrl}/` },
          {
            '@type': 'ListItem',
            position: 2,
            name: 'All Categories',
            item: `${cleanSiteUrl}/categories`,
          },
          {
            '@type': 'ListItem',
            position: 3,
            name: page <= 1 ? cat.name : `${cat.name} — Page 1`,
            item: `${cleanSiteUrl}${categoryPagePath(cat.slug, 1)}`,
          },
        ];
        if (page > 1) {
          breadcrumb.push({
            '@type': 'ListItem',
            position: 4,
            name: `${cat.name} — Page ${page}`,
            item: canonicalUrl,
          });
        }
        return {
          status: 200,
          title,
          description,
          canonicalUrl,
          robots: hasQueryParams ? 'noindex, follow' : 'index, follow',
          ...(page > 1 ? { prevUrl: `${cleanSiteUrl}${categoryPagePath(cat.slug, page - 1)}` } : {}),
          ...(page < totalPages
            ? { nextUrl: `${cleanSiteUrl}${categoryPagePath(cat.slug, page + 1)}` }
            : {}),
          jsonLd: {
            '@context': 'https://schema.org',
            '@graph': [
              {
                '@type': 'CollectionPage',
                name: page <= 1 ? `${cat.name} — FreeStack` : `${cat.name} — Page ${page} — FreeStack`,
                description,
                url: canonicalUrl,
                numberOfItems: itemCount,
              },
              { '@type': 'BreadcrumbList', itemListElement: breadcrumb },
            ],
          },
        };
      }
    }
  }

  if (normalizedPath.startsWith('/offer/')) {
    const slug = normalizedPath.slice('/offer/'.length);
    if (/^[a-z0-9-]{1,120}$/.test(slug)) {
      const offer = Map.prototype.get.call(offerBySlug, slug) as Offer | undefined;
      if (offer) {
        const canonicalUrl = `${cleanSiteUrl}/offer/${encodeURIComponent(offer.identity.slug)}`;
        const title = buildOfferTitle(offer.identity.name);
        const offerCategory = categoryBySlug.get(offer.classification.category);
        const candidateDate = offer.verification.last_verified_at ?? offer.metadata.updated_at;
        const lastVerified = /^\d{4}-\d{2}-\d{2}$/.test(candidateDate ?? '')
          ? candidateDate
          : undefined;
        const rawDesc = offer.description.trim();
        const enrichedDesc =
          rawDesc.length < 75
            ? `${rawDesc.replace(/\.$/, '')}. Compare verified free limits, payment card rules, and official docs on FreeStack.`
            : rawDesc;
        const description = clampText(enrichedDesc, 156);
        return {
          status: 200,
          title,
          description,
          canonicalUrl,
          robots: hasQueryParams ? 'noindex, follow' : 'index, follow',
          jsonLd: {
            '@context': 'https://schema.org',
            '@graph': [
              {
                '@type': 'SoftwareApplication',
                name: offer.identity.name,
                applicationCategory:
                  SCHEMA_APPLICATION_CATEGORY[offer.classification.category] ??
                  'DeveloperApplication',
                operatingSystem: 'Web, Cross-platform',
                description,
                url: canonicalUrl,
                author: {
                  '@type': 'Organization',
                  name: offer.identity.provider,
                },
                offers: {
                  '@type': 'Offer',
                  price: '0',
                  priceCurrency: 'USD',
                  availability: 'https://schema.org/InStock',
                  url: canonicalUrl,
                },
                ...(lastVerified ? { dateModified: lastVerified } : {}),
              },
              {
                '@type': 'BreadcrumbList',
                itemListElement: [
                  { '@type': 'ListItem', position: 1, name: 'Home', item: `${cleanSiteUrl}/` },
                  {
                    '@type': 'ListItem',
                    position: 2,
                    name: offerCategory?.name ?? 'All Categories',
                    item: offerCategory
                      ? `${cleanSiteUrl}/category/${encodeURIComponent(offerCategory.slug)}`
                      : `${cleanSiteUrl}/categories`,
                  },
                  {
                    '@type': 'ListItem',
                    position: 3,
                    name: offer.identity.name,
                    item: canonicalUrl,
                  },
                ],
              },
            ],
          },
        };
      }
    }
  }

  return {
    status: 404,
    title: 'Page Not Found (404) — FreeStack',
    description:
      'The requested page or resource could not be found in the FreeStack catalog of verified free developer tools and learning materials.',
    canonicalUrl: '',
    robots: 'noindex, follow',
    jsonLd: null,
  };
}

export interface InjectHtmlMetaOptions {
  isHomeSsr?: boolean;
  ssrAsideHtml?: string;
  /** Serialized route bootstrap JSON, embedded so the client's first render has data. */
  routeDataJson?: string;
}

export function injectHtmlMeta(
  rawHtml: string,
  meta: RouteMetaResult,
  ssrBodyHtml?: string,
  options?: InjectHtmlMetaOptions
): string {
  const safeTitle = escapeHtmlText(meta.title);
  const safeTitleAttr = escapeHtmlAttr(meta.title);
  const safeDescAttr = escapeHtmlAttr(meta.description);
  const safeCanonicalAttr = escapeHtmlAttr(meta.canonicalUrl);
  const safeRobotsAttr = escapeHtmlAttr(meta.robots);
  const canonicalOrigin = meta.canonicalUrl
    ? new URL(meta.canonicalUrl).origin
    : 'https://freestack.ai.studio';
  const safeOgImageAttr = escapeHtmlAttr(`${canonicalOrigin}/og-image.png`);

  let html = rawHtml
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${safeTitle}</title>`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="description" content="${safeDescAttr}" />`
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:title" content="${safeTitleAttr}" />`
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:description" content="${safeDescAttr}" />`
    )
    .replace(
      /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:image" content="${safeOgImageAttr}" />`
    )
    .replace(
      /<meta\s+property="og:image:alt"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:image:alt" content="${safeTitleAttr}" />`
    )
    .replace(
      /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:title" content="${safeTitleAttr}" />`
    )
    .replace(
      /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:description" content="${safeDescAttr}" />`
    )
    .replace(
      /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:image" content="${safeOgImageAttr}" />`
    )
    .replace(
      /<meta\s+name="twitter:image:alt"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:image:alt" content="${safeTitleAttr}" />`
    );

  const extraTags = [`<meta name="robots" content="${safeRobotsAttr}" />`];

  // Primary ARD discovery: the manifest is also served at /.well-known/ard.json.
  if (!/rel="ard"/i.test(html)) {
    extraTags.push('<link rel="ard" href="/.well-known/ard.json" />');
  }

  if (meta.canonicalUrl) {
    extraTags.unshift(`<link rel="canonical" href="${safeCanonicalAttr}" />`);
    extraTags.push(`<meta property="og:url" content="${safeCanonicalAttr}" />`);
  }

  // Paginated collections advertise their neighbours so crawlers can walk the sequence.
  if (meta.prevUrl) {
    extraTags.push(`<link rel="prev" href="${escapeHtmlAttr(meta.prevUrl)}" />`);
  }
  if (meta.nextUrl) {
    extraTags.push(`<link rel="next" href="${escapeHtmlAttr(meta.nextUrl)}" />`);
  }

  if (!/property="og:site_name"/i.test(html)) {
    extraTags.push(`<meta property="og:site_name" content="FreeStack" />`);
  }
  if (!/property="og:image"/i.test(html)) {
    extraTags.push(`<meta property="og:image" content="${safeOgImageAttr}" />`);
    extraTags.push(`<meta property="og:image:width" content="1200" />`);
    extraTags.push(`<meta property="og:image:height" content="630" />`);
    extraTags.push(`<meta property="og:image:alt" content="${safeTitleAttr}" />`);
  }
  if (!/name="twitter:card"/i.test(html)) {
    extraTags.push(`<meta name="twitter:card" content="summary_large_image" />`);
  }
  if (!/name="twitter:title"/i.test(html)) {
    extraTags.push(`<meta name="twitter:title" content="${safeTitleAttr}" />`);
  }
  if (!/name="twitter:description"/i.test(html)) {
    extraTags.push(`<meta name="twitter:description" content="${safeDescAttr}" />`);
  }
  if (!/name="twitter:image"/i.test(html)) {
    extraTags.push(`<meta name="twitter:image" content="${safeOgImageAttr}" />`);
    extraTags.push(`<meta name="twitter:image:alt" content="${safeTitleAttr}" />`);
  }

  if (meta.jsonLd) {
    extraTags.push(
      `<script type="application/ld+json">${safeJsonLdSerialize(meta.jsonLd)}</script>`
    );
  }

  html = html.replace('</head>', () => `  ${extraTags.join('\n    ')}\n  </head>`);

  if (ssrBodyHtml) {
    const rootReplacement = options?.isHomeSsr
      ? `<div id="root" data-freestack-home-ssr="true">${ssrBodyHtml}</div>${options.ssrAsideHtml ?? ''}`
      : `<div id="root">${ssrBodyHtml}</div>`;
    html = html.replace('<div id="root"></div>', () => rootReplacement);
  }

  if (options?.routeDataJson) {
    // Inserted before the deferred module bundle, so the payload is parsed before React mounts.
    html = html.replace(
      '</body>',
      () =>
        `  <script type="application/json" id="freestack-route-data">${options.routeDataJson}</script>\n</body>`
    );
  }

  return html;
}
