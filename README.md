# LoboDeals

LoboDeals is a LoboVolk product for finding official digital game stores and
their live or announced sale campaigns in the United States market. Its
Directory is a version-controlled registry of seven canonical stores; Sales is
a live public feed of official campaigns, with a sale calendar per store and a
page per big recurring sale. The public interface is bilingual: English at
unprefixed URLs and Spanish under `/es`, both indexed. It covers PlayStation,
PC, Nintendo, and Xbox.

This README is technical and non-authoritative. `AGENTS.md` contains the
repository operating authority, including Johan's later decisions.

## Technical shape

- Next.js 16 App Router
- React 19 and TypeScript
- Tailwind CSS 4
- ESLint 9
- Node test runner
- Supabase Postgres, Edge Functions, Vault, and pg_cron for Sales

The canonical seven-store registry lives in `lib/stores.ts`. `lib/sales.ts`
defines the campaign contract, including store ownership and date-only versus
exact-time semantics. `lib/sales-source.ts` reads the public Sales feed and
the read-only sale history through a small REST boundary; the frontend does
not ship a Supabase SDK or any authentication runtime. Recurring sales are
defined in `lib/sale-series.ts`, and `lib/structured-data.ts` describes
campaigns with official dates as schema.org events.

The Sales backend is isolated in `supabase/`. Its migrations define the two
public tables, `sales_campaigns` and `sales_source_health`, the private
invocation verifier `campaign_monitor_token_verifier()`, and the public read
RPCs `read_sales_public_snapshot()` and `read_sales_public_history()`.
Optional official campaign-page artwork is stored as an HTTPS URL on the
campaign row. The single Edge Function `campaign-monitoring` owns one
official-source adapter per store and writes only those two tables. The EA
app, Battle.net and Rockstar Store adapters remain in code but are retired and
never dispatched. Missing source data is never replaced with a demo or manual
campaign, and an adapter failure does not delete or change confirmed
campaigns from that store. One Vault-authenticated scheduler invokes the seven
active adapters every four hours, including blocked sources. A campaign
without an official end is published only while the monitor keeps confirming
it. Operational details are in `docs/sales-backend.md`.

The LoboDeals mark is generated from `docs/brand/lobodeals-mark.svg`; store
logo provenance is recorded in `docs/service-brand-assets.md`.

## Public routes

Every route below also exists in Spanish under `/es`.

- `/`
- `/sales`
- `/sales/[store]` for the seven store sale calendars
- `/sales/[store]/[series]` for big recurring sales
- `/playstation`
- `/pc`
- `/nintendo`
- `/xbox`
- `/services/[slug]` for the four independent PC store profiles
- `/about`

The three single-store ecosystems are consolidated into their platform routes:
PlayStation Store uses `/playstation`, Nintendo eShop uses `/nintendo`, and
Xbox Store uses `/xbox`. Their former `/services/...` profile URLs, and those
of the retired stores, return specific 301 redirects. `/deals` remains a 301
redirect to `/sales`. Removed catalog, game, authentication, profile, and
tracking routes return 404.

## Local development

- `npm run dev` starts the local development server.
- `npm test` runs the product contract and campaign-model tests.
- `npm run lint` runs ESLint.
- `npm run build` creates a production build.
- `npm run test:http` runs the production-route smoke suite against a local
  production server.

Legacy authentication, tracking, catalog, pricing, and ingestion systems are
retired. The repository has no operational legacy SQL scripts; applied
transition history remains in `supabase/migrations/`.
