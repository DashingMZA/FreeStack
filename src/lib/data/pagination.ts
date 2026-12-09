/**
 * Shared category pagination helpers used by both the Express SSR/sitemap layer
 * and the React router/category page views.
 */

export const LIST_PAGE_SIZE = 48;

export interface CategoryPageLocation {
  slug: string;
  page: number;
}

const CATEGORY_PATH_RE = /^\/category\/([a-z0-9-]{1,80})(?:\/page\/([1-9]\d{0,4}))?$/;

/**
 * Computes the total number of crawlable pages for a category.
 * Always returns at least 1 so an empty category still maps to page 1.
 */
export function categoryPageCount(totalItems: number, pageSize = LIST_PAGE_SIZE): number {
  const safeTotal = Number.isFinite(totalItems) ? Math.max(0, totalItems) : 0;
  const safeSize = Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : LIST_PAGE_SIZE;
  return Math.max(1, Math.ceil(safeTotal / safeSize));
}

/**
 * Builds the canonical URL path for a category page.
 * Page 1 resolves to the category hub (`/category/:slug`); pages >= 2 use `/page/:n`.
 */
export function categoryPagePath(slug: string, page = 1): string {
  const encodedSlug = encodeURIComponent(slug);
  const safePage = Number.isFinite(page) ? Math.floor(page) : 1;
  if (safePage <= 1) {
    return `/category/${encodedSlug}`;
  }
  return `/category/${encodedSlug}/page/${safePage}`;
}

/**
 * Parses `/category/:slug` and `/category/:slug/page/:n` into a validated location.
 * Rejects page 0, leading-zero numbers, non-numeric segments, or extra trailing segments.
 */
export function parseCategoryPagePath(pathname: string): CategoryPageLocation | null {
  if (!pathname || typeof pathname !== 'string') return null;
  const normalized = pathname.replace(/\/+$/, '');
  const match = CATEGORY_PATH_RE.exec(normalized);
  if (!match) return null;

  const slug = match[1];
  const page = match[2] ? Number.parseInt(match[2], 10) : 1;
  if (!Number.isSafeInteger(page) || page < 1) return null;

  return { slug, page };
}
