import { loadCategoriesFromDisk, loadOffersFromDisk } from '../src/lib/data/nodeLoader.ts';
import { buildRouteSsrSnapshot } from '../src/lib/server/ssrSnapshot.ts';

/**
 * Verifies that every offer page has at least one crawlable internal inlink in
 * the SSR HTML (not just an XML sitemap entry). Run with:
 *   npm run check:internal-links
 */
function main(): void {
  const offers = loadOffersFromDisk();
  const categories = loadCategoriesFromDisk();
  const offerBySlug = new Map(offers.map((offer) => [offer.identity.slug, offer]));
  const categoryBySlug = new Map(categories.map((category) => [category.slug, category]));

  const linked = new Set<string>();
  const linkPattern = /href="\/offer\/([a-z0-9-]+)"/g;

  for (const offer of offers) {
    const snapshot = buildRouteSsrSnapshot({
      pathname: `/offer/${offer.identity.slug}`,
      categories,
      offers,
      offerBySlug,
      categoryBySlug,
    });
    for (const match of snapshot.matchAll(linkPattern)) {
      linked.add(match[1]);
    }
  }

  // Category and hub snapshots also contribute inlinks.
  const hubPaths = [
    '/',
    '/explore',
    '/categories',
    '/learning',
    '/students',
    ...categories.map((category) => `/category/${category.slug}`),
  ];
  for (const pathname of hubPaths) {
    const snapshot = buildRouteSsrSnapshot({
      pathname,
      categories,
      offers,
      offerBySlug,
      categoryBySlug,
    });
    for (const match of snapshot.matchAll(linkPattern)) {
      linked.add(match[1]);
    }
  }

  const orphans = offers
    .map((offer) => offer.identity.slug)
    .filter((slug) => !linked.has(slug));

  console.log(
    `Checked ${offers.length.toLocaleString('en-US')} offer pages; ${linked.size.toLocaleString(
      'en-US'
    )} have at least one internal inlink in SSR HTML.`
  );

  if (orphans.length > 0) {
    console.error(
      `Found ${orphans.length.toLocaleString('en-US')} orphaned offer page(s): ${orphans
        .slice(0, 20)
        .join(', ')}${orphans.length > 20 ? ', …' : ''}`
    );
    process.exit(1);
  }

  console.log('No orphaned offer pages: every catalog entry is linked from SSR HTML.');
}

main();
