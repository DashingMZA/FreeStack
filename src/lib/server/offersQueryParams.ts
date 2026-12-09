import { z } from 'zod';
import type {
  CategorySlug,
  LearningDifficulty,
  LearningFormat,
  PricingModel,
  RequirementState,
  ResourceType,
  SortOption,
  StudentAccessState,
  VerificationStatus,
} from '../../types/resource.ts';
import type { AiModalityId } from '../ai/aiModelMetadata.ts';
import type { OfferQueryOptions, OfferQueryResult } from './offerCatalogIndex.ts';

const CATEGORY_SLUGS: readonly [CategorySlug, ...CategorySlug[]] = [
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
];

const PRICING_MODELS: readonly [PricingModel, ...PricingModel[]] = [
  'completely_free',
  'free_tier',
  'free_credits',
  'student_exclusive',
  'open_source',
  'free_learning_material',
  'free_trial',
  'freemium',
];

const PRICING_MODEL_SET = new Set<string>(PRICING_MODELS);

const RESOURCE_TYPES: readonly [ResourceType, ...ResourceType[]] = [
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
];

const RESOURCE_TYPE_SET = new Set<string>(RESOURCE_TYPES);

const VERIFICATION_STATUSES: readonly [VerificationStatus, ...VerificationStatus[]] = [
  'verified',
  'needs_review',
  'expired',
  'unavailable',
  'unverified',
];

const REQUIREMENT_STATES: readonly [RequirementState, ...RequirementState[]] = [
  'required',
  'not_required',
  'unknown',
];

const STUDENT_ACCESS_STATES: readonly [StudentAccessState, ...StudentAccessState[]] = [
  'eligible',
  'exclusive',
  'not_eligible',
  'unknown',
];

const LEARNING_FORMATS: readonly [LearningFormat, ...LearningFormat[]] = [
  'course',
  'book',
  'documentation',
  'tutorial',
  'roadmap',
  'video',
  'practice',
  'challenge',
  'other',
];

const LEARNING_DIFFICULTIES: readonly [LearningDifficulty, ...LearningDifficulty[]] = [
  'beginner',
  'intermediate',
  'advanced',
  'all_levels',
  'unknown',
];

const SORT_OPTIONS: readonly [SortOption, ...SortOption[]] = [
  'relevance',
  'use_case',
  'context_desc',
  'recently_added',
  'recently_verified',
  'name_asc',
];

const AI_MODALITIES: readonly [AiModalityId, ...AiModalityId[]] = [
  'text',
  'text-image',
  'image',
  'code',
  'audio',
  'embedding',
  'gateway',
];

const SLUG_RE = /^[a-z0-9-]{1,120}$/;

const booleanFlagSchema = z.enum(['0', '1', 'true', 'false']);

const offersQuerySchema = z
  .object({
    q: z.string().max(120).optional(),
    category: z.enum(['all', ...CATEGORY_SLUGS]).optional(),
    type: z.string().max(64).optional(),
    typeGroup: z.string().max(64).optional(),
    resourceType: z.enum(['all', ...RESOURCE_TYPES]).optional(),
    subcategory: z.string().max(100).optional(),
    subtype: z.string().max(100).optional(),
    tag: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9:_ -]{1,64}$/, 'Invalid tag filter value')
      .optional(),
    card: z.enum(['all', ...REQUIREMENT_STATES]).optional(),
    pricing: z
      .string()
      .max(240)
      .refine(
        (val) => {
          if (!val.trim()) return true;
          const parts = val
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
          return parts.length <= 10 && parts.every((p) => PRICING_MODEL_SET.has(p));
        },
        { message: 'Invalid pricing filter value' }
      )
      .optional(),
    student: z.enum(['all', '1', ...STUDENT_ACCESS_STATES]).optional(),
    verify: z.enum(['all', 'exclusive', 'eligible', 'required', 'not_required']).optional(),
    status: z.enum(['all', ...VERIFICATION_STATUSES]).optional(),
    region: z.string().max(64).optional(),
    official: booleanFlagSchema.optional(),
    scope: z.enum(['all', 'local', 'cloud', 'embedded']).optional(),
    lang: z
      .enum(['all', 'typescript', 'python', 'go', 'rust', 'java', 'csharp', 'cpp', 'ruby'])
      .optional(),
    os: z.enum(['all', 'macos', 'windows', 'linux']).optional(),
    modality: z.enum(['all', ...AI_MODALITIES]).optional(),
    ctx: z.enum(['all', '1m', '256k', '128k', '32k']).optional(),
    format: z.enum(['all', ...LEARNING_FORMATS]).optional(),
    difficulty: z.enum(['all', ...LEARNING_DIFFICULTIES]).optional(),
    topic: z.string().max(80).optional(),
    language: z.string().max(64).optional(),
    learningOnly: booleanFlagSchema.optional(),
    slugs: z
      .string()
      .max(6000)
      .refine(
        (val) => {
          if (!val.trim()) return true;
          const parts = val
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
          return parts.length <= 100 && parts.every((s) => SLUG_RE.test(s));
        },
        { message: 'Invalid slugs list' }
      )
      .optional(),
    sort: z.enum(SORT_OPTIONS).optional(),
    limit: z
      .string()
      .regex(/^\d{1,4}$/, 'limit must be an integer')
      .transform((v) => Number.parseInt(v, 10))
      .refine((n) => n >= 1 && n <= 100, 'limit must be between 1 and 100')
      .optional(),
    offset: z
      .string()
      .regex(/^\d{1,6}$/, 'offset must be a non-negative integer')
      .transform((v) => Number.parseInt(v, 10))
      .refine((n) => n >= 0 && n <= 20000, 'offset must be between 0 and 20000')
      .optional(),
    fields: z.enum(['card', 'full']).optional(),
    facets: booleanFlagSchema.optional(),
  })
  .strict();

export type ParseOffersQueryResult =
  | { ok: true; options: OfferQueryOptions }
  | { ok: false; error: string; issues?: z.ZodIssue[] };

function isTruthyFlag(val: string | undefined): boolean {
  return val === '1' || val === 'true';
}

/**
 * Strictly validates and normalizes raw `/api/offers` query parameters.
 * Rejects duplicate/polluted array parameters, unknown keys, and out-of-range limits.
 */
export function parseOffersQuery(rawQuery: Record<string, unknown>): ParseOffersQueryResult {
  const flatQuery: Record<string, string> = {};

  for (const [key, value] of Object.entries(rawQuery ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value) || typeof value !== 'string') {
      return {
        ok: false,
        error: 'Duplicate or non-scalar query parameters are not allowed',
      };
    }
    flatQuery[key] = value;
  }

  const parsed = offersQuerySchema.safeParse(flatQuery);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'Invalid query parameters',
      issues: parsed.error.issues,
    };
  }

  const data = parsed.data;

  const pricing = data.pricing
    ? (data.pricing
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean) as PricingModel[])
    : undefined;

  const slugs = data.slugs
    ? data.slugs
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  let resourceType: ResourceType | 'all' | undefined = data.resourceType;
  let typeVal: string | undefined = data.type;
  if (!resourceType && data.type && (data.type === 'all' || RESOURCE_TYPE_SET.has(data.type))) {
    resourceType = data.type as ResourceType | 'all';
    typeVal = undefined;
  }

  const options: OfferQueryOptions = {
    ...(data.q !== undefined ? { q: data.q } : {}),
    ...(data.category !== undefined ? { category: data.category } : {}),
    ...(typeVal !== undefined ? { type: typeVal } : {}),
    ...(data.typeGroup !== undefined ? { typeGroup: data.typeGroup } : {}),
    ...(resourceType !== undefined ? { resourceType } : {}),
    ...(data.subcategory !== undefined ? { subcategory: data.subcategory } : {}),
    ...(data.subtype !== undefined ? { subtype: data.subtype } : {}),
    ...(data.tag !== undefined ? { tag: data.tag } : {}),
    ...(data.card !== undefined ? { card: data.card } : {}),
    ...(pricing && pricing.length > 0 ? { pricing } : {}),
    ...(data.student !== undefined ? { student: data.student } : {}),
    ...(data.verify !== undefined ? { verify: data.verify } : {}),
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.region !== undefined ? { region: data.region } : {}),
    ...(data.official !== undefined ? { official: isTruthyFlag(data.official) } : {}),
    ...(data.scope !== undefined ? { scope: data.scope } : {}),
    ...(data.lang !== undefined ? { lang: data.lang } : {}),
    ...(data.os !== undefined ? { os: data.os } : {}),
    ...(data.modality !== undefined ? { modality: data.modality } : {}),
    ...(data.ctx !== undefined ? { ctx: data.ctx } : {}),
    ...(data.format !== undefined ? { format: data.format } : {}),
    ...(data.difficulty !== undefined ? { difficulty: data.difficulty } : {}),
    ...(data.topic !== undefined ? { topic: data.topic } : {}),
    ...(data.language !== undefined ? { language: data.language } : {}),
    ...(data.learningOnly !== undefined ? { learningOnly: isTruthyFlag(data.learningOnly) } : {}),
    ...(slugs && slugs.length > 0 ? { slugs } : {}),
    ...(data.sort !== undefined ? { sort: data.sort } : {}),
    limit: data.limit ?? 24,
    offset: data.offset ?? 0,
    fields: data.fields ?? 'card',
    includeFacets: isTruthyFlag(data.facets),
  };

  return { ok: true, options };
}

export interface OffersApiPayload {
  count: number;
  total: number;
  limit: number;
  offset: number;
  items: OfferQueryResult['items'];
  facets?: OfferQueryResult['facets'];
}

/**
 * Formats an OfferCatalogIndex query result into the public `/api/offers` JSON payload.
 */
export function toOffersApiPayload(result: OfferQueryResult): OffersApiPayload {
  return {
    count: result.count,
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    items: result.items,
    ...(result.facets ? { facets: result.facets } : {}),
  };
}
