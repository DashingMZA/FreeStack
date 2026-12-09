import React from 'react';
import { ArrowLeft, ArrowRight, Layers, Sparkles } from 'lucide-react';
import { SEO_COLLECTIONS } from '../lib/seo/collections';
import { getCategoryBySlug } from '../lib/data/resources';
import { prefetchRouteWithData } from '../lib/router/routePrefetch';
import { getCategoryBgClass } from '../components/illustrations/TocaStickers';

interface CollectionsIndexPageProps {
  onNavigate: (path: string) => void;
  onBack?: (fallbackPath?: string) => void;
}

export function CollectionsIndexPage({ onNavigate, onBack }: CollectionsIndexPageProps) {
  const go = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <div className="max-w-[1360px] mx-auto px-3 sm:px-6 lg:px-8 pt-2 sm:pt-5 pb-8 sm:pb-12 flex flex-col gap-4 sm:gap-7">
      {/* Top Bar & Breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            if (onBack) onBack('/');
            else onNavigate('/');
          }}
          className="bg-midnight-mouth text-daylight font-[var(--font-wallop)] font-semibold text-[12px] sm:text-[13.5px] rounded-full px-3 sm:px-4 py-1 sm:py-1.5 min-h-[32px] sm:min-h-[36px] inline-flex items-center gap-1.5 spring-pill shadow-2xs"
        >
          <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Back to Home</span>
        </a>

        <nav
          aria-label="Breadcrumb"
          className="hidden sm:flex font-[var(--font-inter)] text-[12.5px] sm:text-[13px] text-ink/75 items-center gap-1.5"
        >
          <a href="/" onClick={(e) => go(e, '/')} className="hover:underline py-0.5">
            Home
          </a>
          <span aria-hidden="true">/</span>
          <span className="text-midnight-mouth font-medium">Curated Collections</span>
        </nav>
      </div>

      {/* Hero Banner */}
      <section className="bg-sunshine-yellow rounded-[18px] sm:rounded-[26px] p-4 sm:p-8 md:p-10 flex flex-col gap-2.5 sm:gap-4">
        <div className="inline-flex w-fit items-center gap-1.5 bg-paper text-midnight-mouth font-[var(--font-wallop)] font-bold text-[11px] sm:text-[12.5px] rounded-full px-3 py-1">
          <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{SEO_COLLECTIONS.length} Curated Free Developer Guides</span>
        </div>
        <h1 className="font-[var(--font-wallop)] font-extrabold text-[22px] sm:text-[36px] lg:text-[46px] leading-[1.08] tracking-[-0.03em] text-midnight-mouth max-w-4xl">
          Curated Free Developer Stacks &amp; Resource Guides
        </h1>
        <p className="font-[var(--font-inter)] text-[13px] sm:text-[16px] leading-[1.48] text-ink/90 max-w-3xl">
          Jump directly to the exact free tiers developers search for most: no-credit-card tools, no-API-key public APIs, CORS-enabled browser endpoints, free LLM APIs, official &amp; language-specific MCP servers, always-free cloud hosting, and student tools without a .edu email.
        </p>
      </section>

      {/* Curated Collections Grid */}
      <section aria-label="All curated collections">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-5">
          {SEO_COLLECTIONS.map((col) => {
            const bgClass = getCategoryBgClass(col.accentColor);
            const parentCat = col.parentCategory ? getCategoryBySlug(col.parentCategory) : undefined;
            const href = `/collections/${col.slug}`;
            return (
              <a
                key={col.slug}
                href={href}
                onClick={(e) => go(e, href)}
                onMouseEnter={() => prefetchRouteWithData(href)}
                onFocus={() => prefetchRouteWithData(href)}
                onPointerDown={() => prefetchRouteWithData(href)}
                className="group bg-daylight rounded-[16px] sm:rounded-[24px] p-3.5 sm:p-6 flex flex-col justify-between gap-3 sm:gap-4 border border-midnight-mouth/8 hover:border-midnight-mouth/25 transition-all duration-150"
              >
                <div className="flex flex-col gap-2 sm:gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`${bgClass} text-midnight-mouth font-[var(--font-wallop)] font-bold text-[11px] sm:text-[12px] rounded-full px-2.5 sm:px-3 py-1 inline-flex items-center gap-1`}
                    >
                      <Layers className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>{col.heroEyebrow}</span>
                    </span>
                    {parentCat && (
                      <span className="font-[var(--font-inter)] text-[11px] sm:text-[12px] text-ink/65 truncate">
                        {parentCat.name}
                      </span>
                    )}
                  </div>

                  <h2 className="font-[var(--font-wallop)] font-extrabold text-[16.5px] sm:text-[20px] leading-[1.18] tracking-[-0.02em] text-midnight-mouth group-hover:underline underline-offset-4">
                    {col.name}
                  </h2>

                  <p className="font-[var(--font-inter)] text-[12.5px] sm:text-[14px] leading-[1.45] text-ink/85">
                    {col.heroSummary}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-midnight-mouth/8">
                  <span className="font-[var(--font-wallop)] font-bold text-[12.5px] sm:text-[13.5px] text-midnight-mouth inline-flex items-center gap-1.5">
                    <span>Explore collection</span>
                    <ArrowRight
                      className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5"
                      aria-hidden="true"
                    />
                  </span>
                  <span className="font-[var(--font-inter)] text-[11px] text-ink/60">
                    {col.faqs.length} FAQs included
                  </span>
                </div>
              </a>
            );
          })}
        </div>
      </section>

      {/* Bottom Directory Links */}
      <section className="bg-daylight rounded-[16px] sm:rounded-[24px] p-4 sm:p-7 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-5">
        <div className="max-w-2xl">
          <h2 className="font-[var(--font-wallop)] font-bold text-[16.5px] sm:text-[22px] text-midnight-mouth">
            Want to combine your own custom filters?
          </h2>
          <p className="font-[var(--font-inter)] text-[12.5px] sm:text-[14.5px] text-ink/80 mt-1">
            Use the full FreeStack explorer to filter 7,800+ offers by category, payment card rule, pricing model, MCP runtime, AI modality, or student verification.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <a
            href="/explore"
            onClick={(e) => go(e, '/explore')}
            onMouseEnter={() => prefetchRouteWithData('/explore')}
            className="bg-midnight-mouth text-daylight font-[var(--font-wallop)] font-semibold text-[12.5px] sm:text-[14px] rounded-full px-4 sm:px-5 py-2 min-h-[36px] sm:min-h-[40px] inline-flex items-center gap-1.5 spring-pill"
          >
            <span>Explore full catalog</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
          <a
            href="/categories"
            onClick={(e) => go(e, '/categories')}
            onMouseEnter={() => prefetchRouteWithData('/categories')}
            className="bg-paper text-midnight-mouth font-[var(--font-wallop)] font-semibold text-[12.5px] sm:text-[14px] rounded-full px-4 sm:px-5 py-2 min-h-[36px] sm:min-h-[40px] inline-flex items-center gap-1.5 spring-pill border border-midnight-mouth/12"
          >
            <span>All 11 categories</span>
          </a>
        </div>
      </section>
    </div>
  );
}
