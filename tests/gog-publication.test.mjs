import assert from 'node:assert/strict'
import test from 'node:test'
import { assessGogPublication, nextGogPublicationState } from '../supabase/functions/campaign-monitoring/_shared/gog-publication.ts'
import { runGogAdapter } from '../supabase/functions/campaign-monitoring/adapters/gog.ts'
import { campaignKeysToEnd } from '../supabase/functions/campaign-monitoring/_shared/reconcile.ts'

const tabsUrl = 'https://www.gog.com/en/now_on_sale?countryCode=US&locale=en-US&currencyCode=USD'
const homeUrl = 'https://www.gog.com/en/'
const weekly = edition => Object.freeze({
  campaignKey: `gog-weekly-${edition}`, sourceUid: `https://www.gog.com/promo/${edition}_weekly_deals`,
  officialUrl: `https://www.gog.com/promo/${edition}_weekly_deals`, sourceUrl: tabsUrl,
  name: 'Weekly Deals', state: 'live',
})
// Reduced observed SSR contract, not a reconstruction of the product catalog.
const missing = (country = 'US') => `<title>GOG.COM</title>
  <app-root ng-server-context="ssr"><page-not-found></page-not-found></app-root>
  <script id="gogcom-store-state">${JSON.stringify({ consulConfig: {},
    pageMetadata: { country, locale: 'en-US', currency: 'USD' } })}</script>`
const landing = (known, text = '<h1>Weekly Deals</h1><hero></hero>', url = known.officialUrl) => ({ text, url })
const prior = known => ({ sourceUid: known.sourceUid, officialUrl: known.officialUrl, eligible: true })
const assess = (known, page, discovery = 'tab') => assessGogPublication({ known, page, discovery })

test('successive Weekly Deals editions retain distinct identities and recover independently', () => {
  const editions = ['20261020', '20261105', '20261112'].map(weekly)
  const original = JSON.stringify(editions)
  const states = new Map()
  for (const known of editions) {
    states.set(known.sourceUid, nextGogPublicationState(undefined, assess(known, landing(known))))
  }
  for (const known of editions.slice(0, 2)) {
    const decision = assess(known, landing(known, missing()), 'not-observed')
    assert.equal(decision.action, 'suspend')
    states.set(known.sourceUid, nextGogPublicationState(states.get(known.sourceUid), decision))
  }
  assert.deepEqual([...states.values()].map(s => s.eligible), [false, false, true])
  const recovered = editions[0]
  states.set(recovered.sourceUid, nextGogPublicationState(states.get(recovered.sourceUid),
    assess(recovered, landing(recovered))))
  assert.deepEqual([...states.values()].map(s => s.eligible), [true, false, true])
  assert.equal(JSON.stringify(editions), original, 'No date, name, identity or lifecycle mutation')
})

for (const discovery of ['tab', 'home', 'news', 'not-observed']) {
  test(`recognized US soft-404 suspends eligibility with discovery=${discovery}, never ends the campaign`, () => {
    const known = weekly('20261112')
    const decision = assess(known, landing(known, missing()), discovery)
    assert.equal(decision.reason, 'us-soft-404')
    assert.equal(nextGogPublicationState(prior(known), decision).eligible, false)
    assert.equal(known.state, 'live')
    assert.deepEqual(campaignKeysToEnd({ sourceSucceeded: true, coverage: 'partial',
      activeCampaigns: [{ campaign_key: known.campaignKey, source_uid: known.sourceUid, ends_on: null, ends_at: null }],
      detectedCampaigns: [], explicitlyEndedSourceUids: [], now: new Date('2030-01-01T00:00:00Z') }), [])
  })
}

for (const text of [missing('PE'), missing('CA'), '<h1>Unavailable</h1>',
  '<title>GOG.COM</title>', '<script id="gogcom-store-state">broken</script>',
  '<app-root ng-server-context="ssr"></app-root>']) {
  test(`ambiguous or non-US page preserves both visible and suspended states: ${text.slice(0, 45)}`, () => {
    const known = weekly('20261112')
    for (const eligible of [true, false]) {
      const decision = assess(known, landing(known, text))
      assert.equal(decision.action, 'preserve')
      assert.equal(nextGogPublicationState({ ...prior(known), eligible }, decision).eligible, eligible)
    }
  })
}

test('transport failure cannot hide a visible campaign, recover a suspension or publish a new identity', () => {
  const known = weekly('20261112'), decision = assess(known, null)
  assert.equal(decision.action, 'preserve')
  assert.equal(nextGogPublicationState(prior(known), decision).eligible, true)
  assert.equal(nextGogPublicationState({ ...prior(known), eligible: false }, decision).eligible, false)
  assert.equal(nextGogPublicationState(undefined, decision).eligible, false)
})

test('partial absence and root failure cannot change prior eligibility even with a valid landing', () => {
  const known = weekly('20261112')
  for (const discovery of ['not-observed', 'unavailable']) {
    for (const eligible of [true, false]) {
      const decision = assess(known, landing(known), discovery)
      assert.equal(decision.action, 'preserve')
      assert.equal(nextGogPublicationState({ ...prior(known), eligible }, decision).eligible, eligible)
    }
  }
  assert.equal(assess(known, landing(known, missing()), 'unavailable').action, 'preserve')
})

test('a tab and a generic metadata title alone cannot recover an unresolved campaign', () => {
  const known = weekly('20261112')
  const generic = assess(known, landing(known, '<meta property="og:title" content="GOG.COM"><h1>Featured</h1>'))
  assert.equal(generic.action, 'preserve')
  const section = assess(known, landing(known, '<h1>Featured</h1><hero></hero><script id="gogcom-store-state">{}</script>'))
  assert.equal(section.action, 'publish')
  const contradictory = assess(known, landing(known, missing() + '<h1>Weekly Deals</h1>'))
  assert.equal(contradictory.action, 'preserve')
  assert.equal(nextGogPublicationState({ ...prior(known), eligible: false }, contradictory).eligible, false)
})

test('equivalent locale redirects recover the same UID; incompatible destinations suspend without rebinding', () => {
  const known = weekly('20261112')
  for (const locale of ['en', 'es', 'de', 'fr', 'pl', 'ru', 'zh-hans']) {
    const decision = assess(known, landing(known, '<h1>Weekly Deals</h1>', known.officialUrl.replace('/promo/', `/${locale}/promo/`)))
    assert.equal(decision.action, 'publish')
    assert.equal(decision.sourceUid, known.sourceUid)
  }
  for (const url of [homeUrl, weekly('20261105').officialUrl, 'https://example.com/promo/20261112_weekly_deals']) {
    const decision = assess(known, landing(known, '<h1>Weekly Deals</h1>', url))
    assert.equal(decision.action, 'suspend')
    assert.equal(decision.reason, 'identity-mismatch')
    assert.equal(nextGogPublicationState(prior(known), decision).officialUrl, known.officialUrl)
  }
  assert.throws(() => nextGogPublicationState(prior(weekly('20261105')), assess(known, landing(known))), /identity changed/)
})

test('positive commercial END prevents recovery, without manufacturing an end date', () => {
  const known = weekly('20261112')
  const decision = assess(known, landing(known, '<h1>Weekly Deals</h1><p>The sale has ended.</p>'))
  assert.equal(decision.action, 'suspend')
  assert.equal(decision.reason, 'official-end')
  assert.equal(known.endsAt, undefined)
})

async function adapterFixture({ known, text, status = 200, tab = false, now = '2027-01-02T12:00:00Z' }) {
  const before = JSON.stringify(known)
  const result = await runGogAdapter({ now: new Date(now), knownCampaigns: [known], fetch: async input => {
    const url = String(input)
    if (url === homeUrl) return new Response('<script id="gogcom-store-state">{}</script><promo-banner-section></promo-banner-section>')
    if (url.endsWith('/frontpage/rss')) return new Response('<rss><channel><title>GOG.com News</title></channel></rss>')
    if (url === tabsUrl) return Response.json({ tabs: tab ? [{ title: known.name, bigThingy: { url: known.officialUrl } }] : [] })
    assert.equal(url, known.officialUrl, 'No catalog or unrelated store requests')
    const response = new Response(text, { status })
    Object.defineProperty(response, 'url', { value: url })
    return response
  } })
  assert.equal(JSON.stringify(known), before)
  return result
}

for (const [label, text, status] of [['soft-404', missing(), 200], ['HTTP 404', '', 404],
  ['HTTP 503', '', 503], ['no current evidence', '<h1>Weekly Deals</h1>', 200]]) {
  test(`New Year cannot retire a known old-slug identity after ${label}`, async () => {
    const result = await adapterFixture({ known: weekly('20261112'), text, status })
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  })
}

test('an old slug still permits positive official END evidence', async () => {
  const known = weekly('20261112')
  const result = await adapterFixture({ known, text: '<h1>Weekly Deals</h1><p>The sale has ended.</p>' })
  assert.deepEqual(result.explicitlyEndedSourceUids, [known.sourceUid])
})

test('current tab plus soft-404 preserves stored data and does not admit a campaign', async () => {
  const result = await adapterFixture({ known: weekly('20261112'), text: missing(), tab: true, now: '2026-11-14T12:00:00Z' })
  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('date-only official prose does not invent midnight while extraction integration is pending', async () => {
  const result = await adapterFixture({ known: weekly('20261112'),
    text: '<h1>Weekly Deals</h1><p>The sale ends November 19, 2026.</p>', tab: true, now: '2026-11-14T12:00:00Z' })
  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].ends, undefined)
  assert.equal(result.campaigns[0].state, 'live')
})
