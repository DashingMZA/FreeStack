import type { Offer } from '../../types/resource.ts';
import type { OfferCatalogIndex } from './offerCatalogIndex.ts';
import { LIST_PAGE_SIZE, parseCategoryPagePath } from '../data/pagination.ts';
import {
  parseOffersQuery,
  toOffersApiPayload,
  type OffersApiPayload,
} from './offersQueryParams.ts';

/** First-page size used by every list route (`usePaginatedOffersQuery(..., 24)`). */
export const ROUTE_BOOTSTRAP_PAGE_SIZE = 24;

export interface OfferDetailBootstrapData {
  offer: Offer;
  related: Offer[];
}

export type RouteBootstrap =
  | { type: 'offer-detail'; path: string; data: OfferDetailBootstrapData }
  | {
      type: 'offers-list';
      path: string;
      queryString: string;
      /** Exact `usePaginatedOffersQuery` first-page cache key this payload satisfies. */
      firstPageKey: string;
      data: OffersApiPayload;
    };

/** Mirrors the key `usePaginatedOffersQuery`/`useOffersPageQuery` computes for its first render. */
export function firstPageCacheKey(
  queryString: string,
  pageSize = ROUTE_BOOTSTRAP_PAGE_SIZE,
  offset = 0
): string {
  return `${queryString}${queryString ? '&' : ''}limit=${pageSize}&offset=${offset}&facets=1`;
}

export interface ListBootstrapTarget {
  queryString: string;
  pageSize: number;
  offset: number;
}

/**
 * The exact offers query each list route issues on its first render when the URL carries
 * no query parameters, including the page window for the crawlable `/category/:slug/page/:n`
 * routes. Used to key the inlined bootstrap payload so the client only consumes it when its
 * own computed query matches exactly.
 *
 * Returns `null` for routes that do not render a paginated offer list.
 */
export function listBootstrapTargetForPath(pathname: string): ListBootstrapTarget | null {
  const normalized = pathname === '' ? '/' : pathname.replace(/\/+$/, '') || '/';

  const categoryLocation = parseCategoryPagePath(normalized);
  if (categoryLocation) {
    return {
      // CategoryDetailPage: category + explicit default sort.
      queryString: `category=${categoryLocation.slug}&sort=relevance`,
      pageSize: categoryLocation.page <= 1 ? ROUTE_BOOTSTRAP_PAGE_SIZE : LIST_PAGE_SIZE,
      offset:
        categoryLocation.page <= 1 ? 0 : (categoryLocation.page - 1) * LIST_PAGE_SIZE,
    };
  }

  if (normalized === '/explore') {
    // ExplorePage: `filtersToSearchParams(defaultFilters)` -> empty (sort defaults to relevance).
    return { queryString: '', pageSize: ROUTE_BOOTSTRAP_PAGE_SIZE, offset: 0 };
  }
  if (normalized === '/students') {
    // StudentsPage: category is always pinned to student benefits.
    return {
      queryString: 'category=student-benefits',
      pageSize: ROUTE_BOOTSTRAP_PAGE_SIZE,
      offset: 0,
    };
  }
  if (normalized === '/learning') {
    // LearningPage: every query pins `learningOnly=1`.
    return { queryString: 'learningOnly=1', pageSize: ROUTE_BOOTSTRAP_PAGE_SIZE, offset: 0 };
  }

  return null;
}

interface BuildRouteBootstrapInput {
  pathname: string;
  offerBySlug: Map<string, Offer>;
  catalogIndex: OfferCatalogIndex;
}

export interface ListQueryWindow {
  queryString: string;
  limit: number;
  offset: number;
}

/**
 * Runs the exact `/api/offers` query the client would issue for a list window, starting
 * from the raw query string so both paths share one parser and one ordering. Used for the
 * inlined bootstrap and for the crawlable page windows rendered into the SSR snapshot.
 */
export function runOffersListQuery(
  catalogIndex: OfferCatalogIndex,
  window: ListQueryWindow
): OffersApiPayload | null {
  const raw: Record<string, string> = window.queryString
    ? Object.fromEntries(
        new URLSearchParams(window.queryString) as unknown as Iterable<[string, string]>
      )
    : {};
  raw.limit = String(window.limit);
  raw.offset = String(window.offset);
  raw.facets = '1';

  const parsed = parseOffersQuery(raw);
  if (!parsed.ok) return null;
  return toOffersApiPayload(catalogIndex.query(parsed.options));
}

/**
 * Builds the JSON payload inlined into the served HTML for the current route so the
 * client's first render already has content. Returns `null` when the route has no
 * bootstrap (static pages, unknown paths, missing offers).
 */
export function buildRouteBootstrap({
  pathname,
  offerBySlug,
  catalogIndex,
}: BuildRouteBootstrapInput): RouteBootstrap | null {
  const normalized = pathname === '' ? '/' : pathname.replace(/\/+$/, '') || '/';

  if (normalized.startsWith('/offer/')) {
    const slug = normalized.slice('/offer/'.length);
    if (!/^[a-z0-9-]{1,120}$/.test(slug) || !Map.prototype.has.call(offerBySlug, slug)) {
      return null;
    }
    const detail = catalogIndex.getOfferDetail(slug, 3);
    if (!detail) return null;
    return { type: 'offer-detail', path: normalized, data: detail };
  }

  const target = listBootstrapTargetForPath(normalized);
  if (target === null) return null;

  const data = runOffersListQuery(catalogIndex, {
    queryString: target.queryString,
    limit: target.pageSize,
    offset: target.offset,
  });
  if (!data) return null;

  return {
    type: 'offers-list',
    path: normalized,
    queryString: target.queryString,
    firstPageKey: firstPageCacheKey(target.queryString, target.pageSize, target.offset),
    data,
  };
}

/**
 * Serializes a bootstrap payload for direct embedding inside a `<script type="application/json">`
 * tag. Every `<` is escaped so a payload can never terminate the script element, and the
 * line/paragraph separators are escaped because they are valid JSON but invalid in JS source.
 */
export function serializeRouteBootstrap(payload: RouteBootstrap): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
