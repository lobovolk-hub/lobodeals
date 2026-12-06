import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModule } from './helpers/load-module.mjs'

const { CampaignSections } = await loadModule('components/campaign-sections.tsx')
const { SalesBrowser } = await loadModule('components/sales-browser.tsx')
const { getNextExactBoundary, groupPublicCampaigns } = await loadModule('lib/public-sales-runtime.ts')
const { selectHomeCampaigns } = await loadModule('lib/home-campaign-selection.ts')
const { projectCampaignStores } = await loadModule('lib/sales.ts')
const { stores } = await loadModule('lib/stores.ts')
const campaignStores = projectCampaignStores(stores)
const initialTime = Date.parse('2026-11-29T04:00:00Z')
const date = value => ({ precision: 'date', date: value })
const instant = dateTime => ({ precision: 'datetime', dateTime })
const official = status => ({ basis: 'official-source', status })
const exact = { basis: 'exact-time' }

function campaign(id, fields = {}) {
  return {
    id, name: id, storeSlug: 'steam', officialUrl: 'https://store.steampowered.com/',
    lifecycle: official('live'), ...fields,
  }
}

function sections(campaigns, props = {}) {
  return renderToStaticMarkup(createElement(CampaignSections, {
    initialTime, campaigns, stores: campaignStores, idPrefix: 'home', analyticsSurface: 'home', ...props,
  }))
}

function ids(markup) {
  return [...markup.matchAll(/data-sale-campaign-id="([^"]+)"/g)].map(match => match[1])
}

test('initial HTML omits conclusively expired calendar and exact-time campaigns in both locales', () => {
  const rows = [
    campaign('calendar-expired', { lifecycle: official('upcoming'), ends: date('2026-11-23') }),
    campaign('exact-expired', { ends: instant('2026-11-29T03:59:59Z') }),
    campaign('no-published-end'),
    campaign('end-date-still-possible', { ends: date('2026-11-28') }),
    campaign('date-start-remains-upcoming', { lifecycle: official('upcoming'), starts: date('2026-11-27') }),
    campaign('exact-upcoming', { lifecycle: exact, starts: instant('2026-11-29T05:00:00Z'), ends: instant('2026-11-29T06:00:00Z') }),
  ]

  for (const locale of ['en', 'es']) {
    const html = sections(rows, { locale })
    assert.deepEqual(ids(html), ['end-date-still-possible', 'no-published-end', 'date-start-remains-upcoming', 'exact-upcoming'])
    const after = sections(rows, { locale, initialTime: Date.parse('2026-11-29T12:00:00Z') })
    assert.deepEqual(ids(after), ['no-published-end', 'date-start-remains-upcoming'])
  }
})

test('exact boundaries retain Upcoming to Live to expired transitions', () => {
  const starts = instant('2026-11-29T05:00:00Z')
  const ends = instant('2026-11-29T06:00:00Z')
  const rows = [campaign('transition', { lifecycle: exact, starts, ends })]
  const start = Date.parse(starts.dateTime)
  const end = Date.parse(ends.dateTime)
  assert.equal(getNextExactBoundary(rows, initialTime), start)
  assert.equal(getNextExactBoundary(rows, start), end)
  assert.equal(getNextExactBoundary(rows, end), null)
  for (const [time, live, upcoming] of [[initialTime, 0, 1], [start, 1, 0], [end, 0, 0]]) {
    const groups = groupPublicCampaigns(rows, campaignStores, new Date(time))
    assert.deepEqual([groups.live.length, groups.upcoming.length], [live, upcoming])
  }
})

test('initial Home picks four Live and three Upcoming after filtering expired campaigns', () => {
  const rows = [
    campaign('expired-live', { ends: date('2026-11-23') }),
    campaign('expired-upcoming', { lifecycle: official('upcoming'), starts: date('2026-11-15'), ends: date('2026-11-23') }),
    ...['steam', 'microsoft-store', 'epic-games-store', 'gog', 'ea-app'].map((storeSlug, i) => campaign('live-' + i, { storeSlug })),
    ...[1, 2, 3, 4].map(i => campaign('future-' + i, { lifecycle: official('upcoming'), starts: date('2026-12-0' + i) })),
  ]
  const selected = selectHomeCampaigns(groupPublicCampaigns(rows, campaignStores, new Date(initialTime)))
  assert.deepEqual(selected.live.map(({ campaign }) => campaign.id), ['live-0', 'live-1', 'live-2', 'live-3'])
  assert.deepEqual(ids(sections(rows, { homePreview: true })), ['live-0', 'future-1', 'future-2', 'future-3'])
})

test('availability and empty states count visible campaigns and preserve confirmed ones', () => {
  const expired = campaign('expired', { ends: instant('2026-11-29T03:00:00Z') })
  const available = campaignStores.map(({ slug: storeSlug }) => ({ storeSlug, availability: 'available', coverage: 'authoritative-complete-current-set' }))
  const unavailable = available.map(row => ({ ...row, availability: 'temporarily_unavailable' }))
  const renderSales = (campaigns, availability) => renderToStaticMarkup(createElement(SalesBrowser, {
    initialTime, campaigns, stores: campaignStores, availability, sourceUnavailable: false,
  }))
  assert.match(renderSales([expired], available), /data-sales-selection-state="empty"/)
  assert.match(renderSales([expired], unavailable), /data-campaign-availability="global"/)

  for (const selectedStoreSlug of ['steam', undefined]) {
    const state = { selectedStoreSlug, sourceUnavailable: false, availability: unavailable }
    const uncertain = sections([expired], { campaignAvailability: state })
    assert.match(uncertain, /No campaigns are confirmed/)
    assert.doesNotMatch(uncertain, /Previously confirmed campaigns are still shown/)
    const valid = sections([expired, campaign('confirmed')], { campaignAvailability: state })
    assert.match(valid, /Previously confirmed campaigns are still shown/)
    assert.deepEqual(ids(valid), ['confirmed'])
    const empty = sections([expired], { campaignAvailability: { ...state, availability: available } })
    assert.match(empty, /No live official store campaigns/)
    assert.doesNotMatch(empty, /data-campaign-availability/)
  }
})

test('first render agrees across server and browser wall clocks when the request time is shared', (t) => {
  const rows = [campaign('crosses-during-hydration', {
    lifecycle: exact,
    starts: instant('2026-11-29T05:00:00Z'),
    ends: instant('2026-11-29T06:00:00Z'),
  })]
  const now = t.mock.method(Date, 'now', () => initialTime)
  const serverHtml = sections(rows)
  assert.match(serverHtml, /id="home-upcoming-heading"[\s\S]*data-sale-campaign-id="crosses-during-hydration"/)

  now.mock.mockImplementation(() => Date.parse('2026-11-29T05:01:00Z'))
  assert.equal(sections(rows), serverHtml)
})
