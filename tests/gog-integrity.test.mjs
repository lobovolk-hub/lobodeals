import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { adapters } from '../supabase/functions/campaign-monitoring/adapters/index.ts'
import { runGogAdapter } from '../supabase/functions/campaign-monitoring/adapters/gog.ts'
import { campaignBaseRow } from '../supabase/functions/campaign-monitoring/_shared/persistence.ts'
import { campaignKeysToEnd } from '../supabase/functions/campaign-monitoring/_shared/reconcile.ts'

const home = 'https://www.gog.com/en/'
const feed = 'https://www.gog.com/frontpage/rss'
const tabsUrl = 'https://www.gog.com/en/now_on_sale?countryCode=US&locale=en-US&currencyCode=USD'
const article = 'https://www.gog.com/en/news/example_sale'
const url = slug => `https://www.gog.com/promo/${slug}`
const tab = (name, slug) => ({ title: name, bigThingy: { text: name, url: url(slug) } })
const good = tab('Treasure Chest Promo', '20261020_treasure_chest_promo')
const bad = tab('Fast-Paced Promo', '20261012_fast_paced_promo')
const now = new Date('2026-10-23T00:00:00Z')
async function fixture({ tabs = [good, bad], pages = {}, known = [], homeLinks = '', news = '', articleHtml = '', rootFailure } = {}) {
  const calls = []
  const result = await runGogAdapter({ now, knownCampaigns: known, fetch: async input => {
    const href = String(input); calls.push(href)
    if (href === rootFailure) return new Response('unavailable', { status: 503 })
    if (href === tabsUrl) return Response.json({ tabs })
    if (href === home) return new Response(`<script id="gogcom-store-state">{}</script><promo-banner-section></promo-banner-section>${homeLinks}`)
    if (href === feed) return new Response(`<rss><channel><title>GOG.com News</title>${news}</channel></rss>`)
    if (href === article) return new Response(articleHtml)
    assert.ok(!href.includes('/game/'), 'No catalog traversal')
    const page = pages[href] ?? { html: '<h1>Campaign Promo</h1><hero></hero><script id="gogcom-store-state">{}</script>' }
    if (page.error) throw page.error
    const response = new Response(page.html ?? '', { status: page.status ?? 200 })
    Object.defineProperty(response, 'url', { value: page.final ?? href })
    return response
  } })
  return { result, calls }
}

for (const final of [url('different_promo'), home, 'https://example.com/promo/example',
  bad.bigThingy.url.replace('/promo/', '/zh/promo/')]) {
  test(`GOG structured candidate isolation preserves peers and rejects ${final}`, async () => {
    const known = { campaignKey: 'stable', sourceUid: bad.bigThingy.url, officialUrl: bad.bigThingy.url,
      sourceUrl: tabsUrl, state: 'live', name: bad.title }
    const { result, calls } = await fixture({ known: [known], pages: {
      [bad.bigThingy.url]: { final, html: '<h1>Fast-Paced Promo</h1><p>The sale has ended.</p>' },
    } })
    assert.deepEqual(result.campaigns.map(c => c.name), [good.title])
    assert.equal(result.coverage, 'partial')
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
    assert.equal(calls.filter(u => u === bad.bigThingy.url).length, 1)
    assert.ok(result.diagnostics.some(d => d.sourceUrl === bad.bigThingy.url && d.reason.includes(final)))
    assert.deepEqual(campaignKeysToEnd({ sourceSucceeded: true, coverage: result.coverage,
      activeCampaigns: [{ campaign_key: known.campaignKey, source_uid: known.sourceUid, ends_at: null, ends_on: null }],
      detectedCampaigns: result.campaigns, explicitlyEndedSourceUids: result.explicitlyEndedSourceUids, now }), [])
  })
}

for (const page of [{ status: 503 }, { error: new TypeError('fetch failed') },
  { error: new DOMException('Timed out', 'AbortError') }, { html: '<main>Unavailable</main>' }]) {
  test(`GOG unavailable candidate is diagnosed and recovers: ${page.status ?? page.error?.name ?? 'markup'}`, async () => {
    const failed = await fixture({ pages: { [bad.bigThingy.url]: page } })
    assert.deepEqual(failed.result.campaigns.map(c => c.name), [good.title])
    assert.equal(failed.result.diagnostics[0].code, 'GOG_CAMPAIGN_UNVERIFIED')
    const recovered = await fixture()
    assert.deepEqual(recovered.result.campaigns.map(c => c.name), [good.title, bad.title])
    assert.equal(recovered.result.diagnostics, undefined)
  })
}

test('GOG all unresolved structured candidates remain a blocking discovery error', async () => {
  await assert.rejects(fixture({ tabs: [bad], pages: { [bad.bigThingy.url]: { final: home } } }),
    e => e.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE')
})

for (const rootFailure of [home, feed, tabsUrl]) {
  test(`GOG required root failure remains blocking: ${rootFailure}`, async () => {
    await assert.rejects(fixture({ rootFailure }), e => e.code === 'HTTP_503')
  })
}

test('GOG approved locale canonicalization retains known UID and dates during a name correction', async () => {
  const fallout = tab('Fallout Day 2026', '20261013_fallout_day')
  const known = { campaignKey: 'unchanged-key', sourceUid: fallout.bigThingy.url.replace('/promo/', '/en/promo/'),
    officialUrl: fallout.bigThingy.url, sourceUrl: home, state: 'live',
    name: 'Fallout Day 2026 Up to -75% %hours%h %minutes%m %seconds%s left Browse Deals',
    startsOn: '2026-10-13', endsOn: '2026-10-30' }
  const { result } = await fixture({ tabs: [fallout], known: [known], pages: {
    [fallout.bigThingy.url]: { final: fallout.bigThingy.url.replace('/promo/', '/es/promo/'), html: '<h1>Featured</h1><hero></hero><script id="gogcom-store-state">{}</script>' },
  } })
  const entry = result.campaigns[0]
  assert.equal(entry.name, 'Fallout Day 2026')
  assert.equal(entry.sourceUid, known.sourceUid)
  assert.equal(entry.officialUrl, known.officialUrl)
  assert.equal(entry.sourceUrl, tabsUrl)
  const saved = campaignBaseRow(entry, known.campaignKey, now.toISOString(), known)
  assert.deepEqual([saved.campaign_key, saved.source_uid, saved.starts_on, saved.ends_on, saved.starts_at, saved.ends_at],
    [known.campaignKey, known.sourceUid, known.startsOn, known.endsOn, null, null])
})

for (const name of ['Fallout Day 2026 Up to -75% %hours%h %minutes%m %seconds%s left Browse Deals',
  'over 150 of them are on sale on GOG', 'Browse Deals', 'Save up to 75%', 'Example Sale {{countdown}}']) {
  test(`GOG rejects contaminated names and uses verified landing title: ${name}`, async () => {
    const broken = tab(name, 'example_sale')
    const { result } = await fixture({ tabs: [broken], pages: {
      [broken.bigThingy.url]: { html: `<h1>${name}</h1><meta property="og:title" content="Example Publisher Sale">` },
    } })
    assert.equal(result.campaigns[0].name, 'Example Publisher Sale')
    assert.equal(result.campaigns[0].sourceUrl, broken.bigThingy.url)
    assert.equal(result.campaigns[0].sourceUid, broken.bigThingy.url)
  })
}

test('GOG unreliable names across Home, tabs and News cannot fabricate a title or end', async () => {
  const phrase = 'over 150 of them are on sale on GOG', target = url('example_sale')
  const { result } = await fixture({ tabs: [good, tab(phrase, 'example_sale')],
    homeLinks: `<a href="${target}">${phrase}</a>`,
    news: `<item><title>Example Sale</title><link>${article}</link><description></description></item>`,
    articleHtml: `<meta property="og:title" content="${phrase}"><a href="${target}">${phrase}</a>`,
    pages: { [target]: { html: `<h1>${phrase}</h1>` } },
  })
  assert.deepEqual(result.campaigns.map(c => c.name), [good.title])
  assert.ok(result.diagnostics.some(d => d.reason.includes('UNRELIABLE_NAME')))
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('GOG single-campaign official article supplies a reliable alternate name with provenance', async () => {
  const target = url('example_sale')
  const { result } = await fixture({ tabs: [],
    news: `<item><title>Example Publisher Sale</title><link>${article}</link><description></description></item>`,
    articleHtml: `<meta property="og:title" content="Example Publisher Sale"><a href="${target}">Browse Deals</a>`,
    pages: { [target]: { html: '<h1>Featured</h1><hero></hero><script id="gogcom-store-state">{}</script>' } },
  })
  assert.equal(result.campaigns[0].name, 'Example Publisher Sale')
  assert.equal(result.campaigns[0].sourceUrl, article)
})

test('GOG landing-sourced names retain subsequent explicit-end verification', async () => {
  const target = url('example_sale')
  const known = { campaignKey: 'stable', sourceUid: target, officialUrl: target,
    sourceUrl: target, name: 'Example Publisher Sale', state: 'live' }
  const { result } = await fixture({ tabs: [good], known: [known], pages: {
    [target]: { html: '<h1>Example Publisher Sale</h1><p>The sale has ended.</p>' },
  } })
  assert.deepEqual(result.explicitlyEndedSourceUids, [target])
})

test('GOG historical enrichment cannot readmit a descriptive name', async () => {
  const phrase = 'over 150 of them are on sale on GOG', target = url('historical_sale')
  const known = { campaignKey: 'historical', sourceUid: target, officialUrl: target,
    sourceUrl: article, name: phrase, state: 'live' }
  const { result } = await fixture({ tabs: [good], known: [known],
    articleHtml: `<article><h1>${phrase}</h1><time class="article__date" datetime="2026-10-20"></time>
      <a href="${target}">${phrase}</a><p>The sale ends October 30, 2026 at 10:00 UTC.</p></article>`,
    pages: { [target]: { html: `<h1>${phrase}</h1>` } },
  })
  assert.deepEqual(result.campaigns.map(c => c.name), [good.title])
})

test('GOG twelve verified peers and two rejected identities survive the monitor persistence boundary', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const names = ['Fallout Day 2026', 'Indie Promo', 'Sci-Fi Promo', 'Mix Promo', 'Open World Promo',
    'Simulation Promo', 'Weekly Deals', 'Treasure Chest Promo', 'Mystery & Romance Promo',
    'Git Gud Promo', 'Dark Settings Promo', 'Metro Sale']
  const valid = names.map((name, i) => tab(name, `verified_${i}`))
  const rejected = [bad, tab('HypeTrain Digital Publisher Sale', '20261012_hypetrain_publisher_sale')]
  const uid = valid[0].bigThingy.url.replace('/promo/', '/en/promo/')
  const key = 'gog-' + createHash('sha256').update(`gog\0${uid}`).digest('hex').slice(0, 24)
  const known = { campaignKey: key, sourceUid: uid, officialUrl: valid[0].bigThingy.url,
    sourceUrl: home, name: 'Fallout Day 2026 Up to -75% Browse Deals', state: 'live',
    startsOn: '2026-10-13', endsOn: '2026-10-30' }
  const { result } = await fixture({ tabs: [...valid, ...rejected], known: [known],
    pages: Object.fromEntries(rejected.map(t => [t.bigThingy.url,
      { final: t.bigThingy.url.replace('/promo/', '/zh/promo/'), html: `<h1>${t.title}</h1>` }])) })
  assert.deepEqual(result.campaigns.map(c => c.name), names)
  assert.equal(result.diagnostics.length, 2)
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  const saved = { fetch: globalThis.fetch, Deno: globalThis.Deno, adapter: adapters.gog }
  const writes = []
  globalThis.Deno = { env: { get: k => ({ SUPABASE_URL: 'https://monitor.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'test-only' })[k] }, serve: () => {} }
  try {
    const { runStore } = await import('../supabase/functions/campaign-monitoring/index.ts')
    adapters.gog = async () => result
    globalThis.fetch = async (input, init) => {
      const request = new URL(input)
      assert.equal(request.origin, 'https://monitor.invalid')
      assert.ok(['/rest/v1/sales_campaigns', '/rest/v1/sales_source_health', '/rest/v1/rpc/reserve_sales_visibility_scan', '/rest/v1/rpc/finalize_gog_publication_scan'].includes(request.pathname))
      const baseline = [
        { campaign_key: key, source_uid: uid, official_url: known.officialUrl, source_url: home,
          name: known.name, state: 'live', starts_on: known.startsOn, ends_on: known.endsOn, starts_at: null, ends_at: null },
        ...rejected.map((t, i) => ({ campaign_key: `rejected-${i}`, source_uid: t.bigThingy.url,
          official_url: t.bigThingy.url, source_url: tabsUrl, name: t.title, state: 'live', starts_on: null, ends_on: null, starts_at: null, ends_at: null })),
      ]
      if (init.method === 'GET') return Response.json(baseline)
      if (request.pathname.endsWith('/reserve_sales_visibility_scan')) return Response.json({ generation: '1', base_pointer: null, campaigns: baseline })
      assert.equal(init.method, 'POST', 'No end PATCH for absent unverified campaigns')
      writes.push({ path: request.pathname, body: JSON.parse(init.body) })
      if (request.pathname.endsWith('/finalize_gog_publication_scan')) return Response.json({ status: 'published', upserted: 12, ended: 0, hidden: 0, operationallyClosed: 0 })
      return Response.json(null)
    }
    for (const mode of ['probe', 'persist']) {
      const outcome = await runStore('gog', mode, now)
      assert.equal(outcome.ok, true)
      assert.equal(outcome.coverage, 'partial')
      assert.deepEqual(outcome.diagnostics, result.diagnostics)
      assert.equal(outcome.campaignsEnded, 0)
      if (mode === 'probe') assert.equal(writes.length, 0)
    }
    const rows = writes.filter(w => w.path.endsWith('/finalize_gog_publication_scan')).flatMap(w => w.body.p_campaigns)
    assert.equal(rows.length, 12)
    const fallout = rows.find(r => r.source_uid === uid)
    assert.equal(fallout.campaign_key, key)
    assert.equal(fallout.name, names[0])
    assert.deepEqual([fallout.starts_on, fallout.ends_on], [known.startsOn, known.endsOn])
    const health = writes.find(w => w.path.endsWith('/sales_source_health')).body
    assert.equal(health.status, 'healthy')
    assert.equal(health.diagnostics, undefined, 'Diagnostics are response-only under the existing contract')
  } finally {
    globalThis.fetch = saved.fetch; globalThis.Deno = saved.Deno; adapters.gog = saved.adapter
  }
})
