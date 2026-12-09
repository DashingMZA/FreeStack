import type { CategorySlug, Offer } from '../../types/resource.ts';
import { LIST_PAGE_SIZE, categoryPageCount, parseCategoryPagePath } from '../data/pagination.ts';
import type { OfferCatalogIndex } from './offerCatalogIndex.ts';
import {
  parseOffersQuery,
  toOffersApiPayload,
  type OffersApiPayload,
} from './offersQueryParams.ts';
import { safeJsonLdSerialize } from './securityUtils.ts';
import { getSeoCollectionBySlug } from '../seo/collections.ts';

const DEFAULT_INFINITE_PAGE_SIZE = 24;
const OFFER_SLUG_RE = /^[a-z0-9-]{1,120}$/;

export type ServerRouteBootstrapPayload =
  | {
      type: 'offer-detail';
      path: string;
      data: { offer: Offer; related: Offer[] };
    }
  | {
      type: 'offers-list';
      path: string;
      queryString: string;
      firstPageKey: string;
      data: OffersApiPayload;
    };

export interface RunOffersListQueryParams {
  queryString: string;
  limit: number;
  offset?: number;
  includeFacets?: boolean;
}

/**
 * Executes a list query through the exact same parser and serializer as `/api/offers`,
 * guaranteeing SSR snapshots and inlined bootstrap payloads match API responses byte-for-byte.
 */
export function runOffersListQuery(
  catalogIndex: OfferCatalogIndex,
  params: RunOffersListQueryParams
): OffersApiPayload | null {
  const rawQuery: Record<string, unknown> = {};
  const searchParams = new URLSearchParams(params.queryString);

  for (const [key, value] of searchParams.entries()) {
    if (Object.prototype.hasOwnProperty.call(rawQuery, key)) {
      return null;
    }
    rawQuery[key] = value;
  }

  rawQuery.limit = String(params.limit);
  rawQuery.offset = String(params.offset ?? 0);
  if (params.includeFacets) {
    rawQuery.facets = '1';
  }

  const parsed = parseOffersQuery(rawQuery);
  if (!parsed.ok) return null;

  return toOffersApiPayload(catalogIndex.query(parsed.options));
}

export interface BuildRouteBootstrapParams {
  pathname: string;
  offerBySlug: Map<string, Offer>;
  catalogIndex: OfferCatalogIndex;
}

/**
 * Builds the inlined JSON bootstrap payload for query-less canonical routes so
 * the initial React render paints real content immediately without layout shift.
 */
export function buildRouteBootstrap({
  pathname,
  offerBySlug,
  catalogIndex,
}: BuildRouteBootstrapParams): ServerRouteBootstrapPayload | null {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';

  if (normalizedPath.startsWith('/offer/')) {
    const slug = normalizedPath.slice('/offer/'.length);
    if (!OFFER_SLUG_RE.test(slug) || !Map.prototype.has.call(offerBySlug, slug)) {
      return null;
    }
    const detail = catalogIndex.getOfferDetail(slug, 3);
    if (!detail) return null;
    return {
      type: 'offer-detail',
      path: `/offer/${slug}`,
      data: detail,
    };
  }

  const categoryLocation = parseCategoryPagePath(normalizedPath);
  if (categoryLocation) {
    const catSlug = categoryLocation.slug as CategorySlug;
    if (!catalogIndex.categoryBySlug.has(catSlug)) {
      return null;
    }
    const itemCount = catalogIndex.categoryCounts[catSlug] ?? 0;
    const totalPages = categoryPageCount(itemCount);
    if (categoryLocation.page > totalPages) {
      return null;
    }

    const queryString = `category=${encodeURIComponent(catSlug)}&sort=relevance`;
    const isDeepPage = categoryLocation.page > 1;
    const limit = isDeepPage ? LIST_PAGE_SIZE : DEFAULT_INFINITE_PAGE_SIZE;
    const offset = isDeepPage ? (categoryLocation.page - 1) * LIST_PAGE_SIZE : 0;
    const firstPageKey = `${queryString}&limit=${limit}&offset=${offset}&facets=1`;

    const data = runOffersListQuery(catalogIndex, {
      queryString,
      limit,
      offset,
      includeFacets: true,
    });
    if (!data) return null;

    return {
      type: 'offers-list',
      path: normalizedPath,
      queryString,
      firstPageKey,
      data,
    };
  }

  if (normalizedPath === '/explore') {
    const queryString = '';
    const firstPageKey = `limit=${DEFAULT_INFINITE_PAGE_SIZE}&offset=0&facets=1`;
    const data = runOffersListQuery(catalogIndex, {
      queryString,
      limit: DEFAULT_INFINITE_PAGE_SIZE,
      offset: 0,
      includeFacets: true,
    });
    if (!data) return null;
    return {
      type: 'offers-list',
      path: normalizedPath,
      queryString,
      firstPageKey,
      data,
    };
  }

  if (normalizedPath === '/learning') {
    const queryString = 'learningOnly=1';
    const firstPageKey = `${queryString}&limit=${DEFAULT_INFINITE_PAGE_SIZE}&offset=0&facets=1`;
    const data = runOffersListQuery(catalogIndex, {
      queryString,
      limit: DEFAULT_INFINITE_PAGE_SIZE,
      offset: 0,
      includeFacets: true,
    });
    if (!data) return null;
    return {
      type: 'offers-list',
      path: normalizedPath,
      queryString,
      firstPageKey,
      data,
    };
  }

  if (normalizedPath === '/students') {
    const queryString = 'category=student-benefits';
    const firstPageKey = `${queryString}&limit=${DEFAULT_INFINITE_PAGE_SIZE}&offset=0&facets=1`;
    const data = runOffersListQuery(catalogIndex, {
      queryString,
      limit: DEFAULT_INFINITE_PAGE_SIZE,
      offset: 0,
      includeFacets: true,
    });
    if (!data) return null;
    return {
      type: 'offers-list',
      path: normalizedPath,
      queryString,
      firstPageKey,
      data,
    };
  }

  if (normalizedPath.startsWith('/collections/')) {
    const slug = normalizedPath.slice('/collections/'.length);
    const col = getSeoCollectionBySlug(slug);
    if (!col) return null;
    const queryString = col.apiQueryString;
    const firstPageKey = `${queryString}&limit=${DEFAULT_INFINITE_PAGE_SIZE}&offset=0&facets=1`;
    const data = runOffersListQuery(catalogIndex, {
      queryString,
      limit: DEFAULT_INFINITE_PAGE_SIZE,
      offset: 0,
      includeFacets: true,
    });
    if (!data) return null;
    return {
      type: 'offers-list',
      path: normalizedPath,
      queryString,
      firstPageKey,
      data,
    };
  }

  return null;
}

/**
 * Safely serializes the bootstrap payload for inline embedding inside a
 * `<script type="application/json" id="freestack-route-data">` tag.
 */
export function serializeRouteBootstrap(payload: ServerRouteBootstrapPayload): string {
  return safeJsonLdSerialize(payload);
}
