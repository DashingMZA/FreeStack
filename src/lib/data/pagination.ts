/**
 * Crawlable list pagination shared by the server renderer and the client.
 *
 * List hubs (`/category/:slug`) expose real `<a href>` links to `/category/:slug/page/:n`
 * so every catalog offer is reachable by following links, not just from the sitemap.
 * Page 1 stays on the hub URL: `/page/1` is redirected to the hub.
 */
export const LIST_PAGE_SIZE = 48;

export interface CategoryPageLocation {
  slug: string;
  /** 1-based page number. */
  page: number;
}

/**
 * Parses `/category/<slug>` and `/category/<slug>/page/<n>`.
 * Returns `null` for anything else (including malformed slug/page segments).
 */
export function parseCategoryPagePath(pathname: string): CategoryPageLocation | null {
  const normalized = pathname.replace(/\/+$/, '');
  const match = /^\/category\/([a-z0-9-]{1,80})(?:\/page\/([1-9]\d{0,3}))?$/.exec(normalized);
  if (!match) return null;
  return { slug: match[1], page: match[2] ? Number(match[2]) : 1 };
}

/** Canonical path for a category page. Page 1 is the hub URL. */
export function categoryPagePath(slug: string, page: number): string {
  const encoded = encodeURIComponent(slug);
  return page <= 1 ? `/category/${encoded}` : `/category/${encoded}/page/${page}`;
}

/** Total number of crawlable pages for a category with `total` offers. */
export function categoryPageCount(total: number, pageSize = LIST_PAGE_SIZE): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}