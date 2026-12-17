import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModule } from './helpers/load-module.mjs'

const calendar = await loadModule('lib/sale-calendar.ts')
const series = await loadModule('lib/sale-series.ts')
const { stores } = await loadModule('lib/stores.ts')
const { PastCampaignList } = await loadModule('components/sale-calendar-parts.tsx')

const row = (overrides = {}) => ({
  campaign_key: 'steam-1', store_slug: 'steam', name: 'Steam Autumn Sale',
  starts_on: '2026-10-01', starts_at: null, ends_on: null, ends_at: '2026-10-08T17:00:00+00:00',
  first_seen_at: '2026-09-20T10:00:00+00:00', last_confirmed_at: '2026-10-08T16:00:00+00:00',
  official_url: 'https://store.steampowered.com/', ...overrides,
})
const now = Date.parse('2026-12-17T12:00:00Z')

test('history rows keep official boundaries and drop retired stores or invalid rows', () => {
  const campaign = calendar.toHistoryCampaign(row())
  assert.deepEqual(campaign.starts, { precision: 'date', date: '2026-10-01' })
  assert.deepEqual(campaign.ends, { precision: 'datetime', dateTime: '2026-10-08T17:00:00+00:00' })
  assert.equal(campaign.firstSeen, '2026-09-20')
  assert.equal(calendar.toHistoryCampaign(row({ store_slug: 'ea-app' })), undefined)
  assert.equal(calendar.toHistoryCampaign(row({ official_url: 'http://insecure.example' })), undefined)
  assert.equal(calendar.toHistoryCampaign(row({ starts_on: '2026-02-30' })).starts, undefined)
})

test('a campaign is past only outside the snapshot and after its official end or last sighting', () => {
  const ended = calendar.toHistoryCampaign(row())
  assert.equal(calendar.isPastCampaign(ended, new Set(), now), true)
  assert.equal(calendar.isPastCampaign(ended, new Set(['steam-1']), now), false)
  const future = calendar.toHistoryCampaign(row({ ends_at: '2027-01-04T18:00:00+00:00' }))
  assert.equal(calendar.isPastCampaign(future, new Set(), now), false)
  const undatedFresh = calendar.toHistoryCampaign(row({ starts_on: null, ends_at: null, last_confirmed_at: '2026-12-17T08:00:00Z' }))
  assert.equal(calendar.isPastCampaign(undatedFresh, new Set(), now), false)
  const undatedStale = calendar.toHistoryCampaign(row({ starts_on: null, ends_at: null, last_confirmed_at: '2026-12-01T08:00:00Z' }))
  assert.equal(calendar.isPastCampaign(undatedStale, new Set(), now), true)
})

test('past lists are newest first and limited to the last 12 months unless unbounded', () => {
  const recent = calendar.toHistoryCampaign(row({ campaign_key: 'a' }))
  const older = calendar.toHistoryCampaign(row({ campaign_key: 'b', starts_on: '2025-10-01', ends_at: '2025-10-08T17:00:00Z' }))
  const newer = calendar.toHistoryCampaign(row({ campaign_key: 'c', starts_on: '2026-11-01', ends_at: '2026-11-08T17:00:00Z' }))
  assert.deepEqual(calendar.pastCampaigns([recent, older, newer], new Set(), now).map(({ id }) => id), ['c', 'a'])
  assert.deepEqual(calendar.pastCampaigns([recent, older, newer], new Set(), now, Infinity).map(({ id }) => id), ['c', 'a', 'b'])
})

test('dates are official when the store published them, otherwise labelled observations', () => {
  const official = calendar.campaignDates(calendar.toHistoryCampaign(row()))
  assert.deepEqual(official, { basis: 'official', from: '2026-10-01', to: '2026-10-08' })
  assert.equal(calendar.formatDayRange(official, 'en'), 'Oct 1, 2026 – Oct 8, 2026')
  assert.equal(calendar.formatDayRange(official, 'es'), '1 oct 2026 – 8 oct 2026')
  const observed = calendar.campaignDates(calendar.toHistoryCampaign(row({ starts_on: null, ends_at: null })))
  assert.deepEqual(observed, { basis: 'observed', from: '2026-09-20', to: '2026-10-08' })

  const html = renderToStaticMarkup(createElement(PastCampaignList, {
    locale: 'en',
    campaigns: [calendar.toHistoryCampaign(row()), calendar.toHistoryCampaign(row({ campaign_key: 'x', name: 'Weekly Deals', starts_on: null, ends_at: null }))],
  }))
  assert.match(html, /data-date-basis="official"[^]*Official dates/)
  assert.match(html, /data-date-basis="observed"[^]*Seen live on LoboDeals/)
  assert.match(html, /href="\/sales\/steam\/autumn-sale"/)
})

test('every active store has one calendar and series match only their own store', () => {
  assert.equal(series.storeCalendarRoutes.length, stores.length)
  assert.equal(new Set(series.saleSeriesRoutes).size, series.saleSeriesRoutes.length)
  assert.ok(series.saleSeries.every((entry) => stores.some((store) => store.slug === entry.storeSlug)))
  assert.equal(series.matchSaleSeries('steam', 'Steam Winter Sale')?.slug, 'winter-sale')
  assert.equal(series.matchSaleSeries('steam', 'Winter Sale 2026 Featured Deep Discounts'), undefined)
  assert.equal(series.matchSaleSeries('gog', 'Winter Sale')?.name, 'GOG Winter Sale')
  assert.equal(series.matchSaleSeries('gog', 'Classic Winter Sale'), undefined)
  assert.equal(series.matchSaleSeries('epic-games-store', 'Epic Games Holiday Sale Is Here!')?.slug, 'holiday-sale')
  assert.equal(series.getStoreByCalendarSlug('xbox')?.slug, 'microsoft-store')
  assert.equal(series.getSaleSeries('steam', 'black-friday'), undefined)
  assert.equal(series.getStoreByCalendarSlug('ea'), undefined)
})
