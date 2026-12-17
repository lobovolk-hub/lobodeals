import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModule } from './helpers/load-module.mjs'

const { loadSalesFeed } = await loadModule('lib/sales-source.ts')
const { CampaignSections } = await loadModule('components/campaign-sections.tsx')
const { t } = await loadModule('lib/i18n.ts')
const baseline = { store_slug: 'steam', availability: 'available' }
const complete = { storeSlug: 'steam', availability: 'available', coverage: 'authoritative-complete-current-set' }
const partial = { storeSlug: 'gog', availability: 'available', coverage: 'partial' }
const offline = { storeSlug: 'ubisoft-store', availability: 'temporarily_unavailable' }
const stores = [
  { slug: 'steam', name: 'Steam' }, { slug: 'gog', name: 'GOG' }, { slug: 'ubisoft-store', name: 'Ubisoft Store' },
]
const row = {
  campaign_key: 'gog-known', store_slug: 'gog', source_uid: 'gog-fixture', market: 'US',
  source_url: 'https://www.gog.com/', name: 'Known sale', state: 'live', lifecycle_basis: 'official-source',
  starts_on: null, starts_at: null, ends_on: null, ends_at: null,
  official_url: 'https://www.gog.com/promo/example', artwork_url: null, epic_public_scan_generation: null,
}

test('frontend accepts legacy and expanded endpoints and retains eligible data on a health read failure', async (context) => {
  const env = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY }
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://coverage-fixture.invalid'
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'fixture'
  context.after(() => {
    for (const [name,value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: env.url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.key })) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  let availability = [baseline, { store_slug: 'gog', availability: 'available', coverage: 'partial' },
    { store_slug: 'ubisoft-store', availability: 'temporarily_unavailable', coverage: null },
    { store_slug: 'ea-app', availability: 'temporarily_unavailable', coverage: null }]
  let snapshotStatus = 200
  let healthStatus = 200
  context.mock.method(globalThis, 'fetch', async (url) => url.endsWith('/read_sales_public_snapshot')
    ? Response.json({ epic_public_scan_generation: null, campaigns: [row] }, { status: snapshotStatus })
    : Response.json(availability, { status: healthStatus }))
  const completeRead = await loadSalesFeed()
  assert.deepEqual(completeRead.availability, [{ storeSlug: 'steam', availability: 'available' }, partial, offline])
  assert.equal(completeRead.sourceUnavailable, false)
  assert.equal(completeRead.campaigns[0].id, 'gog-known')
  availability = [{ ...baseline, coverage: 'authoritative-complete-current-set' }]
  assert.deepEqual((await loadSalesFeed()).availability, [complete])
  healthStatus = 503
  const failedHealth = await loadSalesFeed()
  assert.equal(failedHealth.sourceUnavailable, true)
  assert.equal(failedHealth.campaigns[0].id, 'gog-known')
  snapshotStatus = 503
  healthStatus = 200
  const failedSnapshot = await loadSalesFeed()
  assert.equal(failedSnapshot.sourceUnavailable, true)
  assert.deepEqual(failedSnapshot.campaigns, [])
})

test('only global failures get Home notices and selected-store notices keep confirmed campaigns', () => {
  const campaign = {
    id: 'confirmed', storeSlug: 'gog', name: 'Confirmed sale', officialUrl: row.official_url,
    lifecycle: { basis: 'official-source', status: 'live' },
  }
  const render = (locale, options = {}) => {
    const { homePreview = false, campaigns = [], availability = [complete, partial, offline], ...scope } = options
    return renderToStaticMarkup(createElement(CampaignSections, {
      locale, stores, campaigns, initialTime: Date.UTC(2026, 11, 2), idPrefix: 'fixture',
      analyticsSurface: 'sales', homePreview,
      campaignAvailability: { availability, sourceUnavailable: false, ...scope },
    }))
  }
  for (const locale of ['en', 'es']) {
    const noConfirmed = t(locale, 'No campaigns are confirmed with the sources currently available.')
    const stillShown = t(locale, 'Previously confirmed campaigns are still shown.')
    const home = render(locale, { homePreview: true })
    assert.ok(home.includes(noConfirmed))
    assert.doesNotMatch(home, /data-campaign-availability/)
    const global = render(locale, { homePreview: true, sourceUnavailable: true, campaigns: [campaign] })
    assert.match(global, /data-campaign-availability="global"/)
    assert.ok(global.includes(stillShown))
    const filtered = render(locale, { selectedStoreSlug: 'gog', campaigns: [campaign] })
    assert.doesNotMatch(filtered, /data-campaign-availability|Ubisoft Store/)
    assert.ok(!filtered.includes(stillShown))
    assert.match(filtered, /data-sale-campaign-id="confirmed"/)
    const noResults = render(locale, { selectedStoreSlug: 'gog' })
    assert.doesNotMatch(noResults, /data-campaign-availability/)
    assert.ok(noResults.includes(noConfirmed))
    const failedGog = render(locale, { selectedStoreSlug: 'gog', campaigns: [campaign],
      availability: [{ storeSlug: 'gog', availability: 'temporarily_unavailable' }] })
    assert.ok(failedGog.includes(t(locale, 'Campaign updates for {store} are temporarily unavailable.', { store: 'GOG' })))
    assert.ok(failedGog.includes(stillShown))
    const offlineFilter = render(locale, { selectedStoreSlug: 'ubisoft-store' })
    assert.ok(offlineFilter.includes(t(locale, 'Campaign updates for {store} are temporarily unavailable.', { store: 'Ubisoft Store' })))
    assert.ok(!offlineFilter.includes(stillShown))
    const healthy = render(locale, { selectedStoreSlug: 'steam' })
    assert.doesNotMatch(healthy, /data-campaign-availability/)
    assert.ok(!healthy.includes(noConfirmed))
    const allStores = render(locale)
    assert.equal((allStores.match(/data-campaign-availability=/g) ?? []).length, 1)
    assert.ok(allStores.includes(t(locale, 'Campaign updates for {store} are temporarily unavailable.', { store: 'Ubisoft Store' })))
    assert.doesNotMatch(allStores.match(/<aside[^>]*data-campaign-availability[\s\S]*?<\/aside>/)?.[0] ?? '', /GOG/)
  }
})

test('all ten healthy stores with structural or unknown coverage stay free of incident warnings', async () => {
  const { stores: canonicalStores } = await loadModule('lib/stores.ts')
  const confirmed = {
    id: 'confirmed', storeSlug: 'gog', name: 'Confirmed sale', officialUrl: row.official_url,
    lifecycle: { basis: 'official-source', status: 'live' },
  }
  for (const locale of ['en', 'es']) {
    for (const coverage of ['partial', undefined]) {
      const availability = canonicalStores.map(({ slug: storeSlug }) => ({ storeSlug, availability: 'available', coverage }))
      for (const { selectedStoreSlug, aggregate } of [{ aggregate: true }, { selectedStoreSlug: 'gog' }]) {
        const render = (campaigns) => renderToStaticMarkup(createElement(CampaignSections, {
          locale, stores: canonicalStores, campaigns, initialTime: Date.UTC(2026, 11, 2), idPrefix: 'structural',
          analyticsSurface: 'sales', campaignAvailability: { availability, sourceUnavailable: false, selectedStoreSlug, aggregate },
        }))
        const positive = render([confirmed])
        assert.doesNotMatch(positive, /data-campaign-availability/)
        assert.match(positive, /data-sale-campaign-id="confirmed"/)
        const empty = render([])
        assert.doesNotMatch(empty, /data-campaign-availability/)
        assert.ok(empty.includes(t(locale, 'No campaigns are confirmed with the sources currently available.')))
      }
    }
  }
})
