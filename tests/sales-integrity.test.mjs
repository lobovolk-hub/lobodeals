import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { campaignKeysToEnd } from '../supabase/functions/campaign-monitoring/_shared/reconcile.ts'
import { campaignBaseRow } from '../supabase/functions/campaign-monitoring/_shared/persistence.ts'
import { runGogAdapter } from '../supabase/functions/campaign-monitoring/adapters/gog.ts'
import { AdapterError } from '../supabase/functions/campaign-monitoring/_shared/types.ts'
import { runMicrosoftStoreAdapter } from '../supabase/functions/campaign-monitoring/adapters/microsoft-store.ts'
import { runNintendoEshopAdapter } from '../supabase/functions/campaign-monitoring/adapters/nintendo-eshop.ts'
import { nintendoStoreEnd } from '../supabase/functions/campaign-monitoring/_shared/nintendo-store-timing.ts'
import { extractExactEnglishDateTimes } from '../supabase/functions/campaign-monitoring/_shared/time.ts'

const now = new Date('2026-09-12T18:00:00Z')
const fresh = { sourceUid: 'same', storeSlug: 'gog', name: 'Publisher Sale', state: 'live',
  lifecycleBasis: 'official-source', officialUrl: 'https://www.gog.com/promo/publisher_sale',
  sourceUrl: 'https://www.gog.com/en/' }
const previous = { ...fresh, campaignKey: 'key', startsAt: '2026-09-01T00:00:00Z', endsAt: '2026-09-20T00:00:00Z' }
const exact = (value) => ({ precision: 'datetime', value })
const date = (value) => ({ precision: 'date', value })
const row = (entry = fresh, known = previous) => campaignBaseRow(entry, 'key', now.toISOString(), known)
const reconcile = (changes = {}) => campaignKeysToEnd({ sourceSucceeded: true, coverage: 'partial',
  activeCampaigns: [{ campaign_key: 'key', source_uid: 'same', ends_at: '2026-09-10T00:00:00Z' }],
  detectedCampaigns: [], explicitlyEndedSourceUids: [], now, ...changes })

for (const state of ['live', 'upcoming']) {
  test(`fresh ${state} survives upsert then reconciliation against an obsolete end`, () => {
    for (const ends of [undefined, exact('2026-09-25T00:00:00Z')]) {
      const entry = { ...fresh, state, ends }
      const persisted = row(entry, { ...previous, endsAt: '2026-09-10T00:00:00Z' })
      assert.equal(persisted.state, state)
      assert.equal(persisted.ends_at, ends?.value ?? null)
      assert.deepEqual(reconcile({ detectedCampaigns: [entry] }), [])
    }
  })
}
test('absent identity can expire, while unrelated current detection cannot protect it', () => {
  assert.deepEqual(reconcile({ detectedCampaigns: [{ ...fresh, sourceUid: 'different' }] }), ['key'])
})
test('source failure preserves rows even with explicit and exact end evidence', () => {
  assert.deepEqual(reconcile({ sourceSucceeded: false, explicitlyEndedSourceUids: ['same'] }), [])
})
test('valid explicit end and freshly ended detection retain precedence', () => {
  assert.deepEqual(reconcile({ detectedCampaigns: [fresh], explicitlyEndedSourceUids: ['same'] }), ['key'])
  assert.deepEqual(reconcile({ detectedCampaigns: [{ ...fresh, state: 'ended' }] }), ['key'])
})
test('fresh boundaries replace each precision pair atomically', () => {
  const dates = row({ ...fresh, starts: date('2026-09-02'), ends: date('2026-09-26') })
  assert.deepEqual([dates.starts_on, dates.starts_at, dates.ends_on, dates.ends_at], ['2026-09-02', null, '2026-09-26', null])
  const instants = row({ ...fresh, starts: exact('2026-09-03T00:00:00Z'), ends: exact('2026-09-27T00:00:00Z') },
    { ...previous, startsAt: undefined, endsAt: undefined, startsOn: '2026-09-01', endsOn: '2026-09-20' })
  assert.deepEqual([instants.starts_on, instants.starts_at, instants.ends_on, instants.ends_at],
    [null, '2026-09-03T00:00:00Z', null, '2026-09-27T00:00:00Z'])
})
test('missing enrichment preserves compatible past start and future end without promoting lifecycle basis', () => {
  const result = row(fresh, { ...previous, lifecycleBasis: 'exact-time' })
  assert.equal(result.starts_at, previous.startsAt)
  assert.equal(result.ends_at, previous.endsAt)
  assert.equal(result.lifecycle_basis, 'official-source')
})
test('upcoming clears past start, live clears future start, and both clear obsolete end', () => {
  assert.equal(row({ ...fresh, state: 'upcoming' }).starts_at, null)
  assert.equal(row(fresh, { ...previous, startsAt: '2026-09-18T00:00:00Z' }).starts_at, null)
  assert.equal(row(fresh, { ...previous, endsAt: now.toISOString() }).ends_at, null)
})
test('calendar boundaries remain dates and ambiguous current-day boundaries are not guessed', () => {
  const known = { ...previous, startsAt: undefined, endsAt: undefined, startsOn: '2026-09-12', endsOn: '2026-09-12' }
  const result = row({ ...fresh, state: 'upcoming' }, known)
  assert.deepEqual([result.starts_on, result.ends_on, result.starts_at, result.ends_at], ['2026-09-12', '2026-09-12', null, null])
  const obsolete = row({ ...fresh, state: 'upcoming' }, { ...known, startsOn: '2026-09-10', endsOn: '2026-09-10' })
  assert.equal(obsolete.starts_on, null)
  assert.equal(obsolete.ends_on, null)
})
test('fresh opposite boundary supersedes a retained incompatible range', () => {
  assert.equal(row({ ...fresh, state: 'upcoming', starts: exact('2026-09-25T00:00:00Z') }).ends_at, null)
  assert.equal(row({ ...fresh, ends: exact('2026-08-30T00:00:00Z') }).starts_at, null)
})
test('mixed precision never preserves a clearly reversed old boundary or invents a timezone', () => {
  const upcoming = row({ ...fresh, state: 'upcoming', starts: date('2026-09-25') })
  assert.equal(upcoming.starts_on, '2026-09-25')
  assert.equal(upcoming.ends_at, null)
  const live = row({ ...fresh, ends: date('2026-08-30') })
  assert.equal(live.starts_at, null)
  const sameDay = row({ ...fresh, state: 'upcoming', starts: date('2026-09-20') })
  assert.equal(sameDay.ends_at, previous.endsAt)
  const otherPrecision = row({ ...fresh, state: 'upcoming', starts: exact('2026-09-25T00:00:00Z') },
    { ...previous, endsAt: undefined, endsOn: '2026-09-20' })
  assert.equal(otherPrecision.ends_on, null)
})
test('timing never transfers between source identities and exact-time remains fresh evidence', () => {
  assert.equal(row(fresh, { ...previous, sourceUid: 'other' }).ends_at, null)
  const result = row({ ...fresh, lifecycleBasis: 'exact-time', starts: exact(previous.startsAt), ends: exact(previous.endsAt) })
  assert.equal(result.lifecycle_basis, 'exact-time')
})
test('persist path supplies the same known identity and all temporal columns to the merge', async () => {
  const code = await readFile(new URL('../supabase/functions/campaign-monitoring/index.ts', import.meta.url), 'utf8')
  assert.match(code, /starts_on,starts_at,ends_on,ends_at/)
  assert.match(code, /upsertCampaigns\(result.campaigns, finishedAt, activeBeforeRun\)/)
  assert.match(code, /known.campaignKey === key && known.sourceUid === entry.sourceUid/)
})

const gogCurrent = 'https://www.gog.com/en/now_on_sale?countryCode=US&locale=en-US&currencyCode=USD'
const gogHome = '<script id="gogcom-store-state">{}</script><promo-banner-section></promo-banner-section>'
const gogFeed = '<rss><channel><title>GOG.com News</title></channel></rss>'

const isolationUrl = 'https://www.gog.com/promo/independent_sale'
const auxiliaryUrl = 'https://www.gog.com/promo/mystery_sale'
async function gogIsolation(options = {}) {
  const calls = []
  const result = await runGogAdapter({ now: options.now ?? now, knownCampaigns: options.knownCampaigns ?? [], fetch: async input => {
    const url = String(input); calls.push(url)
    if (url === gogCurrent) return options.current ?? Response.json({ tabs: options.tabs ?? [
      { title: 'Independent Sale', bigThingy: { url: isolationUrl, text: 'Independent Sale' } },
    ] })
    if (url === 'https://www.gog.com/en/') return options.home ?? new Response(gogHome +
      `<a href="${options.auxiliaryUrl ?? auxiliaryUrl}">Discover these adventures</a>`)
    if (url.endsWith('/frontpage/rss')) return options.feed ?? new Response(gogFeed)
    if (url === isolationUrl) return new Response(options.validPage ?? '<h1>Independent Sale</h1><p>The sale ends September 20, 2026 at 10:00 UTC.</p>', { status: options.validStatus ?? 200 })
    if (options.tabs?.some(tab => tab.bigThingy.url === url)) return new Response('<title>GOG.COM</title><h1>Campaign selection</h1><hero></hero><script id="gogcom-store-state">{}</script>')
    assert.equal(url, options.auxiliaryUrl ?? auxiliaryUrl)
    if (options.auxError) throw options.auxError
    const response = new Response(options.page ?? '<title>GOG.COM</title><meta property="og:title" content="GOG.COM"><h1>New adventures have arrived</h1><p>Special launch discounts on individual games.</p>', { status: options.status ?? 200 })
    Object.defineProperty(response, 'url', { value: options.finalUrl ?? url })
    return response
  } })
  return { result, calls }
}

test('GOG candidate isolation retains a valid tab beside an ambiguous auxiliary landing', async () => {
  const { result } = await gogIsolation()
  assert.deepEqual(result.campaigns.map(c => c.name), ['Independent Sale'])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('GOG candidate isolation excludes promo-path-only launch discounts without fetching products', async () => {
  const launch = 'https://www.gog.com/promo/launch_new_adventures'
  const { result, calls } = await gogIsolation({ auxiliaryUrl: launch, tabs: [] })
  assert.deepEqual(result.campaigns, [])
  assert.equal(calls.includes(launch), false)
  assert.equal(calls.some(url => url.includes('/game/')), false)
})

test('GOG candidate isolation preserves multiple structured campaigns and exact timing', async () => {
  const tabs = [promo('Independent Sale', 'independent_sale'), promo('Arcade Promo', 'arcade_promo')]
  const { result } = await gogIsolation({ tabs })
  assert.deepEqual(result.campaigns.map(c => c.name), ['Independent Sale', 'Arcade Promo'])
  assert.deepEqual(result.campaigns[0].ends, exact('2026-09-20T10:00:00+00:00'))
})

test('GOG candidate isolation cannot turn unresolved discovery into healthy zero', async () => {
  await assert.rejects(gogIsolation({ tabs: [] }), error =>
    error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE' && /unresolved/.test(error.message))
})

test('GOG candidate isolation preserves required source HTTP failures', async () => {
  for (const key of ['current', 'home', 'feed']) {
    await assert.rejects(gogIsolation({ [key]: new Response('Unavailable', { status: 503 }) }),
      error => error.code === 'HTTP_503')
  }
  await assert.rejects(gogIsolation({ current: Response.json({ tabs: [{}] }) }),
    error => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE')
})

test('GOG HTTP isolation retains a valid campaign beside an auxiliary 503', async () => {
  const { result } = await gogIsolation({ status: 503 })
  assert.deepEqual(result.campaigns.map(c => c.name), ['Independent Sale'])
  assert.equal(result.coverage, 'partial')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

for (const [label, options] of [
  ['404', { status: 404 }],
  ['timeout', { auxError: new DOMException('Timed out', 'AbortError') }],
  ['network', { auxError: new TypeError('fetch failed') }],
]) {
  test(`GOG HTTP isolation retains independent campaigns after auxiliary ${label}`, async () => {
    const { result, calls } = await gogIsolation({ ...options, tabs: [
      promo('Independent Sale', 'independent_sale'), promo('Arcade Promo', 'arcade_promo'),
    ], knownCampaigns: [{ campaignKey: 'aux', sourceUid: auxiliaryUrl, officialUrl: auxiliaryUrl,
      sourceUrl: 'https://www.gog.com/en/', name: 'Mystery Sale', state: 'live' }] })
    assert.deepEqual(result.campaigns.map(c => c.name), ['Independent Sale', 'Arcade Promo'])
    assert.equal(result.coverage, 'partial')
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
    assert.equal(calls.filter(url => url === auxiliaryUrl).length, 1)
  })
}

test('GOG HTTP isolation omits a failed structured landing without erasing a verified peer', async () => {
  const { result } = await gogIsolation({ validStatus: 503, tabs: [
    promo('Independent Sale', 'independent_sale'), promo('Arcade Promo', 'arcade_promo'),
  ] })
  assert.deepEqual(result.campaigns.map(c => c.name), ['Arcade Promo'])
  assert.equal(result.coverage, 'partial')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('GOG HTTP isolation never reports empty success when all usable candidates fail', async () => {
  for (const options of [{ tabs: [], status: 404 }, { validStatus: 503, status: 503 },
    { validPage: '<h1>Independent Sale</h1><p>The sale ends September 1, 2026 at 10:00 UTC.</p>', status: 503 }]) {
    await assert.rejects(gogIsolation(options), error =>
      error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE' && /unresolved/.test(error.message))
  }
})

test('GOG HTTP isolation does not hide unexpected resolution errors', async () => {
  const brokenClock = new Date(now)
  brokenClock.getTime = () => { throw new Error('unexpected lifecycle defect') }
  await assert.rejects(gogIsolation({ now: brokenClock, status: 503 }), /unexpected lifecycle defect/)
  await assert.rejects(gogIsolation({ auxError: new AdapterError('INVALID_ADAPTER_OUTPUT', 'unexpected contract defect') }),
    error => error.code === 'INVALID_ADAPTER_OUTPUT')
})

test('GOG HTTP isolation still rejects required root failures and malformed root contracts', async () => {
  for (const key of ['home', 'feed', 'current']) {
    await assert.rejects(gogIsolation({ [key]: new Response('unavailable', { status: 503 }) }),
      error => error.code === 'HTTP_503')
    await assert.rejects(gogIsolation({ [key]: new Response('unrecognized root') }),
      error => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE')
  }
})

const goodArticle = 'https://www.gog.com/en/news/independent_sale'
const failedArticle = 'https://www.gog.com/en/news/another_sale'
async function gogNewsFailure({ tabs = [], includeGood = true, articleError, articleStatus = 503,
  articleLanding = isolationUrl, landingError, knownCampaigns = [] } = {}) {
  const calls = []
  const result = await runGogAdapter({ now, knownCampaigns, fetch: async input => {
    const url = String(input); calls.push(url)
    if (url === gogCurrent) return Response.json({ tabs })
    if (url === 'https://www.gog.com/en/') return new Response(`${gogHome}<a href="${auxiliaryUrl}">Mystery Sale</a>`)
    if (url.endsWith('/frontpage/rss')) return new Response(gogFeed.replace('</channel>',
      [...(includeGood ? [goodArticle] : []), failedArticle].map(link =>
        `<item><title>Publisher Sale</title><link>${link}</link><description></description></item>`).join('') + '</channel>'))
    if (url === goodArticle) return new Response(`<h1>Independent Sale</h1><a href="${articleLanding}">Independent Sale</a>`)
    if (url === failedArticle) {
      if (articleError) throw articleError
      return new Response('Unavailable', { status: articleStatus })
    }
    if (url === isolationUrl) return new Response('<h1>Independent Sale</h1>')
    assert.equal(url, auxiliaryUrl)
    if (landingError) throw landingError
    return new Response('Unavailable', { status: 404 })
  } })
  return { result, calls }
}

for (const [label, options] of [
  ['404', { articleStatus: 404 }], ['503', {}],
  ['timeout', { articleError: new DOMException('Timed out', 'AbortError') }],
  ['network', { articleError: new TypeError('fetch failed') }],
]) {
  test(`GOG HTTP isolation keeps independent News evidence after article ${label} and Home failure`, async () => {
    const { result } = await gogNewsFailure(options)
    assert.deepEqual(result.campaigns.map(c => c.name), ['Independent Sale'])
    assert.equal(result.campaigns[0].sourceUrl, goodArticle)
    assert.equal(result.coverage, 'partial')
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  })
}

test('GOG HTTP isolation keeps tabs after a News article failure and protects its saved identity', async () => {
  const { result, calls } = await gogNewsFailure({ includeGood: false,
    tabs: [promo('Independent Sale', 'independent_sale')],
    knownCampaigns: [{ campaignKey: 'old', sourceUid: 'https://www.gog.com/promo/old_sale',
      officialUrl: 'https://www.gog.com/promo/old_sale', sourceUrl: failedArticle,
      name: 'Old Sale', state: 'live' }],
  })
  assert.deepEqual(result.campaigns.map(c => c.name), ['Independent Sale'])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.equal(calls.includes('https://www.gog.com/promo/old_sale'), false)
  assert.equal(calls.filter(url => url === failedArticle).length, 1)
})

test('GOG HTTP isolation fails closed when News articles fail without independent coverage', async () => {
  await assert.rejects(gogNewsFailure({ includeGood: false }),
    error => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE')
})

test('GOG HTTP isolation preserves tabs when a News-linked landing times out', async () => {
  const { result } = await gogNewsFailure({ tabs: [promo('Independent Sale', 'independent_sale')],
    articleLanding: auxiliaryUrl, landingError: new DOMException('Timed out', 'AbortError') })
  assert.deepEqual(result.campaigns.map(c => c.sourceUid), [isolationUrl])
  assert.equal(result.coverage, 'partial')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('GOG HTTP isolation propagates unexpected News contract errors', async () => {
  await assert.rejects(gogNewsFailure({ articleError: new AdapterError('INVALID_ADAPTER_OUTPUT', 'unexpected article defect') }),
    error => error.code === 'INVALID_ADAPTER_OUTPUT')
})

async function gogArticleProvenance({ finalUrl = 'https://example.com/untrusted-article', independent = true,
  articleError, bodyError, rootError, rootUrl = gogCurrent } = {}) {
  const calls = []
  const known = { campaignKey: 'aux', sourceUid: auxiliaryUrl, officialUrl: auxiliaryUrl,
    sourceUrl: goodArticle, name: 'Mystery Sale', state: 'live' }
  const result = await runGogAdapter({ now, knownCampaigns: [known], fetch: async input => {
    const url = String(input); calls.push(url)
    if (url === rootUrl && rootError) throw rootError
    if (url === gogCurrent) return Response.json({ tabs: independent ? [promo('Independent Sale', 'independent_sale')] : [] })
    if (url === 'https://www.gog.com/en/') return new Response(gogHome)
    if (url.endsWith('/frontpage/rss')) return new Response(gogFeed.replace('</channel>',
      `<item><title>Mystery Sale</title><link>${goodArticle}</link><description></description></item></channel>`))
    if (url === isolationUrl) return new Response('<h1>Independent Sale</h1>')
    if (url === goodArticle) {
      if (articleError) throw articleError
      const response = new Response(`<meta property="og:title" content="Mystery Sale">
        <meta property="og:image" content="https://images.gog.com/untrusted.jpg">
        <a href="${auxiliaryUrl}">Mystery Sale</a><p>The sale ends September 20, 2026 at 10:00 UTC.</p>`)
      Object.defineProperty(response, 'url', { value: finalUrl })
      if (bodyError) response.text = async () => { throw bodyError }
      return response
    }
    assert.equal(url, auxiliaryUrl)
    return new Response('<h1>Mystery Sale</h1>')
  } })
  return { result, calls }
}

test('GOG provenance rejects external News content before identity, timing, artwork or END', async () => {
  const { result, calls } = await gogArticleProvenance()
  assert.deepEqual(result.campaigns.map(c => c.sourceUid), [isolationUrl])
  assert.equal(result.campaigns[0].ends, undefined)
  assert.equal(result.campaigns[0].artworkUrl, 'https://images-1.gog-statics.com/campaign.jpg')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.equal(calls.includes(auxiliaryUrl), false)
  assert.equal(calls.filter(url => url === goodArticle).length, 1)
})

test('GOG unexpected errors propagate an auxiliary ReferenceError unchanged', async () => {
  const error = new ReferenceError('unexpected fetch wrapper defect')
  await assert.rejects(gogIsolation({ auxError: error }), caught => caught === error)
})

for (const finalUrl of [goodArticle, 'https://gog.com/es/news/independent_sale?source=test',
  'https://www.gog.com/news/independent_sale', 'https://www.gog.com/de/news/independent_sale/']) {
  test(`GOG provenance accepts equivalent official article ${finalUrl}`, async () => {
    const { result } = await gogArticleProvenance({ finalUrl })
    const articleCampaign = result.campaigns.find(c => c.sourceUid === auxiliaryUrl)
    assert.deepEqual(articleCampaign.ends, exact('2026-09-20T10:00:00+00:00'))
    assert.equal(new URL(articleCampaign.sourceUrl).hostname, 'www.gog.com')
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  })
}

for (const finalUrl of ['https://www.gog.com/promo/unrelated_sale', 'https://www.gog.com/en/news/unrelated_sale']) {
  test(`GOG provenance isolates incompatible article ${finalUrl}`, async () => {
    const { result, calls } = await gogArticleProvenance({ finalUrl })
    assert.deepEqual(result.campaigns.map(c => c.sourceUid), [isolationUrl])
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
    assert.equal(calls.includes(auxiliaryUrl), false)
  })
}

test('GOG provenance fails closed after external News redirect without independent coverage', async () => {
  await assert.rejects(gogArticleProvenance({ independent: false }),
    error => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE')
})

for (const error of [new ReferenceError('wrapper bug'), new TypeError('invalid adapter value'),
  new SyntaxError('parser bug'), new Error('invariant violation')]) {
  for (const field of ['articleError', 'bodyError']) {
    test(`GOG unexpected errors propagate ${error.name} from News ${field}`, async () => {
      await assert.rejects(gogArticleProvenance({ [field]: error }), caught => caught === error)
    })
  }
  test(`GOG unexpected errors propagate landing ${error.name}`, async () => {
    await assert.rejects(gogIsolation({ auxError: error }), caught => caught === error)
  })
}

for (const rootUrl of [gogCurrent, 'https://www.gog.com/en/', 'https://www.gog.com/frontpage/rss']) {
  test(`GOG unexpected errors and network errors never make required root healthy: ${rootUrl}`, async () => {
    for (const rootError of [new ReferenceError('root defect'), new TypeError('fetch failed')]) {
      await assert.rejects(gogArticleProvenance({ rootUrl, rootError }),
        error => error.code === 'SOURCE_FETCH_FAILED' && error.cause === rootError)
    }
  })
}

test('GOG transport control isolates an actual native fetch socket failure', async () => {
  const server = createServer(socket => socket.destroy())
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    let networkError
    try { await fetch(`http://127.0.0.1:${server.address().port}/`) } catch (error) { networkError = error }
    assert.equal(networkError instanceof TypeError, true)
    assert.equal(networkError.message, 'fetch failed')
    assert.equal(['UND_ERR_SOCKET', 'ECONNRESET'].includes(networkError.cause.code), true)
    const { result } = await gogIsolation({ auxError: networkError })
    assert.deepEqual(result.campaigns.map(c => c.sourceUid), [isolationUrl])
    assert.equal(result.coverage, 'partial')
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  } finally { await new Promise(resolve => server.close(resolve)) }
})

test('GOG transport control accepts recognized Deno network signatures', async () => {
  for (const message of ['Fetch failed: connection reset', 'error sending request for url (https://www.gog.com/): connection reset']) {
    const { result } = await gogIsolation({ auxError: new TypeError(message) })
    assert.deepEqual(result.campaigns.map(c => c.sourceUid), [isolationUrl])
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  }
})

test('GOG unexpected errors in secondary enrichment and retirement propagate', async () => {
  for (const sourceUrl of ['https://www.gog.com/en/news/saved_sale', 'https://www.gog.com/en/']) {
    const defect = new ReferenceError('secondary verification defect')
    await assert.rejects(runGogAdapter({ now,
      knownCampaigns: [{ campaignKey: 'saved', sourceUid: auxiliaryUrl, officialUrl: auxiliaryUrl,
        sourceUrl, name: 'Mystery Sale', state: 'live' }], fetch: async input => {
        const url = String(input)
        if (url === gogCurrent) return Response.json({ tabs: [] })
        if (url === 'https://www.gog.com/en/') return new Response(gogHome)
        if (url.endsWith('/frontpage/rss')) return new Response(gogFeed)
        throw defect
      } }), error => error === defect)
  }
})

test('GOG candidate isolation does not hide broken structured landing authority', async () => {
  await assert.rejects(gogIsolation({ validPage: '<main>Unavailable</main>' }),
    error => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE' && /structured/.test(error.message))
})

for (const finalUrl of ['https://example.com/promo/mystery_sale', 'https://www.gog.com/promo/unrelated_sale', 'https://www.gog.com/en/']) {
  test(`GOG candidate isolation rejects incompatible redirect ${finalUrl}`, async () => {
    const { result } = await gogIsolation({ finalUrl, page: '<h1>Unrelated Sale</h1>' })
    assert.deepEqual(result.campaigns.map(c => c.name), ['Independent Sale'])
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  })
}

test('GOG candidate isolation preserves compatible locale identity and metadata recognition', async () => {
  const known = { campaignKey: 'aux', sourceUid: auxiliaryUrl.replace('/promo/', '/en/promo/'),
    officialUrl: auxiliaryUrl, sourceUrl: 'https://www.gog.com/en/', name: 'Mystery Sale', state: 'live' }
  const { result } = await gogIsolation({ knownCampaigns: [known], finalUrl: auxiliaryUrl.replace('/promo/', '/es/promo/'),
    page: '<title>GOG.COM</title><meta property="og:title" content="Mystery Sale">' })
  assert.equal(result.campaigns[1].sourceUid, known.sourceUid)
  assert.equal(result.campaigns[1].name, 'Mystery Sale')
})

test('GOG candidate isolation never turns rejected known identity into END or invented timing', async () => {
  const known = { campaignKey: 'aux', sourceUid: auxiliaryUrl, officialUrl: auxiliaryUrl,
    sourceUrl: 'https://www.gog.com/en/', name: 'Mystery Sale', state: 'live',
    startsOn: '2026-09-01', endsOn: '2026-09-20' }
  const { result, calls } = await gogIsolation({ knownCampaigns: [known] })
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.equal(calls.filter(url => url === auxiliaryUrl).length, 1)
  assert.deepEqual(campaignKeysToEnd({ sourceSucceeded: true, coverage: result.coverage,
    activeCampaigns: [{ campaign_key: known.campaignKey, source_uid: known.sourceUid, ends_at: null, ends_on: known.endsOn }],
    detectedCampaigns: result.campaigns, explicitlyEndedSourceUids: result.explicitlyEndedSourceUids, now }), [])
  assert.deepEqual([known.startsOn, known.endsOn, known.startsAt, known.endsAt],
    ['2026-09-01', '2026-09-20', undefined, undefined])
})

test('GOG candidate isolation retains an independent News campaign without structured tabs', async () => {
  const article = 'https://www.gog.com/en/news/independent_sale'
  const result = await runGogAdapter({ now, fetch: async input => {
    const url = String(input)
    if (url === gogCurrent) return Response.json({ tabs: [] })
    if (url === 'https://www.gog.com/en/') return new Response(`${gogHome}<a href="${auxiliaryUrl}">Browse</a>`)
    if (url.endsWith('/frontpage/rss')) return new Response(gogFeed.replace('</channel>',
      `<item><title>Independent Sale</title><link>${article}</link><description></description></item></channel>`))
    if (url === article) return new Response(`<h1>Independent Sale</h1><a href="${isolationUrl}">Independent Sale</a>`)
    if (url === isolationUrl) return new Response('<h1>Independent Sale</h1>')
    assert.equal(url, auxiliaryUrl)
    return new Response('<meta property="og:title" content="GOG.COM"><h1>New adventures</h1>')
  } })
  assert.deepEqual(result.campaigns.map(c => c.name), ['Independent Sale'])
  assert.equal(result.campaigns[0].sourceUrl, article)
})

test('GOG candidate isolation preserves saved calendar timing through persistence without inventing hours', async () => {
  const known = { campaignKey: 'valid', sourceUid: isolationUrl, officialUrl: isolationUrl,
    sourceUrl: gogCurrent, name: 'Independent Sale', state: 'live', startsOn: '2026-09-01', endsOn: '2026-09-20' }
  const { result } = await gogIsolation({ knownCampaigns: [known], validPage: '<h1>Independent Sale</h1>' })
  const saved = campaignBaseRow(result.campaigns[0], known.campaignKey, now.toISOString(), known)
  assert.deepEqual([saved.starts_on, saved.ends_on, saved.starts_at, saved.ends_at],
    ['2026-09-01', '2026-09-20', null, null])
})
const promo = (title, slug) => ({ title, bigThingy: { text: title,
  url: `https://www.gog.com/promo/${slug}`, background: '//images-1.gog-statics.com/campaign.jpg', countdownDate: 1 } })
async function gog(tabs, { page = '<h1>42 games</h1><h2>games on sale</h2><hero></hero><script id="gogcom-store-state">{}</script>', current, knownCampaigns = [] } = {}) {
  const calls = []
  const result = await runGogAdapter({ now, knownCampaigns, fetch: async (input) => {
    const url = input.toString(); calls.push(url)
    if (url === gogCurrent) return current ?? Response.json({ tabs })
    if (url === 'https://www.gog.com/en/') return new Response(gogHome)
    if (url === 'https://www.gog.com/frontpage/rss') return new Response(gogFeed)
    assert.match(url, /^https:\/\/www.gog.com\/(?:en\/)?promo\//)
    const response = new Response(page)
    Object.defineProperty(response, 'url', { value: url })
    return response
  } })
  return { result, calls }
}
test('GOG current tabs alone discover Promo, Promotion and Publisher Sale with official names', async () => {
  const tabs = [promo('Arcade Promo', '20260910_arcade_promo'), promo('Classic Promotion', '20260910_classic_promotion'),
    promo('505 Games Publisher Sale', '20260910_505_games_publisher_sale')]
  const { result, calls } = await gog(tabs)
  assert.deepEqual(result.campaigns.map(c => c.name), tabs.map(t => t.title))
  assert.equal(result.coverage, 'partial')
  assert.equal(calls.length, 6)
  assert.ok(result.campaigns.every(c => c.sourceUrl === gogCurrent && c.ends === undefined))
  assert.ok(result.campaigns.every(c => c.artworkUrl === 'https://images-1.gog-statics.com/campaign.jpg'))
})
test('GOG needs no product grid and ignores any supplied product payload', async () => {
  const tabs = [promo('Adventure Promo', 'adventure_promo')]
  const a = await gog(tabs)
  const b = await gog(tabs, { current: Response.json({ tabs, allProducts: { invalid: 'must not inspect' }, products: null }) })
  assert.deepEqual(a.result, b.result)
  assert.ok(b.calls.every(url => !url.includes('/game/')))
})
test('GOG current contract failures never become healthy zero', async () => {
  for (const current of [new Response('bad json'), Response.json({}), Response.json({ tabs: {} }),
    Response.json({ tabs: [{ title: 'Broken Promo' }] }), new Response('unavailable', { status: 503 })]) {
    await assert.rejects(gog([], { current }), error => Boolean(error.code))
  }
})
test('GOG excludes historical and giveaway-only promotional tabs', async () => {
  const { result } = await gog([promo('Old Publisher Sale', '20240105_publisher_sale'), promo('Free Game Giveaway Promo', 'giveaway_promo')])
  assert.deepEqual(result.campaigns, [])
})
test('GOG uses normalized promo path vocabulary and rejects quantity names', async () => {
  const url = 'https://www.gog.com/promo/20260910_unknown_publisher_sale'
  const result = await runGogAdapter({ now, fetch: async input => {
    if (input.toString() === gogCurrent) return Response.json({ tabs: [] })
    if (input.toString() === 'https://www.gog.com/en/') return new Response(`${gogHome}<a href="${url}">Shop now</a>`)
    if (input.toString() === 'https://www.gog.com/frontpage/rss') return new Response(gogFeed)
    assert.equal(input.toString(), url)
    return new Response('<h1>42 games</h1><h2>games on sale</h2><h3>Independent Publisher Sale</h3>')
  } })
  assert.equal(result.campaigns[0].name, 'Independent Publisher Sale')
})
test('GOG reuses a known localized identity for a current tab', async () => {
  const tab = promo('Publisher Sale', '20260910_publisher_sale')
  const known = { ...previous, sourceUid: tab.bigThingy.url.replace('/promo/', '/en/promo/'), officialUrl: tab.bigThingy.url }
  const { result } = await gog([tab], { knownCampaigns: [known] })
  assert.equal(result.campaigns[0].sourceUid, known.sourceUid)
})

const gogMobileArt = 'https://images.gog-statics.com/mobile_hero_768x423.webp'
const gogDesktopArt = 'https://images.gog-statics.com/complete_hero_1024x423.webp'
const heroPicture = (url, id = 'heroBackgroundImage') =>
  `<picture><source srcset="${url}" type="image/webp"><img selenium-id="${id}"></picture>`
const gogHero = (desktop) => `<hero><div class="hero-background hero-background--mobile">${heroPicture(gogMobileArt)}</div><div class="hero-background hero-background--desktop">${desktop}</div></hero>`

test('GOG prefers the complete desktop campaign image over mobile and tab backgrounds', async () => {
  const { result } = await gog([promo('Example Promo', 'example_promo')], {
    page: `<h1>Example Promo</h1><meta property="og:image" content="${gogMobileArt}">${gogHero(heroPicture(gogDesktopArt))}`,
  })
  assert.equal(result.campaigns[0].artworkUrl, gogDesktopArt)
})
test('GOG preserves mobile and tab artwork when no desktop image is available', async () => {
  const { result } = await gog([promo('Example Promo', 'example_promo')], {
    page: `<h1>Example Promo</h1>${heroPicture(gogMobileArt)}`,
  })
  assert.equal(result.campaigns[0].artworkUrl, gogMobileArt)
  assert.equal((await gog([promo('Example Promo', 'example_promo')])).result.campaigns[0].artworkUrl,
    'https://images-1.gog-statics.com/campaign.jpg')
})
test('GOG ignores product images and desktop artwork outside the campaign hero', async () => {
  for (const extra of [gogHero(heroPicture(gogDesktopArt, 'productTileGameCover')),
    `<aside class="hero-background--desktop">${heroPicture(gogDesktopArt)}</aside>`,
    gogHero(heroPicture('https://images.gog-statics.com/game_product_tile_432x243.webp'))]) {
    const { result } = await gog([promo('Example Promo', 'example_promo')], {
      page: `<h1>Example Promo</h1>${heroPicture(gogMobileArt)}${extra}`,
    })
    assert.equal(result.campaigns[0].artworkUrl, gogMobileArt)
  }
})
test('GOG rejects unsafe or non-official desktop artwork without losing its campaign', async () => {
  for (const url of ['http://images.gog-statics.com/complete_hero_1024x423.webp',
    'https://evil.example/complete_hero_1024x423.webp',
    'https://user:password@images.gog-statics.com/complete_hero_1024x423.webp',
    'https://images.gog-statics.com/logo_hero_1024x423.webp', 'not-a-url']) {
    const { result } = await gog([promo('Example Promo', 'example_promo')], {
      page: `<h1>Example Promo</h1>${gogHero(heroPicture(url))}`,
    })
    assert.equal(result.campaigns[0].state, 'live')
    assert.equal(result.campaigns[0].artworkUrl, gogMobileArt)
  }
})
test('GOG malformed optional desktop markup falls back without extra enrichment requests', async () => {
  const { result, calls } = await gog([promo('Example Promo', 'example_promo')], {
    page: `<h1>Example Promo</h1>${gogHero('<picture><source srcset="broken">')}`,
  })
  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].artworkUrl, gogMobileArt)
  assert.equal(calls.length, 4)
})
test('GOG seven-campaign discovery is identical apart from artwork, without product traversal', async () => {
  const tabs = Array.from({ length: 7 }, (_, i) => promo(`Publisher ${i} Promo`, `publisher_${i}_promo`))
  const before = await gog(tabs)
  const after = await gog(tabs, { page: `<h1>Publisher Promo</h1>${gogHero(heroPicture(gogDesktopArt))}<script id="gogcom-store-state">{}</script>` })
  const withoutArtwork = campaigns => campaigns.map(entry => ({ ...entry, artworkUrl: undefined }))
  assert.deepEqual(withoutArtwork(after.result.campaigns), withoutArtwork(before.result.campaigns))
  assert.equal(after.result.campaigns.length, 7)
  assert.equal(after.calls.length, 10)
  assert.deepEqual(after.calls, before.calls)
})
test('GOG already-complete mobile artwork remains valid when the desktop enhancement is absent', async () => {
  const full = 'https://images.gog-statics.com/post-apocalyptic-key-art_hero_768x423.webp'
  const { result } = await gog([promo('Wasteland Promo', 'wasteland_promo')], {
    page: `<h1>Wasteland Promo</h1>${heroPicture(full)}`,
  })
  assert.equal(result.campaigns[0].artworkUrl, full)
})

const xboxUrl = 'https://www.xbox.com/en-US/promotions/sales/sales-and-specials'
const weekly = { campsiteType: 'ChannelProductPlacement', heading: 'This week’s digital game deals',
  collectionDataSource: { collectionId: 'DynamicChannel.GameDeals' },
  headingCTA: { label: 'SHOP MORE', url: 'https://www.xbox.com/games/browse/DynamicChannel.GameDeals' } }
function xboxHtml(modules, published = true) {
  return `<script>window.__PRELOADED_STATE__ = ${JSON.stringify({ content: { contentPages: {
    'promotions/sales/sales-and-specials': { [published ? 'published' : 'draft']: { data: { moduleList: modules } } }
  } }, core2: { products: null } })}; window.consentCheckRequired = false</script>`
}
const xbox = html => runMicrosoftStoreAdapter({ now, fetch: async input => {
  assert.equal(input.toString(), xboxUrl, 'weekly discovery must not fetch collection products')
  return new Response(html)
} })
test('Xbox published weekly module creates one stable current collection identity without timing', async () => {
  const first = await xbox(xboxHtml([weekly, weekly]))
  const second = await xbox(xboxHtml([{ ...weekly, heading: 'New weekly digital game deals' }]))
  assert.equal(first.campaigns.length, 1)
  assert.equal(first.campaigns[0].sourceUid, 'dynamicchannel.gamedeals')
  assert.equal(second.campaigns[0].sourceUid, first.campaigns[0].sourceUid)
  assert.equal(first.campaigns[0].officialUrl, 'https://www.xbox.com/en-US/games/browse/DynamicChannel.GameDeals')
  assert.equal(first.campaigns[0].starts, undefined)
  assert.equal(first.campaigns[0].ends, undefined)
  assert.equal(first.coverage, 'partial')
})
test('Xbox weekly destination keeps the US market and stable identity for both official route forms', async () => {
  for (const path of ['/games/browse/DynamicChannel.GameDeals', '/en-US/games/browse/DynamicChannel.GameDeals']) {
    const result = await xbox(xboxHtml([{ ...weekly, headingCTA: { label: 'SHOP MORE', url: `https://www.xbox.com${path}?tracking=1#games` } }]))
    assert.equal(result.campaigns.length, 1)
    assert.equal(result.campaigns[0].sourceUid, 'dynamicchannel.gamedeals')
    assert.equal(result.campaigns[0].officialUrl, 'https://www.xbox.com/en-US/games/browse/DynamicChannel.GameDeals')
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  }
  for (const path of ['/es-PE/games/browse/DynamicChannel.GameDeals', '/en-US/games/browse/DynamicChannel.Other']) {
    assert.deepEqual((await xbox(xboxHtml([{ ...weekly, headingCTA: { label: 'SHOP MORE', url: `https://www.xbox.com${path}` } }]))).campaigns, [])
  }
})

test('Xbox generic page and unpublished module are not campaigns', async () => {
  for (const html of ['<h1>Sales and specials</h1>', xboxHtml([weekly], false), xboxHtml([])]) {
    const result = await xbox(html)
    assert.deepEqual(result.campaigns, [])
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  }
})
test('Xbox requires module, identity, heading, games semantics and official CTA together', async () => {
  for (const broken of [{ campsiteType: 'Other' }, { heading: 'Hardware Sale' }, { heading: 'Game Pass subscriptions' },
    { heading: '' }, { collectionDataSource: { collectionId: 'DynamicChannel.Hardware' } },
    { headingCTA: undefined }, { headingCTA: { label: 'SHOP', url: 'https://evil.example/games/browse/DynamicChannel.GameDeals' } },
    { headingCTA: { label: 'SHOP', url: xboxUrl } }]) {
    assert.deepEqual((await xbox(xboxHtml([{ ...weekly, ...broken }]))).campaigns, [])
  }
})

// Reduced to the published module fields observed on Xbox Sales & Specials
// on 2026-11-26. Product data and unrelated markup are intentionally omitted.
const blackFridayBanner = {
  campsiteType: 'HtmlContentBlock',
  description: '<h2>XBOX Black Friday Sale</h2><p>Sale ends in</p>',
}
const blackFridayGames = {
  campsiteType: 'ChannelProductPlacement',
  collectionDataSource: { collectionId: 'DynamicChannel.blackfriday' },
  heading: 'Save up to 80% on select XBOX games',
  headingCTA: { label: 'SHOP MORE', url: 'https://www.xbox.com/games/browse/black-friday' },
  showPlatforms: 'true',
}

// Synthetic contract fixtures. These do not represent Xbox announcements.
const xboxContractModule = (channel, heading) => ({
  campsiteType: 'ChannelProductPlacement',
  collectionDataSource: { collectionId: 'DynamicChannel.' + channel.replace(/-/g, '') },
  heading,
  headingCTA: { label: 'Shop more', url: '/en-US/games/browse/' + channel },
  showPlatforms: 'true',
})
const xboxContractBanner = description => ({ campsiteType: 'HtmlContentBlock', description })
const xboxDiagnosticCounts = result =>
  Object.fromEntries(result.diagnostics.map(({ code, inspected }) => [code, inspected ?? true]))

test('Xbox discovers the published Black Friday game placement and keeps the official campaign name', async () => {
  const result = await xbox(xboxHtml([blackFridayBanner, blackFridayGames]))
  assert.deepEqual(result.campaigns, [{
    sourceUid: 'dynamicchannel.blackfriday',
    name: 'XBOX Black Friday Sale',
    storeSlug: 'microsoft-store',
    state: 'live',
    lifecycleBasis: 'official-source',
    officialUrl: 'https://www.xbox.com/en-US/games/browse/black-friday',
    sourceUrl: xboxUrl,
  }])
  assert.deepEqual(xboxDiagnosticCounts(result), {
    XBOX_SALES_HUB_FETCHED: true,
    XBOX_COMMERCIAL_MODULES_RECOGNIZED: 1,
  })
  assert.equal(result.coverage, 'partial')
})

test('Xbox synthetic contract: publisher, theme and franchise placements use the same generic rule', async () => {
  const modules = [
    xboxContractModule('sample-publisher', 'Sample Publisher Sale'),
    xboxContractModule('space-tactics', 'Space Tactics Games Sale'),
    xboxContractModule('example-saga', 'Example Saga Franchise Deals'),
  ]
  const result = await xbox(xboxHtml(modules))
  assert.deepEqual(result.campaigns.map(({ name }) => name), modules.map(({ heading }) => heading))
  assert.deepEqual(result.campaigns.map(({ sourceUid }) => sourceUid), [
    'dynamicchannel.samplepublisher', 'dynamicchannel.spacetactics', 'dynamicchannel.examplesaga',
  ])
})

test('Xbox synthetic contract: a mixed promotion needs a matching banner and a separate digital placement', async () => {
  const games = xboxContractModule('winter-event', 'Save up to 50% on select console games')
  const accessories = xboxContractModule('winter-accessories', 'Winter Event Accessories Sale')
  const mixed = xboxContractBanner('<h2>Winter Event Sale on Games and Hardware</h2>')
  const unrelated = xboxContractBanner('<h2>Summer Event Sale</h2>')
  const result = await xbox(xboxHtml([unrelated, games, mixed, games, accessories]))
  assert.deepEqual(result.campaigns.map(({ name }) => name), ['Winter Event Sale on Games and Hardware'])
  assert.equal(xboxDiagnosticCounts(result).XBOX_COMMERCIAL_MODULES_UNRECOGNIZED, 1)
})

test('Xbox synthetic contract: excludes hardware, subscriptions, giveaways and individual product destinations', async () => {
  const individual = xboxContractModule('one-product', 'Sample Digital Game Sale')
  const result = await xbox(xboxHtml([
    xboxContractModule('hardware', 'Sample Console Hardware Sale'),
    xboxContractModule('subscription', 'Sample Game Pass Subscription Deals'),
    xboxContractModule('giveaway', 'Sample Games Giveaway'),
    { ...individual, headingCTA: { label: 'Shop', url: '/en-US/games/store/example/product-id' } },
  ]))
  assert.deepEqual(result.campaigns, [])
  assert.equal(xboxDiagnosticCounts(result).XBOX_COMMERCIAL_MODULES_UNRECOGNIZED, 1)
})

test('Xbox synthetic contract: malformed modules and unsafe CTAs cannot suppress valid siblings', async () => {
  const sale = xboxContractModule('publisher-sale', 'Example Publisher Games Sale')
  const invalidDestinations = ['https://[', 'https://example.invalid/games/browse/publisher-sale',
    '/es-MX/games/browse/publisher-sale', '/en-US/games/browse/unrelated-sale']
  const invalid = invalidDestinations.map(url => ({ ...sale, headingCTA: { label: 'Shop', url } }))
  const duplicate = { ...sale, collectionDataSource: { collectionId: 'DYNAMICCHANNEL.PUBLISHERSALE' } }
  const badBanner = xboxContractBanner('<h2>&#9999999; Publisher Sale</h2>')
  const missingHeading = { ...sale, heading: null }
  const result = await xbox(xboxHtml([null, ...invalid, { ...sale, collectionDataSource: {} },
    badBanner, { ...sale, heading: 'Save up to 50% on select games' },
    xboxContractBanner('<h2>Publisher Sale</h2>'), missingHeading, sale, duplicate, weekly]))
  assert.deepEqual(result.campaigns.map(({ sourceUid }) => sourceUid), [
    'dynamicchannel.publishersale', 'dynamicchannel.gamedeals',
  ])
  assert.deepEqual(xboxDiagnosticCounts(result), {
    XBOX_SALES_HUB_FETCHED: true,
    XBOX_COMMERCIAL_MODULES_RECOGNIZED: 3,
    XBOX_COMMERCIAL_MODULES_UNRECOGNIZED: 7,
  })
})

test('Xbox synthetic contract: dynamic placements preserve source end precision', async () => {
  const placement = xboxContractModule('test-event', 'Save up to 30% on digital games')
  for (const [end, expected] of [
    ['September 30, 2026', date('2026-09-30')],
    ['September 30, 2026 at 11:59 PM PDT', exact('2026-09-30T23:59:00-07:00')],
  ]) {
    const result = await xbox(xboxHtml([
      xboxContractBanner('<h2>Test Event Sale</h2><p>Sale ends ' + end + '.</p>'),
      placement,
    ]))
    assert.deepEqual(result.campaigns[0].ends, expected)
    assert.equal(result.campaigns[0].starts, undefined)
    assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
  }
})

test('Xbox synthetic contract: an exact start is never reused as the end of a date-only range', async () => {
  const result = await xbox(xboxHtml([
    xboxContractBanner('<h2>Test Event Sale</h2><p>Sale starts September 12, 2026 at 9 AM PDT and runs through September 30, 2026.</p>'),
    xboxContractModule('test-event', 'Save up to 30% on digital games'),
  ]))
  assert.deepEqual(result.campaigns[0].ends, date('2026-09-30'))
})

test('Xbox synthetic contract: partial HTTP success keeps known campaigns and reports fetch separately', async () => {
  const known = { campaignKey: 'known', sourceUid: 'dynamicchannel.gamedeals', name: weekly.heading,
    state: 'live', sourceUrl: xboxUrl, officialUrl: weekly.headingCTA.url }
  const result = await runMicrosoftStoreAdapter({
    now, knownCampaigns: [known],
    fetch: async input => input.toString() === xboxUrl ? new Response(xboxHtml([null])) :
      new Response('', { status: 503 }),
  })
  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.deepEqual(xboxDiagnosticCounts(result), { XBOX_SALES_HUB_FETCHED: true })
  assert.deepEqual(reconcile({
    coverage: result.coverage, detectedCampaigns: result.campaigns,
    activeCampaigns: [{ campaign_key: known.campaignKey, source_uid: known.sourceUid, ends_on: null, ends_at: null }],
    explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
  }), [])
})

test('Xbox synthetic contract: a failed hub is an explicit source error', async () => {
  for (const status of [403, 503]) {
    await assert.rejects(runMicrosoftStoreAdapter({
      now, fetch: async () => new Response('', { status }),
    }), error => error instanceof AdapterError && error.code === 'HTTP_' + status &&
      error.blocked === (status === 403))
  }
})

const nintendoHub = 'https://www.nintendo.com/us/store/sales-and-deals/'
const nintendoPage = `${nintendoHub}fictional-adventure/`
const assetPath = 'ncom/en_US/merchandising/Sales and Deals/2026/Fictional Adventure/Campaign Banner'
const promoBlock = { CONTENT_TYPE: 'promoRichTextCta', heading: 'Fictional Adventure Franchise Sale',
  asset: { CONTENT_TYPE: 'component_image', primary: { resourceType: 'image', assetPath } } }
function nintendoJson(blocks) {
  return `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { page: { content: {
    merchandisedGrid: blocks, pageSections: [{ storyModuleOrCuratedProductList: blocks }]
  } } } } })}</script>`
}
async function nintendo(extra) {
  return runNintendoEshopAdapter({ now, fetch: async input => {
    const url = input.toString()
    if (url === nintendoHub) return new Response(`<a href="${nintendoPage}">Fictional Adventure</a>`)
    if (url === nintendoPage) return new Response(`<meta property="og:title" content="Fictional Adventure Sale - Nintendo">${extra}`)
    assert.equal(url, 'https://www.nintendo.com/us/whatsnew/')
    return new Response('<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialApolloState":{}}}}</script>')
  } })
}
test('Nintendo selects the matching structured promotional asset after rejecting generic social metadata', async () => {
  const result = await nintendo('<meta property="og:image" content="https://assets.nintendo.com/image/upload/ncom/global/social-share.jpg">' + nintendoJson([promoBlock]))
  assert.equal(result.campaigns[0].artworkUrl, `https://assets.nintendo.com/image/upload/${assetPath.split('/').map(encodeURIComponent).join('/')}`)
})
test('Nintendo keeps usable shared metadata artwork ahead of the fallback', async () => {
  const result = await nintendo('<meta property="og:image" content="https://assets.nintendo.com/campaign.jpg">' + nintendoJson([promoBlock]))
  assert.equal(result.campaigns[0].artworkUrl, 'https://assets.nintendo.com/campaign.jpg')
})
test('Nintendo ignores unrelated blocks, products, generic assets and unsafe asset paths', async () => {
  for (const block of [{ ...promoBlock, heading: 'Another Publisher Sale' }, { ...promoBlock, CONTENT_TYPE: 'product' },
    ...['ncom/en_US/products/boxart', 'ncom/en_US/merchandising/logo.png', 'https://evil.example/image.jpg',
      'ncom/en_US/merchandising/../image', 'ncom/en_US/merchandising/image?token=value'].map(path =>
      ({ ...promoBlock, asset: { ...promoBlock.asset, primary: { resourceType: 'image', assetPath: path } } }))]) {
    const result = await nintendo(nintendoJson([block]))
    assert.equal(result.campaigns.length, 1)
    assert.equal(result.campaigns[0].artworkUrl, undefined)
  }
})
test('Nintendo missing or malformed optional CMS data preserves the campaign', async () => {
  for (const extra of ['', '<script id="__NEXT_DATA__">{broken</script>', '<script id="__NEXT_DATA__">null</script>']) {
    const result = await nintendo(extra)
    assert.equal(result.campaigns[0].state, 'live')
    assert.equal(result.campaigns[0].artworkUrl, undefined)
  }
})

test('Nintendo associates article artwork with the campaign section deepLink without changing live discovery', async () => {
  const title = 'Customer Appreciation Sale'
  const url = `${nintendoHub}customer-appreciation-sale/`
  const path = 'ncom/en_US/articles/2026/B5240C6990/Web_merch_1920x1080_feature_banner'
  const social = 'https://assets.nintendo.com/image/upload/v1643742733/ncom/global/social-share.jpg'
  for (const [deepLink, assetPath, expected] of [
    [title, path, `https://assets.nintendo.com/image/upload/${path}`],
    ['Unrelated Sale', path, undefined],
    [title, 'ncom/en_US/articles/../image', undefined],
    [title, 'ncom/en_US/articles/2026/products/cover', undefined],
    [title, 'ncom/en_US/articles/2026/social-share.jpg', undefined],
  ]) {
    const calls = []
    const content = { pageSections: [{ deepLink, storyModuleOrCuratedProductList: [{
      CONTENT_TYPE: 'promoRichTextCta',
      heading: 'Save 30% on select games and more, sale ends 9/26 at 8:59 p.m. PT',
      asset: { CONTENT_TYPE: 'component_image', primary: { resourceType: 'image', assetPath } },
    }] }] }
    const result = await runNintendoEshopAdapter({ now, fetch: async input => {
      const requested = input.toString()
      calls.push(requested)
      if (requested === nintendoHub) return new Response(`<a href="${url}">${title}</a>`)
      if (requested === url) return new Response(
        `<meta property="og:title" content="${title} - Nintendo"><meta property="og:image" content="${social}">` +
        `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { page: { content } } } })}</script>`
      )
      assert.equal(requested, 'https://www.nintendo.com/us/whatsnew/', 'no product or catalog request')
      return new Response('<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialApolloState":{}}}}</script>')
    } })
    assert.equal(result.campaigns.length, 1)
    assert.equal(result.campaigns[0].name, title)
    assert.equal(result.campaigns[0].state, 'live')
    assert.equal(result.campaigns[0].artworkUrl, expected)
    assert.notEqual(result.campaigns[0].artworkUrl, social)
    assert.deepEqual(result.campaigns[0].ends, deepLink === title
      ? exact('2026-09-27T03:59:00.000Z') : undefined)
    assert.equal(calls.length, 3)
  }
})

const timingPage = (heading) => `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { page: { content: {
  pageSections: [{ deepLink: 'Example Sale', storyModuleOrCuratedProductList: [{ CONTENT_TYPE: 'promoRichTextCta', heading }] }],
} } } } })}</script>`
test('Nintendo PT end uses Pacific DST, preserves exact end in persistence and never invents a start', () => {
  for (const [prose, expected] of [
    ['sale ends 9/26 at 8:59 p.m. PT', '2026-09-27T03:59:00.000Z'],
    ['sale ending 1/26/2026 at 8:59 p.m. PT', '2026-01-27T04:59:00.000Z'],
    ['sale until 7/26/2026 at 12:00 a.m. PT', '2026-07-26T07:00:00.000Z'],
  ]) {
    const ends = nintendoStoreEnd(timingPage(prose), 'Example Sale', now)
    assert.deepEqual(ends, exact(expected))
    const saved = campaignBaseRow({ ...fresh, ends }, 'key', now.toISOString(), { ...previous, startsAt: undefined, endsAt: undefined, endsOn: '2026-09-26' })
    assert.equal(saved.ends_at, expected)
    assert.equal(saved.ends_on, null)
    assert.equal(saved.starts_at, null)
    assert.equal(saved.lifecycle_basis, 'official-source')
  }
})
test('Nintendo ambiguous, nonexistent, malformed and unscoped PT times remain best-effort', () => {
  for (const prose of ['sale ends 11/1/2026 at 1:30 a.m. PT', 'sale ends 3/8/2026 at 2:30 a.m. PT',
    'sale ends 2/30 at 8:59 p.m. PT', 'sale ends 9/26 at 13:00 p.m. PT', 'sale ends 9/26 at 8:99 p.m. PT',
    'sale ends 9/26 at 8:59 PT', 'event 9/26 at 8:59 p.m. PT']) {
    assert.equal(nintendoStoreEnd(timingPage(prose), 'Example Sale', now), undefined)
  }
  assert.equal(nintendoStoreEnd(timingPage('sale ends 9/26 at 8:59 p.m. PT'), 'Unrelated Sale', now), undefined)
  assert.equal(nintendoStoreEnd('<script id="__NEXT_DATA__">broken</script>', 'Example Sale', now), undefined)
})
test('Nintendo yearless end honors known matching date, resolves a near January and rejects conflicting years', () => {
  const html = timingPage('sale ends 1/4 at 8:59 p.m. PT')
  const december = new Date('2026-12-28T12:00:00Z')
  // A live sale one week from its printed January day can only mean next January.
  assert.deepEqual(nintendoStoreEnd(html, 'Example Sale', december), exact('2027-01-05T04:59:00.000Z'))
  assert.deepEqual(nintendoStoreEnd(html, 'Example Sale', december, ['2027-01-04']), exact('2027-01-05T04:59:00.000Z'))
  assert.equal(nintendoStoreEnd(html, 'Example Sale', december, ['2026-01-04', '2027-01-04']), undefined)
})
test('Nintendo Store exact end expires the stable known identity at the instant, while invalid prose preserves discovery', async () => {
  const url = `${nintendoHub}example-sale/`
  const known = { ...previous, sourceUid: 'announcement-identity', officialUrl: url, name: 'Example Sale', endsOn: '2026-09-26' }
  for (const [instant, prose, ended] of [
    ['2026-09-27T03:58:59Z', 'sale ends 9/26 at 8:59 p.m. PT', false],
    ['2026-09-27T03:59:00Z', 'sale ends 9/26 at 8:59 p.m. PT', true],
    ['2026-09-27T04:00:00Z', 'sale ends 9/26 at 8:59 p.m. PT', true],
    ['2026-09-27T04:00:00Z', 'sale ends 9/26 at 99:00 p.m. PT', false],
  ]) {
    const result = await runNintendoEshopAdapter({ now: new Date(instant), knownCampaigns: [known], fetch: async input => {
      if (input.toString() === nintendoHub) return new Response(`<a href="${url}">Example Sale</a>`)
      if (input.toString() === url) return new Response(`<meta property="og:title" content="Example Sale - Nintendo">${timingPage(prose)}`)
      assert.equal(input.toString(), 'https://www.nintendo.com/us/whatsnew/')
      return new Response('<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialApolloState":{}}}}</script>')
    } })
    assert.deepEqual(result.explicitlyEndedSourceUids, ended ? [known.sourceUid] : [])
    assert.equal(result.campaigns.length, ended ? 0 : 1)
    if (!ended) {
      assert.equal(result.campaigns[0].sourceUid, known.sourceUid)
      assert.equal(result.campaigns[0].state, 'live')
      assert.equal(result.campaigns[0].starts, undefined)
      assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
    }
  }
})
test('existing full English PST and PDT parsing remains unchanged', () => {
  assert.deepEqual(extractExactEnglishDateTimes('September 26, 2026 at 8:59 PM PDT'), [exact('2026-09-26T20:59:00-07:00')])
  assert.deepEqual(extractExactEnglishDateTimes('January 26, 2026 at 8:59 PM PST'), [exact('2026-01-26T20:59:00-08:00')])
})

test('Nintendo yearless end rejects any past Pacific calendar date without guessing a year', () => {
  const november = new Date('2026-11-15T12:00:00Z')
  const html = timingPage('sale ends 1/4 at 8:59 p.m. PT')
  assert.equal(nintendoStoreEnd(html, 'Example Sale', november), undefined)
  assert.deepEqual(nintendoStoreEnd(html, 'Example Sale', november, ['2027-01-04']), exact('2027-01-05T04:59:00.000Z'))
  assert.deepEqual(nintendoStoreEnd(html, 'Example Sale', november, [], ['2027-01-05T04:59:00.000Z']), exact('2027-01-05T04:59:00.000Z'))
  assert.equal(nintendoStoreEnd(html, 'Example Sale', november, ['2026-01-04'], ['2027-01-05T04:59:00.000Z']), undefined)
  assert.equal(nintendoStoreEnd(timingPage('sale ends 11/14 at 8:59 p.m. PT'), 'Example Sale', november), undefined)
  assert.equal(nintendoStoreEnd(html, 'Example Sale', november, [], ['invalid', '2027-01-05T04:59:00']), undefined)
})
test('Nintendo same-day yearless end resolves after its minute using the Pacific date rather than UTC', () => {
  const html = timingPage('sale ends 9/26 at 8:59 p.m. PT')
  assert.deepEqual(nintendoStoreEnd(html, 'Example Sale', new Date('2026-09-27T04:00:00Z')), exact('2026-09-27T03:59:00.000Z'))
  assert.equal(nintendoStoreEnd(html, 'Example Sale', new Date('2026-09-27T08:00:00Z')), undefined)
})
test('Nintendo persisted endsAt preserves end resolution and retirement on the following Pacific day', async () => {
  const url = `${nintendoHub}example-sale/`
  const known = { ...previous, sourceUid: 'persisted-exact-identity', name: 'Example Sale', officialUrl: url,
    endsAt: '2027-01-05T04:59:00.000Z' }
  const nextDay = new Date('2027-01-05T12:00:00Z')
  const html = timingPage('sale ends 1/4 at 8:59 p.m. PT')
  assert.deepEqual(nintendoStoreEnd(html, known.name, nextDay, [], [known.endsAt]), exact(known.endsAt))
  const result = await runNintendoEshopAdapter({ now: nextDay, knownCampaigns: [known], fetch: async input => {
    if (input.toString() === nintendoHub) return new Response(`<a href="${url}">Example Sale</a>`)
    if (input.toString() === url) return new Response(`<meta property="og:title" content="Example Sale - Nintendo">${html}`)
    assert.equal(input.toString(), 'https://www.nintendo.com/us/whatsnew/')
    return new Response('<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialApolloState":{}}}}</script>')
  } })
  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [known.sourceUid])
})

test('Nintendo reads the menu promotion end in PST and publishes the sale name without its pitch', async () => {
  const url = `${nintendoHub}play-the-hits/`
  const page = `<meta property="og:title" content="Play the Hits - Nintendo Sales">` +
    `<script id="__NEXT_DATA__">${JSON.stringify({ query: { slug: 'play-the-hits' }, props: { pageProps: {
      content: { searchContent: { flyoverFeaturedPromos: [{ label: 'Other sale - Ends 1/9 at 11:59 p.m. PST' }, { label: 'Play the Hits sale - Ends 1/3 at 11:59 p.m. PST' }] } },
      page: { content: { merchandisedGrid: [{ CONTENT_TYPE: 'promoRichTextCta', modifiers: [], heading: 'Play the Hits: Save on a variety of must-play digital games!' }] } },
    } } })}</script>`
  const result = await runNintendoEshopAdapter({ now: new Date('2026-12-23T18:00:00Z'), fetch: async input => {
    if (input.toString() === nintendoHub) return new Response(`<a href="${url}">Play the Hits</a>`)
    if (input.toString() === url) return new Response(page)
    return new Response('<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialApolloState":{}}}}</script>')
  } })
  assert.equal(result.campaigns[0].name, 'Play the Hits Sale')
  assert.deepEqual(result.campaigns[0].ends, exact('2027-01-04T07:59:00.000Z'))
})
