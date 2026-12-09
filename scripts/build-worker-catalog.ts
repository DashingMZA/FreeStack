/**
 * Build-time catalog compiler for the Cloudflare Worker build (`npm run build:cf`).
 *
 * The full catalog is ~24 MB of JSON across 63 files — far too big to inline into
 * a Worker script (1 MiB compressed limit), and parsing it whole per isolate would
 * also risk the Worker memory limit. So this script compiles it into three
 * Worker-sized shapes under `dist/catalog/` (build output only, git-ignored):
 *
 * - `meta.json` — counts, precomputed facets (category summaries, learning /
 *   students summaries, quality report) from the real `OfferCatalogIndex`, so the
 *   Worker never has to build them at request time.
 * - `cards.json` — one compact "worker card" per offer. This is the
 *   `toCardOffer` projection from `offerCatalogIndex.ts` with restorations:
 *   full `classification.tags` (the card projection drops most tags, but the
 *   Worker filters on `scope:` / `lang:` / `os:` / `modality:` / `ctx:` tags),
 *   full `learning.topics` / `eligibility.regions` (truncated by the card),
 *   and — for exact search parity with Express — the FULL `description`,
 *   FULL `access.free_limits` and FULL `eligibility.conditions`
 *   (`scoreOfferRelevance` scores all three; the 140-char truncation and the
 *   1-limit cap made text search miss real matches). `ResourceCard` does not
 *   render the description, so the longer text changes no list UI.
 *   Evidence, restrictions, notes and payment notes are still dropped — the
 *   detail endpoint serves those from the full files. Cards are emitted in
 *   relevance (popularity) order, matching `OfferCatalogIndex`'s internal
 *   ranking, so related-offer tie-breaking matches Express.
 * - `full/<category>.json` — the complete offers for one category, with logo URLs
 *   resolved exactly like `OfferCatalogIndex.fullOffers`. Used by
 *   `/api/offers/:slug` and `fields=full` list pages only, so a detail request
 *   loads one category file instead of the whole catalog.
 *
 * SEO files (`/sitemap.xml`, `/robots.txt`, …) are NOT generated here: the Worker
 * builds them at request time from this catalog, using the request origin as the
 * canonical origin (same behaviour as the Express server).
 *
 * Run after `vite build` (it writes into `dist/`). Requires `tsx`.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  loadCategoriesFromDisk,
  loadOffersFromDisk,
  loadSourceRegistryFromDisk,
} from '../src/lib/data/nodeLoader.ts';
import { OfferCatalogIndex, toCardOffer } from '../src/lib/server/offerCatalogIndex.ts';
import {
  DEFAULT_FILTER_STATE,
  filterAndSortOffers,
} from '../src/lib/filters/filterOffers.ts';
import { generateDataQualityReport } from '../src/lib/validation/offerValidator.ts';
import type { Offer } from '../src/types/resource.ts';

const rootDir = process.cwd();
const outDir = path.join(rootDir, 'dist', 'catalog');

const categories = loadCategoriesFromDisk(rootDir);
const sourceRegistry = loadSourceRegistryFromDisk(rootDir);
const offers = loadOffersFromDisk(rootDir);
const index = new OfferCatalogIndex(offers, categories);

/** Worker card: the real card projection, with filter-relevant fields restored. */
type WorkerCard = Offer & { _card?: unknown };
function toWorkerCard(offer: Offer): Offer {
  // Reuse the card the index already built (with its exact popularity rank),
  // deep-cloned so restoring fields never mutates the index.
  const prebuilt = index.cardBySlug.get(offer.identity.slug);
  const card: WorkerCard = prebuilt
    ? (JSON.parse(JSON.stringify(prebuilt)) as WorkerCard)
    : toCardOffer(offer, 0, offer.identity.logo_url ?? null);
  // Restore everything the Worker filters/sorts/searches on that the card drops.
  card.classification.tags = [...offer.classification.tags];
  if (offer.learning && card.learning) {
    card.learning.topics = [...offer.learning.topics];
  }
  card.eligibility.regions = [...offer.eligibility.regions];
  // Search parity: scoreOfferRelevance scores the full description, all free
  // limits and eligibility conditions — the card truncates/caps all three.
  card.description = offer.description;
  card.access.free_limits = [...offer.access.free_limits];
  card.eligibility.conditions = offer.eligibility.conditions;
  // The `_card` meta duplicates fields already on the card and is never read
  // by the client — dropping it saves ~470 bytes per offer (~3.7 MB total).
  delete card._card;
  return card;
}

const relevanceRanked = filterAndSortOffers(index.fullOffers, {
  ...DEFAULT_FILTER_STATE,
  sortBy: "relevance",
});
const cards = relevanceRanked.map((offer) => toWorkerCard(offer));

const slugToCategory: Record<string, string> = {};
for (const offer of index.fullOffers) {
  slugToCategory[offer.identity.slug] = offer.classification.category;
}

const categoryLastmod: Record<string, string> = {};
let latestUpdatedAt: string | null = null;
for (const offer of index.fullOffers) {
  const updated = offer.metadata?.updated_at;
  if (typeof updated === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(updated)) {
    if (!latestUpdatedAt || updated > latestUpdatedAt) latestUpdatedAt = updated;
    const prev = categoryLastmod[offer.classification.category];
    if (!prev || updated > prev) categoryLastmod[offer.classification.category] = updated;
  }
}

const categorySummaries: Record<string, unknown> = {};
for (const category of categories) {
  categorySummaries[category.slug] = index.getCategorySummary(category.slug);
}

// NOTE: the catalog at this commit does not pass `npm run validate:data`
// (pre-existing failure on main — thousands of "verified record must cite an
// official source" errors). Embedding the full `validationErrors` array would
// bloat meta.json by ~1 MB, so the Worker ships only the count; the Express
// endpoint keeps the full array. See CLOUDFLARE.md.
// NOTE: validate the RAW loaded offers, exactly like Express does
// (`server.ts` passes `loadOffersFromDisk` output to `createApp`). The
// index's `fullOffers` have `logo_url` resolved to relative `/logos/...`
// paths, and `validateOffer` requires an HTTPS logo URL when one is set —
// passing them here failed every offer (7881 errors) even though the
// catalog itself is valid.
const qualityReport = generateDataQualityReport(offers, categories);
const { validationErrors, ...qualityReportWithoutErrors } = qualityReport;
const qualityReportForWorker = {
  ...qualityReportWithoutErrors,
  validationErrorCount: validationErrors.length,
};

// Sitemap order: Express iterates `fullOffers` (name-sorted load order),
// while the Worker card pool is relevance-ranked. Precompute the exact
// slug order here so `/sitemap.xml` is byte-identical, not just the same set.
const offerOrder = index.fullOffers.map((o) => o.identity.slug);

const meta = {
  generatedAt: new Date().toISOString(),
  offerOrder,
  offers: index.fullOffers.length,
  categoryCount: categories.length,
  totalCatalog: index.fullOffers.length,
  categoryCounts: index.categoryCounts,
  pricingCounts: index.pricingCounts,
  categories,
  registeredSources: sourceRegistry.sources.length,
  qualityReport: qualityReportForWorker,
  categorySummaries,
  learningSummary: index.learningFacetSummary,
  studentsSummary: index.studentsFacetSummary,
  slugToCategory,
  latestUpdatedAt,
  categoryLastmod,
};

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.join(outDir, 'full'), { recursive: true });

fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta));
fs.writeFileSync(path.join(outDir, 'cards.json'), JSON.stringify(cards));

for (const category of categories) {
  const full = index.fullOffers.filter(
    (o) => o.classification.category === category.slug
  );
  fs.writeFileSync(
    path.join(outDir, 'full', `${category.slug}.json`),
    JSON.stringify(full)
  );
}

const metaBytes = fs.statSync(path.join(outDir, 'meta.json')).size;
const cardsBytes = fs.statSync(path.join(outDir, 'cards.json')).size;
const fullBytes = categories.reduce(
  (sum, c) => sum + fs.statSync(path.join(outDir, 'full', `${c.slug}.json`)).size,
  0
);
console.log(
  `[freestack:worker-catalog] ${index.fullOffers.length} offers, ${categories.length} categories`
);
console.log(
  `[freestack:worker-catalog] meta.json ${(metaBytes / 1024).toFixed(1)} KiB, ` +
    `cards.json ${(cardsBytes / 1024).toFixed(1)} KiB, ` +
    `full/*.json ${(fullBytes / 1024 / 1024).toFixed(2)} MiB total`
);
