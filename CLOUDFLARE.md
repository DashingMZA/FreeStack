# FreeStack on Cloudflare Workers (`CLOUDFLARE.md`)

FreeStack ships a second deployment target besides the Express server
(`server.ts`): a Cloudflare Worker that serves the same Vite SPA and the same
JSON API from Workers Static Assets. The Express path is untouched — this is
an additional target, not a replacement, and `DEPLOY.md` (Cloudflare as
CDN/reverse-proxy in front of Express) still applies to the Express deployment.

## Architecture

```
browser ──> Cloudflare Worker (worker/src/index.ts)
              ├─ /api/*, /go/:slug, /sitemap.xml, /robots.txt, /llms*.txt,
              │  /.well-known/*     → handled in the Worker
              ├─ /assets/*, /logos/*, /fonts/*, /catalog/*, favicon, og-image
              │                      → Workers Static Assets (dist/)
              └─ everything else    → dist/index.html with per-route meta +
                                       inlined route bootstrap (SPA shell)
```

| Piece | File |
| --- | --- |
| Worker entrypoint | `worker/src/index.ts` (native `fetch`, no Express / Node APIs) |
| Query parsing + filtering | `worker/src/query.ts` (ports `offersQueryParams.ts` + `OfferCatalogIndex.query`; reuses the pure `filterAndSortOffers`, `categoryGroups` and `aiModelMetadata` modules from `src/`) |
| Meta / JSON-LD injection | `worker/src/meta.ts` (ports `htmlMeta.ts`) |
| SEO text responses | `worker/src/seo.ts` (ports the `createApp.ts` generators) |
| URL safety, CSP, HTML escaping | `worker/src/security.ts` (ports `securityUtils.ts` / `contentSecurityPolicy.ts`; WebCrypto instead of `node:crypto`, regex IP checks instead of `node:net`) |
| Catalog loader | `worker/src/catalog.ts` (loads `dist/catalog/*` through the `ASSETS` binding, cached per isolate) |
| Catalog compiler (build time) | `scripts/build-worker-catalog.ts` (runs under `tsx` in Node) |
| Wrangler config | `wrangler.toml` (worker name `freestack`, assets `./dist`, `run_worker_first = true`, build command `npm run build:cf`) |

### Catalog delivery

The full catalog is ~24 MB of JSON — far too big to inline into a Worker
script (1 MiB compressed limit). The build script compiles it into
`dist/catalog/` (build output only, git-ignored):

| Asset | Size | Contents |
| --- | --- | --- |
| `meta.json` | ~407 KiB | counts, categories, precomputed facets (category summaries, learning/students summaries, quality report), `slugToCategory` map |
| `cards.json` | ~11.3 MB | one compact card per offer (7,881), in relevance order |
| `full/<category>.json` | ~17.4 MB total (largest: `mcp.json` ~11 MB) | complete offers per category |

Cards are the `toCardOffer` projection with the `_card` meta dropped and the
fields the Worker filters/searches on restored in full: all tags, full
description, all `free_limits`, full `eligibility.conditions`, full
`learning.topics` and `eligibility.regions`. (`ResourceCard` does not render
the description, so the longer text changes no list UI.) The Worker bundle
itself is ~135 KiB (~38 KiB gzip), well under the limit.

The Worker loads `cards.json` once per isolate (cold start parses ~11 MB;
warm requests are ~30 ms in local dev) and loads one `full/<category>.json`
only for detail pages and `fields=full` list pages.

## API

Base URL is your Worker URL, e.g. `https://freestack.<subdomain>.workers.dev`.
Verified against the Express server on the same catalog — totals, ordering and
detail payloads match (see "Parity" below).

| Endpoint | Worker behaviour |
| --- | --- |
| `GET /api/health` | `{ status: "ok", catalogLoaded, offersCount: 7881, categoriesCount: 11 }` |
| `GET /api/offers` | Same query params and validation as Express (`?q=`, `?category=`, `?card=`, `?pricing=`, `?sort=`, `?limit=` max 100, `?offset=`, `?facets=`, `?fields=card\|full`, `?slugs=`, …). Same payload shape. CORS `*` on GET/HEAD. |
| `GET /api/offers/:slug` | Full offer + 3 related card offers |
| `GET /api/quality-report` | Same counts as Express; see "Differences" for `validationErrors` |
| `POST /api/reports` | **503** — reports are not stored (see below) |
| `GET /api/reports` | **404** — disabled (no durable store on Workers) |
| `GET /go/:slug` | Same allowlisted redirect (`?target=official\|signup\|docs\|pricing`), 302 |
| `GET /sitemap.xml` | 8,060 URLs (9 static + 11 categories + paginated category pages + 7,881 offers), built from the request origin |
| `GET /robots.txt`, `/llms.txt`, `/llms-full.txt` | Same content as Express, origin-aware |
| `GET /.well-known/ai-catalog.json`, `/.well-known/ard.json` | Same content as Express, origin-aware |
| `GET /.well-known/security.txt` | Served from `public/.well-known/security.txt` |
| `GET /`, `/explore`, `/category/:slug`, `/offer/:slug`, … | SPA shell with per-route `<title>`, meta, canonical, JSON-LD and inlined route bootstrap; unknown routes serve the shell with a 404 title/status |

## Run it locally

```bash
npm run build:cf   # vite build + catalog compiler (writes dist/)
npm run dev:cf     # wrangler dev on http://localhost:8787
```

`wrangler` is not a dependency of this repo, so `npx` fetches it on demand.
No `wrangler login` is needed for local dev.

## Deploy

Deploying needs a Cloudflare account and one login on your own machine
(the login cannot be done from here):

```bash
npx wrangler login
npm run deploy:cf   # or: npx wrangler deploy
```

`wrangler deploy` runs `npm run build:cf` first (see `[build]` in
`wrangler.toml`). The first deploy prints the `workers.dev` URL, e.g.
`https://freestack.<subdomain>.workers.dev`. To use a custom domain, add it in
the Cloudflare dashboard under Workers & Pages → freestack → Settings →
Domains, or add a `routes` entry to `wrangler.toml`.

The catalog is bundled at build time, so after a data change lands on `main`,
redeploy the Worker (`npm run deploy:cf` again, or wire Cloudflare Workers
Builds / a GitHub Action with a Cloudflare API token to deploy on push).

No secrets are required: the Worker needs no `SITE_URL` (canonical URLs come
from the request origin) and no `ADMIN_TOKEN` (`GET /api/reports` is disabled).

## Differences from the Express server

Honest list — nothing here is silently faked:

1. **Reports are not stored.** `POST /api/reports` returns 503 with a message
   pointing at GitHub issues, and `GET /api/reports` returns 404. The Express
   server appends reports to `data/reports.json` on disk; Workers have no
   disk. Adding persistence later means a KV / D1 / R2 binding plus an
   `ADMIN_TOKEN` secret — not a code-only change.
2. **No SSR snapshot body.** Express injects a pre-rendered HTML snapshot (and
   a pre-rendered home tree) into the served page; the Worker serves the empty
   `<div id="root">` and React mounts client-side. The per-route meta,
   JSON-LD and inlined route bootstrap are identical, so crawlers still get
   title/meta/canonical and the first client render still has its data without
   a network round trip.
3. **Facets now match Express.** Upstream (commit `1433e4f`) moved
   `includeFacets` into the parsed query options, so Express now returns
   `facets` when `?facets=1` is requested — the old Worker-only superset
   behaviour is gone. One remaining caveat: a `categorySummary` for a
   non-`all` subcategory falls back to that category's `all` summary
   (precomputed at build time).
4. **`quality-report` carries a count, not the error list.** Express returns
   the full `validationErrors` array. The Worker returns
   `validationErrorCount` instead — the array was ~1 MB when the catalog
   failed validation, and does not belong in a per-isolate asset. At this
   commit the count is 0 on both.
5. **List-item projection differs from Express by design.** Express
   `/api/offers` items (and `related` items on offer detail) are the
   truncated card projection: 140-char description, at most 1 free limit,
   tag-filtered `tags`, `conditions: null`, plus a `_card` metadata block.
   The Worker serves the restored cards it searches on (full description,
   all free limits, full tags, full conditions, no `_card`) so its search
   matches Express exactly. Totals, item order and slugs are identical;
   only the per-item payload fields differ. The full `offer` object on
   `/api/offers/:slug` is byte-identical.
5. **Rate limiting is a per-isolate backstop.** The Worker keeps the same
   limits as Express (600/min global, 1,200/min offers API, 60/min `/go/`)
   in memory per isolate, keyed on `CF-Connecting-IP`. Isolates do not share
   state, so set real limits in the Cloudflare dashboard (see below).
6. **No response compression in the Worker itself.** The edge compresses
   responses; the Worker does not Brotli/Gzip them the way Express does.
7. **Cold start.** The first request on a fresh isolate parses `cards.json`
   (~11 MB). Warm requests are fast.

### Cloudflare dashboard rate-limiting rules to set

(Workers → freestack → Security → WAF / Rate limiting; these replace the
in-memory Express limits as the real enforcement.)

| Rule | Match | Action |
| --- | --- | --- |
| Offers API abuse | URI Path starts with `/api/offers` | Rate limit: 1,200 req / 1 min per IP |
| Outbound redirect abuse | URI Path starts with `/go/` | Rate limit: 60 req / 1 min per IP |
| General abuse | All traffic | Rate limit: 600 req / 1 min per IP |

## Parity (verified 2026-12-09, local `wrangler dev` vs Express server, after
upstream sync `1433e4f` + `26d1c4c`)

Same catalog (7,881 offers, 11 categories), same totals, item order and
slugs for: default list, `category=ai-ml`, `q=cloudflare` (55/55),
`q=free postgres` (601/601), `category=mcp&scope=local` (2,671),
`category=mcp&lang=python` (1,505), `card=not_required` (7,848),
`learningOnly=1` (119), `sort=name_asc`, `pricing=open_source` (5,092),
`status=verified` (5,528), `category=ai-ml&modality=text-image` (26),
`category=ai-ml&ctx=1m` (24), `fields=full`, `facets=1`, `tag=no-api-key`
and `tag=cors-enabled`, slug batch, pagination offsets, offer detail (full
offer byte-identical, same 3 related slugs), quality-report
(`schemaValid: true`, 0 errors), sitemap (8,073 URLs, byte-identical),
robots/llms/llms-full/ai-catalog/ard (byte-identical after origin
normalisation), SPA titles/canonical/JSON-LD/bootstrap for `/`,
`/explore`, `/category/mcp`, `/category/mcp/page/2`, `/offer/:slug`,
`/collections`, `/collections/:slug` (all 12 collections) and 404 routes.
Error bodies verified byte-identical (zod v4 issue shapes): `limit=101`,
`limit=abc`, `limit=0`, `card=conditional`, `student=true`,
`sort=verified`, unknown key, multi-error, `q` too long, bad `tag`,
bad `pricing`, bad `slugs`, duplicate `q`, free-form `scope` — all 400;
unknown slug → 404, unknown `/api/*` → 404, polluted query (`q[a]=1`) →
400, `/data/*` and `/server.ts` → 404, `POST /api/reports` → 503,
`GET /api/reports` → 404, `/go/:slug` → 302 to the offer's official URL,
bad `/go` target → 400. The upstream sync also ported the new strict
query validation (new `tag` param, enum-only scope/lang/os/modality/ctx,
sort aliases removed), the curated collections pages, and the new
home/explore/category/offer titles, descriptions and FAQ JSON-LD.

## Repo health

- `npm run validate:data` **passes** on the merged tree (exit 0) — the
  upstream MCP catalog refresh fixed the thousands of verified-source
  errors that failed on pre-sync `main`.
- `npm test`: **116 pass, 0 fail** (was 9 failures pre-sync, all fixed by
  the upstream data + SEO changes).
- `npm run lint` (`tsc --noEmit`) passes with the Worker code included.
- `wrangler deploy --dry-run` passes: Worker bundle 176.81 KiB / 48.80 KiB
  gzip, 1,451 asset files.
