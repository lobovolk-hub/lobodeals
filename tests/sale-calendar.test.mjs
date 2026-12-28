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

const { nextSaleYear, summarizeNextSale } = await loadModule('lib/next-sale.ts')
const { NextSaleAnswer } = await loadModule('components/sale-calendar-parts.tsx')
const { SeriesDatesLink } = await loadModule('components/series-dates-link.tsx')

const official = (id, name, starts, ends, status) => ({
  id, name, storeSlug: 'steam', market: 'US', officialUrl: 'https://store.steampowered.com/',
  lifecycle: { basis: 'official-source', status },
  ...(starts ? { starts: { precision: 'date', date: starts } } : {}),
  ...(ends ? { ends: { precision: 'date', date: ends } } : {}),
})

test('next sale answers live, next and next major from official dates only', () => {
  const summary = summarizeNextSale([
    official('w', 'Steam Winter Sale', '2026-12-17', '2027-01-04', 'live'),
    official('f', 'Steam Desktop Companion Fest', '2027-01-14', '2027-01-18', 'upcoming'),
    official('s', 'Steam Spring Sale', '2027-03-18', '2027-03-25', 'upcoming'),
    official('u', 'Undated Steam Event', undefined, undefined, 'upcoming'),
  ], new Date('2026-12-17T20:00:00Z'))
  assert.equal(summary.live.campaign.id, 'w')
  assert.equal(summary.next.campaign.id, 'f')
  assert.equal(summary.nextMajor.campaign.id, 's')

  const html = renderToStaticMarkup(createElement(NextSaleAnswer, { locale: 'en', storeName: 'Steam', summary }))
  assert.match(html, /Live now: <a[^>]*href="\/sales\/steam\/winter-sale"[^>]*>Steam Winter Sale<\/a>, until Jan 4, 2027\./)
  assert.match(html, /Next sale: <span[^>]*>Steam Desktop Companion Fest<\/span>, Jan 14, 2027 – Jan 18, 2027\./)
  assert.match(html, /Next major sale: <a[^>]*href="\/sales\/steam\/spring-sale"/)

  const es = renderToStaticMarkup(createElement(NextSaleAnswer, { locale: 'es', storeName: 'Steam', summary }))
  assert.match(es, /Próxima gran oferta: <a[^>]*href="\/es\/sales\/steam\/spring-sale"/)
})

test('the calendar title year follows the next sale, not only the clock', () => {
  const year = (campaigns, now) => nextSaleYear(summarizeNextSale(campaigns, new Date(now)), new Date(now))
  const december = '2026-12-28T03:00:00Z'
  assert.equal(year([official('f', 'Steam Fest', '2027-01-14', '2027-01-18', 'upcoming')], december), '2027')
  assert.equal(year([official('e', 'Steam Fest', '2026-12-30', '2027-01-04', 'upcoming')], december), '2026')
  assert.equal(year([official('w', 'Steam Winter Sale', '2026-12-17', '2027-01-04', 'live')], december), '2027')
  assert.equal(year([official('d', 'Weekly Deals', undefined, undefined, 'live')], december), '2026')
  assert.equal(year([], '2027-01-01T05:00:00Z'), '2026')
  assert.equal(year([], '2027-01-01T09:00:00Z'), '2027')
})

test('a store without an announced next sale says so instead of guessing', () => {
  const summary = summarizeNextSale([official('x', 'Weekly Deals', undefined, undefined, 'live')], new Date('2026-12-17T20:00:00Z'))
  assert.equal(summary.next, undefined)
  const html = renderToStaticMarkup(createElement(NextSaleAnswer, { locale: 'en', storeName: 'GOG', summary }))
  assert.match(html, /GOG has not announced its next sale yet\./)
})

test('campaigns link to their recurring-sale page only when one exists', () => {
  const linked = renderToStaticMarkup(createElement(SeriesDatesLink, { locale: 'es', storeSlug: 'steam', campaignName: 'Steam Summer Sale' }))
  assert.match(linked, /href="\/es\/sales\/steam\/summer-sale"[^>]*>Fechas e historial/)
  assert.equal(renderToStaticMarkup(createElement(SeriesDatesLink, { locale: 'en', storeSlug: 'steam', campaignName: 'KONAMI Publisher Sale' })), '')
})

const { withoutSeasonalDuplicates } = calendar
const { SeriesAnswer } = await loadModule('components/sale-calendar-parts.tsx')
const undated = (id, name, first, last, store = 'playstation-store') => calendar.toHistoryCampaign(row({
  campaign_key: id, store_slug: store, name, starts_on: null, ends_at: null,
  first_seen_at: first + 'T12:00:00Z', last_confirmed_at: last + 'T12:00:00Z' }))

test('a window longer than one sale states only its last sighting', () => {
  const reused = undated('d', 'Devolver Digital Cyber Deals', '2026-08-27', '2026-12-03', 'nintendo-eshop')
  assert.deepEqual(calendar.campaignDates(reused), { basis: 'last-seen', to: '2026-12-03' })
  assert.equal(calendar.campaignStartDay(reused), '2026-12-03')
  const html = renderToStaticMarkup(createElement(PastCampaignList, { locale: 'en', campaigns: [reused] }))
  assert.match(html, /Last seen live/)
  assert.doesNotMatch(html, /Aug 27/)
})

test('official instants use the US store day', () => {
  assert.equal(calendar.boundaryDay({ precision: 'datetime', dateTime: '2027-01-04T07:59:00Z' }), '2027-01-03')
})

test('the running sale is not also listed as a past edition under its older address', () => {
  const live = { ...official('new', 'Holiday Sale', '2026-12-21', '2027-01-20', 'live'), storeSlug: 'playstation-store' }
  const sameEdition = undated('old', 'Holiday Sale', '2026-12-18', '2026-12-21')
  const earlier = undated('halloween', 'Halloween', '2026-10-23', '2026-11-04')
  assert.deepEqual(calendar.withoutCurrentEditions([sameEdition, earlier], [live], []).map(({ id }) => id), ['halloween'])
  const lastYear = undated('last-year', 'Holiday Sale', '2025-12-18', '2026-01-08')
  assert.deepEqual(calendar.withoutCurrentEditions([lastYear], [live], []).map(({ id }) => id), ['last-year'])
})

test('a page inside the Steam seasonal sale is not a second sale', () => {
  const main = official('main', 'Steam Winter Sale', '2026-12-17', '2027-01-04', 'live')
  const inside = official('inside', 'Winter Sale 2026 Featured Deep Discounts', '2026-12-17', '2027-01-04', 'live')
  const publisher = official('publisher', 'WB Games Publisher Sale!', '2026-12-17', '2027-01-04', 'live')
  assert.deepEqual(withoutSeasonalDuplicates([main, inside, publisher]).map(({ id }) => id), ['main', 'publisher'])
  assert.deepEqual(withoutSeasonalDuplicates([inside]).map(({ id }) => id), ['inside'])
})

test('a sale page answers when it is and marks observed dates', () => {
  const now = new Date('2026-12-23T20:00:00Z')
  const answer = (summary, last, locale = 'en') => renderToStaticMarkup(createElement(SeriesAnswer, { locale, summary, last }))
  const live = summarizeNextSale([official('w', 'Steam Winter Sale', '2026-12-17', '2027-01-04', 'live')], now)
  assert.match(answer(live), /Live now until Jan 4, 2027\./)
  assert.match(answer(live, undefined, 'es'), /Activa ahora, hasta el 4 ene 2027\./)
  const none = answer(summarizeNextSale([], now), undated('b', 'Black Friday', '2026-11-04', '2026-11-16'))
  assert.match(none, /not been announced yet/)
  assert.match(none, /Last edition, as seen on LoboDeals: Nov 4, 2026 – Nov 16, 2026\./)
})

test('the highlighted live sale has a published end before permanent rotations', () => {
  const weekly = official('weekly', 'This week’s digital game deals', undefined, undefined, 'live')
  const dated = official('dated', 'Play the Hits Sale', undefined, '2027-01-03', 'live')
  const now = new Date('2026-12-23T20:00:00Z')
  assert.equal(summarizeNextSale([weekly, dated], now).live.campaign.id, 'dated')
  assert.equal(summarizeNextSale([weekly], now).live.campaign.id, 'weekly')
  assert.equal(series.matchSaleSeries('microsoft-store', 'Countdown Sale')?.slug, 'countdown-sale')
})
