import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, HelpCircle, Layers, Search, X } from 'lucide-react';
import {
  getSeoCollectionBySlug,
  type SeoCollectionDefinition,
} from '../lib/seo/collections';
import { getCategoryBySlug } from '../lib/data/resources';
import { useDebouncedValue, usePaginatedOffersQuery } from '../lib/data/useOffersApi';
import { prefetchRouteWithData } from '../lib/router/routePrefetch';
import { getBackNavigationMeta } from '../lib/router/navigationHistory';
import { getCategoryBgClass } from '../components/illustrations/TocaStickers';
import { ResourceCard } from '../components/offers/ResourceCard';
import {
  CardGridSkeleton,
  InfiniteLoadMore,
  OffersErrorState,
} from '../components/offers/CardGridSkeleton';
import { ErrorFallbackPage } from '../components/layout/ErrorFallbackPage';

interface CollectionDetailPageProps {
  slug: string;
  onNavigate: (path: string) => void;
  onBack?: (fallbackPath?: string) => void;
  previousPath?: string | null;
}

export function CollectionDetailPage({
  slug,
  onNavigate,
  onBack,
  previousPath = null,
}: CollectionDetailPageProps) {
  const collection = getSeoCollectionBySlug(slug);
  const [localQuery, setLocalQuery] = useState('');
  const debouncedQuery = useDebouncedValue(localQuery.trim(), 180);

  const effectiveQueryString = useMemo(() => {
    if (!collection) return '';
    if (!debouncedQuery) return collection.apiQueryString;
    return `${collection.apiQueryString}&q=${encodeURIComponent(debouncedQuery)}`;
  }, [collection, debouncedQuery]);

  const {
    items,
    total,
    hasMore,
    isInitialLoading,
    isFetchingMore,
    isTransitioning,
    error,
    loadMore,
    retry,
  } = usePaginatedOffersQuery(effectiveQueryString, 24, { enabled: Boolean(collection) });

  if (!collection) {
    return (
      <ErrorFallbackPage
        explicitVariant="not_found"
        notFound
        onNavigate={onNavigate}
        onBack={() => {
          if (onBack) onBack('/collections');
          else onNavigate('/collections');
        }}
        backLabel="Back to Collections"
        backHref="/collections"
      />
    );
  }

  const parentCategory = collection.parentCategory
    ? getCategoryBySlug(collection.parentCategory)
    : undefined;
  const bgClass = getCategoryBgClass(collection.accentColor);
  const relatedCollections = collection.relatedSlugs
    .map((s) => getSeoCollectionBySlug(s))
    .filter((c): c is SeoCollectionDefinition => Boolean(c));

  const backMeta = getBackNavigationMeta(previousPath, '/collections', {
    getCategoryName: (catSlug) => getCategoryBySlug(catSlug)?.name,
  });

  const go = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <div className="max-w-[1360px] mx-auto px-3 sm:px-6 lg:px-8 pt-2 sm:pt-5 pb-8 sm:pb-12 flex flex-col gap-4 sm:gap-7">
      {/* Top Back, Parent Category & Breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
          <a
            href={backMeta.targetHref}
            onClick={(e) => {
              e.preventDefault();
              if (onBack) onBack('/collections');
              else onNavigate(backMeta.targetHref);
            }}
            className="bg-midnight-mouth text-daylight font-[var(--font-wallop)] font-semibold text-[12px] sm:text-[13.5px] rounded-full px-3 sm:px-4 py-1 sm:py-1.5 min-h-[32px] sm:min-h-[36px] inline-flex items-center gap-1.5 spring-pill shadow-2xs"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate max-w-[200px] sm:max-w-[320px]">{backMeta.label}</span>
          </a>

          {parentCategory && (
            <a
              href={`/category/${parentCategory.slug}`}
              onClick={(e) => go(e, `/category/${parentCategory.slug}`)}
              onMouseEnter={() => prefetchRouteWithData(`/category/${parentCategory.slug}`)}
              className="bg-daylight text-midnight-mouth font-[var(--font-wallop)] font-semibold text-[11.5px] sm:text-[13px] rounded-full px-2.5 sm:px-3.5 py-1 sm:py-1.5 min-h-[32px] sm:min-h-[36px] inline-flex items-center gap-1.5 spring-pill border border-midnight-mouth/10"
            >
              <span>All {parentCategory.name}</span>
            </a>
          )}
        </div>

        <nav
          aria-label="Breadcrumb"
          className="hidden sm:flex font-[var(--font-inter)] text-[12.5px] sm:text-[13px] text-ink/75 flex-wrap items-center gap-1.5"
        >
          <a href="/" onClick={(e) => go(e, '/')} className="hover:underline py-0.5">
            Home
          </a>
          <span aria-hidden="true">/</span>
          <a
            href="/collections"
            onClick={(e) => go(e, '/collections')}
            className="hover:underline py-0.5"
          >
            Curated Collections
          </a>
          <span aria-hidden="true">/</span>
          <span className="text-midnight-mouth font-medium">{collection.shortLabel}</span>
        </nav>
      </div>

      {/* Hero Header */}
      <section
        className={`${bgClass} rounded-[18px] sm:rounded-[26px] p-4 sm:p-8 md:p-9 flex flex-col gap-2.5 sm:gap-4`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="bg-paper text-midnight-mouth font-[var(--font-wallop)] font-bold text-[11px] sm:text-[12.5px] rounded-full px-3 py-1 inline-flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{collection.heroEyebrow}</span>
          </span>
          {total > 0 && (
            <span className="bg-midnight-mouth text-daylight font-[var(--font-wallop)] font-semibold text-[11px] sm:text-[12.5px] rounded-full px-3 py-1 tabular-nums">
              {total.toLocaleString('en-US')} free resources
            </span>
          )}
        </div>

        <h1 className="font-[var(--font-wallop)] font-extrabold text-[21px] sm:text-[36px] lg:text-[44px] leading-[1.08] tracking-[-0.03em] text-midnight-mouth max-w-4xl">
          {collection.heroHeading}
        </h1>

        <p className="font-[var(--font-inter)] text-[13px] sm:text-[15.5px] leading-[1.48] text-ink/90 max-w-3xl">
          {collection.heroSummary}
        </p>

        {/* Quick in-collection search */}
        <div className="relative max-w-xl w-full mt-1">
          <Search
            className="w-4 h-4 text-midnight-mouth/55 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={localQuery}
            onChange={(e) => setLocalQuery(e.target.value)}
            placeholder={`Filter within ${collection.shortLabel.toLowerCase()}…`}
            aria-label={`Filter within ${collection.name}`}
            className="w-full bg-paper text-midnight-mouth placeholder:text-ink/50 font-[var(--font-inter)] text-[13px] sm:text-[14.5px] rounded-full pl-10 pr-10 py-2 sm:py-2.5 min-h-[38px] sm:min-h-[42px] border border-midnight-mouth/15 focus:outline-none focus:ring-2 focus:ring-midnight-mouth"
          />
          {localQuery && (
            <button
              type="button"
              onClick={() => setLocalQuery('')}
              aria-label="Clear filter"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full inline-flex items-center justify-center text-midnight-mouth/70 hover:bg-daylight cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </section>

      {/* Editorial Context */}
      <section className="bg-daylight rounded-[15px] sm:rounded-[22px] p-3.5 sm:p-6">
        <p className="font-[var(--font-inter)] text-[12.5px] sm:text-[14.5px] leading-[1.55] text-ink/90">
          {collection.editorialIntro}
        </p>
      </section>

      {/* Live Offers Grid */}
      <section aria-label={`${collection.name} resources`} className="flex flex-col gap-3 sm:gap-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-[var(--font-wallop)] font-extrabold text-[17.5px] sm:text-[24px] text-midnight-mouth">
            {debouncedQuery
              ? `Matching "${debouncedQuery}" (${total.toLocaleString('en-US')})`
              : `Top ${collection.shortLabel} Resources (${total.toLocaleString('en-US')})`}
          </h2>
          {isTransitioning && (
            <span className="font-[var(--font-inter)] text-[12px] text-ink/65">Updating…</span>
          )}
        </div>

        {error && items.length === 0 ? (
          <OffersErrorState message={error} onRetry={retry} onNavigate={onNavigate} />
        ) : isInitialLoading && items.length === 0 ? (
          <CardGridSkeleton count={6} />
        ) : items.length === 0 ? (
          <div className="bg-daylight rounded-[16px] sm:rounded-[24px] p-6 sm:p-10 text-center flex flex-col items-center gap-3">
            <p className="font-[var(--font-wallop)] font-bold text-[16px] sm:text-[20px] text-midnight-mouth">
              No tools matched &ldquo;{debouncedQuery}&rdquo; in this collection.
            </p>
            <button
              type="button"
              onClick={() => setLocalQuery('')}
              className="bg-midnight-mouth text-daylight font-[var(--font-wallop)] font-semibold text-[13px] rounded-full px-4 py-2 spring-pill cursor-pointer"
            >
              Reset search filter
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4">
              {items.map((offer) => (
                <ResourceCard
                  key={offer.identity.slug}
                  offer={offer}
                  onNavigate={onNavigate}
                />
              ))}
            </div>
            <InfiniteLoadMore
              hasMore={hasMore}
              isFetchingMore={isFetchingMore}
              remainingCount={Math.max(0, total - items.length)}
              onLoadMore={loadMore}
            />
          </>
        )}
      </section>

      {/* Visible FAQ Section (mirrors FAQPage JSON-LD 1:1) */}
      <section className="bg-daylight rounded-[16px] sm:rounded-[24px] p-4 sm:p-7 flex flex-col gap-3 sm:gap-4">
        <div className="flex items-center gap-2">
          <HelpCircle className="w-4 h-4 sm:w-5 sm:h-5 text-midnight-mouth shrink-0" aria-hidden="true" />
          <h2 className="font-[var(--font-wallop)] font-extrabold text-[17.5px] sm:text-[24px] leading-[1.15] text-midnight-mouth">
            Frequently Asked Questions
          </h2>
        </div>
        <dl className="grid grid-cols-1 md:grid-cols-3 gap-2.5 sm:gap-4">
          {collection.faqs.map((faq) => (
            <div
              key={faq.question}
              className="bg-paper rounded-[13px] sm:rounded-[18px] p-3.5 sm:p-5 flex flex-col gap-1.5"
            >
              <dt className="font-[var(--font-wallop)] font-bold text-[13.5px] sm:text-[15.5px] leading-[1.3] text-midnight-mouth">
                {faq.question}
              </dt>
              <dd className="font-[var(--font-inter)] text-[12px] sm:text-[13.5px] leading-[1.5] text-ink/85">
                {faq.answer}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Related Curated Collections */}
      {relatedCollections.length > 0 && (
        <section className="flex flex-col gap-3 sm:gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-[var(--font-wallop)] font-extrabold text-[17.5px] sm:text-[24px] text-midnight-mouth">
              Related Free Developer Stacks
            </h2>
            <a
              href="/collections"
              onClick={(e) => go(e, '/collections')}
              className="font-[var(--font-wallop)] font-semibold text-[12.5px] sm:text-[14px] text-midnight-mouth hover:underline underline-offset-4 inline-flex items-center gap-1"
            >
              <span>View all collections</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
            {relatedCollections.map((rel) => {
              const href = `/collections/${rel.slug}`;
              return (
                <a
                  key={rel.slug}
                  href={href}
                  onClick={(e) => go(e, href)}
                  onMouseEnter={() => prefetchRouteWithData(href)}
                  className="bg-daylight rounded-[14px] sm:rounded-[20px] p-3.5 sm:p-5 flex flex-col justify-between gap-2 border border-midnight-mouth/8 hover:border-midnight-mouth/25 transition-colors"
                >
                  <div>
                    <p className="font-[var(--font-wallop)] font-bold text-[14px] sm:text-[16px] text-midnight-mouth leading-[1.25]">
                      {rel.name}
                    </p>
                    <p className="font-[var(--font-inter)] text-[12px] sm:text-[13px] text-ink/75 mt-1 line-clamp-2">
                      {rel.heroSummary}
                    </p>
                  </div>
                  <span className="font-[var(--font-wallop)] font-semibold text-[12px] text-midnight-mouth inline-flex items-center gap-1 pt-1">
                    <span>Open guide</span>
                    <ArrowRight className="w-3 h-3" aria-hidden="true" />
                  </span>
                </a>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
