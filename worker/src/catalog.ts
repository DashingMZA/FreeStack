/**
 * Catalog loading for the Worker.
 *
 * The catalog lives in `dist/catalog/` (built by `scripts/build-worker-catalog.ts`):
 * `meta.json` (counts + precomputed facets), `cards.json` (one compact card per
 * offer) and `full/<category>.json` (complete offers per category). Everything is
 * fetched through the `ASSETS` binding and cached in module scope, i.e. once per
 * isolate — the same "warm isolate" behaviour the Express server gets from its
 * process-level caches.
 *
 * Nothing here touches the filesystem or Node APIs.
 */
import type { Env } from "./env.ts";
import type { Category, CategorySlug, Offer } from "../../src/types/resource.ts";
import type {
  CategoryFacetSummary,
  LearningFacetSummary,
  StudentsFacetSummary,
} from "../../src/lib/server/offerCatalogIndex.ts";

export interface QualityReport {
  totalOffers: number;
  totalCategories: number;
  verifiedCount: number;
  needsReviewCount: number;
  unverifiedCount: number;
  expiredCount: number;
  unavailableCount: number;
  noCardCount: number;
  studentExclusiveCount: number;
  learningCount: number;
  totalEvidenceSources: number;
  totalEvidenceClaims: number;
  highConfidenceClaims: number;
  schemaValid: boolean;
  // The Express report carries the full `validationErrors` array; the Worker
  // ships only the count (the array is ~1 MB at this commit — see the build script).
  validationErrorCount: number;
  latestVerificationDate: string | null;
}

export interface WorkerCatalogMeta {
  generatedAt: string;
  /** Offer slugs in Express `fullOffers` (name-sorted) order, for `/sitemap.xml`. */
  offerOrder: string[];
  offers: number;
  categoryCount: number;
  totalCatalog: number;
  categoryCounts: Record<CategorySlug, number>;
  pricingCounts: Record<string, number>;
  categories: Category[];
  registeredSources: number;
  qualityReport: QualityReport;
  categorySummaries: Record<string, CategoryFacetSummary>;
  learningSummary: LearningFacetSummary;
  studentsSummary: StudentsFacetSummary;
  slugToCategory: Record<string, string>;
  latestUpdatedAt: string | null;
  categoryLastmod: Record<string, string>;
}

let metaCache: WorkerCatalogMeta | null = null;
let metaPromise: Promise<WorkerCatalogMeta> | null = null;
let cardsCache: Offer[] | null = null;
let cardsPromise: Promise<Offer[]> | null = null;
const fullCache = new Map<string, Offer[]>();
const fullPromises = new Map<string, Promise<Offer[]>>();

async function fetchJson<T>(env: Env, assetPath: string): Promise<T> {
  const res = await env.ASSETS.fetch(
    new Request(`http://assets.local${assetPath}`),
  );
  if (!res.ok) {
    throw new Error(`Catalog asset missing: ${assetPath} (HTTP ${res.status})`);
  }
  return (await res.json()) as T;
}

export function loadMeta(env: Env): Promise<WorkerCatalogMeta> {
  if (metaCache) return Promise.resolve(metaCache);
  if (!metaPromise) {
    metaPromise = fetchJson<WorkerCatalogMeta>(env, "/catalog/meta.json").then(
      (meta) => {
        metaCache = meta;
        return meta;
      },
    );
  }
  return metaPromise;
}

export function loadCards(env: Env): Promise<Offer[]> {
  if (cardsCache) return Promise.resolve(cardsCache);
  if (!cardsPromise) {
    cardsPromise = fetchJson<Offer[]>(env, "/catalog/cards.json").then(
      (cards) => {
        cardsCache = cards;
        return cards;
      },
    );
  }
  return cardsPromise;
}

export function loadFullCategory(env: Env, category: string): Promise<Offer[]> {
  const cached = fullCache.get(category);
  if (cached) return Promise.resolve(cached);
  const pending = fullPromises.get(category);
  if (pending) return pending;
  const promise = fetchJson<Offer[]>(
    env,
    `/catalog/full/${encodeURIComponent(category)}.json`,
  ).then((offers) => {
    fullCache.set(category, offers);
    fullPromises.delete(category);
    return offers;
  });
  fullPromises.set(category, promise);
  return promise;
}

/** Full offer for a slug, or null. Loads only that slug's category file. */
export async function loadFullOffer(
  env: Env,
  slug: string,
): Promise<Offer | null> {
  const meta = await loadMeta(env);
  const category = meta.slugToCategory[slug];
  if (!category) return null;
  const offers = await loadFullCategory(env, category);
  return offers.find((o) => o.identity.slug === slug) ?? null;
}

/**
 * Related offers for a detail page: same category, same subcategory first,
 * featured first — the same ordering as `OfferCatalogIndex.getOfferDetail`.
 * Related items are card projections, exactly like Express serves.
 */
export async function loadRelatedOffers(
  env: Env,
  offer: Offer,
  limit = 3,
): Promise<Offer[]> {
  const cards = await loadCards(env);
  const sameCat = cards.filter(
    (o) =>
      o.classification.category === offer.classification.category &&
      o.identity.slug !== offer.identity.slug,
  );
  sameCat.sort((a, b) => {
    const sameSubA =
      a.classification.subcategory === offer.classification.subcategory ? 1 : 0;
    const sameSubB =
      b.classification.subcategory === offer.classification.subcategory ? 1 : 0;
    if (sameSubB !== sameSubA) return sameSubB - sameSubA;
    return Number(Boolean(b.metadata.featured)) - Number(Boolean(a.metadata.featured));
  });
  return sameCat.slice(0, limit);
}
