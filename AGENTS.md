# LoboDeals — rebuild operating authority

This repository is in the official rebuild of the new LoboDeals.

## Governing authorities

Apply these Project Sources in order:

1. **LoboDeals — Product Definition & Transition Authority — Consolidated Revision** — APPROVED Final Consolidation — 3 September 2026.
2. **LoboDeals — Technical Transition Audit** — APPROVED — 20 August 2026.

The Product Authority defines what is built. The Technical Audit defines the
technical state, dependencies, and gates. Product decisions P1–P11 are CLOSED
and must not be reopened through implementation preference.

Public product copy follows the approved Bilingual Public UI & Acquisition
Addendum (13 September 2026): English at existing unprefixed URLs; neutral
Latin American Spanish under /es. Since 17 Dec 2026 both
languages are indexed (SEO Phase B, see below). Collaboration with Johan is Spanish.

## Later decisions by Johan (17 December 2026)

Johan's explicit decisions outrank the documents above; they are his own
earlier decisions and he may change them. When a request conflicts with them,
explain the conflict, then follow his call and record it here.

- Goal: organic traffic first, then display-ad revenue.
- EA app, Battle.net and Rockstar Store are retired. Between 26 Aug and
  17 Dec 2026 they produced 0, 2 and 0 campaigns. Their profiles return 301
  to `/pc`. Their backend rows stay stored but are never dispatched or
  published.
- A campaign without an official end boundary is published only while the
  monitor keeps confirming it (last 24 hours).
- Home order is the published Sales-first baseline: header, Live now campaign
  carousel, Explore by Platform, Upcoming, PC store profiles, footer.
- Process: implement, run tests, lint and build, show the diff, then commit and
  push on Johan's explicit ok. No formal gate ceremony.
- SEO pages (this supersedes "no internal campaign detail pages"): one sale
  calendar per store at `/sales/[store]` (live, upcoming, past 12 months) and
  one evergreen page per big recurring sale at `/sales/[store]/[series]`
  (`lib/sale-series.ts`). No page per individual campaign. Past campaigns show
  official dates when published; otherwise the monitor's observed days,
  labelled "Seen live on LoboDeals". History comes from the read-only RPC
  `read_sales_public_history()`.
- Do not mark sales up as schema.org `Event`: Google requires a physical
  location and forbids short-term discounts as events (manual-action risk).
- Store identities show each store's official logo, unchanged except for its
  light rendering on the dark UI (nominative use: no endorsement implied). The
  footer carries a trademark notice. Provenance: `docs/service-brand-assets.md`.
- LoboDeals mark (17 Dec 2026): the LoboVolk wolf, unchanged, with a gray
  price-tag outline, a red dot and a red "%" in place of the gamepad. Master
  vector: `docs/brand/lobodeals-mark.svg`; icons and the V3 social image are
  generated from it. The gamepad belongs to LoboVolk and the toggle to LoboMode.
- SEO Phase B: `/es` pages are indexed. Each language page is its own
  canonical, hreflang links en/es with English as x-default, and the sitemap
  lists both languages. Spanish titles are written for Spanish searches.

## Approved product

LoboDeals is a LoboVolk brand with two public functions:

- **Directory:** where to find the approved official digital stores.
- **Sales:** when an official store sale campaign is live or officially
  announced.

The tracked market is the United States. The audience is international, with English and Spanish public UI.

The seven canonical stores are:

1. PlayStation Store
2. Nintendo eShop
3. Xbox Store
4. Steam
5. Epic Games Store
6. GOG
7. Ubisoft Store

Xbox Store is one canonical store projected onto both PC and Xbox.
A campaign belongs primarily to one canonical store; platform pages are
projections of that store relationship.

Do not rebuild price tracking, price histories, a massive game catalog,
individual game search, accounts, authentication, profiles, wishlists,
community, editorial, blog, news, catalog crawling, legacy collectors, workers,
queues, or ingestion pipelines.

Sales cover official store campaigns, not individual discounted products.
Freebies, free games, free weekends, demos, subscription giveaways, and
hardware-only promotions do not qualify as Sales by themselves. Do not infer
product counts unless an official source publishes a reliable count. Do not
reconstruct campaigns by traversing product catalogs.

## Public routes and SEO

Canonical public routes:

- `/`
- `/sales`
- `/playstation`
- `/pc`
- `/nintendo`
- `/xbox`
- `/services/[slug]` for independent store profiles
- `/about`

Single-store ecosystem routing amendment — APPROVED 1 September 2026:

- `/playstation` is the canonical public page for PlayStation and PlayStation Store.
- `/nintendo` is the canonical public page for Nintendo and Nintendo eShop.
- `/xbox` is the canonical public page for Xbox and Xbox Store.
- `/services/playstation-store` returns 301 to `/playstation`.
- `/services/nintendo-eshop` returns 301 to `/nintendo`.
- `/services/microsoft-store` returns 301 to `/xbox`.
- PC remains the multi-store ecosystem hub and Xbox Store remains
  one canonical Directory entity reused by PC and Xbox.

SEO transition:

- `/deals` returns a 301 redirect to `/sales`.
- `/catalog`, `/us/playstation/[slug]`, `/login`, `/profile`, `/tracked`, and
  `/auth/callback` return real 404 responses.
- Do not add broad legacy redirects.
- Do not add a page per individual campaign (see the SEO pages decision above).
- Sitemap output contains only current canonical public routes.
- `robots` must not be used as a substitute for route removal and 404 behavior.

## Frontend and campaign model

The MVP is dark-only: charcoal/dark base, off-white foreground, `#990303`
primary accent, and `#71706E` neutral. The interface is gaming-first, clean,
compact, and dense, without SaaS, storefront, price-tracker, or carousel
dependence. Official campaign artwork is optional enhancement only; the
designed store-identity fallback remains required.

Required home order: sticky header, Live now campaign carousel, Explore by
Platform, Upcoming, PC store profiles, footer.

PC contains Official Stores, Live now, and Upcoming. PlayStation, Nintendo, and
Xbox are single-store ecosystems: their platform pages integrate the objective
information, digital scope, and official CTA for their one canonical store
directly, followed by Live now and Upcoming, without a redundant one-card
Official Stores section. Each remaining independent store profile contains
normalized identity, objective information, platforms, digital scope, official
CTA, Live now, and Upcoming.

Campaign time rules:

- Preserve date-only facts as calendar dates without inventing a time.
- Preserve exact datetimes only when the official source provides an instant
  with timezone.
- Derive lifecycle state from time only when the required official instants are
  exact.
- A source-reported Live/Upcoming state may be represented explicitly; do not
  disguise a manual date guess as a derived state.

The frontend stays decoupled from persistence through `lib/sales-source.ts` and
does not use the Supabase SDK. The approved Sales backend has two new tables,
`sales_campaigns` and `sales_source_health`, plus one Edge Function,
`campaign-monitoring`, with exactly one adapter per canonical store (the
retired EA app, Battle.net and Rockstar adapters remain in code but are not
dispatched). It may
write only those two tables. Never reuse legacy catalog, pricing, ingestion, or
user tables for Sales.

The monitoring scheduler must remain inactive unless all ten adapters have
passed controlled probes, failure isolation is demonstrated, and a complete
manual persisted run is verified not to mutate anything outside the two new
Sales tables. A blocked official source must remain an explicit health failure;
do not substitute a third party, a manual registry, or synthetic data.

Those scheduler gates closed on 26 August 2026. The single active job
`campaign-monitoring-every-4-hours` runs at `0 */4 * * *` and must continue to
invoke all seven active adapters. A blocked adapter is retried every cycle and is never
filtered out of scheduling.

## Current infrastructure and security boundaries

Keep the repository and Git history, GitHub repository, `lobodeals.com` and
useful DNS, the existing Vercel project/integration, the existing Supabase
Project, useful configuration and secrets, appropriate LoboDeals brand assets,
GTM when useful, and `NEXT_PUBLIC_SITE_URL`.

The current Supabase application boundary consists of
`public.sales_campaigns`, `public.sales_source_health`,
`public.campaign_monitor_token_verifier()`, the public read RPCs
`read_sales_public_snapshot()` and `read_sales_public_history()`, Edge Function
`campaign-monitoring`, Vault secret `campaign_monitor_token`, and the single
`campaign-monitoring-every-4-hours` cron job. Keep that boundary small. The
frontend uses only `NEXT_PUBLIC_SUPABASE_URL` and
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`; never introduce a Supabase secret into
the frontend or Vercel runtime.

The legacy Worker, user/account tracking schema, non-user catalog/pricing
backend, and operational `sql/` scripts were retired through their authorized
transition gates. Applied transition migrations in `supabase/migrations/` are
the durable history. Do not recreate or route current work through retired
systems.

## Local authorization and prohibitions

Authorized local product work may create, modify, and delete files; remove dead
npm dependencies; and run tests, lint, and build.

Without later explicit authorization, do not:

- commit, push, deploy, or open a pull request;
- modify production, Vercel, Cloudflare, GitHub remote state, DNS, or domains;
- modify remote Supabase schemas, data, functions, RPC, triggers, cron, Edge
  Functions, Vault, or Auth;
- rotate, delete, or expose secrets;
- use `git reset`, `git clean`, destructive checkout/restore, automatic stash,
  or broad revert.

Preserve user work and never discard the working tree in bulk. Do not create
archive, legacy, backup, `.old`, or `.bak` copies.

## Next.js and verification

This repository uses Next.js 16. When behavior depends on framework details,
inspect the installed documentation under `node_modules/next/dist/docs`.

Public pages are cached copies (29 Dec 2026, to stay inside Vercel's free CPU
quota): rebuilt after 30 minutes, never shown past one hour. Do not read
headers, cookies, `searchParams` or `connection()` in pages, layouts or
components; one such read makes every page render per visit. Each language has
its own root layout (`app/(en)`, `app/es`).

After every broad change run:

- `npm test`
- `npm run lint`
- `npm run build`
- `git status --short`
- `git diff --stat`

Do not commit unless the active gate explicitly authorizes it.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
