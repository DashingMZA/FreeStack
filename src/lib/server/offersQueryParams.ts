import { z } from 'zod';
import type {
  PricingModel,
  RequirementState,
  ResourceType,
  SortOption,
  StudentAccessState,
  VerificationStatus,
} from '../../types/resource.ts';
import type { AiModalityId } from '../ai/aiModelMetadata.ts';
import type { LearningDifficulty, LearningFormat } from '../../types/resource.ts';
import type { OfferQueryOptions, OfferQueryResult } from './offerCatalogIndex.ts';
import { stripControlChars } from './securityUtils.ts';

export const VALID_CATEGORY_SLUGS = [
  'ai-ml',
  'mcp',
  'cloud-hosting',
  'developer-tools',
  'databases-backend',
  'learning',
  'student-benefits',
  'apis-integrations',
  'design-creative',
  'security-networking',
  'productivity-collaboration',
] as const;

export const VALID_PRICING_VALUES = new Set<PricingModel>([
  'completely_free',
  'free_tier',
  'free_credits',
  'student_exclusive',
  'open_source',
  'free_learning_material',
  'free_trial',
  'freemium',
]);

export const VALID_RESOURCE_TYPES = new Set<ResourceType>([
  'software',
  'ai_model',
  'mcp_server',
  'api',
  'course',
  'book',
  'documentation',
  'tutorial',
  'roadmap',
  'dataset',
  'cloud_service',
  'developer_tool',
  'student_benefit',
  'practice',
  'other',
]);

export const offersQuerySchema = z
  .object({
    q: z
      .string()
      .max(160)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    category: z.enum([...VALID_CATEGORY_SLUGS, 'all'] as const).optional(),
    type: z
      .string()
      .max(80)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    typeGroup: z
      .string()
      .max(80)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    resourceType: z
      .string()
      .max(80)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    subcategory: z
      .string()
      .max(120)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    subtype: z
      .string()
      .max(100)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    card: z.enum(['not_required', 'required', 'conditional', 'unknown', 'all']).optional(),
    pricing: z.string().max(240).optional(),
    student: z
      .enum(['true', 'false', '1', '0', 'all', 'eligible', 'exclusive', 'not_eligible', 'unknown'])
      .optional(),
    verify: z.enum(['all', 'exclusive', 'eligible', 'required', 'not_required']).optional(),
    status: z
      .enum(['all', 'verified', 'needs_review', 'expired', 'unavailable', 'unverified'])
      .optional(),
    region: z
      .string()
      .max(80)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    official: z.enum(['1', '0', 'true', 'false', 'all']).optional(),
    scope: z
      .string()
      .max(40)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    lang: z
      .string()
      .max(40)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    os: z
      .string()
      .max(40)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    modality: z
      .string()
      .max(40)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    ctx: z
      .string()
      .max(40)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    format: z
      .string()
      .max(40)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    difficulty: z
      .string()
      .max(40)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    topic: z
      .string()
      .max(100)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    language: z
      .string()
      .max(60)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    learningOnly: z.enum(['1', '0', 'true', 'false']).optional(),
    slugs: z
      .string()
      .max(4096)
      .transform((v) => stripControlChars(v).trim())
      .optional(),
    fields: z.enum(['card', 'full']).optional(),
    facets: z.enum(['1', '0', 'true', 'false']).optional(),
    sort: z
      .enum([
        'relevance',
        'use_case',
        'context_desc',
        'recently_added',
        'recently_verified',
        'name_asc',
        'verified',
        'newest',
        'alphabetical',
      ])
      .optional(),
    limit: z
      .string()
      .regex(/^\d+$/)
      .transform((v) => Number.parseInt(v, 10))
      .refine((n) => n >= 1 && n <= 100, { message: 'limit must be between 1 and 100' })
      .optional(),
    offset: z
      .string()
      .regex(/^\d+$/)
      .transform((v) => Number.parseInt(v, 10))
      .refine((n) => n >= 0 && n <= 20000, { message: 'offset must be between 0 and 20000' })
      .optional(),
  })
  .strict();

export type OffersQueryParseResult =
  | { ok: true; options: OfferQueryOptions; includeFacets: boolean }
  | { ok: false; error: string; issues?: Array<{ path: string; message: string }> };

/**
 * Single source of truth for turning raw `/api/offers` query params into typed
 * `OfferQueryOptions`. Shared by the HTTP handler and by the server-side route
 * bootstrap so both produce byte-identical payloads.
 */
export function parseOffersQuery(raw: Record<string, unknown>): OffersQueryParseResult {
  const parsed = offersQuerySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'Invalid query parameters',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }

  const {
    q,
    category,
    type,
    typeGroup,
    resourceType,
    subcategory,
    subtype,
    card,
    pricing,
    student,
    verify,
    status,
    region,
    official,
    scope,
    lang,
    os,
    modality,
    ctx,
    format,
    difficulty,
    topic,
    language,
    learningOnly,
    slugs,
    fields = 'card',
    facets,
    sort,
    limit = 24,
    offset = 0,
  } = parsed.data;

  let pricingModels: PricingModel[] = [];
  if (pricing) {
    const split = pricing.split(',').map((s) => s.trim()).filter(Boolean);
    for (const item of split) {
      if (!VALID_PRICING_VALUES.has(item as PricingModel)) {
        return { ok: false, error: `Invalid pricing model filter: ${item}` };
      }
      pricingModels.push(item as PricingModel);
    }
  }

  let resolvedResourceType: ResourceType | 'all' = 'all';
  let resolvedTypeGroup = typeGroup ?? 'all';
  if (resourceType && resourceType !== 'all') {
    if (VALID_RESOURCE_TYPES.has(resourceType as ResourceType)) {
      resolvedResourceType = resourceType as ResourceType;
    } else {
      return { ok: false, error: `Invalid resourceType filter: ${resourceType}` };
    }
  } else if (type && type !== 'all') {
    if (VALID_RESOURCE_TYPES.has(type as ResourceType) && (!category || category === 'all')) {
      resolvedResourceType = type as ResourceType;
    } else {
      resolvedTypeGroup = type;
    }
  }

  let sortBy: SortOption | undefined;
  if (sort === 'verified' || sort === 'recently_verified') sortBy = 'recently_verified';
  else if (sort === 'newest' || sort === 'recently_added') sortBy = 'recently_added';
  else if (sort === 'alphabetical' || sort === 'name_asc') sortBy = 'name_asc';
  else if (sort === 'use_case' || sort === 'context_desc' || sort === 'relevance') sortBy = sort;

  const normalizedCard: RequirementState | 'all' =
    card === 'not_required' || card === 'required' || card === 'unknown' ? card : 'all';

  let normalizedStudent: StudentAccessState | 'all' | '1' = 'all';
  if (student === 'true') normalizedStudent = 'exclusive';
  else if (student === '1') normalizedStudent = '1';
  else if (
    student === 'eligible' ||
    student === 'exclusive' ||
    student === 'not_eligible' ||
    student === 'unknown'
  ) {
    normalizedStudent = student;
  }

  const slugList = slugs
    ? slugs
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^[a-z0-9-]{1,120}$/.test(s))
        .slice(0, 100)
    : undefined;

  return {
    ok: true,
    includeFacets: facets === '1' || facets === 'true',
    options: {
      q: q ?? '',
      category: category ?? 'all',
      type: resolvedTypeGroup,
      typeGroup: resolvedTypeGroup,
      resourceType: resolvedResourceType,
      subcategory: subcategory ?? 'all',
      subtype: subtype ?? 'all',
      card: normalizedCard,
      pricing: pricingModels,
      student: normalizedStudent,
      verify: verify ?? 'all',
      status: (status as VerificationStatus | 'all') ?? 'all',
      region: region ?? 'all',
      official: official === '1' || official === 'true',
      scope: scope ?? 'all',
      lang: lang ?? 'all',
      os: os ?? 'all',
      modality: (modality as AiModalityId | 'all') ?? 'all',
      ctx: ctx ?? 'all',
      format: (format as LearningFormat | 'all') ?? 'all',
      difficulty: (difficulty as LearningDifficulty | 'all') ?? 'all',
      topic: topic ?? 'all',
      language: language ?? 'all',
      learningOnly: learningOnly === '1' || learningOnly === 'true',
      slugs: slugList,
      sort: sortBy,
      limit,
      offset,
      fields,
    },
  };
}

/** Shape returned by `/api/offers`; identical to the client-side `OffersApiResponse`. */
export interface OffersApiPayload {
  count: number;
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  items: OfferQueryResult['items'];
  facets?: OfferQueryResult['facets'];
}

export function toOffersApiPayload(result: OfferQueryResult): OffersApiPayload {
  return {
    count: result.count,
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    hasMore: result.offset + result.count < result.total,
    items: result.items,
    ...(result.facets ? { facets: result.facets } : {}),
  };
}
