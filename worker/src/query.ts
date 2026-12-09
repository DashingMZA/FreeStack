/**
 * Worker-side port of `src/lib/server/offersQueryParams.ts` (query parsing) and
 * the `query()` method of `src/lib/server/offerCatalogIndex.ts`.
 *
 * The Express originals cannot be imported here: `offersQueryParams.ts` depends
 * on zod + the Node-only `securityUtils.ts`, and `OfferCatalogIndex` builds its
 * card map from FULL offers (which the Worker deliberately does not load). The
 * Worker pool is the card catalog (`dist/catalog/cards.json`, full tags kept —
 * see `scripts/build-worker-catalog.ts`), and facets come precomputed from
 * `dist/catalog/meta.json`.
 *
 * Behaviour kept identical to Express:
 * - same accepted query keys (zod `.strict()` → unknown keys are rejected),
 * - same value enums, length caps and error strings,
 * - same normalisation (resourceType/type, sort aliases, card/student),
 * - same filtering order: `filterAndSortOffers` (imported from src, pure) then
 *   the category / student / verify / MCP / AI post-filters from `query()`,
 * - same payload shape (`count / total / limit / offset / hasMore / items / facets`).
 *
 * Known differences (documented in CLOUDFLARE.md):
 * - `fields=full` list items are resolved to full offers by loading their
 *   category files (async), instead of coming from an in-memory full index.
 * - `categorySummary` for a non-`all` subcategory falls back to the precomputed
 *   `all` summary for that category.
 */
import type { Env } from "./env.ts";
import type {
  CategorySlug,
  FilterState,
  LearningDifficulty,
  LearningFormat,
  Offer,
  PricingModel,
  RequirementState,
  ResourceType,
  SortOption,
  StudentAccessState,
  VerificationStatus,
} from "../../src/types/resource.ts";
import type { AiModalityId } from "../../src/lib/ai/aiModelMetadata.ts";
import {
  AI_CONTEXT_FILTER_OPTIONS,
  getAiContextWindow,
  getAiModality,
} from "../../src/lib/ai/aiModelMetadata.ts";
import {
  DEFAULT_FILTER_STATE,
  filterAndSortOffers,
} from "../../src/lib/filters/filterOffers.ts";
import { hasMacroTypeGroups } from "../../src/lib/filters/categoryGroups.ts";
import { stripControlChars } from "./security.ts";
import {
  loadCards,
  loadFullCategory,
  loadFullOffer,
  loadMeta,
  loadRelatedOffers,
  type WorkerCatalogMeta,
} from "./catalog.ts";

export const VALID_CATEGORY_SLUGS = [
  "ai-ml",
  "mcp",
  "cloud-hosting",
  "developer-tools",
  "databases-backend",
  "learning",
  "student-benefits",
  "apis-integrations",
  "design-creative",
  "security-networking",
  "productivity-collaboration",
] as const;

export const VALID_PRICING_VALUES = new Set<PricingModel>([
  "completely_free",
  "free_tier",
  "free_credits",
  "student_exclusive",
  "open_source",
  "free_learning_material",
  "free_trial",
  "freemium",
]);

export const VALID_RESOURCE_TYPES = new Set<ResourceType>([
  "software",
  "ai_model",
  "mcp_server",
  "api",
  "course",
  "book",
  "documentation",
  "tutorial",
  "roadmap",
  "dataset",
  "cloud_service",
  "developer_tool",
  "student_benefit",
  "practice",
  "other",
]);

export interface OfferQueryOptions {
  q?: string;
  category?: CategorySlug | "all";
  type?: string;
  typeGroup?: string;
  resourceType?: ResourceType | "all";
  subcategory?: string;
  subtype?: string;
  card?: RequirementState | "all";
  pricing?: PricingModel[];
  student?: StudentAccessState | "all" | "1";
  verify?: "all" | "exclusive" | "eligible" | "required" | "not_required";
  status?: VerificationStatus | "all";
  region?: string;
  official?: boolean;
  scope?: string;
  lang?: string;
  os?: string;
  modality?: AiModalityId | "all";
  ctx?: string;
  format?: LearningFormat | "all";
  difficulty?: LearningDifficulty | "all";
  topic?: string;
  language?: string;
  learningOnly?: boolean;
  slugs?: string[];
  sort?: SortOption;
  limit?: number;
  offset?: number;
  fields?: "card" | "full";
  includeFacets?: boolean;
}

export type OffersQueryParseResult =
  | { ok: true; options: OfferQueryOptions; includeFacets: boolean }
  | { ok: false; error: string; issues?: Array<{ path: string; message: string }> };

const KNOWN_KEYS = new Set([
  "q", "category", "type", "typeGroup", "resourceType", "subcategory", "subtype",
  "card", "pricing", "student", "verify", "status", "region", "official", "scope",
  "lang", "os", "modality", "ctx", "format", "difficulty", "topic", "language",
  "learningOnly", "slugs", "fields", "facets", "sort", "limit", "offset",
]);

const ENUMS: Record<string, readonly string[]> = {
  category: [...VALID_CATEGORY_SLUGS, "all"],
  card: ["not_required", "required", "conditional", "unknown", "all"],
  student: ["true", "false", "1", "0", "all", "eligible", "exclusive", "not_eligible", "unknown"],
  verify: ["all", "exclusive", "eligible", "required", "not_required"],
  status: ["all", "verified", "needs_review", "expired", "unavailable", "unverified"],
  official: ["1", "0", "true", "false", "all"],
  learningOnly: ["1", "0", "true", "false"],
  fields: ["card", "full"],
  facets: ["1", "0", "true", "false"],
  sort: [
    "relevance", "use_case", "context_desc", "recently_added", "recently_verified",
    "name_asc", "verified", "newest", "alphabetical",
  ],
};

const MAX_LEN: Record<string, number> = {
  q: 160, type: 80, typeGroup: 80, resourceType: 80, subcategory: 120, subtype: 100,
  pricing: 240, region: 80, scope: 40, lang: 40, os: 40, modality: 40, ctx: 40,
  format: 40, difficulty: 40, topic: 100, language: 60, slugs: 4096,
};

function clean(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return stripControlChars(value).trim();
}

/** Hand-rolled equivalent of Express `parseOffersQuery` (zod schema + normalisation). */
export function parseOffersQuery(
  params: URLSearchParams,
): OffersQueryParseResult {
  const issues: Array<{ path: string; message: string }> = [];
  const raw: Record<string, string> = {};
  for (const key of params.keys()) {
    if (!KNOWN_KEYS.has(key)) {
      return {
        ok: false,
        error: "Invalid query parameters",
        issues: [{ path: key, message: `Unrecognized key: "${key}"` }],
      };
    }
    if (params.getAll(key).length > 1) {
      return { ok: false, error: "Invalid query parameters" };
    }
    raw[key] = params.get(key) ?? "";
  }

  for (const [key, allowed] of Object.entries(ENUMS)) {
    const value = raw[key];
    if (value !== undefined && !allowed.includes(value)) {
      issues.push({ path: key, message: `Invalid option: expected one of ${allowed.map((a) => `"${a}"`).join(", ")}` });
    }
  }
  for (const [key, max] of Object.entries(MAX_LEN)) {
    const value = raw[key];
    if (value !== undefined && value.length > max) {
      issues.push({ path: key, message: `String must contain at most ${max} character(s)` });
    }
  }
  for (const key of ["limit", "offset"]) {
    const value = raw[key];
    if (value !== undefined && !/^\d+$/.test(value)) {
      issues.push({ path: key, message: "Invalid" });
    }
  }
  if (issues.length > 0) {
    return { ok: false, error: "Invalid query parameters", issues };
  }

  const limit = raw.limit !== undefined ? Number.parseInt(raw.limit, 10) : 24;
  const offset = raw.offset !== undefined ? Number.parseInt(raw.offset, 10) : 0;
  if (limit < 1 || limit > 100) {
    return {
      ok: false,
      error: "Invalid query parameters",
      issues: [{ path: "limit", message: "limit must be between 1 and 100" }],
    };
  }
  if (offset < 0 || offset > 20000) {
    return {
      ok: false,
      error: "Invalid query parameters",
      issues: [{ path: "offset", message: "offset must be between 0 and 20000" }],
    };
  }

  let pricingModels: PricingModel[] = [];
  if (raw.pricing) {
    const split = raw.pricing.split(",").map((s) => s.trim()).filter(Boolean);
    for (const item of split) {
      if (!VALID_PRICING_VALUES.has(item as PricingModel)) {
        return { ok: false, error: `Invalid pricing model filter: ${item}` };
      }
      pricingModels.push(item as PricingModel);
    }
  }

  let resolvedResourceType: ResourceType | "all" = "all";
  let resolvedTypeGroup = clean(raw.typeGroup) ?? "all";
  const type = clean(raw.type);
  const resourceType = clean(raw.resourceType);
  const category = raw.category as CategorySlug | "all" | undefined;
  if (resourceType && resourceType !== "all") {
    if (VALID_RESOURCE_TYPES.has(resourceType as ResourceType)) {
      resolvedResourceType = resourceType as ResourceType;
    } else {
      return { ok: false, error: `Invalid resourceType filter: ${resourceType}` };
    }
  } else if (type && type !== "all") {
    if (
      VALID_RESOURCE_TYPES.has(type as ResourceType) &&
      (!category || category === "all")
    ) {
      resolvedResourceType = type as ResourceType;
    } else {
      resolvedTypeGroup = type;
    }
  }

  let sortBy: SortOption | undefined;
  const sort = raw.sort;
  if (sort === "verified" || sort === "recently_verified") sortBy = "recently_verified";
  else if (sort === "newest" || sort === "recently_added") sortBy = "recently_added";
  else if (sort === "alphabetical" || sort === "name_asc") sortBy = "name_asc";
  else if (sort === "use_case" || sort === "context_desc" || sort === "relevance") {
    sortBy = sort;
  }

  const cardRaw = raw.card;
  const normalizedCard: RequirementState | "all" =
    cardRaw === "not_required" || cardRaw === "required" || cardRaw === "unknown"
      ? cardRaw
      : "all";

  let normalizedStudent: StudentAccessState | "all" | "1" = "all";
  const student = raw.student;
  if (student === "true") normalizedStudent = "exclusive";
  else if (student === "1") normalizedStudent = "1";
  else if (
    student === "eligible" ||
    student === "exclusive" ||
    student === "not_eligible" ||
    student === "unknown"
  ) {
    normalizedStudent = student;
  }

  const slugsRaw = clean(raw.slugs);
  const slugList = slugsRaw
    ? slugsRaw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => /^[a-z0-9-]{1,120}$/.test(s))
        .slice(0, 100)
    : undefined;

  return {
    ok: true,
    includeFacets: raw.facets === "1" || raw.facets === "true",
    options: {
      q: clean(raw.q) ?? "",
      category: category ?? "all",
      type: resolvedTypeGroup,
      typeGroup: resolvedTypeGroup,
      resourceType: resolvedResourceType,
      subcategory: clean(raw.subcategory) ?? "all",
      subtype: clean(raw.subtype) ?? "all",
      card: normalizedCard,
      pricing: pricingModels,
      student: normalizedStudent,
      verify: (raw.verify as OfferQueryOptions["verify"]) ?? "all",
      status: (raw.status as VerificationStatus | "all") ?? "all",
      region: clean(raw.region) ?? "all",
      official: raw.official === "1" || raw.official === "true",
      scope: clean(raw.scope) ?? "all",
      lang: clean(raw.lang) ?? "all",
      os: clean(raw.os) ?? "all",
      modality: (clean(raw.modality) as AiModalityId | "all") ?? "all",
      ctx: clean(raw.ctx) ?? "all",
      format: (clean(raw.format) as LearningFormat | "all") ?? "all",
      difficulty: (clean(raw.difficulty) as LearningDifficulty | "all") ?? "all",
      topic: clean(raw.topic) ?? "all",
      language: clean(raw.language) ?? "all",
      learningOnly: raw.learningOnly === "1" || raw.learningOnly === "true",
      slugs: slugList,
      sort: sortBy,
      limit,
      offset,
      fields: (raw.fields as "card" | "full") ?? "card",
    },
  };
}

export interface OffersApiPayload {
  count: number;
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  items: Offer[];
  facets?: Record<string, unknown>;
}

function toPayload(
  items: Offer[],
  total: number,
  limit: number,
  offset: number,
  facets?: Record<string, unknown>,
): OffersApiPayload {
  return {
    count: items.length,
    total,
    limit,
    offset,
    hasMore: offset + items.length < total,
    items,
    ...(facets ? { facets } : {}),
  };
}

/** Resolve card items to full offers (loads only the categories the page touches). */
async function resolveFullItems(env: Env, items: Offer[]): Promise<Offer[]> {
  const byCategory = new Map<string, Offer[]>();
  for (const item of items) {
    const list = byCategory.get(item.classification.category) ?? [];
    list.push(item);
    byCategory.set(item.classification.category, list);
  }
  const fullBySlug = new Map<string, Offer>();
  for (const category of byCategory.keys()) {
    const full = await loadFullCategory(env, category);
    for (const offer of full) fullBySlug.set(offer.identity.slug, offer);
  }
  return items.map((item) => fullBySlug.get(item.identity.slug) ?? item);
}

/**
 * Port of `OfferCatalogIndex.query`, running on the card catalog.
 * `meta` supplies the precomputed facets; `env` is only needed for `fields=full`.
 */
export async function runOffersQuery(
  env: Env,
  meta: WorkerCatalogMeta,
  cards: Offer[],
  opts: OfferQueryOptions,
  includeFacets: boolean,
): Promise<OffersApiPayload> {
  const limit = Math.min(Math.max(opts.limit ?? 24, 1), 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const fields = opts.fields ?? "card";
  const cardBySlug = new Map(cards.map((o) => [o.identity.slug, o]));

  const finalize = async (items: Offer[], total: number, facets?: Record<string, unknown>) => {
    const resolved = fields === "full" ? await resolveFullItems(env, items) : items;
    return toPayload(resolved, total, limit, offset, facets);
  };

  // 1. Batch lookup by slugs (SavedOffersPage).
  if (opts.slugs && opts.slugs.length > 0) {
    const matched: Offer[] = [];
    for (const s of opts.slugs) {
      const item = cardBySlug.get(s);
      if (item) matched.push(item);
    }
    return finalize(matched.slice(offset, offset + limit), matched.length);
  }

  // 2. Learning Hub mode.
  if (opts.learningOnly) {
    const q = (opts.q ?? "").trim();
    const rawLearning = cards.filter(
      (o) => Boolean(o.learning) && o.classification.category === "learning",
    );
    let list = q
      ? filterAndSortOffers(rawLearning, {
          ...DEFAULT_FILTER_STATE,
          category: "learning",
          query: q,
          sortBy: opts.sort ?? "relevance",
        })
      : filterAndSortOffers(rawLearning, {
          ...DEFAULT_FILTER_STATE,
          category: "learning",
          sortBy: "relevance",
        });
    // filterAndSortOffers with an empty query returns popularity order, matching
    // the Express precomputed `learningOffersSorted` list.
    if (opts.format && opts.format !== "all") {
      list = list.filter((o) => o.learning?.format === opts.format);
    }
    if (opts.difficulty && opts.difficulty !== "all") {
      list = list.filter((o) => o.learning?.difficulty === opts.difficulty);
    }
    if (opts.topic && opts.topic !== "all") {
      list = list.filter((o) => (o.learning?.topics ?? []).includes(opts.topic!));
    }
    if (opts.language && opts.language !== "all") {
      list = list.filter((o) => o.learning?.language === opts.language);
    }
    if (opts.pricing && opts.pricing.length > 0) {
      const prSet = new Set(opts.pricing);
      list = list.filter((o) => prSet.has(o.classification.pricing_model));
    }
    if (opts.status && opts.status !== "all") {
      list = list.filter((o) => o.verification.status === opts.status);
    }
    return finalize(
      list.slice(offset, offset + limit),
      list.length,
      includeFacets ? { learningSummary: meta.learningSummary } : undefined,
    );
  }

  // 3. Standard Explore / Category / Students Hub mode.
  const category = opts.category ?? "all";
  const isCategoryScoped = category !== "all";
  const basePool = isCategoryScoped
    ? cards.filter((o) => o.classification.category === category)
    : cards;

  const filterState: FilterState = {
    ...DEFAULT_FILTER_STATE,
    query: opts.q ?? "",
    category: isCategoryScoped ? "all" : category,
    subcategory: opts.subcategory ?? "all",
    pricingModels: opts.pricing ?? [],
    cardRequired: opts.card ?? "all",
    studentAccess: opts.student && opts.student !== "1" ? opts.student : "all",
    resourceType: opts.resourceType ?? "all",
    region: opts.region ?? "all",
    verificationStatus: opts.status ?? "all",
    sortBy: opts.sort ?? "relevance",
  };

  let filtered = filterAndSortOffers(basePool, filterState);

  if (isCategoryScoped) {
    const catSummary = meta.categorySummaries[category];
    const usesMacro = hasMacroTypeGroups(category);
    const typeGroup = opts.typeGroup ?? opts.type ?? "all";

    if (usesMacro && typeGroup !== "all" && (opts.subcategory ?? "all") === "all") {
      const group = catSummary?.primaryTypeGroups.find((g) => g.id === typeGroup);
      if (group) {
        const allowedSet = new Set(group.subcategories);
        filtered = filtered.filter((o) => allowedSet.has(o.classification.subcategory));
      }
    }

    if (!usesMacro && opts.subtype && opts.subtype !== "all") {
      filtered = filtered.filter((o) => o.classification.tags.includes(opts.subtype!));
    }
  }

  if (opts.student === "1") {
    filtered = filtered.filter(
      (o) =>
        o.eligibility.student_access === "eligible" ||
        o.eligibility.student_access === "exclusive",
    );
  }

  if (opts.verify && opts.verify !== "all") {
    if (opts.verify === "required") {
      filtered = filtered.filter(
        (o) =>
          o.eligibility.student_access === "exclusive" ||
          o.classification.tags.includes("Student ID / .edu Required"),
      );
    } else if (opts.verify === "not_required") {
      filtered = filtered.filter(
        (o) =>
          o.eligibility.student_access !== "exclusive" &&
          (o.classification.tags.includes("No Student ID Required") ||
            o.eligibility.student_access === "eligible"),
      );
    } else {
      filtered = filtered.filter((o) => o.eligibility.student_access === opts.verify);
    }
  }

  if (
    category === "mcp" ||
    opts.official ||
    (opts.scope && opts.scope !== "all") ||
    (opts.lang && opts.lang !== "all") ||
    (opts.os && opts.os !== "all")
  ) {
    if (opts.official) {
      filtered = filtered.filter(
        (o) =>
          o.classification.tags.includes("official-implementation") ||
          Boolean(o.metadata.featured),
      );
    }
    if (opts.scope && opts.scope !== "all") {
      const targetTag = `scope:${opts.scope}`;
      filtered = filtered.filter((o) => o.classification.tags.includes(targetTag));
    }
    if (opts.lang && opts.lang !== "all") {
      const targetTag = `lang:${opts.lang}`;
      filtered = filtered.filter((o) => o.classification.tags.includes(targetTag));
    }
    if (opts.os && opts.os !== "all") {
      const targetTag = `os:${opts.os}`;
      filtered = filtered.filter((o) => o.classification.tags.includes(targetTag));
    }
  }

  if (
    category === "ai-ml" ||
    (opts.modality && opts.modality !== "all") ||
    (opts.ctx && opts.ctx !== "all")
  ) {
    if (opts.modality && opts.modality !== "all") {
      filtered = filtered.filter((o) => getAiModality(o)?.id === opts.modality);
    }
    if (opts.ctx && opts.ctx !== "all") {
      const opt = AI_CONTEXT_FILTER_OPTIONS.find((c) => c.value === opts.ctx);
      if (opt && opt.minTokens > 0) {
        filtered = filtered.filter(
          (o) => (getAiContextWindow(o)?.tokens ?? 0) >= opt.minTokens,
        );
      }
    }
  }

  const total = filtered.length;
  const paged = filtered.slice(offset, offset + limit);
  const facets = includeFacets
    ? {
        categoryCounts: meta.categoryCounts,
        pricingCounts: meta.pricingCounts,
        totalCatalog: meta.totalCatalog,
        ...(isCategoryScoped
          ? { categorySummary: meta.categorySummaries[category] }
          : {}),
        ...(category === "student-benefits"
          ? { studentsSummary: meta.studentsSummary }
          : {}),
      }
    : undefined;
  return finalize(paged, total, facets);
}

/** Offer detail + related, mirroring `OfferCatalogIndex.getOfferDetail`. */
export async function getOfferDetail(
  env: Env,
  slug: string,
): Promise<{ offer: Offer; related: Offer[] } | null> {
  const offer = await loadFullOffer(env, slug);
  if (!offer) return null;
  const related = await loadRelatedOffers(env, offer, 3);
  return { offer, related };
}

/** Runs the exact `/api/offers` query a list window needs (route bootstrap / SSR). */
export async function runOffersListQuery(
  env: Env,
  meta: WorkerCatalogMeta,
  cards: Offer[],
  queryString: string,
  limit: number,
  offset: number,
): Promise<OffersApiPayload | null> {
  const params = new URLSearchParams(queryString);
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  params.set("facets", "1");
  const parsed = parseOffersQuery(params);
  if (!parsed.ok) return null;
  return runOffersQuery(env, meta, cards, parsed.options, parsed.includeFacets);
}

/** First-page cache key the client computes for a list route (`routeBootstrap.ts`). */
export function firstPageCacheKey(
  queryString: string,
  pageSize = 24,
  offset = 0,
): string {
  return `${queryString}${queryString ? "&" : ""}limit=${pageSize}&offset=${offset}&facets=1`;
}

export interface ListBootstrapTarget {
  queryString: string;
  pageSize: number;
  offset: number;
}

/** Port of `listBootstrapTargetForPath` — the first query each list route issues. */
export function listBootstrapTargetForPath(pathname: string): ListBootstrapTarget | null {
  const normalized = pathname === "" ? "/" : pathname.replace(/\/+$/, "") || "/";
  const match = /^\/category\/([a-z0-9-]{1,80})(?:\/page\/([1-9]\d{0,3}))?$/.exec(normalized);
  if (match) {
    const page = match[2] ? Number(match[2]) : 1;
    return {
      queryString: `category=${match[1]}&sort=relevance`,
      pageSize: page <= 1 ? 24 : 48,
      offset: page <= 1 ? 0 : (page - 1) * 48,
    };
  }
  if (normalized === "/explore") {
    return { queryString: "", pageSize: 24, offset: 0 };
  }
  if (normalized === "/students") {
    return { queryString: "category=student-benefits", pageSize: 24, offset: 0 };
  }
  if (normalized === "/learning") {
    return { queryString: "learningOnly=1", pageSize: 24, offset: 0 };
  }
  return null;
}

export type RouteBootstrap =
  | { type: "offer-detail"; path: string; data: { offer: Offer; related: Offer[] } }
  | {
      type: "offers-list";
      path: string;
      queryString: string;
      firstPageKey: string;
      data: OffersApiPayload;
    };

/** Port of `buildRouteBootstrap` — the payload inlined into served HTML. */
export async function buildRouteBootstrap(
  env: Env,
  meta: WorkerCatalogMeta,
  cards: Offer[],
  pathname: string,
): Promise<RouteBootstrap | null> {
  const normalized = pathname === "" ? "/" : pathname.replace(/\/+$/, "") || "/";

  if (normalized.startsWith("/offer/")) {
    const slug = normalized.slice("/offer/".length);
    if (!/^[a-z0-9-]{1,120}$/.test(slug)) return null;
    const detail = await getOfferDetail(env, slug);
    if (!detail) return null;
    return { type: "offer-detail", path: normalized, data: detail };
  }

  const target = listBootstrapTargetForPath(normalized);
  if (target === null) return null;
  const data = await runOffersListQuery(env, meta, cards, target.queryString, target.pageSize, target.offset);
  if (!data) return null;
  return {
    type: "offers-list",
    path: normalized,
    queryString: target.queryString,
    firstPageKey: firstPageCacheKey(target.queryString, target.pageSize, target.offset),
    data,
  };
}

/** Port of `serializeRouteBootstrap` — safe to embed in a JSON script tag. */
export function serializeRouteBootstrap(payload: RouteBootstrap): string {
  return JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

// Referenced so the facet helpers stay linked to the same src modules Express uses.
