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
 * Behaviour kept identical to Express (post-upstream-sync, commits 1433e4f +
 * 26d1c4c):
 * - same accepted query keys (zod `.strict()` → unknown keys are rejected),
 * - same value enums, length caps and error strings — including the zod v4
 *   issue shapes (`invalid_value` with `values`, `too_big`, `invalid_format`,
 *   `custom` refine failures, `unrecognized_keys`),
 * - same normalisation (sparse options, resourceType/type promotion, `tag`
 *   filter, strict enums — sort aliases, `card=conditional`, `student=true`
 *   and free-form scope/lang/os/modality/ctx values are now rejected),
 * - same filtering order: `filterAndSortOffers` (imported from src, pure) then
 *   the category / tag / student / verify / MCP / AI post-filters from `query()`,
 * - same payload shape (`count / total / limit / offset / items / facets` —
 *   `hasMore` was dropped from the API payload upstream; the client computes
 *   it locally from `items.length < total`).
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
import {
  categoryPageCount,
  parseCategoryPagePath,
} from "../../src/lib/data/pagination.ts";
import { getSeoCollectionBySlug } from "../../src/lib/seo/collections.ts";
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
  tag?: string;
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

/**
 * Zod v4 issue shape, as Express returns it from `parseOffersQuery`
 * (verified against the real parser — see the probe in the sync notes).
 * `values` arrays are reproduced exactly as zod emits them, including the
 * `student` enum where zod reports `["1", "all", ...]` despite the schema
 * listing `'all'` first.
 */
export interface ZodIssueLike {
  code: string;
  path: string[];
  message: string;
  values?: string[];
  keys?: string[];
  origin?: string;
  maximum?: number;
  inclusive?: boolean;
  format?: string;
  pattern?: string;
}

export type OffersQueryParseResult =
  | { ok: true; options: OfferQueryOptions; includeFacets: boolean }
  | { ok: false; error: string; issues?: ZodIssueLike[] };

const KNOWN_KEYS = new Set([
  "q", "category", "type", "typeGroup", "resourceType", "subcategory", "subtype",
  "tag", "card", "pricing", "student", "verify", "status", "region", "official",
  "scope", "lang", "os", "modality", "ctx", "format", "difficulty", "topic",
  "language", "learningOnly", "slugs", "fields", "facets", "sort", "limit", "offset",
]);

const ENUMS: Record<string, readonly string[]> = {
  category: [
    "all", "ai-ml", "mcp", "cloud-hosting", "developer-tools", "databases-backend",
    "learning", "student-benefits", "apis-integrations", "design-creative",
    "security-networking", "productivity-collaboration",
  ],
  resourceType: [
    "all", "software", "ai_model", "mcp_server", "api", "course", "book",
    "documentation", "tutorial", "roadmap", "dataset", "cloud_service",
    "developer_tool", "student_benefit", "practice", "other",
  ],
  card: ["all", "required", "not_required", "unknown"],
  student: ["1", "all", "eligible", "exclusive", "not_eligible", "unknown"],
  verify: ["all", "exclusive", "eligible", "required", "not_required"],
  status: ["all", "verified", "needs_review", "expired", "unavailable", "unverified"],
  official: ["0", "1", "true", "false"],
  scope: ["all", "local", "cloud", "embedded"],
  lang: ["all", "typescript", "python", "go", "rust", "java", "csharp", "cpp", "ruby"],
  os: ["all", "macos", "windows", "linux"],
  modality: ["all", "text", "text-image", "image", "code", "audio", "embedding", "gateway"],
  ctx: ["all", "1m", "256k", "128k", "32k"],
  format: ["all", "course", "book", "documentation", "tutorial", "roadmap", "video", "practice", "challenge", "other"],
  difficulty: ["all", "beginner", "intermediate", "advanced", "all_levels", "unknown"],
  learningOnly: ["0", "1", "true", "false"],
  fields: ["card", "full"],
  facets: ["0", "1", "true", "false"],
  sort: ["relevance", "use_case", "context_desc", "recently_added", "recently_verified", "name_asc"],
};

const MAX_LEN: Record<string, number> = {
  q: 120, type: 64, typeGroup: 64, subcategory: 100, subtype: 100,
  pricing: 240, region: 64, topic: 80, language: 64, slugs: 6000,
};

const TAG_RE = /^[a-zA-Z0-9:_ -]{1,64}$/;
const SLUG_RE = /^[a-z0-9-]{1,120}$/;

function isTruthyFlag(value: string | undefined): boolean {
  return value === "1" || value === "true";
}

/**
 * Hand-rolled equivalent of Express `parseOffersQuery` (zod schema +
 * normalisation), reproducing zod v4's issue shapes exactly. Field order
 * below follows the schema's key order, which is the order zod reports
 * issues in. Unlike the old schema, string fields are NOT control-char
 * stripped or trimmed here — only `tag` is trimmed (the schema does the
 * same); `filterAndSortOffers` handles query normalisation downstream.
 */
export function parseOffersQuery(
  params: URLSearchParams,
): OffersQueryParseResult {
  const issues: ZodIssueLike[] = [];
  const raw: Record<string, string> = {};
  const unknownKeys: string[] = [];
  for (const key of params.keys()) {
    if (!KNOWN_KEYS.has(key)) {
      if (!unknownKeys.includes(key)) unknownKeys.push(key);
      continue;
    }
    if (params.getAll(key).length > 1) {
      return { ok: false, error: "Duplicate or non-scalar query parameters are not allowed" };
    }
    raw[key] = params.get(key) ?? "";
  }

  // Validate in the schema's own key order — zod reports issues in that
  // order, with `unrecognized_keys` last.
  const enumIssue = (key: string) => {
    const allowed = ENUMS[key];
    const value = raw[key];
    if (value !== undefined && !allowed.includes(value)) {
      issues.push({
        code: "invalid_value",
        values: [...allowed],
        path: [key],
        message: `Invalid option: expected one of ${allowed.map((a) => `"${a}"`).join("|")}`,
      });
    }
  };
  const lengthIssue = (key: string) => {
    const max = MAX_LEN[key];
    const value = raw[key];
    if (value !== undefined && value.length > max) {
      issues.push({
        origin: "string",
        code: "too_big",
        maximum: max,
        inclusive: true,
        path: [key],
        message: `Too big: expected string to have <=${max} characters`,
      });
    }
  };

  lengthIssue("q");
  enumIssue("category");
  lengthIssue("type");
  lengthIssue("typeGroup");
  enumIssue("resourceType");
  lengthIssue("subcategory");
  lengthIssue("subtype");
  // `tag` is trimmed by the schema, then regex-validated.
  const tagValue = raw.tag !== undefined ? raw.tag.trim() : undefined;
  if (tagValue !== undefined && !TAG_RE.test(tagValue)) {
    issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      pattern: "/^[a-zA-Z0-9:_ -]{1,64}$/",
      path: ["tag"],
      message: "Invalid tag filter value",
    });
  }
  enumIssue("card");
  // `pricing` refine: at most 10 parts, each a known pricing model.
  if (raw.pricing !== undefined && raw.pricing.trim() !== "") {
    const parts = raw.pricing.split(",").map((p) => p.trim()).filter(Boolean);
    if (
      parts.length > 10 ||
      parts.some((p) => !VALID_PRICING_VALUES.has(p as PricingModel))
    ) {
      issues.push({ code: "custom", path: ["pricing"], message: "Invalid pricing filter value" });
    }
  }
  enumIssue("student");
  enumIssue("verify");
  enumIssue("status");
  lengthIssue("region");
  enumIssue("official");
  enumIssue("scope");
  enumIssue("lang");
  enumIssue("os");
  enumIssue("modality");
  enumIssue("ctx");
  enumIssue("format");
  enumIssue("difficulty");
  lengthIssue("topic");
  lengthIssue("language");
  enumIssue("learningOnly");
  lengthIssue("slugs");
  // `slugs` refine: at most 100 parts, each a valid slug.
  if (raw.slugs !== undefined && raw.slugs.trim() !== "") {
    const parts = raw.slugs.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 100 || parts.some((s) => !SLUG_RE.test(s))) {
      issues.push({ code: "custom", path: ["slugs"], message: "Invalid slugs list" });
    }
  }
  enumIssue("sort");
  const limit = raw.limit !== undefined ? Number.parseInt(raw.limit, 10) : 24;
  const offset = raw.offset !== undefined ? Number.parseInt(raw.offset, 10) : 0;
  if (raw.limit !== undefined && !/^\d{1,4}$/.test(raw.limit)) {
    issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      pattern: "/^\\d{1,4}$/",
      path: ["limit"],
      message: "limit must be an integer",
    });
  } else if (limit < 1 || limit > 100) {
    issues.push({ code: "custom", path: ["limit"], message: "limit must be between 1 and 100" });
  }
  if (raw.offset !== undefined && !/^\d{1,6}$/.test(raw.offset)) {
    issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      pattern: "/^\\d{1,6}$/",
      path: ["offset"],
      message: "offset must be a non-negative integer",
    });
  } else if (offset < 0 || offset > 20000) {
    issues.push({ code: "custom", path: ["offset"], message: "offset must be between 0 and 20000" });
  }
  enumIssue("fields");
  enumIssue("facets");
  if (unknownKeys.length > 0) {
    issues.push({
      code: "unrecognized_keys",
      keys: unknownKeys,
      path: [],
      message:
        unknownKeys.length === 1
          ? `Unrecognized key: "${unknownKeys[0]}"`
          : `Unrecognized keys: ${unknownKeys.map((k) => `"${k}"`).join(", ")}`,
    });
  }
  if (issues.length > 0) {
    return { ok: false, error: "Invalid query parameters", issues };
  }

  const pricing = raw.pricing
    ? (raw.pricing.split(",").map((p) => p.trim()).filter(Boolean) as PricingModel[])
    : undefined;
  const slugs = raw.slugs
    ? raw.slugs.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;

  // resourceType/type promotion, mirroring Express exactly: an absent
  // resourceType plus a `type` that is 'all' or a known resource type
  // promotes `type` into resourceType and drops `type` itself.
  let resourceType: ResourceType | "all" | undefined =
    raw.resourceType as ResourceType | "all" | undefined;
  let typeVal: string | undefined = raw.type;
  if (
    !resourceType &&
    raw.type &&
    (raw.type === "all" || VALID_RESOURCE_TYPES.has(raw.type as ResourceType))
  ) {
    resourceType = raw.type as ResourceType | "all";
    typeVal = undefined;
  }

  const includeFacets = isTruthyFlag(raw.facets);
  return {
    ok: true,
    includeFacets,
    options: {
      ...(raw.q !== undefined ? { q: raw.q } : {}),
      ...(raw.category !== undefined ? { category: raw.category as CategorySlug | "all" } : {}),
      ...(typeVal !== undefined ? { type: typeVal } : {}),
      ...(raw.typeGroup !== undefined ? { typeGroup: raw.typeGroup } : {}),
      ...(resourceType !== undefined ? { resourceType } : {}),
      ...(raw.subcategory !== undefined ? { subcategory: raw.subcategory } : {}),
      ...(raw.subtype !== undefined ? { subtype: raw.subtype } : {}),
      ...(tagValue !== undefined ? { tag: tagValue } : {}),
      ...(raw.card !== undefined ? { card: raw.card as RequirementState | "all" } : {}),
      ...(pricing && pricing.length > 0 ? { pricing } : {}),
      ...(raw.student !== undefined ? { student: raw.student as StudentAccessState | "all" | "1" } : {}),
      ...(raw.verify !== undefined ? { verify: raw.verify as OfferQueryOptions["verify"] } : {}),
      ...(raw.status !== undefined ? { status: raw.status as VerificationStatus | "all" } : {}),
      ...(raw.region !== undefined ? { region: raw.region } : {}),
      ...(raw.official !== undefined ? { official: isTruthyFlag(raw.official) } : {}),
      ...(raw.scope !== undefined ? { scope: raw.scope } : {}),
      ...(raw.lang !== undefined ? { lang: raw.lang } : {}),
      ...(raw.os !== undefined ? { os: raw.os } : {}),
      ...(raw.modality !== undefined ? { modality: raw.modality as AiModalityId | "all" } : {}),
      ...(raw.ctx !== undefined ? { ctx: raw.ctx } : {}),
      ...(raw.format !== undefined ? { format: raw.format as LearningFormat | "all" } : {}),
      ...(raw.difficulty !== undefined ? { difficulty: raw.difficulty as LearningDifficulty | "all" } : {}),
      ...(raw.topic !== undefined ? { topic: raw.topic } : {}),
      ...(raw.language !== undefined ? { language: raw.language } : {}),
      ...(raw.learningOnly !== undefined ? { learningOnly: isTruthyFlag(raw.learningOnly) } : {}),
      ...(slugs && slugs.length > 0 ? { slugs } : {}),
      ...(raw.sort !== undefined ? { sort: raw.sort as SortOption } : {}),
      limit,
      offset,
      fields: (raw.fields as "card" | "full") ?? "card",
      includeFacets,
    },
  };
}

export interface OffersApiPayload {
  count: number;
  total: number;
  limit: number;
  offset: number;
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

  if (opts.tag && opts.tag !== "all") {
    const targetTag = opts.tag;
    filtered = filtered.filter((o) => o.classification.tags.includes(targetTag));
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

const DEFAULT_INFINITE_PAGE_SIZE = 24;
const LIST_PAGE_SIZE = 48;
const OFFER_SLUG_RE = /^[a-z0-9-]{1,120}$/;

/**
 * Port of Express `runOffersListQuery`: executes a list query through the
 * exact same parser and serializer as `/api/offers`. Facets are only
 * requested when `includeFacets` is set; duplicate query keys return null.
 */
export async function runOffersListQuery(
  env: Env,
  meta: WorkerCatalogMeta,
  cards: Offer[],
  queryString: string,
  limit: number,
  offset: number,
  includeFacets = false,
): Promise<OffersApiPayload | null> {
  const params = new URLSearchParams(queryString);
  for (const key of params.keys()) {
    if (params.getAll(key).length > 1) return null;
  }
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  if (includeFacets) params.set("facets", "1");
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
  const normalizedPath = pathname.replace(/\/+$/, "") || "/";

  if (normalizedPath.startsWith("/offer/")) {
    const slug = normalizedPath.slice("/offer/".length);
    if (!OFFER_SLUG_RE.test(slug)) return null;
    const detail = await getOfferDetail(env, slug);
    if (!detail) return null;
    return {
      type: "offer-detail",
      path: `/offer/${slug}`,
      data: detail,
    };
  }

  const categoryLocation = parseCategoryPagePath(normalizedPath);
  if (categoryLocation) {
    const catSlug = categoryLocation.slug as CategorySlug;
    if (!Object.prototype.hasOwnProperty.call(meta.categoryCounts, catSlug)) {
      return null;
    }
    const itemCount = meta.categoryCounts[catSlug] ?? 0;
    const totalPages = categoryPageCount(itemCount);
    if (categoryLocation.page > totalPages) {
      return null;
    }
    const queryString = `category=${encodeURIComponent(catSlug)}&sort=relevance`;
    const isDeepPage = categoryLocation.page > 1;
    const limit = isDeepPage ? LIST_PAGE_SIZE : DEFAULT_INFINITE_PAGE_SIZE;
    const offset = isDeepPage ? (categoryLocation.page - 1) * LIST_PAGE_SIZE : 0;
    const firstPageKey = `${queryString}&limit=${limit}&offset=${offset}&facets=1`;
    const data = await runOffersListQuery(env, meta, cards, queryString, limit, offset, true);
    if (!data) return null;
    return {
      type: "offers-list",
      path: normalizedPath,
      queryString,
      firstPageKey,
      data,
    };
  }

  const listRoute = async (
    queryString: string,
  ): Promise<RouteBootstrap | null> => {
    const firstPageKey = `${queryString}${queryString ? "&" : ""}limit=${DEFAULT_INFINITE_PAGE_SIZE}&offset=0&facets=1`;
    const data = await runOffersListQuery(
      env,
      meta,
      cards,
      queryString,
      DEFAULT_INFINITE_PAGE_SIZE,
      0,
      true,
    );
    if (!data) return null;
    return {
      type: "offers-list",
      path: normalizedPath,
      queryString,
      firstPageKey,
      data,
    };
  };

  if (normalizedPath === "/explore") {
    return listRoute("");
  }
  if (normalizedPath === "/learning") {
    return listRoute("learningOnly=1");
  }
  if (normalizedPath === "/students") {
    return listRoute("category=student-benefits");
  }

  if (normalizedPath.startsWith("/collections/")) {
    const slug = normalizedPath.slice("/collections/".length);
    const col = getSeoCollectionBySlug(slug);
    if (!col) return null;
    return listRoute(col.apiQueryString);
  }

  return null;
}

/** Port of `serializeRouteBootstrap` — safe to embed in a JSON script tag. */
export function serializeRouteBootstrap(payload: RouteBootstrap): string {
  return JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

// Referenced so the facet helpers stay linked to the same src modules Express uses.
