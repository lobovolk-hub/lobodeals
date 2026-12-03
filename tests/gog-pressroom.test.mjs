import assert from 'node:assert/strict'
import test from 'node:test'
import { runGogAdapter } from '../supabase/functions/campaign-monitoring/adapters/gog.ts'
import { GOG_PRESSROOM_FEED } from '../supabase/functions/campaign-monitoring/_shared/gog-pressroom.ts'

const origin = 'https://www.gog.com'
const home = origin + '/en/'
const officialUrl = origin + '/spring-celebration'
const localUrl = origin + '/en/spring-celebration'
const sourceUrl = origin + '/pressroom/example-announcement'
const displayName = 'Spring Celebration'
const campaign = `<a href="${officialUrl}">GOG ${displayName}</a>`
const active = `<p>${campaign} is now live!</p>`
const ends = `<p>${campaign} ends on April 9th, 9 a.m. CET.</p>`
const published = 'Wed, 1 Apr 2026 08:00:00 GMT'
const known = {
  campaignKey: 'gog-known-edition', sourceUid: localUrl, state: 'live',
  name: displayName, officialUrl, sourceUrl, endsAt: '2026-04-09T08:00:00Z',
}

function mock({ now = '2026-04-02T12:00:00Z', body = active + ends,
  homeFeatured = true, landing = `<hero><h1>${displayName}</h1></hero>`,
  knownCampaigns = [], feedStatus = 200, other = false, feedFinal = GOG_PRESSROOM_FEED } = {}) {
  const calls = []
  const tabsUrl = origin + '/en/now_on_sale?countryCode=US&locale=en-US&currencyCode=USD'
  const otherUrl = origin + '/promo/independent_sale'
  return { calls, result: runGogAdapter({ now: new Date(now), knownCampaigns, fetch: async input => {
    const url = String(input)
    calls.push(url)
    if (url === home) return new Response(`<script id="gogcom-store-state">{}</script><promo-banner-section></promo-banner-section>${
      homeFeatured ? `<takeover><a href="${officialUrl}">Browse deals</a></takeover>
      <section-header><h2><span class="section-header__text">${displayName}</span>
      <a href="${localUrl}">See more</a></h2></section-header>` : ''}`)
    if (url === origin + '/frontpage/rss') return new Response('<rss><channel><title>GOG.com News</title></channel></rss>')
    if (url === tabsUrl) return Response.json({ tabs: other ? [{ title: 'Independent Sale', bigThingy: { url: otherUrl } }] : [] })
    if (url === otherUrl) return new Response('<hero><h1>Independent Sale</h1></hero>')
    if (url === GOG_PRESSROOM_FEED) {
      const response = new Response(`<rss><channel><title>GOG Pressroom</title><item>
      <link>${sourceUrl}/</link><pubDate>${published}</pubDate>
      <content:encoded><![CDATA[${body}]]></content:encoded></item></channel></rss>`, { status: feedStatus })
      Object.defineProperty(response, 'url', { value: feedFinal })
      return response
    }
    if (url === localUrl || url === officialUrl) return new Response(landing)
    throw new Error(`Unexpected source ${url}`)
  } }) }
}

test('GOG discovers a custom landing through matching Home, Pressroom and hero without products', async () => {
  const { result, calls } = mock({ knownCampaigns: [known] })
  const output = await result
  assert.equal(output.coverage, 'partial')
  assert.deepEqual(output.campaigns, [{
    sourceUid: localUrl, name: displayName, storeSlug: 'gog', state: 'live',
    lifecycleBasis: 'official-source',
    ends: { precision: 'datetime', value: '2026-04-09T09:00:00+01:00' },
    officialUrl, sourceUrl, artworkUrl: undefined,
  }])
  assert.equal(output.gogPublication[0].action, 'publish')
  assert.equal(output.gogPublication[0].discovery, 'home')
  assert.equal(calls.filter(url => url === localUrl || url === officialUrl).length, 1)
})

test('GOG exact announced range is upcoming, becomes live, and retires a known edition at the exact end', async () => {
  const body = `<p>${campaign} starts on April 4th at 9 AM UTC.</p>` + ends
  const upcoming = await mock({ body }).result
  assert.equal(upcoming.campaigns[0].state, 'upcoming')
  const live = await mock({ body, now: '2026-04-04T09:00:00Z' }).result
  assert.equal(live.campaigns[0].state, 'live')
  const ended = await mock({ body, now: '2026-04-09T08:00:00Z', knownCampaigns: [known] }).result
  assert.deepEqual(ended.campaigns, [])
  assert.deepEqual(ended.explicitlyEndedSourceUids, [localUrl])
})

test('GOG keeps a calendar-only published end and invents no start or timezone', async () => {
  const { campaigns } = await mock({ body: active + `<p>${campaign} ends on April 9th.</p>` }).result
  assert.equal(campaigns[0].state, 'live')
  assert.equal(campaigns[0].starts, undefined)
  assert.deepEqual(campaigns[0].ends, { precision: 'date', value: '2026-04-09' })
  const expired = await mock({
    body: active + `<p>${campaign} ends on April 9th.</p>`,
    now: '2026-04-10T12:00:00Z',
  }).result
  assert.deepEqual(expired.campaigns, [])
  assert.deepEqual(expired.explicitlyEndedSourceUids, [])

})

test('GOG aborts a sole unresolved campaign and preserves known campaigns when a peer is still verified', async () => {
  for (const input of [
    { feedStatus: 503 },
    { feedFinal: origin + '/pressroom/other' },
    { body: active + '<p>Another sale ends on April 9th, 9 AM UTC.</p>' },
    { landing: `<hero><h1>${displayName}</h1></hero><page-not-found/>` },
  ]) {
    await assert.rejects(mock(input).result, { code: 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE' })
    const output = await mock({ ...input, other: true, knownCampaigns: [known] }).result
    assert.deepEqual(output.campaigns.map(entry => entry.name), ['Independent Sale'])
    assert.deepEqual(output.explicitlyEndedSourceUids, [])
    assert.equal(output.gogPublication.find(entry => entry.sourceUid === localUrl).action, 'preserve')
    assert.ok(output.diagnostics.some(entry => entry.code === 'GOG_CAMPAIGN_UNVERIFIED'))
  }
})

test('GOG keeps an empty partial scan when no official promotion is observed', async () => {
  const { result, calls } = mock({ homeFeatured: false })
  const output = await result
  assert.deepEqual(output.campaigns, [])
  assert.equal(output.coverage, 'partial')
  assert.ok(!calls.includes(GOG_PRESSROOM_FEED))
})
