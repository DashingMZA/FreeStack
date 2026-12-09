import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import React from 'react';
import { renderToString } from 'react-dom/server';
import App from '../../App.tsx';
import { escapeHtmlText } from './securityUtils.ts';
import { createApp } from './createApp';
import { resolveRouteMeta, injectHtmlMeta } from './htmlMeta';
import { buildRouteSsrSnapshot } from './ssrSnapshot';
import {
  loadCategoriesFromDisk,
  loadOffersFromDisk,
  loadSourceRegistryFromDisk,
} from '../data/nodeLoader';
import { SEO_COLLECTIONS } from '../seo/collections';

const CATEGORIES = loadCategoriesFromDisk();
const ALL_OFFERS = loadOffersFromDisk();
const SOURCE_REGISTRY = loadSourceRegistryFromDisk();

function stripHtmlToWords(html: string): string[] {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z0-9#]+;/gi, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

describe('On-Page SEO, SSR Crawlability & AI Visibility', () => {
  const offerBySlug = new Map(ALL_OFFERS.map((o) => [o.identity.slug, o]));
  const categoryBySlug = new Map(CATEGORIES.map((c) => [c.slug, c]));

  it('does not ship duplicate offer names (case-insensitive)', () => {
    const seen = new Map<string, string>();
    for (const offer of ALL_OFFERS) {
      const key = offer.identity.name.trim().replace(/\s+/g, ' ').toLowerCase();
      assert.ok(
        !seen.has(key),
        `Duplicate offer name "${offer.identity.name}": ${seen.get(key)} and ${offer.identity.slug}`
      );
      seen.set(key, offer.identity.slug);
    }
  });

  it('does not emit identical titles for distinct offers', () => {
    const seen = new Map<string, string>();
    for (const offer of ALL_OFFERS) {
      const title = resolveRouteMeta(
        `/offer/${offer.identity.slug}`,
        false,
        'https://freestack.ai.studio',
        offerBySlug,
        categoryBySlug
      ).title;
      const key = title.toLowerCase();
      assert.ok(
        !seen.has(key),
        `Duplicate title "${title}": ${seen.get(key)} and ${offer.identity.slug}`
      );
      seen.set(key, offer.identity.slug);
    }
  });

  it('keeps titles <= 60 chars and meta descriptions <= 160 chars across static, category, and offer routes', () => {
    const routesToCheck = [
      '/',
      '/explore',
      '/categories',
      '/learning',
      '/students',
      '/about',
      '/privacy',
      '/privacy-requests',
      '/terms',
      '/design-system',
      ...CATEGORIES.map((c) => `/category/${c.slug}`),
      '/category/mcp/page/2',
      '/category/mcp/page/97',
      '/category/apis-integrations/page/47',
      '/category/ai-ml/page/2',
      ...ALL_OFFERS.slice(0, 30).map((o) => `/offer/${o.identity.slug}`),
    ];

    for (const route of routesToCheck) {
      const meta = resolveRouteMeta(
        route,
        false,
        'https://freestack.ai.studio',
        offerBySlug,
        categoryBySlug,
        ALL_OFFERS
      );
      assert.equal(meta.status, 200, `Expected 200 for ${route}`);
      assert.ok(
        meta.title.length >= 30 && meta.title.length <= 60,
        `Title for ${route} should be 30..60 chars, got ${meta.title.length}: "${meta.title}"`
      );
      assert.ok(
        meta.description.length >= 60 && meta.description.length <= 160,
        `Description for ${route} should be 60..160 chars, got ${meta.description.length}: "${meta.description}"`
      );
      assert.ok(
        meta.canonicalUrl.startsWith('https://freestack.ai.studio'),
        `Canonical for ${route} should use https://freestack.ai.studio`
      );
    }
  });

  it('keeps the thin internal design-system page out of the index', () => {
    const meta = resolveRouteMeta(
      '/design-system',
      false,
      'https://freestack.ai.studio',
      offerBySlug,
      categoryBySlug
    );
    assert.equal(meta.robots, 'noindex, follow');
  });

  it('never truncates an offer title with an ellipsis and never doubles the word Free', () => {
    for (const offer of ALL_OFFERS) {
      const meta = resolveRouteMeta(
        `/offer/${offer.identity.slug}`,
        false,
        'https://freestack.ai.studio',
        offerBySlug,
        categoryBySlug
      );
      const label = `${offer.identity.slug} -> "${meta.title}"`;
      assert.equal(meta.status, 200, label);
      assert.ok(!meta.title.includes('…'), `Offer title must not be ellipsis-clamped: ${label}`);
      assert.ok(
        meta.title.length <= 60 || meta.title === offer.identity.name.trim(),
        `Offer title must fit 60 chars unless it is the untouched offer name: ${label}`
      );
      assert.ok(meta.title.length >= 30, `Offer title must be >= 30 chars: ${label}`);
      if (/\bFree\b/i.test(offer.identity.name)) {
        const suffixOnly = meta.title.split(offer.identity.name).join('');
        assert.ok(
          !/free limits/i.test(suffixOnly),
          `Offer title repeats "Free" before "Free Limits": ${label}`
        );
      }
    }
  });

  it('publishes editorial ownership, a correction route and a review date on /about', () => {
    const snapshot = buildRouteSsrSnapshot({
      pathname: '/about',
      categories: CATEGORIES,
      offers: ALL_OFFERS,
      offerBySlug,
      categoryBySlug,
    });
    assert.match(snapshot, /Editorial ownership/i, 'About page needs a named owner');
    assert.ok(
      snapshot.includes('github.com/aniketkolse/FreeStack/issues/new'),
      'About page needs a public correction route'
    );
    assert.match(snapshot, /Last reviewed: \d{4}-\d{2}-\d{2}/, 'About page needs a visible date');

    const meta = resolveRouteMeta(
      '/about',
      false,
      'https://freestack.ai.studio',
      offerBySlug,
      categoryBySlug
    );
    assert.ok(
      JSON.stringify(meta.jsonLd).includes('dateModified'),
      'About page JSON-LD needs dateModified'
    );
  });

  it('names a responsible editor with a public profile on /about', () => {
    const snapshot = buildRouteSsrSnapshot({
      pathname: '/about',
      categories: CATEGORIES,
      offers: ALL_OFFERS,
      offerBySlug,
      categoryBySlug,
    });
    assert.match(snapshot, /Responsible editor:/i);
    assert.ok(
      snapshot.includes('https://github.com/aniketkolse'),
      'About page should link the responsible editor’s public profile'
    );
    const meta = resolveRouteMeta('/about', false, 'https://freestack.ai.studio', offerBySlug, categoryBySlug);
    assert.ok(JSON.stringify(meta.jsonLd).includes('"@type":"Person"'), 'About JSON-LD should name the editor');
  });

  it('renders cited official sources and verification claims in the offer SSR snapshot', () => {
    const offer = ALL_OFFERS.find(
      (o) => (o.evidence?.sources?.length ?? 0) > 0 && (o.evidence?.claims?.length ?? 0) > 0
    );
    assert.ok(offer, 'Expected at least one offer with evidence');
    const snapshot = buildRouteSsrSnapshot({
      pathname: `/offer/${offer.identity.slug}`,
      categories: CATEGORIES,
      offers: ALL_OFFERS,
      offerBySlug,
      categoryBySlug,
    });
    assert.ok(snapshot.includes('Official Evidence &amp; Sources'), 'Evidence section is missing');
    for (const source of offer.evidence.sources.slice(0, 2)) {
      assert.ok(
        snapshot.includes(`href="${source.url.replace(/&/g, '&amp;')}"`),
        `Missing official source link ${source.url}`
      );
    }
    const quote = offer.evidence.claims[0].quote.slice(0, 60);
    assert.ok(
      snapshot.includes(quote.replace(/&/g, '&amp;')),
      'The first evidence claim quote should be present in the SSR HTML'
    );
  });

  it('marks truncated evidence quotes as truncated', () => {
    const offer = ALL_OFFERS.find((o) => (o.evidence?.claims ?? []).some((c) => c.quote.length > 240));
    assert.ok(offer, 'Expected a long evidence quote in the catalog');
    const claim = offer.evidence.claims.find((c) => c.quote.length > 240)!;
    const expected = escapeHtmlText(`${claim.quote.replace(/\s+/g, ' ').trim().slice(0, 240)}…`);
    const snapshot = buildRouteSsrSnapshot({
      pathname: `/offer/${offer.identity.slug}`,
      categories: CATEGORIES,
      offers: ALL_OFFERS,
      offerBySlug,
      categoryBySlug,
    });
    assert.ok(
      snapshot.includes(expected),
      'A quote cut at 240 chars must include an ellipsis rather than look verbatim'
    );
  });

  it('gives category H1s an intent-bearing heading with a real offer count', () => {
    const categoryCounts: Record<string, number> = {};
    for (const o of ALL_OFFERS) {
      categoryCounts[o.classification.category] =
        (categoryCounts[o.classification.category] ?? 0) + 1;
    }
    const snapshot = buildRouteSsrSnapshot({
      pathname: '/category/mcp',
      categories: CATEGORIES,
      offers: ALL_OFFERS,
      offerBySlug,
      categoryBySlug,
      categoryCounts,
    });
    const h1 = snapshot.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    assert.ok(h1, 'Category snapshot must have an H1');
    const text = h1[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
    assert.equal(
      text,
      `MCP — ${categoryCounts.mcp.toLocaleString('en-US')} Free & Verified Options`,
      'Category H1 should lead with the category, then free intent and the real count'
    );
  });

  it('renders the homepage H1 text exactly once in the React pre-render', () => {
    const html = renderToString(React.createElement(App));
    const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    assert.ok(h1, 'Homepage pre-render must contain an H1');
    const text = h1[1]
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
    assert.equal(text, 'Find more. Spend less. Build anything.');
  });

  it('omits the canonical link and BreadcrumbList gaps on 404 responses', () => {
    const meta = resolveRouteMeta(
      '/this-page-does-not-exist',
      false,
      'https://freestack.ai.studio',
      offerBySlug,
      categoryBySlug
    );
    assert.equal(meta.status, 404);
    assert.equal(meta.canonicalUrl, '', '404 responses must not claim a canonical URL');
    const html = injectHtmlMeta(
      '<html><head><title>x</title><meta name="description" content="" /></head><body></body></html>',
      meta
    );
    assert.ok(!/rel="canonical"/i.test(html), '404 HTML must not contain a canonical link');
  });

  it('emits BreadcrumbList, item counts, and last-verified dates in structured data', () => {
    const offer = ALL_OFFERS[0];
    const offerMeta = resolveRouteMeta(
      `/offer/${offer.identity.slug}`,
      false,
      'https://freestack.ai.studio',
      offerBySlug,
      categoryBySlug
    );
    const offerJson = JSON.stringify(offerMeta.jsonLd);
    assert.ok(offerJson.includes('BreadcrumbList'), 'Offer JSON-LD should include BreadcrumbList');
    assert.ok(offerJson.includes('dateModified'), 'Offer JSON-LD should include dateModified');
    assert.ok(offerJson.includes('/category/'), 'Offer breadcrumb should include its category');

    const catMeta = resolveRouteMeta(
      '/category/mcp',
      false,
      'https://freestack.ai.studio',
      offerBySlug,
      categoryBySlug,
      ALL_OFFERS
    );
    const catJson = JSON.stringify(catMeta.jsonLd);
    assert.ok(catJson.includes('BreadcrumbList'), 'Category JSON-LD should include BreadcrumbList');
    assert.ok(catJson.includes('numberOfItems'), 'Category JSON-LD should expose its item count');
    const mcpCount = ALL_OFFERS.filter((o) => o.classification.category === 'mcp').length;
    assert.ok(
      catJson.includes(`"numberOfItems":${mcpCount}`),
      `Category JSON-LD should report ${mcpCount} MCP items`
    );
  });

  it('generates exact 1 H1, 300+ words, and rich internal links in SSR semantic snapshots', () => {
    const categoryCounts: Record<string, number> = {};
    for (const o of ALL_OFFERS) {
      categoryCounts[o.classification.category] =
        (categoryCounts[o.classification.category] ?? 0) + 1;
    }

    const indexableRoutes = [
      '/',
      '/explore',
      '/categories',
      '/learning',
      '/students',
      '/about',
      '/privacy',
      '/privacy-requests',
      '/terms',
      '/category/ai-ml',
      '/category/mcp',
      '/category/mcp/page/2',
      `/offer/${ALL_OFFERS[0].identity.slug}`,
    ];

    for (const pathname of indexableRoutes) {
      const snapshot = buildRouteSsrSnapshot({
        pathname,
        categories: CATEGORIES,
        offers: ALL_OFFERS,
        offerBySlug,
        categoryBySlug,
        categoryCounts,
      });

      const h1Matches = snapshot.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi) ?? [];
      assert.equal(h1Matches.length, 1, `Expected exactly 1 <h1> for ${pathname}`);

      const words = stripHtmlToWords(snapshot);
      assert.ok(
        words.length >= 300,
        `Expected >= 300 words for ${pathname}, got ${words.length}`
      );

      const internalLinks = snapshot.match(/href="\/[^"]*"/g) ?? [];
      assert.ok(
        internalLinks.length >= 15,
        `Expected >= 15 internal links for ${pathname}, got ${internalLinks.length}`
      );

      assert.ok(
        snapshot.includes('class="fs-ssr-only"'),
        'SSR snapshot must be wrapped in .fs-ssr-only to prevent unstyled visual flash'
      );
    }
  });

  it('never emits an image without descriptive alt text in SSR HTML', () => {
    const snapshot = buildRouteSsrSnapshot({
      pathname: '/',
      categories: CATEGORIES,
      offers: ALL_OFFERS,
      offerBySlug,
      categoryBySlug,
    });
    const images = snapshot.match(/<img\b[^>]*>/gi) ?? [];
    assert.ok(images.length > 0, 'Expected at least one SSR image');
    for (const img of images) {
      assert.match(img, /\balt="[^"]+"/i, `SSR image missing alt: ${img}`);
    }
  });

  it('gives deep offer pages a rotating ring of internal links, not just a sitemap entry', () => {
    const offer = ALL_OFFERS[ALL_OFFERS.length - 1];
    const snapshot = buildRouteSsrSnapshot({
      pathname: `/offer/${offer.identity.slug}`,
      categories: CATEGORIES,
      offers: ALL_OFFERS,
      offerBySlug,
      categoryBySlug,
    });
    assert.ok(
      snapshot.includes('More Verified Free Resources to Explore'),
      'Offer pages need an explicit cross-catalog exploration section'
    );
    const internalLinks = snapshot.match(/href="\/offer\/[a-z0-9-]+"/g) ?? [];
    assert.ok(
      internalLinks.length >= 24,
      `Expected at least 24 offer inlinks on a deep page, got ${internalLinks.length}`
    );
  });

  it('injects OpenGraph, Twitter Card tags, JSON-LD, and SSR snapshot cleanly into HTML', () => {
    const template =
      '<!doctype html><html><head><title>T</title><meta name="description" content="" /><meta property="og:title" content="" /><meta property="og:description" content="" /></head><body><div id="root"></div></body></html>';
    const meta = resolveRouteMeta(
      '/',
      false,
      'https://freestack.ai.studio',
      offerBySlug,
      categoryBySlug
    );
    const snapshot = buildRouteSsrSnapshot({
      pathname: '/',
      categories: CATEGORIES,
      offers: ALL_OFFERS.slice(0, 40),
      offerBySlug,
      categoryBySlug,
    });
    const html = injectHtmlMeta(template, meta, snapshot);
    assert.ok(html.includes('<meta property="og:site_name" content="FreeStack" />'));
    assert.ok(
      html.includes('<meta property="og:image" content="https://freestack.ai.studio/og-image.png" />')
    );
    assert.ok(html.includes('<meta property="og:image:width" content="1200" />'));
    assert.ok(html.includes('<meta property="og:image:height" content="630" />'));
    assert.ok(html.includes('<meta name="twitter:title"'));
    assert.ok(html.includes('<meta name="twitter:description"'));
    assert.ok(
      html.includes('<meta name="twitter:image" content="https://freestack.ai.studio/og-image.png" />')
    );
    assert.ok(html.includes('application/ld+json'));
    // Google retired the sitelinks searchbox, and /search is noindex, so the
    // SearchAction markup no longer has a valid target.
    assert.ok(!html.includes('SearchAction'));
    assert.ok(
      html.includes('<link rel="ard" href="/.well-known/ard.json" />'),
      'Every page should advertise the ARD manifest'
    );
    assert.ok(html.includes('<h1>Find more. Spend less. Build anything.</h1>'));
    assert.ok(html.includes('alt="FreeStack verified free developer directory logo"'));
  });

  describe('Live HTTP endpoints (/robots.txt, /llms.txt, canonical origin, /api X-Robots-Tag)', () => {
    let server: Server;
    let baseUrl: string;
    let port = 0;

    before(async () => {
      const prevSiteUrl = process.env.SITE_URL;
      const prevAppUrl = process.env.APP_URL;
      delete process.env.SITE_URL;
      process.env.APP_URL = 'https://freestack-fallback.asia-east1.run.app';

      const { app } = createApp({
        isProduction: true,
        offers: ALL_OFFERS.slice(0, 60),
        categories: CATEGORIES,
        sourceRegistry: SOURCE_REGISTRY,
        enableRateLimits: false,
        // The home pre-render is a build artifact that does not exist in a fresh
        // CI checkout (tests run before `npm run build`). Inject it explicitly so
        // this suite is self-contained and tests the same path production uses.
        homeSsrBody: renderToString(React.createElement(App)),
      });

      if (prevSiteUrl !== undefined) process.env.SITE_URL = prevSiteUrl;
      if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl;
      else delete process.env.APP_URL;

      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          if (addr && typeof addr === 'object') {
            port = addr.port;
            baseUrl = `http://127.0.0.1:${addr.port}`;
          }
          resolve();
        });
      });
    });

    after(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('allows all 15 AI bots in /robots.txt without Disallow restrictions and serves /llms.txt', async () => {
      const res = await fetch(`${baseUrl}/robots.txt`, {
        headers: { 'X-Forwarded-Host': 'freestack.ai.studio' },
      });
      assert.equal(res.status, 200);
      const txt = await res.text();
      assert.ok(!/^Disallow:/m.test(txt), 'robots.txt should not have Disallow lines restricting AI bots');
      for (const bot of [
        'OAI-SearchBot',
        'PerplexityBot',
        'ChatGPT-User',
        'anthropic-ai',
        'Claude-Web',
        'Perplexity-User',
        'Amazonbot',
        'MistralAI-User',
        'GPTBot',
        'Google-Extended',
        'ClaudeBot',
        'CCBot',
        'Applebot-Extended',
        'Bytespider',
        'Meta-ExternalAgent',
      ]) {
        assert.ok(txt.includes(`User-agent: ${bot}`), `Missing explicit rule for ${bot}`);
      }
      assert.ok(txt.includes('Sitemap: https://freestack.ai.studio/sitemap.xml'));
      assert.ok(
        (txt.match(/Content-Signal: search=yes, ai-input=yes, ai-train=no/g) ?? []).length >= 16,
        'Content-Signal must be declared in the wildcard group and every named bot group'
      );

      const llmsRes = await fetch(`${baseUrl}/llms.txt`, {
        headers: { 'X-Forwarded-Host': 'freestack.ai.studio' },
      });
      assert.equal(llmsRes.status, 200);
      const llmsTxt = await llmsRes.text();
      assert.ok(llmsTxt.includes('# FreeStack'));
      assert.ok(llmsTxt.includes('https://freestack.ai.studio/category/ai-ml'));
      assert.ok(llmsTxt.includes('https://freestack.ai.studio/sitemap.xml'));
      assert.ok(
        llmsTxt.includes('https://freestack.ai.studio/llms-full.txt'),
        'llms.txt should link to llms-full.txt'
      );
      assert.ok(
        llmsTxt.includes('https://freestack.ai.studio/.well-known/ai-catalog.json'),
        'llms.txt should link to the machine-readable catalog'
      );
    });

    it('uses freestack.ai.studio canonical for allowlisted host while rejecting untrusted Host headers', async () => {
      const okRes = await fetch(`${baseUrl}/`, {
        headers: { 'X-Forwarded-Host': 'freestack.ai.studio' },
      });
      assert.equal(okRes.status, 200);
      assert.ok(
        (okRes.headers.get('cache-control') ?? '').includes('s-maxage=300'),
        'Public Home HTML should be edge-cacheable with s-maxage'
      );
      const okHtml = await okRes.text();
      assert.ok(okHtml.includes('<link rel="canonical" href="https://freestack.ai.studio/" />'));
      assert.ok(okHtml.includes('data-freestack-home-ssr="true"'));
      const h1Matches = okHtml.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi) ?? [];
      assert.equal(h1Matches.length, 1, 'Expected exactly 1 <h1> in rendered Home HTML');
      assert.ok(h1Matches[0].includes('Find more.'));
      assert.ok(h1Matches[0].includes('Spend less.'));
      assert.ok(h1Matches[0].includes('Build anything.'));
      assert.ok(
        okHtml.includes('Discover verified free AI models, MCP servers, APIs'),
        'Expected visible hero LCP subtext in SSR HTML'
      );
      assert.ok(okHtml.includes('alt="FreeStack verified free developer directory logo"'));

      // Also verify direct HTTP Host header (since fetch() strips Host as a forbidden header)
      const http = await import('node:http');
      const rawHostHtml = await new Promise<string>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/',
            method: 'GET',
            headers: { Host: 'freestack.ai.studio' },
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () => resolve(body));
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.ok(
        rawHostHtml.includes('<link rel="canonical" href="https://freestack.ai.studio/" />')
      );

      const evilRes = await fetch(`${baseUrl}/`, {
        headers: { 'X-Forwarded-Host': 'evil-attacker.example.org' },
      });
      assert.equal(evilRes.status, 200);
      const evilHtml = await evilRes.text();
      assert.ok(!evilHtml.includes('evil-attacker.example.org'));
      assert.ok(
        evilHtml.includes('https://freestack-fallback.asia-east1.run.app/')
      );
    });

    it('301-redirects /index.html to the canonical homepage', async () => {
      const res = await fetch(`${baseUrl}/index.html`, { redirect: 'manual' });
      assert.equal(res.status, 301, '/index.html must not be served as an indexable duplicate');
      assert.equal(res.headers.get('location'), '/');
    });

    it('inlines the route data payload so the first client render has content', async () => {
      const headers = { 'X-Forwarded-Host': 'freestack.ai.studio' };
      const offerSlug = ALL_OFFERS[0].identity.slug;

      const offerRes = await fetch(`${baseUrl}/offer/${offerSlug}`, { headers });
      assert.equal(offerRes.status, 200);
      const offerHtml = await offerRes.text();
      const offerPayloadMatch = /<script type="application\/json" id="freestack-route-data">([\s\S]*?)<\/script>/.exec(
        offerHtml
      );
      assert.ok(offerPayloadMatch, 'Offer HTML must carry the inlined route data payload');
      const offerPayload = JSON.parse(offerPayloadMatch[1]) as {
        type: string;
        path: string;
        data: { offer: { identity: { slug: string } }; related: unknown[] };
      };
      assert.equal(offerPayload.type, 'offer-detail');
      assert.equal(offerPayload.path, `/offer/${offerSlug}`);
      assert.equal(offerPayload.data.offer.identity.slug, offerSlug);
      assert.ok(Array.isArray(offerPayload.data.related));

      // Payload must match the API response byte-for-byte so hydration cannot diverge.
      const apiRes = await fetch(`${baseUrl}/api/offers/${offerSlug}`, { headers });
      assert.equal(apiRes.status, 200);
      assert.deepEqual(offerPayload.data, await apiRes.json());

      const categoryRes = await fetch(`${baseUrl}/category/mcp`, { headers });
      assert.equal(categoryRes.status, 200);
      const categoryHtml = await categoryRes.text();
      const categoryPayloadMatch =
        /<script type="application\/json" id="freestack-route-data">([\s\S]*?)<\/script>/.exec(
          categoryHtml
        );
      assert.ok(categoryPayloadMatch, 'Category HTML must carry the inlined route data payload');
      const categoryPayload = JSON.parse(categoryPayloadMatch[1]) as {
        type: string;
        queryString: string;
        firstPageKey: string;
        data: { items: unknown[]; total: number };
      };
      assert.equal(categoryPayload.type, 'offers-list');
      assert.equal(categoryPayload.queryString, 'category=mcp&sort=relevance');
      assert.equal(
        categoryPayload.firstPageKey,
        'category=mcp&sort=relevance&limit=24&offset=0&facets=1'
      );
      assert.ok(categoryPayload.data.items.length > 0);

      const listApiRes = await fetch(
        `${baseUrl}/api/offers?${categoryPayload.firstPageKey}`,
        { headers }
      );
      assert.equal(listApiRes.status, 200);
      assert.deepEqual(categoryPayload.data, await listApiRes.json());

      // The payload must never be able to terminate its own script element.
      assert.ok(!offerPayloadMatch[1].includes('<'));
      assert.ok(!categoryPayloadMatch[1].includes('<'));

      // Filtered URLs fall back to fetching, so no payload is emitted for them.
      const filteredRes = await fetch(`${baseUrl}/category/mcp?sort=name_asc`, { headers });
      const filteredHtml = await filteredRes.text();
      assert.ok(!filteredHtml.includes('id="freestack-route-data"'));
    });

    it('includes lastmod on core and category sitemap entries but excludes noindex pages', async () => {
      const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`, {
        headers: { 'X-Forwarded-Host': 'freestack.ai.studio' },
      });
      assert.equal(sitemapRes.status, 200);
      const xml = await sitemapRes.text();
      const entries = xml.split('<url>').slice(1);
      const entryFor = (route: string) =>
        entries.find((e) => e.includes(`<loc>https://freestack.ai.studio${route}</loc>`));
      for (const route of ['/', '/categories', '/category/ai-ml']) {
        const entry = entryFor(route);
        assert.ok(entry, `Sitemap should contain ${route}`);
        assert.match(
          entry,
          /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/,
          `Sitemap entry for ${route} should carry lastmod`
        );
      }
      for (const route of ['/design-system', '/search', '/saved']) {
        assert.ok(!entryFor(route), `Sitemap must not contain noindex route ${route}`);
      }
    });

    it('serves a valid ARD manifest that Lighthouse can accept', async () => {
      const headers = { 'X-Forwarded-Host': 'freestack.ai.studio' };
      const res = await fetch(`${baseUrl}/.well-known/ard.json`, { headers });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      assert.match(res.headers.get('content-type') ?? '', /application\/json/);

      const manifest = (await res.json()) as {
        specVersion: string;
        entries: Array<Record<string, unknown>>;
      };
      assert.ok(Array.isArray(manifest.entries), 'ARD root must carry an entries array');
      assert.ok(manifest.entries.length > 0);

      // The URN grammar the ARD conformance suite enforces.
      const URN_RE =
        /^urn:air:[a-zA-Z0-9.-]+:(?:[a-zA-Z0-9.~!$&'()*+,;=@/-]|%[0-9a-fA-F]{2})+(?::(?:[a-zA-Z0-9.~!$&'()+,;=@/-]|%[0-9a-fA-F]{2})+)?$/;

      for (const entry of manifest.entries) {
        assert.match(String(entry.identifier), URN_RE);
        assert.equal(typeof entry.displayName, 'string');
        assert.ok(
          /^application\/[a-z0-9.+-]+$/.test(String(entry.type)),
          `type must be an application/* media type, got ${String(entry.type)}`
        );
        const hasUrl = typeof entry.url === 'string';
        const hasData = typeof entry.data === 'object' && entry.data !== null;
        assert.equal(hasUrl !== hasData, true, 'Entry must define exactly one of url or data');
        const queries = entry.representativeQueries;
        assert.ok(Array.isArray(queries), 'representativeQueries prevents the 0.9 partial score');
        assert.ok(queries.length >= 2 && queries.length <= 5);
        assert.ok(queries.every((q) => typeof q === 'string' && q.length > 0));
      }
      assert.ok(!('collections' in manifest), 'top-level collections is deprecated in ARD');
    });

    it('301-redirects trailing-slash duplicates to the canonical no-slash URL', async () => {
      for (const { from, to } of [
        { from: '/explore/', to: '/explore' },
        { from: `/offer/${ALL_OFFERS[0].identity.slug}/`, to: `/offer/${ALL_OFFERS[0].identity.slug}` },
        { from: '/category/mcp/', to: '/category/mcp' },
        { from: '/explore/?category=mcp', to: '/explore?category=mcp' },
      ]) {
        const res = await fetch(`${baseUrl}${from}`, { redirect: 'manual' });
        assert.equal(res.status, 301, `${from} must 301 to its canonical form`);
        assert.equal(res.headers.get('location'), to);
      }
    });

    it('serves a machine-readable AI catalog and an llms-full.txt', async () => {
      const headers = { 'X-Forwarded-Host': 'freestack.ai.studio' };
      const catalogRes = await fetch(`${baseUrl}/.well-known/ai-catalog.json`, { headers });
      assert.equal(catalogRes.status, 200);
      assert.match(catalogRes.headers.get('content-type') ?? '', /application\/json/);
      const catalog = (await catalogRes.json()) as {
        name: string;
        sitemap: string;
        categories: Array<{ url: string; offers: number }>;
      };
      assert.equal(catalog.name, 'FreeStack');
      assert.ok(catalog.sitemap.endsWith('/sitemap.xml'));
      assert.ok(catalog.categories.length >= 11, 'AI catalog should enumerate all categories');
      assert.ok(catalog.categories.every((c) => c.url.startsWith('https://freestack.ai.studio/')));

      const fullRes = await fetch(`${baseUrl}/llms-full.txt`, { headers });
      assert.equal(fullRes.status, 200);
      const fullTxt = await fullRes.text();
      assert.ok(fullTxt.includes('# FreeStack'));
      assert.ok(fullTxt.includes('https://freestack.ai.studio/category/mcp'));
      assert.ok(fullTxt.includes('https://freestack.ai.studio/sitemap.xml'));
    });

    it('sets X-Robots-Tag: noindex, nofollow on /api/* responses and serves /sitemap.xml', async () => {
      const apiRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(apiRes.status, 200);
      assert.equal(apiRes.headers.get('x-robots-tag'), 'noindex, nofollow');

      const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`, {
        headers: { 'X-Forwarded-Host': 'freestack.ai.studio' },
      });
      assert.equal(sitemapRes.status, 200);
      const sitemapXml = await sitemapRes.text();
      assert.ok(sitemapXml.includes('<urlset'));
      assert.ok(sitemapXml.includes('https://freestack.ai.studio/'));
      assert.ok(sitemapXml.includes('https://freestack.ai.studio/category/ai-ml'));
    });

    it('301-redirects /category/:slug/page/1 to the hub', async () => {
      const res = await fetch(`${baseUrl}/category/mcp/page/1`, { redirect: 'manual' });
      assert.equal(res.status, 301);
      assert.equal(res.headers.get('location'), '/category/mcp');
    });
  });

  describe('Crawlable category pagination', () => {
    let server: Server;
    let baseUrl: string;
    const headers = { 'X-Forwarded-Host': 'freestack.ai.studio' };

    before(async () => {
      const prevAppUrl = process.env.APP_URL;
      // Full catalog: category page depth depends on real per-category offer counts.
      process.env.APP_URL = 'https://freestack-fallback.asia-east1.run.app';
      const { app } = createApp({
        isProduction: true,
        offers: ALL_OFFERS,
        categories: CATEGORIES,
        sourceRegistry: SOURCE_REGISTRY,
        enableRateLimits: false,
      });
      if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl;
      else delete process.env.APP_URL;

      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          if (addr && typeof addr === 'object') {
            baseUrl = `http://127.0.0.1:${addr.port}`;
          }
          resolve();
        });
      });
    });

    after(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('links page 1 to page 2 with rel=next and a self-canonical hub URL', async () => {
      const res = await fetch(`${baseUrl}/category/mcp`, { headers });
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(
        html.includes('<link rel="canonical" href="https://freestack.ai.studio/category/mcp" />')
      );
      assert.ok(
        html.includes('<link rel="next" href="https://freestack.ai.studio/category/mcp/page/2" />'),
        'Page 1 must advertise page 2 so crawlers can walk the sequence'
      );
      assert.ok(html.includes('href="/category/mcp/page/2"'), 'Page 2 must be a real anchor');
      assert.ok(html.includes('href="/category/mcp/page/97"'), 'Last page must be linked');
    });

    it('serves an indexable, self-canonical deep page with prev/next and its own offer window', async () => {
      const res = await fetch(`${baseUrl}/category/mcp/page/2`, { headers });
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(html.includes('<meta name="robots" content="index, follow" />'));
      assert.ok(
        html.includes('<link rel="canonical" href="https://freestack.ai.studio/category/mcp/page/2" />')
      );
      assert.ok(
        html.includes('<link rel="prev" href="https://freestack.ai.studio/category/mcp" />'),
        'Page 2 prev must be the hub (page 1 canonical)'
      );
      assert.ok(
        html.includes('<link rel="next" href="https://freestack.ai.studio/category/mcp/page/3" />')
      );

      const pageOffers = [...html.matchAll(/href="(\/offer\/[a-z0-9-]+)"/g)].map((m) => m[1]);
      const unique = new Set(pageOffers);
      assert.equal(
        unique.size,
        48,
        `Page 2 should link exactly ${48} distinct offers, got ${unique.size}`
      );
      assert.equal(pageOffers.length, unique.size, 'Page 2 must not repeat an offer');

      // The bootstrap payload must key the same offset the client page hook computes.
      const payloadMatch =
        /<script type="application\/json" id="freestack-route-data">([\s\S]*?)<\/script>/.exec(html);
      assert.ok(payloadMatch, 'Deep pages inline their own page payload');
      const payload = JSON.parse(payloadMatch[1]) as {
        type: string;
        queryString: string;
        firstPageKey: string;
        data: { items: Array<{ identity: { slug: string } }>; offset: number };
      };
      assert.equal(payload.type, 'offers-list');
      assert.equal(payload.queryString, 'category=mcp&sort=relevance');
      assert.equal(
        payload.firstPageKey,
        'category=mcp&sort=relevance&limit=48&offset=48&facets=1'
      );
      assert.equal(payload.data.offset, 48);
      assert.equal(payload.data.items.length, 48);
      assert.deepEqual(
        payload.data.items.map((o) => o.identity.slug),
        [...unique].map((href) => href.replace('/offer/', ''))
      );
    });

    it('lists every category page in the sitemap and 404s past the last page', async () => {
      const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`, { headers });
      const xml = await sitemapRes.text();
      assert.ok(xml.includes('<loc>https://freestack.ai.studio/category/mcp/page/2</loc>'));
      assert.ok(xml.includes('<loc>https://freestack.ai.studio/category/mcp/page/97</loc>'));
      assert.ok(!xml.includes('/category/mcp/page/1</loc>'), 'Page 1 duplicates the hub');
      assert.ok(!xml.includes('/category/mcp/page/98</loc>'), 'Sitemap must not invent pages');

      const lastRes = await fetch(`${baseUrl}/category/mcp/page/97`, { headers });
      assert.equal(lastRes.status, 200);
      const lastHtml = await lastRes.text();
      assert.ok(!lastHtml.includes('rel="next"'), 'The last page must not link forward');

      const beyondRes = await fetch(`${baseUrl}/category/mcp/page/98`, { headers });
      assert.equal(beyondRes.status, 404);
      const beyondHtml = await beyondRes.text();
      assert.ok(beyondHtml.includes('noindex, follow'));
      assert.ok(!beyondHtml.includes('<link rel="canonical"'));
    });

    it('covers every offer in a category across its page window, once', async () => {
      // Small category (3 pages) keeps the walk fast while still proving the windows
      // are contiguous, non-overlapping, and complete.
      const targetSlug = 'databases-backend';
      const categoryOffers = ALL_OFFERS.filter((o) => o.classification.category === targetSlug);
      assert.ok(categoryOffers.length > 48, 'Fixture must span more than one page');
      const seen = new Set<string>();
      const totalPages = Math.ceil(categoryOffers.length / 48);
      for (let page = 1; page <= totalPages; page += 1) {
        const res = await fetch(
          `${baseUrl}${
            page === 1
              ? `/category/${targetSlug}`
              : `/category/${targetSlug}/page/${page}`
          }`,
          { headers }
        );
        assert.equal(res.status, 200);
        const html = await res.text();
        for (const match of html.matchAll(/href="\/offer\/([a-z0-9-]+)"/g)) {
          assert.ok(!seen.has(match[1]), `Offer ${match[1]} linked from two pages`);
          seen.add(match[1]);
        }
      }
      for (const offer of categoryOffers) {
        assert.ok(seen.has(offer.identity.slug), `Offer ${offer.identity.slug} is not crawl-linked`);
      }
    });

    it('serves indexable curated SEO collections with FAQPage schema, zero-CLS bootstrap, tag filtering, and freestack.io host support', async () => {
      const ioHeaders = { 'X-Forwarded-Host': 'freestack.io' };

      // Verify /collections index and every curated collection route
      const indexRes = await fetch(`${baseUrl}/collections`, { headers: ioHeaders });
      assert.equal(indexRes.status, 200);
      const indexHtml = await indexRes.text();
      assert.ok(indexHtml.includes('<link rel="canonical" href="https://freestack.io/collections" />'));
      assert.ok(indexHtml.includes('ItemList'));

      for (const col of SEO_COLLECTIONS) {
        const meta = resolveRouteMeta(
          `/collections/${col.slug}`,
          false,
          'https://freestack.io',
          offerBySlug,
          categoryBySlug,
          ALL_OFFERS
        );
        assert.equal(meta.status, 200, `Expected 200 for /collections/${col.slug}`);
        assert.equal(meta.robots, 'index, follow');
        assert.ok(
          meta.title.length >= 30 && meta.title.length <= 60,
          `Collection title for ${col.slug} must be 30..60 chars, got ${meta.title.length}: "${meta.title}"`
        );
        assert.ok(
          meta.description.length >= 120 && meta.description.length <= 160,
          `Collection description for ${col.slug} must be 120..160 chars, got ${meta.description.length}`
        );
        const jsonLd = JSON.stringify(meta.jsonLd);
        assert.ok(jsonLd.includes('CollectionPage'), `Missing CollectionPage JSON-LD for ${col.slug}`);
        assert.ok(jsonLd.includes('BreadcrumbList'), `Missing BreadcrumbList JSON-LD for ${col.slug}`);
        assert.ok(jsonLd.includes('FAQPage'), `Missing FAQPage JSON-LD for ${col.slug}`);

        const snap = buildRouteSsrSnapshot({
          pathname: `/collections/${col.slug}`,
          categories: CATEGORIES,
          offers: ALL_OFFERS,
          offerBySlug,
          categoryBySlug,
        });
        const h1Matches = snap.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi) ?? [];
        assert.equal(h1Matches.length, 1, `Expected 1 H1 for /collections/${col.slug}`);
        assert.ok(stripHtmlToWords(snap).length >= 300, `Expected >=300 words for /collections/${col.slug}`);
      }

      // Live HTTP test for a tag-filtered collection with inlined bootstrap payload
      const noKeyRes = await fetch(`${baseUrl}/collections/no-api-key-apis`, { headers: ioHeaders });
      assert.equal(noKeyRes.status, 200);
      const noKeyHtml = await noKeyRes.text();
      assert.ok(
        noKeyHtml.includes('<link rel="canonical" href="https://freestack.io/collections/no-api-key-apis" />')
      );
      const payloadMatch =
        /<script type="application\/json" id="freestack-route-data">([\s\S]*?)<\/script>/.exec(noKeyHtml);
      assert.ok(payloadMatch, 'Curated collection must inline zero-CLS route bootstrap data');
      const payload = JSON.parse(payloadMatch[1]) as {
        type: string;
        firstPageKey: string;
        data: { items: unknown[]; total: number };
      };
      assert.equal(payload.type, 'offers-list');
      assert.ok(payload.data.total >= 1000, `Expected 1000+ no-api-key APIs, got ${payload.data.total}`);

      // Verify /api/offers matches bootstrap byte-for-byte
      const apiRes = await fetch(`${baseUrl}/api/offers?${payload.firstPageKey}`, { headers: ioHeaders });
      assert.equal(apiRes.status, 200);
      assert.deepEqual(payload.data, await apiRes.json());

      // Verify sitemap, llms.txt, and ai-catalog.json include curated collections on freestack.io
      const [sitemapRes, llmsRes, aiCatalogRes] = await Promise.all([
        fetch(`${baseUrl}/sitemap.xml`, { headers: ioHeaders }),
        fetch(`${baseUrl}/llms.txt`, { headers: ioHeaders }),
        fetch(`${baseUrl}/.well-known/ai-catalog.json`, { headers: ioHeaders }),
      ]);
      const sitemapXml = await sitemapRes.text();
      assert.ok(sitemapXml.includes('<loc>https://freestack.io/collections</loc>'));
      assert.ok(sitemapXml.includes('<loc>https://freestack.io/collections/no-credit-card</loc>'));
      assert.ok(sitemapXml.includes('<loc>https://freestack.io/collections/free-llm-apis</loc>'));

      const llmsTxt = await llmsRes.text();
      assert.ok(llmsTxt.includes('https://freestack.io/collections/no-api-key-apis'));

      const aiCatalog = (await aiCatalogRes.json()) as {
        counts: { collections: number };
        collections: Array<{ slug: string; url: string; offers: number }>;
      };
      assert.equal(aiCatalog.counts.collections, SEO_COLLECTIONS.length);
      assert.ok(aiCatalog.collections.every((c) => c.url.startsWith('https://freestack.io/collections/')));

      // Verify FAQPage structured data is emitted on Home, Category, and Offer routes
      const homeMeta = resolveRouteMeta('/', false, 'https://freestack.io', offerBySlug, categoryBySlug, ALL_OFFERS);
      assert.ok(JSON.stringify(homeMeta.jsonLd).includes('FAQPage'), 'Home must include FAQPage JSON-LD');
      const offerMeta = resolveRouteMeta(
        `/offer/${ALL_OFFERS[0].identity.slug}`,
        false,
        'https://freestack.io',
        offerBySlug,
        categoryBySlug,
        ALL_OFFERS
      );
      assert.ok(JSON.stringify(offerMeta.jsonLd).includes('FAQPage'), 'Offer must include FAQPage JSON-LD');
    });
  });
});
