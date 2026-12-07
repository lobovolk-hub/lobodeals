import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModule } from './helpers/load-module.mjs'

const { selectHomeCampaigns } = await loadModule('lib/home-campaign-selection.ts')
const { getSalesAvailability } = await loadModule('lib/sales-availability.ts')
const { groupPublicCampaigns } = await loadModule('lib/public-sales-runtime.ts')
const { CampaignSections } = await loadModule('components/campaign-sections.tsx')
const stores = ['steam', 'microsoft-store', 'epic-games-store', 'gog', 'ea-app']
  .map(slug => ({ slug, name: slug }))

function entry(id, store = 0, extra = {}) {
  return {
    store: stores[store],
    campaign: {
      id, name: id, storeSlug: stores[store].slug, officialUrl: 'https://store.steampowered.com/',
      lifecycle: { basis: 'official-source', status: 'live' }, ...extra,
    },
  }
}

const ids = entries => entries.map(({ campaign }) => campaign.id)

test('Home selects 0 to 4 Live with neutral diversity, backfill, deduplication and stable order', () => {
  const a = entry('a')
  const b = entry('b')
  const c = entry('c', 1)
  const d = entry('d', 2)
  const e = entry('e', 3)
  const f = entry('f', 4)
  for (const [live, expected] of [
    [[], []], [[a], ['a']], [[a, b], ['a', 'b']], [[a, b, c], ['a', 'b', 'c']],
    [[a, b, c, d], ['a', 'b', 'c', 'd']], [[a, entry('a', 4), b, c, d, e, f], ['a', 'c', 'd', 'e']],
    [[a, b, entry('g'), entry('h'), entry('i')], ['a', 'b', 'g', 'h']],
  ]) {
    const groups = { live: Object.freeze(live), upcoming: Object.freeze([a, b, c, d]) }
    for (let i = 0; i < 2; i++) {
      const result = selectHomeCampaigns(groups)
      assert.deepEqual(ids(result.live), expected)
      assert.deepEqual(ids(result.upcoming), ['a', 'b', 'c'])
    }
  }
})

test('Home preview follows runtime order, tie breakers and exact start and end transitions', () => {
  const starts = { precision: 'datetime', dateTime: '2026-11-29T03:00:00Z' }
  const ends = { precision: 'datetime', dateTime: '2026-11-29T06:00:00Z' }
  const upcoming = entry('changing', 3, { lifecycle: { basis: 'exact-time' }, starts, ends })
  const campaigns = [entry('z', 2, { ends }), entry('a', 1, { ends }), upcoming].map(x => x.campaign)
  const preview = time => selectHomeCampaigns(groupPublicCampaigns(campaigns, stores, new Date(time)))
  const before = preview('2026-11-29T02:59:59Z')
  assert.deepEqual(ids(before.live), ['a', 'z'])
  assert.deepEqual(ids(before.upcoming), ['changing'])
  assert.deepEqual(ids(preview(starts.dateTime).live), ['a', 'changing', 'z'])
  assert.deepEqual(ids(preview(starts.dateTime).upcoming), [])
  assert.deepEqual(ids(preview(ends.dateTime).live), [])
})

test('Home availability distinguishes complete reads, partial store errors and total failure', () => {
  const slugs = ['steam', 'ea-app']
  const steam = { storeSlug: 'steam', availability: 'available', coverage: 'authoritative-complete-current-set' }
  const ea = { storeSlug: 'ea-app', availability: 'temporarily_unavailable' }
  assert.equal(getSalesAvailability([steam, { ...steam, storeSlug: 'ea-app' }], slugs, false, true).incomplete, false)
  assert.equal(getSalesAvailability([steam, ea], slugs, false, true).globalUnavailable, false)
  assert.equal(getSalesAvailability([steam], slugs, false, true).incomplete, true)
  assert.equal(getSalesAvailability([steam, ea], slugs, true, true).globalUnavailable, true)
  assert.equal(getSalesAvailability([{ ...ea, storeSlug: 'steam' }, ea], slugs, false, true).globalUnavailable, true)
})

function markup(locale, homePreview, campaigns, homeAvailability = 'available') {
  return renderToStaticMarkup(createElement(CampaignSections, {
    initialTime: Date.parse('2026-11-29T04:00:00Z'), campaigns, stores, locale, homePreview, idPrefix: homePreview ? 'home' : 'sales',
    analyticsSurface: homePreview ? 'home' : 'sales',
    campaignAvailability: { sourceUnavailable: homeAvailability === 'unavailable',
      availability: stores.map(({ slug: storeSlug }) => ({ storeSlug, availability: 'available',
        coverage: homeAvailability === 'partial' ? 'partial' : 'authoritative-complete-current-set' })) },
    betweenSections: homePreview ? createElement('section', { id: 'platforms' }) : undefined,
  }))
}

test('both Home locales render the first Live CTA and three Upcoming CTAs in the initial HTML', () => {
  const live = stores.map((_, i) => entry('live-' + i, i))
  const upcoming = stores.map((_, i) => entry('future-' + i, 0, {
    lifecycle: { basis: 'official-source', status: 'upcoming' },
    starts: { precision: 'date', date: '2099-01-0' + (i + 1) },
  }))
  const campaigns = [...live, ...upcoming].map(x => x.campaign)
  for (const [locale, prefix, heading, cta] of [
    ['en', '', 'Live now', 'View all sales'],
    ['es', '/es', 'Activas ahora', 'Ver todas las ofertas'],
  ]) {
    const html = markup(locale, true, campaigns)
    assert.match(html, new RegExp('<h1 id="home-live-heading"[^>]*>' + heading + '</h1>'))
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1)
    assert.match(html, /<h2[^>]*>live-0<\/h2>/)
    const sections = ['id="home-live-heading"', 'id="platforms"', 'id="home-upcoming-heading"']
      .map(fragment => html.indexOf(fragment))
    assert.ok(sections.every((position, i) => position >= 0 && (i === 0 || position > sections[i - 1])))
    assert.ok(html.includes(cta))
    assert.ok(html.includes('href="' + prefix + '/sales"'))
    assert.ok(html.includes('href="' + prefix + '/sales#sales-upcoming-heading"'))
    const outbound = [...html.matchAll(/data-sale-campaign-id="([^"]+)"/g)].map(match => match[1])
    assert.deepEqual(outbound, ['live-0', 'future-0', 'future-1', 'future-2'])
    for (const attribute of ['data-lobodeals-outbound="true"', 'data-analytics-surface="home"',
      'data-outbound-type="sale"', 'data-link-mode="official"']) {
      assert.equal(html.split(attribute).length - 1, 4)
    }
    const sales = markup(locale, false, campaigns)
    assert.match(sales, /<h2 id="sales-live-heading"/)
    assert.match(sales, /<h3[^>]*>live-0<\/h3>/)
    assert.doesNotMatch(sales, /<h1\b/)
    assert.equal((sales.match(/data-analytics-surface="sales"/g) ?? []).length, 10)
  }
})

test('Home SSR has at most one Live CTA and only distinct decorative previews for 0–4 campaigns', () => {
  for (const locale of ['en', 'es']) {
    for (let count = 0; count <= 4; count++) {
      const campaigns = stores.slice(0, count).map((_, index) => entry('live-' + index, index).campaign)
      const html = markup(locale, true, campaigns)
      assert.match(html, /<h1 id="home-live-heading"/)
      assert.equal(html.includes('data-home-campaign-carousel'), count > 0)
      assert.equal(html.split('data-sale-campaign-id=').length - 1, count ? 1 : 0)
      assert.equal(html.split('data-home-campaign-preview=').length - 1, Math.min(2, Math.max(0, count - 1)))
      assert.doesNotMatch(html, /<button\b/)
    }
  }
})

test('Home SSR prioritizes the first Live artwork and leaves neighboring artwork lazy', () => {
  const live = stores.slice(0, 4).map((_, index) => entry('live-' + index, index, {
    artworkUrl: 'https://example.com/live-' + index + '.jpg',
  }).campaign)
  const html = markup('en', true, live)
  const images = [...html.matchAll(/<img[^>]*>/g)].map(([image]) => image)
  assert.equal(images.filter(image => image.includes('loading="eager"')).length, 1)
  assert.match(images.find(image => image.includes('live-0.jpg')), /fetchPriority="high"/i)
  assert.equal(images.filter(image => image.includes('loading="lazy"')).length, 2)
})

test('Home retains Directory and Upcoming when Live is empty and labels source uncertainty distinctly', () => {
  const upcoming = entry('upcoming', 0, { lifecycle: { basis: 'official-source', status: 'upcoming' } })
  const empty = markup('en', true, [upcoming.campaign])
  assert.match(empty, /No live official store campaigns are available/)
  assert.match(empty, /id="platforms"/)
  assert.match(empty, /data-sale-campaign-id="upcoming"/)
  const unavailable = markup('en', true, [], 'unavailable')
  assert.match(unavailable, /No campaigns are confirmed with the sources currently available/)
  assert.doesNotMatch(unavailable, /No live official store campaigns/)
  const partial = markup('en', true, [entry('confirmed').campaign], 'partial')
  assert.doesNotMatch(partial, /data-campaign-availability|Previously confirmed campaigns are still shown/)
  assert.match(partial, /data-sale-campaign-id="confirmed"/)
})
