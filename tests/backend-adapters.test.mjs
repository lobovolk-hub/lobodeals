import assert from 'node:assert/strict'
import test from 'node:test'

import { runBattleNetAdapter } from '../supabase/functions/campaign-monitoring/adapters/battle-net.ts'
import { runEaAppAdapter } from '../supabase/functions/campaign-monitoring/adapters/ea-app.ts'
import { runEpicGamesStoreAdapter } from '../supabase/functions/campaign-monitoring/adapters/epic-games-store.ts'
import { runGogAdapter } from '../supabase/functions/campaign-monitoring/adapters/gog.ts'
import { runMicrosoftStoreAdapter } from '../supabase/functions/campaign-monitoring/adapters/microsoft-store.ts'
import { runNintendoEshopAdapter } from '../supabase/functions/campaign-monitoring/adapters/nintendo-eshop.ts'
import { runPlayStationStoreAdapter, isCurrentlyDiscounted, verifyPlayStationCommercialState } from '../supabase/functions/campaign-monitoring/adapters/playstation-store.ts'
import { runRockstarStoreAdapter } from '../supabase/functions/campaign-monitoring/adapters/rockstar-store.ts'
import { runSteamAdapter, extractSteamCampaignTitle } from '../supabase/functions/campaign-monitoring/adapters/steam.ts'
import { runUbisoftStoreAdapter } from '../supabase/functions/campaign-monitoring/adapters/ubisoft-store.ts'
import { campaignKeysToEnd } from '../supabase/functions/campaign-monitoring/_shared/reconcile.ts'
import { campaignBaseRow, artworkPatch } from '../supabase/functions/campaign-monitoring/_shared/persistence.ts'
import { currentCampaignEvidence, verifyKnownCampaigns } from '../supabase/functions/campaign-monitoring/_shared/verification.ts'
import { extractExactEnglishDateTimes, extractEnglishDateOnlyRange } from '../supabase/functions/campaign-monitoring/_shared/time.ts'
import { adapters } from '../supabase/functions/campaign-monitoring/adapters/index.ts'
import { fetchOfficialPage, fetchOfficialJson } from '../supabase/functions/campaign-monitoring/_shared/http.ts'
import { AdapterError } from '../supabase/functions/campaign-monitoring/_shared/types.ts'

for (const [slug, adapter] of Object.entries(adapters)) {
  test(`Shared HTTP compatibility preserves ${slug} required-source failures`, async () => {
    for (const [code, fetcher] of [
      ['HTTP_503', async () => new Response('', { status: 503 })],
      ['SOURCE_TIMEOUT', async () => { throw new DOMException('Timed out', 'AbortError') }],
      ['SOURCE_FETCH_FAILED', async () => { throw new TypeError('fetch failed') }],
      ['SOURCE_FETCH_FAILED', async () => { throw new ReferenceError('wrapper defect') }],
    ]) {
      await assert.rejects(adapter({ now: new Date('2026-10-10T00:00:00Z'), fetch: fetcher }),
        error => error instanceof AdapterError && error.code === code)
    }
  })
}

test('Shared HTTP compatibility preserves original failure causes without changing diagnostics', async () => {
  for (const cause of [new TypeError('fetch failed'), new ReferenceError('wrapper defect'), new TypeError('bad application value')]) {
    await assert.rejects(fetchOfficialPage(async () => { throw cause }, 'https://www.gog.com/en/'),
      error => error instanceof AdapterError && error.code === 'SOURCE_FETCH_FAILED' &&
        error.message === cause.message && error.blocked === false && error.cause === cause)
  }
  const typed = new AdapterError('INVALID_ADAPTER_OUTPUT', 'invariant')
  await assert.rejects(fetchOfficialPage(async () => { throw typed }, 'https://www.gog.com/en/'), error => error === typed)
  await assert.rejects(fetchOfficialPage(async () => new Response('', { status: 403 }), 'https://www.gog.com/en/'),
    error => error.code === 'HTTP_403' && error.blocked)
  await assert.rejects(fetchOfficialJson(async () => new Response('{'), 'https://www.gog.com/en/'),
    error => error.code === 'INVALID_OFFICIAL_RESPONSE')
})

const currentCampaign = {
  sourceUid: 'current',
  name: 'Current campaign',
  storeSlug: 'steam',
  state: 'upcoming',
  lifecycleBasis: 'official-source',
  officialUrl: 'https://store.steampowered.com/sale/current',
  sourceUrl:
    'https://partner.steamgames.com/doc/marketing/upcoming_events?l=english',
}

test('Steam relates seasonal sections through current official structure, preserving independent sales and retiring only the known duplicate', async () => {
  const childUrl = 'https://store.steampowered.com/sale/special_deals'
  const childName = 'Autumn Sale 2026 Featured Deep Discounts'
  const start = '2026-10-01T17:00:00Z', end = '2026-10-08T17:00:00Z'
  const known = { campaignKey: 'child', sourceUid: childUrl, officialUrl: childUrl, sourceUrl: 'https://store.steampowered.com/?cc=us&l=english', name: childName, state: 'live', startsAt: start, endsAt: end }
  for (const mode of ['related', 'same-parent-twice', 'no-parent', 'not-seasonal', 'no-section', 'no-backlink', 'different-end', 'different-start', 'similar-name', 'ambiguous-parent', 'malformed-event']) {
    const calls = []
    const result = await runSteamAdapter({
      now: new Date('2026-10-02T04:30:00Z'), knownCampaigns: [known],
      fetch: async input => {
        const url = String(input); calls.push(url)
        if (url.includes('partner.steamgames.com')) return new Response('<main>Upcoming Steam Events Seasonal Sales Autumn Sale 2026 | October 1 - 8, 2026 Winter Sale 2026 | December 17, 2026 - January 4, 2027</main>')
        if (url.includes('api.steampowered.com')) return Response.json({ appnews: { newsitems: mode === 'no-parent' ? [] : [{ title: 'Steam Autumn Sale is here!', contents: 'Steam Autumn Sale is on now through October 8th at 10 a.m. Pacific.', feedname: 'steam_community_blog', date: Date.parse(start) / 1000, url: 'https://steamcommunity.com/ogg/593110/announcements/detail/12345' }] } })
        if (url === 'https://store.steampowered.com/?cc=us&l=english') return new Response(`
          <meta property="og:description" content="The Steam Autumn Sale is on now — find great deals!">
          <script>bIsSeasonalSale: ${mode === 'not-seasonal' ? 0 : 1}</script>
          ${mode === 'no-section' ? `<a href="${childUrl}">Featured Deep Discounts</a>` : `<div class="title_grid"><div class="home_section_title">Featured Deep Discounts</div><div class="home_section_subtitle">Especially great deals</div><div class="see_more_link home_section_button"><a href="${childUrl}"><span>See All</span></a></div></div>`}
          <a href="https://store.steampowered.com/sale/CastlevaniaFranchiseSale2026">Castlevania Franchise Sale</a>
          <a href="https://store.steampowered.com/sale/nier_2026">NieR Franchise Sale 2026</a>
          ${mode === 'same-parent-twice' ? '<a href="https://store.steampowered.com/sale/seasonal">Steam Autumn Sale</a>' : ''}
          ${mode === 'ambiguous-parent' ? '<a href="https://store.steampowered.com/sale/other">Steam Autumn Sale Featured Sale</a>' : ''}`)
        if (url.includes('/sale/')) {
          const isChild = url.startsWith(childUrl)
          const name = isChild ? (mode === 'similar-name' ? 'Autumn Sale 2026 Featured Sale' : childName) : url.includes('Castlevania') ? 'Castlevania Franchise Sale' : url.includes('nier_') ? 'NieR Franchise Sale 2026' : 'Steam Autumn Sale'
          const data = { sale_sections: [{ section_type: 'links', links: mode === 'no-backlink' ? [] : [{ url: 'https://store.steampowered.com/' }] }] }
          const event = { event_name: name, rtime32_start_time: Date.parse(isChild && mode === 'different-start' ? '2026-09-30T17:00:00Z' : start) / 1000, rtime32_end_time: Date.parse(isChild && mode === 'different-end' ? '2026-10-09T17:00:00Z' : end) / 1000, jsondata: mode === 'malformed-event' ? '{' : JSON.stringify(data) }
          return new Response(`<title>${name}</title><div data-partnereventstore='${JSON.stringify([event])}'></div>`)
        }
        throw new Error(`Unexpected Steam URL ${url}`)
      },
    })
    const shouldMerge = ['related', 'same-parent-twice', 'ambiguous-parent'].includes(mode)
    // An additional Store representation of the same calendar UID still denotes one parent.
    assert.equal(result.campaigns.some(c => c.sourceUid === childUrl), !shouldMerge, mode)
    assert.deepEqual(result.explicitlyEndedSourceUids, shouldMerge ? [childUrl] : [], mode)
    for (const name of ['Castlevania Franchise Sale', 'NieR Franchise Sale 2026']) assert.equal(result.campaigns.filter(c => c.name === name).length, 1, mode)
    assert.equal(result.campaigns.filter(c => c.sourceUid === 'steamworks-autumn-sale-2026').length, 1, mode)
    assert.equal(result.campaigns.find(c => c.name === 'Steam Winter Sale').state, 'upcoming')
    assert.equal(calls.some(url => /\/app\/|\/search\//.test(url)), false)
    assert.equal(result.coverage, 'partial')
  }
})


function steamFestFixture(options = {}) {
  const name = options.name ?? 'Steam Cooking Fest'
  const slug = options.slug ?? 'cooking'
  const destination = `https://store.steampowered.com/${options.kind ?? 'category'}/${slug}`
  const announcement = 'https://steamcommunity.com/ogg/593110/announcements/detail/710037059469838010'
  const sourceUid = `steamworks-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-2026`
  const artwork = 'https://cdn.steamstatic.com/events/fest-campaign.jpg'
  const calls = []
  const fetcher = async input => {
    const url = String(input); calls.push(url)
    if (url.includes('partner.steamgames.com')) return new Response(`<main>Upcoming Steam Events 2026 Fests Oct 12 Oct 19 ${name} Registration details</main>`)
    if (url.includes('api.steampowered.com')) return Response.json({ appnews: { newsitems: [{
      title: `Now simmering: ${name}`, feedname: 'steam_community_blog',
      date: Date.parse(options.published ?? '2026-10-12T18:24:28Z') / 1000, url: announcement,
      contents: `Join us now for ${options.noLink ? name : options.htmlLink
        ? `<a href="${destination}">${name}</a>`
        : `[url="${options.link ?? destination}"]${options.label ?? name}[/url]`}, on through October 19th at 10 am Pacific on Steam.
        ${options.ambiguous ? `[url="https://store.steampowered.com/category/second"]${name}[/url]` : ''}`,
    }] } })
    if (url === steamSeasonalHome) return new Response('<main>Steam Store</main>')
    if (url === announcement) return new Response('<main>Official announcement</main>')
    if (url.startsWith(destination) || url.startsWith('https://store.steampowered.com/category/second')) {
      if (options.failure) return new Response('', { status: 503 })
      const metadata = options.generic ? 'Browse cooking games' : options.wrongEvent ? 'Steam Racing Fest 2026' : `${name} ${options.oldEdition ? 2025 : 2026}`
      const response = new Response(`<title>Cooking</title><meta property="og:title" content="Cooking">
        <meta property="og:description" content="${metadata}">
        ${options.noArt ? '' : `<meta property="og:image" content="${artwork}">`}
        <div data-partnereventstore='${JSON.stringify([{ event_name: 'Content Hub - Default', rtime32_start_time: 1635440400, rtime32_end_time: 1647467700 }])}'></div>
        <p>${name} 2026</p>`)
      if (options.redirect) Object.defineProperty(response, 'url', { value: options.redirect })
      return response
    }
    throw new Error(`Unexpected URL ${url}`)
  }
  const known = { campaignKey: 'stable-key', sourceUid, name, state: 'live', officialUrl: announcement,
    sourceUrl: 'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=593110&count=30&maxlength=0',
    startsOn: '2026-10-12', endsAt: '2026-10-19T17:00:00Z' }
  return { sourceUid, name, destination, announcement, artwork, calls, known,
    run: () => runSteamAdapter({ now: new Date('2026-10-13T12:00:00Z'), fetch: fetcher, knownCampaigns: [known] }) }
}

test('Steam verified News landing promotes Cooking Fest without changing identity, commercial dates or evidence', async () => {
  for (const options of [{}, { name: 'Steam Gardening Fest', slug: 'gardening', htmlLink: true },
    { name: 'Steam Puzzle Fest', slug: 'puzzlefest', kind: 'sale' }, { noArt: true }]) {
    const fixture = steamFestFixture(options)
    const result = await fixture.run()
    assert.equal(result.campaigns.length, 1)
    const entry = result.campaigns[0]
    assert.equal(entry.sourceUid, fixture.sourceUid)
    assert.equal(entry.name, fixture.name)
    assert.equal(entry.officialUrl, fixture.destination)
    assert.equal(entry.sourceUrl, fixture.announcement)
    assert.equal(entry.artworkUrl, options.noArt ? undefined : fixture.artwork)
    assert.deepEqual(entry.starts, { precision: 'date', value: '2026-10-12' })
    assert.equal(Date.parse(entry.ends.value), Date.parse('2026-10-19T17:00:00Z'))
    assert.equal(entry.state, 'live')
    assert.equal(entry.lifecycleBasis, 'official-source')
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
    const row = campaignBaseRow(entry, fixture.known.campaignKey, '2026-10-13T12:00:00Z', fixture.known)
    assert.equal(row.campaign_key, 'stable-key')
    assert.equal(row.source_uid, fixture.known.sourceUid)
    assert.equal(row.official_url, fixture.destination)
    assert.equal(row.source_url, fixture.announcement)
    assert.equal(Object.hasOwn(row, 'artwork_url'), false, 'base upsert never clears saved artwork')
    assert.equal(artworkPatch(entry, 'stable-key')?.artworkUrl, options.noArt ? undefined : fixture.artwork)
    assert.equal(fixture.calls.some(url => /\/app\/|\/search\//.test(url)), false)
  }
})

test('Steam generic, unrelated, old, redirected, ambiguous or unavailable landings retain the announcement fallback', async () => {
  for (const options of [{ generic: true }, { wrongEvent: true }, { oldEdition: true },
    { redirect: 'https://store.steampowered.com/category/unrelated' }, { redirect: 'https://example.com/category/cooking' },
    { failure: true }, { ambiguous: true }, { noLink: true }, { label: 'All cooking games' },
    { link: 'https://store.steampowered.com/app/12345' }, { link: 'https://store.steampowered.com.evil.test/category/cooking' }]) {
    const fixture = steamFestFixture(options)
    const result = await fixture.run()
    assert.equal(result.campaigns.length, 1, JSON.stringify(options))
    const entry = result.campaigns[0]
    assert.equal(entry.officialUrl, fixture.announcement, JSON.stringify(options))
    assert.equal(entry.sourceUid, fixture.sourceUid)
    assert.equal(entry.starts.precision, 'date')
    assert.equal(Date.parse(entry.ends.value), Date.parse('2026-10-19T17:00:00Z'))
    assert.equal(entry.artworkUrl, undefined)
  }
})

const steamSeasonalHome = 'https://store.steampowered.com/?cc=us&l=english'
const steamSeasonalNews = 'https://steamcommunity.com/ogg/593110/announcements/detail/12345'
const steamParentArt = 'https://cdn.steamstatic.com/seasonal/parent.jpg'
const steamChildArt = 'https://cdn.steamstatic.com/seasonal/featured-products.jpg'

function steamSeasonalFixture(options = {}) {
  const year = options.year ?? 2026, season = options.season ?? 'Autumn'
  const month = season === 'Winter' ? 'December' : 'October'
  const monthNumber = season === 'Winter' ? '12' : '10'
  const start = `${year}-${monthNumber}-01`, end = `${year}-${monthNumber}-08`
  const hour = season === 'Winter' ? '18' : '17'
  const startsAt = `${start}T${hour}:00:00Z`, endsAt = `${end}T${hour}:00:00Z`
  const now = new Date(options.now ?? `${year}-${monthNumber}-02T12:00:00Z`)
  const name = `Steam ${season} Sale`, sourceUid = `steamworks-${season.toLowerCase()}-sale-${year}`
  const childUrl = 'https://store.steampowered.com/sale/special_deals'
  const childName = `${season} Sale ${year} Featured Deep Discounts`
  const child = { campaignKey: 'child', sourceUid: childUrl, name: childName, state: 'live',
    officialUrl: childUrl, sourceUrl: steamSeasonalHome, startsAt, endsAt }
  const calls = []
  const eventHtml = (title, starts, ends, artwork, backlink = true) => {
    const event = { event_name: title, rtime32_start_time: Date.parse(starts) / 1000,
      rtime32_end_time: Date.parse(ends) / 1000,
      jsondata: JSON.stringify({ sale_sections: [{ section_type: 'links', links: backlink ? [{ url: 'https://store.steampowered.com/' }] : [] }] }) }
    return `<title>${title}</title>${artwork ? `<meta property="og:image" content="${artwork}">` : ''}<div data-partnereventstore='${JSON.stringify([event])}'></div>`
  }
  const fetcher = async input => {
    const url = String(input); calls.push(url)
    if (url.includes('partner.steamgames.com')) {
      if (options.sourceFailure) return new Response('', { status: 503 })
      return new Response(`<main>Upcoming Steam Events Seasonal Sales ${season} Sale ${year} | ${month} 1 - 8, ${year}
        ${options.ambiguous ? `${season} Sale ${year + 1} | ${month} 1 - 8, ${year + 1}` : ''}</main>`)
    }
    if (url.includes('api.steampowered.com')) return Response.json({ appnews: { newsitems: options.noNews ? [] : [{
      title: options.newsTitle ?? `${name} is here!`,
      contents: `${options.link === false ? name : `[url="${options.link ?? 'https://store.steampowered.com/'}"]${name}[/url]`} is on now through ${month} ${options.newsEndDay ?? 8}${options.newsDateOnly ? '.' : ` at ${options.newsEndHour ?? 10} a.m. Pacific.`}
        ${options.linkStoreParents ? `[url="https://store.steampowered.com/sale/seasonal"]${name}[/url] [url="https://store.steampowered.com/sale/seasonal-extra"]${name}[/url]` : ''}`,
      feedname: 'steam_community_blog', date: Date.parse(options.publishedAt ?? startsAt) / 1000,
      url: steamSeasonalNews,
    }] } })
    if (url === steamSeasonalHome || url === 'https://store.steampowered.com/') {
      const home = `<script>bIsSeasonalSale: ${options.notSeasonal ? 0 : 1}</script>
        <meta property="og:description" content="The ${options.homeName ?? name} is on now — find great deals!">
        ${options.homeArt === false ? '' : `<meta property="og:image" content="${steamParentArt}">`}
        ${options.noChild ? '' : `<div class="title_grid"><div class="home_section_title">Featured Deep Discounts</div><div class="see_more_link"><a href="${childUrl}">See All</a></div></div>`}
        ${options.storeParent ? '<a href="https://store.steampowered.com/sale/seasonal">Seasonal Sale</a>' : ''}
        ${options.secondStoreParent ? '<a href="https://store.steampowered.com/sale/seasonal-extra">Seasonal Sale</a>' : ''}
        ${options.unrelated ? '<a href="https://store.steampowered.com/sale/franchise">Example Franchise Sale</a>' : ''}
        ${options.endText ? '<p>Another sale has ended</p>' : ''}`
      const response = new Response(home)
      if (options.redirectHome) Object.defineProperty(response, 'url', { value: options.redirectHome })
      return response
    }
    if (url === steamSeasonalNews) {
      if (options.newsArtworkFailure) return new Response('', { status: 503 })
      return new Response(`<meta property="og:title" content="Steam :: Steam News :: ${options.articleTitle ?? name + ' is here!'}">
        ${options.newsArt ? `<meta property="og:image" content="${options.newsArt}">` : ''}
        ${eventHtml(`${name} is here!`, `${start}T${hour}:11:00Z`, `${start}T${Number(hour) + 1}:11:00Z`)}`)
    }
    if (url.startsWith(childUrl)) return new Response(eventHtml(childName,
      options.childStart ?? startsAt, options.childEnd ?? endsAt, steamChildArt))
    if (url.includes('/sale/seasonal')) return new Response(eventHtml(options.storeTitle ?? name,
      (url.includes('seasonal-extra') ? options.secondStoreStart : options.storeStart) ?? startsAt, options.storeEnd ?? endsAt,
      url.includes('seasonal-extra') ? steamParentArt : options.storeArt))
    if (url.includes('/sale/franchise')) return new Response(eventHtml('Example Franchise Sale', startsAt, endsAt, steamChildArt))
    throw new Error(`Unexpected Steam fixture URL: ${url}`)
  }
  return { name, sourceUid, start, end, startsAt, endsAt, now, child, calls,
    run: () => runSteamAdapter({ now, fetch: fetcher, knownCampaigns: options.known ?? (options.noChild ? [] : [child]) }) }
}

test('Steam seasonal parent keeps identity and commercial timing while receiving full Store presentation', async () => {
  const fixture = steamSeasonalFixture()
  const result = await fixture.run()
  assert.equal(result.campaigns.length, 1)
  const parent = result.campaigns[0]
  assert.equal(parent.sourceUid, fixture.sourceUid)
  assert.equal(parent.name, fixture.name)
  assert.equal(parent.officialUrl, steamSeasonalHome)
  assert.equal(parent.artworkUrl, steamParentArt)
  assert.equal(parent.lifecycleBasis, 'official-source')
  assert.deepEqual(parent.starts, { precision: 'date', value: fixture.start })
  assert.equal(Date.parse(parent.ends.value), Date.parse(fixture.endsAt))
  assert.deepEqual(result.explicitlyEndedSourceUids, [fixture.child.sourceUid])
  assert.equal(fixture.calls.some(url => /\/app\/|\/search\//.test(url)), false)
})

test('Steam lifecycle regression: exact ended Store parent cannot be revived by date-only Live News', async () => {
  const known = { campaignKey: 'parent', sourceUid: 'steamworks-autumn-sale-2026',
    name: 'Steam Autumn Sale', state: 'live',
    officialUrl: 'https://store.steampowered.com/sale/seasonal', sourceUrl: steamSeasonalHome,
    startsAt: '2026-10-01T17:00:00Z', endsAt: '2026-10-08T17:00:00Z' }
  const fixture = steamSeasonalFixture({ now: '2026-10-08T17:30:00Z', noChild: true,
    storeParent: true, newsDateOnly: true, known: [known] })
  const result = await fixture.run()
  assert.equal(result.campaigns.some(c => c.sourceUid === known.sourceUid), false)
  assert.deepEqual(result.explicitlyEndedSourceUids, [known.sourceUid])
  assert.deepEqual(campaignKeysToEnd({ sourceSucceeded: true, coverage: result.coverage,
    detectedCampaigns: result.campaigns, explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
    activeCampaigns: [{ campaign_key: 'parent', source_uid: known.sourceUid,
      ends_at: known.endsAt, ends_on: null }], now: fixture.now }), ['parent'])
})

test('Steam seasonal parent does not inherit child-only artwork', async () => {
  const result = await steamSeasonalFixture({ homeArt: false }).run()
  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].artworkUrl, undefined)
  assert.equal(result.campaigns[0].officialUrl, steamSeasonalHome)
})

test('Steam seasonal parent may use independently published parent announcement artwork, ignoring event duration', async () => {
  const fixture = steamSeasonalFixture({ homeArt: false, newsArt: steamParentArt })
  const parent = (await fixture.run()).campaigns[0]
  assert.equal(parent.artworkUrl, steamParentArt)
  assert.equal(parent.starts.precision, 'date')
  assert.equal(Date.parse(parent.ends.value), Date.parse(fixture.endsAt))
  assert.equal(parent.lifecycleBasis, 'official-source')
})

test('Steam seasonal optional artwork failures and wrong announcement metadata preserve valid discovery', async () => {
  for (const options of [{ newsArtworkFailure: true }, { articleTitle: 'Featured Products', newsArt: steamChildArt }]) {
    const parent = (await steamSeasonalFixture({ homeArt: false, ...options }).run()).campaigns[0]
    assert.equal(parent.artworkUrl, undefined)
    assert.equal(parent.state, 'live')
    assert.equal(parent.officialUrl, steamSeasonalHome)
  }
})

test('Steam seasonal root requires current unambiguous identity, edition, timing and a named parent link', async () => {
  for (const options of [
    { notSeasonal: true }, { homeName: 'Steam Winter Sale' }, { homeName: 'Steam Autumn Sale 2025' },
    { ambiguous: true }, { newsEndDay: 9 }, { link: false },
    { link: 'https://store.steampowered.com/sale/special_deals' },
    { redirectHome: 'https://store.steampowered.com/sale/unrelated' },
  ]) {
    const fixture = steamSeasonalFixture(options)
    const parent = (await fixture.run()).campaigns.find(c => c.sourceUid === fixture.sourceUid)
    assert.equal(parent.officialUrl, steamSeasonalNews, JSON.stringify(options))
    assert.equal(parent.artworkUrl, undefined, JSON.stringify(options))
    assert.equal(parent.starts.precision, 'date')
  }
})

test('Steam seasonal child timing conflicts never upgrade parent timing', async () => {
  for (const options of [{ childStart: '2026-09-30T17:00:00Z' }, { childEnd: '2026-10-09T17:00:00Z' }]) {
    const fixture = steamSeasonalFixture(options)
    const result = await fixture.run()
    const parent = result.campaigns.find(c => c.sourceUid === fixture.sourceUid)
    assert.deepEqual(parent.starts, { precision: 'date', value: fixture.start })
    assert.equal(Date.parse(parent.ends.value), Date.parse(fixture.endsAt))
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  }
})

test('Steam seasonal same-UID candidates combine Store presentation and exact parent commercial timing', async () => {
  const fixture = steamSeasonalFixture({ notSeasonal: true, noChild: true, storeParent: true,
    secondStoreParent: true, linkStoreParents: true, storeTitle: 'Autumn Sale 2026' })
  const result = await fixture.run()
  assert.equal(result.campaigns.length, 1)
  const parent = result.campaigns[0]
  assert.equal(parent.name, fixture.name)
  assert.equal(parent.sourceUid, fixture.sourceUid)
  assert.equal(parent.officialUrl, 'https://store.steampowered.com/sale/seasonal')
  assert.equal(parent.artworkUrl, steamParentArt)
  assert.equal(parent.starts.precision, 'datetime')
  assert.equal(Date.parse(parent.starts.value), Date.parse(fixture.startsAt))
  assert.equal(parent.lifecycleBasis, 'exact-time')
})

test('Steam seasonal ambiguous edition or calendar scope retains unmerged Store evidence', async () => {
  for (const options of [
    { storeEnd: '2026-10-09T17:00:00Z' },
    { storeStart: '2026-09-30T17:00:00Z' }, { storeTitle: 'Autumn Sale 2025' },
  ]) {
    const config = { noChild: true, storeParent: true, linkStoreParents: true, ...options }
    const fixture = steamSeasonalFixture(config)
    const parent = (await fixture.run()).campaigns.find(c => c.sourceUid === fixture.sourceUid)
    const withoutNews = (await steamSeasonalFixture({ ...config, noNews: true }).run()).campaigns[0]
    assert.deepEqual(parent, withoutNews, JSON.stringify(options))
  }
})

test('Steam lifecycle regression: exact future parent boundaries survive date-only News and persistence', async () => {
  const fixture = steamSeasonalFixture({ noChild: true, storeParent: true,
    newsDateOnly: true, notSeasonal: true, newsArt: steamParentArt })
  const parent = (await fixture.run()).campaigns[0]
  const row = campaignBaseRow(parent, 'parent', fixture.now.toISOString())
  assert.equal(row.state, 'live')
  assert.equal(row.starts_on, null)
  assert.equal(Date.parse(row.starts_at), Date.parse(fixture.startsAt))
  assert.equal(row.ends_on, null)
  assert.equal(Date.parse(row.ends_at), Date.parse(fixture.endsAt))
  assert.equal(parent.officialUrl, steamSeasonalNews)
  assert.equal(parent.artworkUrl, steamParentArt)
  assert.equal(fixture.calls.includes(steamSeasonalNews), true)
})

test('Steam lifecycle regression: exact conflicts retain Store precedence while safe presentation still enriches', async () => {
  const fixture = steamSeasonalFixture({ noChild: true, storeParent: true,
    secondStoreParent: true, secondStoreStart: '2026-10-01T18:00:00Z',
    linkStoreParents: true, newsEndHour: 11, notSeasonal: true })
  const parent = (await fixture.run()).campaigns[0]
  assert.equal(Date.parse(parent.starts.value), Date.parse(fixture.startsAt))
  assert.equal(Date.parse(parent.ends.value), Date.parse(fixture.endsAt))
  assert.equal(parent.officialUrl, 'https://store.steampowered.com/sale/seasonal')
  assert.equal(parent.artworkUrl, steamParentArt)
  const ended = await steamSeasonalFixture({ noChild: true, storeParent: true,
    newsEndHour: 11, now: '2026-10-08T17:30:00Z' }).run()
  assert.deepEqual(ended.campaigns, [])
})

test('Steam lifecycle regression: ended parent discovery never recreates an already retired row', async () => {
  const result = await steamSeasonalFixture({ noChild: true, storeParent: true,
    newsDateOnly: true, now: '2026-10-08T17:30:00Z', known: [] }).run()
  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Steam seasonal same-UID Store surface without full-parent linkage cannot displace News', async () => {
  const parent = (await steamSeasonalFixture({ notSeasonal: true, noChild: true,
    storeParent: true, storeArt: steamChildArt }).run()).campaigns[0]
  assert.equal(parent.officialUrl, steamSeasonalNews)
  assert.equal(parent.artworkUrl, undefined)
})

test('Steam seasonal future Winter edition without a featured child receives the same generic enrichment', async () => {
  const fixture = steamSeasonalFixture({ season: 'Winter', year: 2028, noChild: true })
  const result = await fixture.run()
  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].sourceUid, 'steamworks-winter-sale-2028')
  assert.equal(result.campaigns[0].officialUrl, steamSeasonalHome)
  assert.equal(result.campaigns[0].artworkUrl, steamParentArt)
  assert.equal(Date.parse(result.campaigns[0].ends.value), Date.parse(fixture.endsAt))
})

test('Steam seasonal reusable root never ends a known parent from unrelated homepage text', async () => {
  for (const officialUrl of ['https://store.steampowered.com/', steamSeasonalHome]) {
    const known = { campaignKey: 'old-parent', sourceUid: 'steamworks-summer-sale-2026',
      name: 'Steam Summer Sale', state: 'live', officialUrl, sourceUrl: steamSeasonalNews }
    const result = await steamSeasonalFixture({ known: [known], endText: true }).run()
    assert.equal(result.explicitlyEndedSourceUids.includes(known.sourceUid), false)
    assert.deepEqual(campaignKeysToEnd({ sourceSucceeded: true, coverage: result.coverage,
      detectedCampaigns: result.campaigns, explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
      activeCampaigns: [{ campaign_key: known.campaignKey, source_uid: known.sourceUid, ends_at: null, ends_on: null }],
      now: new Date('2026-10-02T12:00:00Z') }), [])
    assert.deepEqual(campaignKeysToEnd({ sourceSucceeded: true, coverage: result.coverage,
      detectedCampaigns: result.campaigns, explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
      activeCampaigns: [{ campaign_key: known.campaignKey, source_uid: known.sourceUid, ends_at: '2026-07-08T17:00:00Z', ends_on: null }],
      now: new Date('2026-10-02T12:00:00Z') }), ['old-parent'])
  }
})

test('Steam seasonal previously selected root falls back to announcement after homepage reuse', async () => {
  const fixture = steamSeasonalFixture()
  const parent = (await fixture.run()).campaigns[0]
  const changed = await steamSeasonalFixture({ homeName: 'Steam Winter Sale', endText: true,
    known: [{ ...parent, campaignKey: 'parent' }] }).run()
  const current = changed.campaigns.find(c => c.sourceUid === parent.sourceUid)
  assert.equal(current.officialUrl, steamSeasonalNews)
  assert.equal(current.state, 'live')
  assert.equal(changed.explicitlyEndedSourceUids.includes(parent.sourceUid), false)
})

test('Steam seasonal missing artwork leaves previously persisted artwork untouched', async () => {
  const fixture = steamSeasonalFixture({ homeArt: false, newsArtworkFailure: true })
  const parent = (await fixture.run()).campaigns[0]
  const row = campaignBaseRow(parent, 'parent', fixture.now.toISOString())
  assert.equal(Object.hasOwn(row, 'artwork_url'), false)
  assert.equal(artworkPatch(parent, 'parent'), null)
  assert.equal({ artwork_url: steamParentArt, ...row }.artwork_url, steamParentArt)
})

test('Steam seasonal presentation leaves independent Store campaigns unchanged', async () => {
  const normal = await steamSeasonalFixture({ unrelated: true }).run()
  const noSeason = await steamSeasonalFixture({ unrelated: true, notSeasonal: true }).run()
  const independent = result => result.campaigns.find(c => c.name === 'Example Franchise Sale')
  assert.deepEqual(independent(normal), independent(noSeason))
  assert.equal(independent(normal).artworkUrl, steamChildArt)
})

test('Steam seasonal required source failure remains a failure and cannot retire saved campaigns', async () => {
  await assert.rejects(steamSeasonalFixture({ sourceFailure: true }).run(), /HTTP 503/)
  assert.deepEqual(campaignKeysToEnd({ sourceSucceeded: false, coverage: 'partial',
    detectedCampaigns: [], explicitlyEndedSourceUids: ['known'], now: new Date('2026-10-02T12:00:00Z'),
    activeCampaigns: [{ campaign_key: 'known', source_uid: 'known', ends_at: '2026-10-01T00:00:00Z', ends_on: null }] }), [])
})

test('end evidence never creates history and retires only a known identity', () => {
  const historical = { ...currentCampaign, sourceUid: 'historical', state: 'ended' }
  assert.deepEqual(currentCampaignEvidence([historical], []), {
    campaigns: [], explicitlyEndedSourceUids: [],
  })
  const known = [{ ...currentCampaign, sourceUid: 'historical', campaignKey: 'known' }]
  assert.deepEqual(currentCampaignEvidence([historical], known), {
    campaigns: [], explicitlyEndedSourceUids: ['historical'],
  })
  const live = { ...historical, state: 'live' }
  assert.deepEqual(currentCampaignEvidence([live], known, ['historical']), {
    campaigns: [live], explicitlyEndedSourceUids: [],
  })
})

const active = (overrides = {}) => ({
  campaign_key: 'steam-known',
  source_uid: 'known',
  ends_at: null,
  ...overrides,
})

function responseAt(body, url, init) {
  const response = new Response(body, init)
  Object.defineProperty(response, 'url', { value: url })
  return response
}

const nintendoKnown = (overrides = {}) => ({
  campaignKey: 'nintendo-indie-io',
  sourceUid: 'https://www.nintendo.com/us/store/sales-and-deals/indie-io/',
  name: 'Indie.io Sale',
  state: 'live',
  officialUrl:
    'https://www.nintendo.com/us/store/sales-and-deals/indie-io/',
  sourceUrl: 'https://www.nintendo.com/us/store/sales-and-deals/',
  ...overrides,
})

const emptyNintendoNews =
  '<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialApolloState":{}}}}</script>'

test('Nintendo exact active tab headings update stable identities without historical CMS names', async () => {
  const sales = 'https://www.nintendo.com/us/store/sales-and-deals/'
  const cases = [
    ['capcom', 'Capcom', 'CAPCOM TGS Sale'],
    ['crunching-koalas', 'Crunching Koalas', 'Crunching Koalas Publisher Sale'],
    ['ubisoft', 'Ubisoft', 'Ubisoft 40th Anniversary'],
    ['untold-tales', 'Untold Tales', 'Golden Leaf Sale'],
    ['publisher', 'Publisher', 'Unexpected Autumn Celebration'],
  ]
  for (const [slug, title, heading] of cases) {
    for (const mode of ['active', 'absent', 'hidden', 'secondary', 'ambiguous', 'wrong-tab', 'missing-tab', 'malformed']) {
      const url = `${sales}${slug}/`
      const promo = { CONTENT_TYPE: 'promoRichTextCta', heading, modifiers: mode === 'hidden' ? ['hidden'] : mode === 'secondary' ? ['secondary'] : [] }
      const content = {
        merchandisedGrid: mode === 'absent' ? [] : mode === 'ambiguous' ? [promo, { ...promo, heading: 'Unrelated Competing Sale' }] : [promo],
        pageSections: [{ storyModuleOrCuratedProductList: [{ ...promo, heading: 'Historical Winter Sale' }] }],
      }
      const known = nintendoKnown({ sourceUid: url, officialUrl: url, name: `${title} Sale` })
      const result = await runNintendoEshopAdapter({
        now: new Date('2026-10-01T20:00:00Z'), knownCampaigns: [known],
        fetch: async input => {
          const requested = String(input)
          if (requested === sales) return new Response(`<a href="${url}">${title}</a>`)
          if (requested === url) return responseAt(`<meta property="og:title" content="${title} - Nintendo">
            <meta property="og:image" content="https://assets.nintendo.com/campaign.jpg">
            <p>${title} Sale ends 10/7/2026 at 11:59 p.m. PT</p>
            <script id="__NEXT_DATA__">${mode === 'malformed' ? '{' : JSON.stringify({ query: mode === 'missing-tab' ? {} : { slug: mode === 'wrong-tab' ? 'other' : slug }, props: { pageProps: { page: { content } } } })}</script>`, url)
          if (requested === 'https://www.nintendo.com/us/whatsnew/') return new Response(emptyNintendoNews)
          throw new Error(`Unexpected Nintendo request: ${requested}`)
        },
      })
      assert.equal(result.campaigns.length, 1)
      assert.equal(result.campaigns[0].name, mode === 'active' ? heading : `${title} Sale`)
      assert.equal(result.campaigns[0].sourceUid, known.sourceUid)
      assert.equal(result.campaigns[0].officialUrl, url)
      assert.equal(result.campaigns[0].artworkUrl, 'https://assets.nintendo.com/campaign.jpg')
      if (mode === 'malformed') assert.equal(result.campaigns[0].ends, undefined)
      else assert.equal(Date.parse(result.campaigns[0].ends.value), Date.parse('2026-10-08T06:59:00Z'))
      assert.deepEqual(result.explicitlyEndedSourceUids, [])
    }
  }
})

const validGogHome = (content = '') => `
  <script id="gogcom-store-state" type="application/json">
    {"sections":["PROMO_BANNER_SECTION"]}
  </script>
  <promo-banner-section>${content}</promo-banner-section>
`

const gogCurrentUrl = 'https://www.gog.com/en/now_on_sale?countryCode=US&locale=en-US&currencyCode=USD'

const gogFeed = (items = '') => `
  <rss version="2.0"><channel><title>GOG.com News</title>${items}</channel></rss>
`

test('exact English times accept a comma after the year without inventing date-only time or timezone', () => {
  for (const zone of ['UTC', 'GMT', 'BST', 'CET', 'CEST', 'EST', 'EDT', 'CST', 'CDT', 'MST', 'MDT', 'PST', 'PDT']) {
    const original = extractExactEnglishDateTimes(`October 7th, 2026 at 7 AM ${zone}`)
    assert.equal(original.length, 1)
    assert.deepEqual(extractExactEnglishDateTimes(`October 7th, 2026, at 7 AM ${zone}`), original)
  }
  assert.equal(Date.parse(extractExactEnglishDateTimes('October 7th, 2026, at 7 AM UTC')[0].value), Date.parse('2026-10-07T07:00:00Z'))
  for (const text of ['October 7th, 2026', 'October 7th, 2026, at 7 AM', 'October 7th, 2026, at 7 AM XYZ']) {
    assert.deepEqual(extractExactEnglishDateTimes(text), [])
  }
  assert.deepEqual(extractEnglishDateOnlyRange('October 1 through 7, 2026'), {
    starts: { precision: 'date', value: '2026-10-01' }, ends: { precision: 'date', value: '2026-10-07' },
  })
})

test('GOG retained campaign recovers timing only from its own verified authoritative announcement', async () => {
  const url = 'https://www.gog.com/autumn-sale'
  const article = 'https://www.gog.com/news/autumn_announcement'
  const known = { campaignKey: 'known-autumn', sourceUid: url, officialUrl: url, sourceUrl: article, name: 'Autumn Sale', state: 'live' }
  for (const mode of ['retained', 'rediscovered', 'wrong-title', 'wrong-link', 'multiple-sales', 'redirect', 'failure', 'wrong-landing', 'unrelated-end', 'conflict', 'old-edition']) {
    const calls = []
    const result = await runGogAdapter({
      now: new Date('2026-10-01T20:00:00Z'), knownCampaigns: [known],
      fetch: async input => {
        const request = String(input); calls.push(request)
        if (request === 'https://www.gog.com/en/') return new Response(validGogHome(mode === 'rediscovered' ? `<a href="${url}">Autumn Sale</a>` : ''))
        if (request === gogCurrentUrl) return Response.json({ tabs: [] })
        if (request === 'https://www.gog.com/frontpage/rss') return new Response(gogFeed())
        if (request === article) {
          if (mode === 'failure') return new Response('', { status: 503 })
          return responseAt(`<article><h1>${mode === 'wrong-title' ? 'Winter Sale' : 'GOG Autumn Sale'} is here!</h1>
            <time class="article__date" datetime="${mode === 'old-edition' ? '2025' : '2026'}-09-25T11:00:00Z"></time>
            <a href="${mode === 'wrong-link' ? 'https://www.gog.com/winter-sale' : url}">Autumn Sale</a>
            ${mode === 'multiple-sales' ? '<a href="https://www.gog.com/other-sale">Other Sale</a>' : ''}
            <p>${mode === 'unrelated-end' ? 'The Other Sale' : 'The sale'} ends on October 7th, 2026, at 7 AM UTC.</p>
            ${mode === 'conflict' ? '<p>The sale ends on October 8th, 2026, at 7 AM UTC.</p>' : ''}
            </article>`, mode === 'redirect' ? 'https://www.gog.com/news/other' : article)
        }
        if (request === url) return responseAt(`<h1>${mode === 'wrong-landing' ? 'Winter Sale' : 'Autumn Sale'}</h1>`, url)
        throw new Error(`Unexpected GOG request ${request}`)
      },
    })
    if (['retained', 'rediscovered'].includes(mode)) {
      assert.equal(result.campaigns.length, 1)
      assert.equal(result.campaigns[0].sourceUid, known.sourceUid)
      assert.equal(result.campaigns[0].sourceUrl, article)
      assert.equal(Date.parse(result.campaigns[0].ends.value), Date.parse('2026-10-07T07:00:00Z'))
    } else assert.deepEqual(result.campaigns, [], mode)
    assert.deepEqual(result.explicitlyEndedSourceUids, [], mode)
    assert.equal(result.coverage, 'partial')
    assert.equal(calls.some(request => request.includes('/game/')), false)
  }
})

const eaDealsUrl = 'https://www.ea.com/sales/deals'
const eaNewsUrl = 'https://www.ea.com/news'
const rockstarSalesUrl = 'https://www.rockstargames.com/newswire?tag=661'
const rockstarGraphHost = 'graph.rockstargames.com'
const rockstarListHash =
  '9e0e0c370d9f0dc1390e163449304c09758fb555c7e554a891924606b0a4f1e4'
const rockstarPostHash =
  '22e736db7ec6bb5a053095866f612041a308719f3b2551b0bd2e866921b7053b'

const rockstarSalesTag = { id: 661, name: 'Sales' }

const rockstarSummary = ({
  id = 'historic-sale',
  title = 'The Rockstar Store Holiday Sale',
  url = `/newswire/article/${id}/rockstar-store-holiday-sale`,
  tags = [rockstarSalesTag],
  artwork,
} = {}) => ({
  id,
  url,
  title,
  name_slug: url.split('/').at(-1),
  created: '12/3/24, 6:37 PM',
  created_formatted: 'December 3, 2024',
  primary_tags: tags,
  secondary_tags: null,
  preview_images_parsed: {
    newswire_block: {
      square: null,
      d16x9: artwork ?? null,
      _fallback: null,
    },
  },
})

const rockstarPost = ({
  id = 'historic-sale',
  title = 'The Rockstar Store Holiday Sale',
  body = `
    <p>The Rockstar Store Holiday Sale includes select games for PC.</p>
    <a href="https://store.rockstargames.com/game/one">Game one</a>
    <a href="https://store.rockstargames.com/game/two">Game two</a>
    <p>Sale ends January 7, 2025 at 11:59 p.m. ET.</p>
  `,
  tags = [rockstarSalesTag],
} = {}) => ({
  post: {
    id,
    title,
    subtitle: '',
    content: '',
    show_related: true,
    created: '12/3/24, 6:37 PM',
    created_formatted: 'December 3, 2024',
    posts_hero: null,
    primary_tags: [{ id: 43, name: 'Rockstar Games' }],
    secondary_tags: tags,
    jsx: 2,
    posts_jsx: null,
    tina: { id: 1, payload: { blocks: [{ content: body }] }, variables: {}, status: 'published' },
  },
  root_url_translations: null,
  related: { results: [] },
})

function rockstarListPage(
  results,
  {
    page = 1,
    pageCount = results.length === 0 ? 0 : 1,
    count = results.length,
    perPage = 20,
    nextPage = page < pageCount,
    prevPage = page > 1,
  } = {}
) {
  return {
    meta: { title: 'Newswire' },
    posts: {
      paging: { page, pageCount, count, perPage, nextPage, prevPage },
      results,
    },
  }
}

function rockstarGraphRequest(input) {
  const url = new URL(input.toString())
  assert.equal(url.hostname, rockstarGraphHost)
  return {
    url,
    operation: url.searchParams.get('operationName'),
    variables: JSON.parse(url.searchParams.get('variables') ?? '{}'),
    extensions: JSON.parse(url.searchParams.get('extensions') ?? '{}'),
    query: url.searchParams.get('query'),
  }
}

function createRockstarFetcher({
  pages = new Map([[1, rockstarListPage([rockstarSummary()])]]),
  posts = new Map([['historic-sale', rockstarPost()]]),
  apqMiss = [],
  calls = [],
} = {}) {
  const misses = new Set(apqMiss)
  return async (input, init) => {
    const request = rockstarGraphRequest(input)
    calls.push({ ...request, init })
    assert.equal(init?.headers.Accept, 'application/json')
    assert.equal(request.variables.tagIdHash ?? '661', '661')

    if (misses.has(request.operation) && request.query === null) {
      misses.delete(request.operation)
      return Response.json({ errors: [{ message: 'PersistedQueryNotFound' }] })
    }
    if (request.operation === 'NewswireList') {
      const page = pages.get(request.variables.page)
      if (!page) throw new Error(`Missing Rockstar list page ${request.variables.page}`)
      return Response.json({ data: page, errors: null })
    }
    if (request.operation === 'NewswirePost') {
      const post = posts.get(request.variables.id_hash)
      if (!post) throw new Error(`Missing Rockstar post ${request.variables.id_hash}`)
      return Response.json({ data: post, errors: null })
    }
    throw new Error(`Unexpected Rockstar operation: ${request.operation}`)
  }
}

function runRockstarTestPost({
  id,
  summaryTitle,
  postTitle = summaryTitle,
  body,
  now = new Date('2026-08-30T00:00:00Z'),
  includeHistoricalHealthEvidence = false,
}) {
  const summaries = [
    rockstarSummary({
      id,
      title: summaryTitle,
      url: `/newswire/article/${id}/${id}`,
    }),
  ]
  const posts = new Map([
    [id, rockstarPost({ id, title: postTitle, body })],
  ])
  if (includeHistoricalHealthEvidence) {
    summaries.push(rockstarSummary())
    posts.set('historic-sale', rockstarPost())
  }

  return runRockstarStoreAdapter({
    now,
    fetch: createRockstarFetcher({
      pages: new Map([[1, rockstarListPage(summaries)]]),
      posts,
    }),
  })
}

const validEaDeals = (content = '') => `
  <html>
    <head><link rel="canonical" href="${eaDealsUrl}"></head>
    <body>
      <ea-hybrid-themedsale-controller target-dom-id="ea-sale-row">
      </ea-hybrid-themedsale-controller>
      <ea-hybrid-themedsale-row id="ea-sale-row" title-text="Player favorites">
        <ea-hybrid-themedsale-product
          link-url="/games/example/buy"
          label-text="Save 50%">
        </ea-hybrid-themedsale-product>
        ${content}
      </ea-hybrid-themedsale-row>
    </body>
  </html>
`

const validEaNews = (content = '') => `
  <html>
    <head><link href="${eaNewsUrl}" rel="canonical"></head>
    <body>
      <div id="__next">
        <main>
          <h1>News &amp; Updates</h1>
          <a href="/news/company-update">Company update</a>
          ${content}
        </main>
      </div>
      <script id="__NEXT_DATA__" type="application/json">{}</script>
    </body>
  </html>
`

const epicSalesUrl = 'https://store.epicgames.com/sales-and-specials'
const epicGraphqlUrl = 'https://store.epicgames.com/graphql'
const epicStorefrontDiscoverHash =
  'aed7a7d1ba0945df842b06cb8b42d5d2cad76d8b4dec51dfb294d7c18047960d'
const epicDealsUrl =
  'https://store.epicgames.com/browse?sortBy=relevancy&tag=deals%20of%20the%20week&count=40'

function epicGraphqlEnvelope(modules = []) {
  return JSON.stringify({
    data: {
      Storefront: {
        discoverLayout: { modules },
      },
    },
  })
}

function epicMain(modules = []) {
  return epicGraphqlEnvelope([
      {
        __typename: 'PageHeader',
        type: 'PageHeader',
        title: 'Epic Games Sales & Specials',
        description: 'Official Epic Games Store Sales & Specials.',
        banner: {
          src: 'https://cdn2.unrealengine.com/sales-and-specials.jpg',
          altText: 'Epic Games Store Sales & Specials',
        },
      },
      {
        __typename: 'StorefrontSubModules',
        type: 'subModules',
        modules,
      },
    ])
}

function epicDealsOfTheWeek() {
  return {
    __typename: 'StorefrontBreaker',
    type: 'breaker',
    title: 'Check out all the deals for this week.',
    image: {
      alt: 'Epic Games Store Deals of the Week',
      src: 'https://cdn1.epicgames.com/deals-of-the-week.jpg',
    },
    link: { src: epicDealsUrl, linkText: 'Browse' },
    offer: { namespace: '', id: '' },
  }
}

function epicLanding({
  title,
  description = '',
  banner = 'https://static-assets-prod.epicgames.com/campaign.jpg',
}) {
  return epicGraphqlEnvelope([
      {
        __typename: 'PageHeader',
        type: 'PageHeader',
        title,
        description,
        banner: { src: banner },
      },
    ])
}

function epicGraphqlRequest(input, init) {
  const url = new URL(input.toString())
  return {
    url,
    init,
    operationName: url.searchParams.get('operationName'),
    variables: JSON.parse(url.searchParams.get('variables') ?? 'null'),
    extensions: JSON.parse(url.searchParams.get('extensions') ?? 'null'),
  }
}

function epicRequestedPublicUrl(input) {
  const { layoutSlug } = epicGraphqlRequest(input).variables
  return layoutSlug === null ? epicSalesUrl : `${epicSalesUrl}/${layoutSlug}`
}

const epicKnown = (overrides = {}) => ({
  campaignKey: 'epic-savings',
  sourceUid: `${epicSalesUrl}/epic-savings`,
  name: 'Epic Savings Sale',
  state: 'live',
  officialUrl: `${epicSalesUrl}/epic-savings`,
  sourceUrl: epicSalesUrl,
  ...overrides,
})

test('Epic discovers real branded-list campaign CTAs without traversing offer data', async () => {
  const landingUrl = `${epicSalesUrl}/fictional-autumn-sale`
  for (const cta of ['mainCtaLink', 'titleLink', 'secondaryCtaLink']) {
    const calls = []
    const known = epicKnown({ sourceUid: 'saved-autumn-identity', name: 'Fictional Autumn Sale', officialUrl: landingUrl })
    const result = await runEpicGamesStoreAdapter({
      now: new Date('2026-09-11T12:00:00Z'), knownCampaigns: [known],
      fetch: async (input) => {
        const url = epicRequestedPublicUrl(input)
        calls.push(url)
        if (url === epicSalesUrl) return new Response(epicMain([{
          __typename: 'StorefrontBrandedList', type: 'brandedList',
          title: 'Fictional Autumn Sale Spotlight',
          [cta]: { linkText: 'Save Now', src: '/sales-and-specials/fictional-autumn-sale' },
          offers: [{ title: 'Individual Product Sale', mainCtaLink: { src: '/sales-and-specials/not-a-campaign' }, price: { discount: 80 } }],
          offer: { title: 'Another Product Sale', titleLink: { src: '/sales-and-specials/not-a-campaign-either' } },
        }]))
        if (url === landingUrl) return new Response(epicLanding({
          title: 'Fictional Autumn Sale', description: 'Sale ends September 17, 2026 at 11:00 AM EDT.',
        }))
        throw new Error(`Product traversal or unexpected Epic request: ${url}`)
      },
    })
    assert.deepEqual(calls, [epicSalesUrl, landingUrl])
    assert.equal(result.coverage, 'partial')
    assert.equal(result.campaigns.length, 1)
    assert.equal(result.campaigns[0].name, 'Fictional Autumn Sale')
    assert.equal(result.campaigns[0].sourceUid, known.sourceUid)
    assert.equal(result.campaigns[0].officialUrl, landingUrl)
    assert.deepEqual(result.campaigns[0].ends, { precision: 'datetime', value: '2026-09-17T11:00:00-04:00' })
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
  }
})

test('partial discovery never ends a known campaign merely because it is absent', () => {
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: 'partial',
      activeCampaigns: [active()],
      detectedCampaigns: [currentCampaign],
      explicitlyEndedSourceUids: [],
      now: new Date('2026-08-26T00:00:00Z'),
    }),
    []
  )
})

test('source failure never ends campaigns even for an opted-in complete source', () => {
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: false,
      coverage: 'authoritative-complete-current-set',
      activeCampaigns: [active()],
      detectedCampaigns: [],
      explicitlyEndedSourceUids: ['known'],
      now: new Date('2026-08-26T00:00:00Z'),
    }),
    []
  )
})

test('absence reconciliation requires explicit complete-current-set opt-in', () => {
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: 'authoritative-complete-current-set',
      activeCampaigns: [active()],
      detectedCampaigns: [],
      explicitlyEndedSourceUids: [],
      now: new Date('2026-08-26T00:00:00Z'),
    }),
    ['steam-known']
  )
})

test('an official exact end instant can end a campaign after a successful run', () => {
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: 'partial',
      activeCampaigns: [active({ ends_at: '2026-08-25T18:00:00-04:00' })],
      detectedCampaigns: [],
      explicitlyEndedSourceUids: [],
      now: new Date('2026-08-26T00:00:00Z'),
    }),
    ['steam-known']
  )
})

test('explicit official source-ended verification can end a campaign', async () => {
  const known = {
    campaignKey: 'epic-known',
    sourceUid: 'epic-known-source',
    name: 'Epic Savings Sale',
    state: 'live',
    officialUrl: 'https://store.epicgames.com/sales-and-specials/epic-savings',
    sourceUrl: 'https://store.epicgames.com/sales-and-specials',
  }
  const ended = await verifyKnownCampaigns(
    async () => new Response('<main>The sale has ended.</main>'),
    [known],
    ['store.epicgames.com']
  )
  assert.deepEqual(ended, ['epic-known-source'])
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: 'partial',
      activeCampaigns: [
        active({ campaign_key: 'epic-known', source_uid: 'epic-known-source' }),
      ],
      detectedCampaigns: [],
      explicitlyEndedSourceUids: ended,
      now: new Date('2026-08-26T00:00:00Z'),
    }),
    ['epic-known']
  )
})

test('discovery and verification are independent and a failed verification preserves known state', async () => {
  const ended = await verifyKnownCampaigns(
    async () => new Response('Unavailable', { status: 503 }),
    [
      {
        campaignKey: 'known',
        sourceUid: 'known',
        name: 'Known sale',
        state: 'live',
        officialUrl: 'https://store.steampowered.com/sale/known',
        sourceUrl: 'https://store.steampowered.com/',
      },
    ],
    ['store.steampowered.com']
  )
  assert.deepEqual(ended, [])
})

test('verification fetches a shared official campaign page only once', async () => {
  let calls = 0
  const officialUrl = 'https://partner.steamgames.com/doc/marketing/upcoming_events'
  const ended = await verifyKnownCampaigns(
    async () => {
      calls += 1
      return new Response('The event is still announced.')
    },
    ['one', 'two'].map((sourceUid) => ({
      campaignKey: sourceUid,
      sourceUid,
      name: sourceUid,
      state: 'upcoming',
      officialUrl,
      sourceUrl: 'https://store.steampowered.com/',
    })),
    ['partner.steamgames.com']
  )
  assert.deepEqual(ended, [])
  assert.equal(calls, 1)
})

test('a shared discovery page is never treated as campaign-specific end evidence', async () => {
  let calls = 0
  const sharedUrl =
    'https://partner.steamgames.com/doc/marketing/upcoming_events?l=english'
  const ended = await verifyKnownCampaigns(
    async () => {
      calls += 1
      return new Response('A previous sale has ended.')
    },
    [
      {
        campaignKey: 'steam-future',
        sourceUid: 'steam-future',
        name: 'Steam Future Sale',
        state: 'upcoming',
        officialUrl: sharedUrl,
        sourceUrl: sharedUrl,
      },
    ],
    ['partner.steamgames.com']
  )
  assert.deepEqual(ended, [])
  assert.equal(calls, 0)
})

test('Microsoft reads campaign metadata without treating page sections as campaigns', async () => {
  const campaignKey = 'CampsiteChannel.Games.Sale.2026.gamescomsale0825'
  const html = `
    <h1>XBOX Sales & Specials</h1>
    <h2>Controllers & accessories on sale</h2>
    <h2>Deals with Game Pass</h2>
    <a href="https://www.xbox.com/games/browse/${campaignKey}">SHOP MORE</a>
    <script>{"channelMetadata":{"${campaignKey}":{"type":2,"data":{"channelTitleModuleData":{"title":"gamescom Sale","description":"Save up to 50%."}}}}}</script>
  `
  const result = await runMicrosoftStoreAdapter({
    now: new Date('2026-08-26T00:00:00Z'),
    fetch: async () => new Response(html, { status: 200 }),
  })

  assert.deepEqual(result.campaigns.map(({ name }) => name), ['gamescom Sale'])
  assert.equal(result.campaigns[0].state, 'live')
  assert.equal(result.campaigns[0].ends, undefined)
  assert.equal(result.coverage, 'partial')
})

test('Xbox Store preserves a campaign date-only end without inventing an hour and ends it once clearly past', async () => {
  const sourceUrl =
    'https://www.xbox.com/en-US/promotions/sales/sales-and-specials'
  const campaignKey = 'CampsiteChannel.Games.Sale.2026.gamescomsale0825'
  const officialUrl = `https://www.xbox.com/games/browse/${campaignKey}`
  const sourceHtml = `
    <a href="${officialUrl}">SHOP MORE</a>
    <script>{"channelMetadata":{"${campaignKey}":{"type":2,"data":{"channelTitleModuleData":{"title":"gamescom Sale","description":"Save up to 50%."}}}}}</script>
  `
  const landingHtml = `
    <html>
      <head>
        <meta property="og:title" content="gamescom Sale">
      </head>
      <body>
        <h1>gamescom Sale</h1>
        <p>Sale ends 8/31.</p>
      </body>
    </html>
  `

  const fetcher = async (input) => {
      const href =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url

      return new Response(href === sourceUrl ? sourceHtml : landingHtml, {
        status: 200,
      })
    }
  const current = await runMicrosoftStoreAdapter({
    now: new Date('2026-08-30T12:00:00Z'), fetch: fetcher,
  })
  assert.deepEqual(current.campaigns[0].ends, {
    precision: 'date',
    value: '2026-08-31',
  })
  assert.equal(current.campaigns[0].lifecycleBasis, 'official-source')
  const result = await runMicrosoftStoreAdapter({
    now: new Date('2026-09-02T12:00:00Z'), fetch: fetcher,
    knownCampaigns: [{ ...current.campaigns[0], campaignKey: 'known' }],
  })
  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [campaignKey.toLowerCase()])
  const fresh = await runMicrosoftStoreAdapter({
    now: new Date('2026-09-02T12:00:00Z'), fetch: fetcher,
  })
  assert.deepEqual(fresh.campaigns, [])
})

test('Xbox Store preserves an exact official campaign end when the landing publishes a timezone', async () => {
  const sourceUrl =
    'https://www.xbox.com/en-US/promotions/sales/sales-and-specials'
  const campaignKey = 'CampsiteChannel.Games.Sale.2026.gamescomsale0825'
  const officialUrl = `https://www.xbox.com/games/browse/${campaignKey}`
  const sourceHtml = `
    <a href="${officialUrl}">SHOP MORE</a>
    <script>{"channelMetadata":{"${campaignKey}":{"type":2,"data":{"channelTitleModuleData":{"title":"gamescom Sale"}}}}}</script>
  `
  const landingHtml = `
    <h1>gamescom Sale</h1>
    <p>Sale ends August 31, 2026 at 11:59 PM PDT.</p>
  `

  const result = await runMicrosoftStoreAdapter({
    now: new Date('2026-08-31T20:00:00Z'),
    fetch: async (input) => {
      const href =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url

      return new Response(href === sourceUrl ? sourceHtml : landingHtml, {
        status: 200,
      })
    },
  })

  assert.deepEqual(result.campaigns[0].ends, {
    precision: 'datetime',
    value: '2026-08-31T23:59:00-07:00',
  })
  assert.equal(result.campaigns[0].state, 'live')
  assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
})

test('Xbox Store can finish a known campaign from its date-only official landing after it leaves partial discovery', async () => {
  const sourceUrl =
    'https://www.xbox.com/en-US/promotions/sales/sales-and-specials'
  const campaignKey = 'CampsiteChannel.Games.Sale.2026.gamescomsale0825'
  const sourceUid = campaignKey.toLowerCase()
  const officialUrl = `https://www.xbox.com/games/browse/${campaignKey}`

  const result = await runMicrosoftStoreAdapter({
    now: new Date('2026-09-02T12:00:00Z'),
    knownCampaigns: [
      {
        campaignKey: 'microsoft-store-gamescom',
        sourceUid,
        name: 'gamescom Sale',
        state: 'live',
        officialUrl,
        sourceUrl,
      },
    ],
    fetch: async (input) => {
      const href =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url

      if (href === sourceUrl) {
        return new Response('<h1>XBOX Sales & Specials</h1>', {
          status: 200,
        })
      }

      return new Response(
        '<h1>gamescom Sale</h1><p>Sale ends 8/31.</p>',
        { status: 200 }
      )
    },
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [sourceUid])
})

const psGraphqlUrl = 'https://web.np.playstation.com/api/graphql/v1/op'
const psBlogUrl = 'https://blog.playstation.com/feed/'
const psExperienceHash =
  'b5078800ed1bdebee9800979f9306abeadc5169030263f7095fe573b12e52270'
const psDefaultViewHash =
  'fc2998417fe7297a559b7f3798bf1c5e1650d88e926269bf6d8bd2cce3fddc76'

const psCategoryUrl = (categoryId) =>
  `https://store.playstation.com/en-us/category/${categoryId}/1`

const psCategoryLink = (categoryId, localizedName = `cat.gma.${categoryId}`) => ({
  __typename: 'EMSLink',
  localizedName,
  target: categoryId,
  type: 'EMS_CATEGORY',
})

const psView = ({ purpose, reportingName, components = [] }) => ({
  __typename: 'EMSView',
  components,
  purpose,
  reportingName,
})

const psDealsNavigation = () =>
  psView({
    purpose: 'COLLECTION',
    reportingName: 'DEALSLINKS',
    components: [
      {
        __typename: 'EMSImageComponent',
        altText: 'All deals',
        link: psCategoryLink('all-deals'),
      },
    ],
  })

const psLatestNavigation = () =>
  psView({
    purpose: 'COLLECTION',
    reportingName: 'LATESTWHATSHOT',
    components: [],
  })

function psExperience(alias, views) {
  return {
    data: {
      emsExperienceRetrieve: {
        __typename: 'EMSExperience',
        alias,
        id: 'experience-us',
        views: [
          {
            __typename: 'EMSViewCollection',
            childViews: views,
            reportingName: alias.toUpperCase(),
            type: 'STORE_CAROUSEL',
          },
        ],
      },
    },
  }
}

function psDefaultView(text = 'Promotion') {
  return {
    data: {
      emsDefaultViewRetrieve: {
        __typename: 'EMSViewCollection',
        childViews: [
          psView({
            purpose: 'SIMPLE_TEXT',
            components: [{ __typename: 'EMSTextComponent', text }],
          }),
          psView({
            purpose: 'CATEGORY_GRID',
            components: [{ __typename: 'EMSGridComponent' }],
          }),
        ],
        reportingName: 'INTERNAL_PROMOTION_NAME',
      },
    },
  }
}

function psDealsCampaign({
  categoryId = 'publisher-week',
  label = 'Publisher Week',
  artwork = 'https://image.api.playstation.com/publisher-week.jpg',
  action = 'PUBLISHER_WEEK_PROMO',
  description,
} = {}) {
  return psView({
    purpose: 'COLLECTION',
    reportingName: 'DEALSTOP',
    components: [
      {
        __typename: 'EMSImageComponent',
        altText: label,
        imageUrl: artwork,
        link: psCategoryLink(categoryId),
        telemetryData: {
          contentSource: 'emsBanner',
          interactAction: action,
          interactLink: `EMS_CATEGORY:${categoryId}:cat.gma.${categoryId}`,
        },
      },
      ...(description
        ? [{ __typename: 'EMSTextComponent', text: description }]
        : []),
    ],
  })
}

function psHero({
  categoryId = 'gamescom',
  title = 'Gamescom',
  description = 'Games featured in this promotion.',
  cta = 'Save Now',
  artwork = 'https://image.api.playstation.com/gamescom.jpg',
  linkType = 'EMS_CATEGORY',
} = {}) {
  const link =
    linkType === 'EMS_CATEGORY'
      ? psCategoryLink(categoryId)
      : { __typename: 'EMSLink', target: categoryId, type: linkType }
  return psView({
    purpose: 'HERO',
    reportingName: 'LATESTMUSTSEE',
    components: [
      {
        __typename: 'EMSImageComponent',
        altText: title,
        imageUrl: artwork,
        link,
        priceSourceId: 'must-not-be-followed',
        telemetryData: {
          contentSource: 'emsBanner',
          interactAction: 'CURRENT_WEB_HERO_PROMO',
        },
      },
      { __typename: 'EMSTextComponent', text: title },
      { __typename: 'EMSTextComponent', text: description },
      ...(cta
        ? [
            {
              __typename: 'EMSTextComponent',
              link,
              text: cta,
              telemetryData: { interactCta: cta },
            },
          ]
        : []),
    ],
  })
}

function psFixtureFetch({
  dealsViews = [psDealsNavigation()],
  latestViews = [psLatestNavigation()],
  defaultViews = {},
  blogHtml = '<main>No campaign articles</main>',
  blogArticles = {},
  intercept,
} = {}) {
  const calls = []
  const fetch = async (input, init = {}) => {
    const href = input.toString()
    calls.push({ href, init })
    const intercepted = await intercept?.(href, init)
    if (intercepted) return intercepted

    const url = new URL(href)
    if (`${url.origin}${url.pathname}` === psGraphqlUrl) {
      const operationName = url.searchParams.get('operationName')
      const variables = JSON.parse(url.searchParams.get('variables'))
      if (operationName === 'getExperience') {
        return Response.json(
          psExperience(
            variables.alias,
            variables.alias === 'deals' ? dealsViews : latestViews
          )
        )
      }
      if (operationName === 'getDefaultView') {
        const response = defaultViews[variables.categoryId]
        if (!response) throw new Error(`Unexpected default view: ${variables.categoryId}`)
        return Response.json(response)
      }
      throw new Error(`Unexpected PlayStation operation: ${operationName}`)
    }
    if (href === psBlogUrl) return new Response(blogHtml)
    if (href in blogArticles) return new Response(blogArticles[href])
    throw new Error(`Unexpected URL: ${href}`)
  }
  return { calls, fetch }
}

const psTokyo = 'aee204c4-193c-42d2-bb15-125e3d3f1f3d'
const psIndies = 'cf1645a7-a2e6-4151-8638-050cff3b1728'
const psUnder15 = '5931f998-d583-4643-85e0-e890480fcff9'
const psPrice = (overrides = {}) => ({ __typename: 'SkuPrice', basePrice: '$19.99', discountedPrice: '$19.99',
  discountText: null, isFree: false, isExclusive: false, isTiedToSubscription: false,
  includesBundleOffer: false, serviceBranding: ['NONE'], upsellServiceBranding: ['NONE'], upsellText: null, ...overrides })
const psReduced = () => psPrice({ discountedPrice: '$9.99', discountText: '-50%' })
const psUnavailable = () => psPrice({ basePrice: 'Unavailable', discountedPrice: 'Unavailable',
  includesBundleOffer: null, isTiedToSubscription: null, serviceBranding: null, upsellServiceBranding: [] })
const psTrial = () => psPrice({ basePrice: 'Game Trial', discountedPrice: 'Game Trial', isFree: true,
  isExclusive: true, isTiedToSubscription: true, serviceBranding: ['PS_PLUS'], upsellServiceBranding: ['PS_PLUS'], upsellText: 'Premium' })
const psIncluded = () => ({ ...psTrial(), basePrice: '$14.99', discountedPrice: 'Included', discountText: '-100%', upsellText: 'Extra' })
function psGrid(id, offset, total = 30) {
  return { data: { categoryGridRetrieve: { __typename: 'CategoryGrid', id,
    pageInfo: { offset, size: 24, totalCount: total, isLast: offset + 24 >= total },
    sortedBy: { name: 'default', isAscending: true }, concepts: null,
    products: Array.from({ length: Math.min(24, total - offset) }, (_, i) => ({ id: `product-${offset + i}`, price: psPrice() })),
  } } }
}
test('PlayStation commercial prices distinguish reductions from free, subscription and ambiguous states', () => {
  assert.equal(isCurrentlyDiscounted(psReduced()), true)
  assert.equal(isCurrentlyDiscounted(psPrice()), false)
  assert.equal(isCurrentlyDiscounted(psPrice({ basePrice: 'Free', discountedPrice: 'Free', isFree: true })), false)
  assert.equal(isCurrentlyDiscounted(psPrice({ discountedPrice: 'Free', discountText: '-100%', isFree: true })), true)
  assert.equal(isCurrentlyDiscounted(psPrice({ serviceBranding: ['PS_PLUS'], isTiedToSubscription: true })), false)
  for (const overrides of [{ discountedPrice: 'Purchased' }, { discountedPrice: '$9.99' }, { basePrice: '€19.99' },
    { discountText: '-50%' }, { discountedPrice: '$25.00' }, { isFree: true }, { basePrice: null },
    { includesBundleOffer: true }, { discountedPrice: '$9.99', discountText: '-150%' }]) {
    assert.equal(isCurrentlyDiscounted(psPrice(overrides)), null)
  }
  assert.equal(isCurrentlyDiscounted(undefined), null)
})

test('PlayStation observed unavailable and subscription access states are not sale reductions', () => {
  for (const price of [psUnavailable(), psTrial(), psIncluded()]) assert.equal(isCurrentlyDiscounted(price), false)
  for (const overrides of [{ discountText: '-50%' }, { discountedPrice: '$9.99' }, { basePrice: null },
    { isFree: true }, { isExclusive: true }, { includesBundleOffer: true }, { isTiedToSubscription: true },
    { serviceBranding: ['PS_PLUS'] }, { upsellServiceBranding: ['PS_PLUS'] }, { upsellText: 'Extra' },
    { includesBundleOffer: undefined }, { serviceBranding: undefined }]) {
    assert.equal(isCurrentlyDiscounted({ ...psUnavailable(), ...overrides }), null)
  }
  for (const price of [psTrial(), psIncluded()]) {
    for (const overrides of [{ isFree: false }, { isExclusive: false }, { isTiedToSubscription: false },
      { serviceBranding: ['NONE'] }, { includesBundleOffer: true }, { discountText: '-50%' }, { basePrice: null }]) {
      assert.equal(isCurrentlyDiscounted({ ...price, ...overrides }), null)
    }
  }
  assert.equal(isCurrentlyDiscounted(psPrice({ discountedPrice: null })), null)
  assert.equal(isCurrentlyDiscounted(psPrice({ discountedPrice: '$9,99' })), null)
  assert.equal(isCurrentlyDiscounted(null), null, 'a concept without a price is not proof of unavailability')
})

test('PlayStation complete pagination ends only verified zero and short-circuits a real discount', async () => {
  for (const discountedAt of [null, 0, 27]) {
    const offsets = []
    const result = await verifyPlayStationCommercialState(async (input, init) => {
      const url = new URL(input), vars = JSON.parse(url.searchParams.get('variables'))
      assert.equal(url.origin + url.pathname, psGraphqlUrl)
      assert.equal(url.searchParams.get('operationName'), 'categoryGridRetrieve')
      assert.deepEqual(JSON.parse(url.searchParams.get('extensions')), { persistedQuery: { version: 1,
        sha256Hash: '88c0b9a1273c6d320c51cd73e390924e21ae28bf09f01cde8b84b1034b16cd03' } })
      assert.equal(init.headers['x-psn-store-locale-override'], 'en-us')
      assert.equal(vars.pageArgs.size, 24)
      assert.equal(vars.sortBy, null)
      assert.deepEqual(vars.filterBy, [])
      assert.deepEqual(vars.facetOptions, [])
      offsets.push(vars.pageArgs.offset)
      const data = psGrid(psTokyo, vars.pageArgs.offset)
      if (discountedAt !== null && discountedAt >= vars.pageArgs.offset && discountedAt < vars.pageArgs.offset + 24)
        data.data.categoryGridRetrieve.products[discountedAt - vars.pageArgs.offset].price = psReduced()
      return Response.json(data)
    }, psTokyo)
    assert.equal(result.status, discountedAt === null ? 'VERIFIED_ZERO_DISCOUNTS' : 'ACTIVE_DISCOUNT_FOUND')
    assert.deepEqual(offsets, discountedAt === 0 ? [0] : [0, 24])
    assert.equal(result.inspected, discountedAt === null ? 30 : discountedAt + 1)
  }
})

test('PlayStation incomplete, failed, redirected or ambiguous commercial evidence always preserves', async () => {
  const modes = ['400','401','403','429','500','503','network','timeout','json','missing','errors','schema','price',
    'count-change','offset','size','last','truncated','duplicate','region','bound','deadline','wrong-id','wrong-sort','both-lists']
  for (const mode of modes) {
    const result = await verifyPlayStationCommercialState(async (input) => {
      const offset = JSON.parse(new URL(input).searchParams.get('variables')).pageArgs.offset
      if (/^\d+$/.test(mode)) return new Response('', { status: Number(mode) })
      if (mode === 'network') throw new Error('network')
      if (mode === 'timeout') throw new DOMException('timeout', 'AbortError')
      if (mode === 'json') return new Response('{')
      if (mode === 'missing') return Response.json({ data: {} })
      const data = psGrid(psTokyo, offset), grid = data.data.categoryGridRetrieve
      if (mode === 'errors') data.errors = [{ message: 'whitelist mismatch' }]
      if (mode === 'schema') grid.__typename = 'Other'
      if (mode === 'price') delete grid.products[0].price
      if (mode === 'count-change' && offset) grid.pageInfo.totalCount++
      if (mode === 'offset') grid.pageInfo.offset++
      if (mode === 'size') grid.pageInfo.size++
      if (mode === 'last') grid.pageInfo.isLast = !grid.pageInfo.isLast
      if (mode === 'truncated') grid.products.pop()
      if (mode === 'duplicate' && offset) grid.products[0].id = 'product-0'
      if (mode === 'bound') grid.pageInfo.totalCount = 10001
      if (mode === 'wrong-id') grid.id = psIndies
      if (mode === 'wrong-sort') grid.sortedBy.name = 'sales30'
      if (mode === 'both-lists') grid.concepts = []
      if (mode === 'region') return responseAt(JSON.stringify(data), 'https://web.np.playstation.com/api/graphql/v1/op?locale=es-pe')
      return Response.json(data)
    }, psTokyo, mode === 'deadline' ? 0 : undefined)
    assert.equal(result.status, 'UNKNOWN', mode)
    assert.ok(result.reason, `UNKNOWN must explain its uncertainty: ${mode}`)
    const reasons = { deadline: 'DEADLINE_EXCEEDED', region: 'REDIRECTED_RESPONSE',
      price: 'AMBIGUOUS_PRICE', json: 'INVALID_JSON', 'count-change': 'COLLECTION_CHANGED',
      network: 'SOURCE_FETCH_FAILED', timeout: 'SOURCE_TIMEOUT', truncated: 'INCOMPLETE_PAGE' }
    if (reasons[mode]) assert.equal(result.reason, reasons[mode], mode)
    if (/^\d+$/.test(mode)) assert.equal(result.reason, `HTTP_${mode}`)
  }
})

test('PlayStation bounded batches cover empty, concept and maximum collections without skipping pages', async () => {
  for (const total of [0, 80, 10000]) {
    const offsets = [], sizes = []
    const result = await verifyPlayStationCommercialState(async input => {
      const { pageArgs } = JSON.parse(new URL(input).searchParams.get('variables'))
      offsets.push(pageArgs.offset); sizes.push(pageArgs.size)
      const data = psGrid(psTokyo, pageArgs.offset, total), grid = data.data.categoryGridRetrieve
      grid.pageInfo.size = pageArgs.size
      grid.concepts = grid.products; grid.products = null
      return Response.json(data)
    }, psTokyo)
    assert.equal(result.status, 'VERIFIED_ZERO_DISCOUNTS')
    assert.equal(result.inspected, total)
    assert.deepEqual(offsets, Array.from({ length: Math.max(1, Math.ceil(total / 24)) }, (_, i) => i * 24))
    if (total === 10000) assert.equal(sizes.at(-1), 16)
  }
  let calls = 0
  const failure = await verifyPlayStationCommercialState(async input => {
    const { pageArgs } = JSON.parse(new URL(input).searchParams.get('variables'))
    calls++
    return pageArgs.offset === 48 ? new Response('', { status: 429 }) : Response.json(psGrid(psTokyo, pageArgs.offset, 100))
  }, psTokyo)
  assert.equal(failure.status, 'UNKNOWN')
  assert.equal(calls, 4, 'no further batch after a failed page')
})

test('PlayStation known-only lifecycle retires Tokyo zero-discount fixtures and never scans rediscovered Indies', async () => {
  for (const mode of ['zero','ambiguous','discount','failure','rediscovered','upcoming','foreign','no-known']) {
    let gridCalls = 0
    const id = mode === 'rediscovered' ? psIndies : psTokyo
    const known = { campaignKey: 'known', sourceUid: psCategoryUrl(id), officialUrl: psCategoryUrl(id),
      sourceUrl: 'https://store.playstation.com/en-us/pages/deals', name: id === psIndies ? 'PlayStation Indies' : 'Tokyo Game Show 2026', state: mode === 'upcoming' ? 'upcoming' : 'live' }
    if (mode === 'foreign') known.officialUrl = known.officialUrl.replace('/en-us/', '/en-gb/')
    const fixture = psFixtureFetch({ dealsViews: mode === 'rediscovered' ? [psDealsCampaign({ categoryId: id, label: 'PlayStation Indies', artwork: 'https://image.api.playstation.com/ends-5-28.png' })] : undefined,
      intercept: async href => {
        const url = new URL(href)
        if (url.searchParams.get('operationName') !== 'categoryGridRetrieve') return
        gridCalls++
        if (mode === 'failure') return new Response('', { status: 403 })
        const offset = JSON.parse(url.searchParams.get('variables')).pageArgs.offset
        const data = psGrid(id, offset, mode === 'zero' ? 4331 : 30)
        for (const [index, item] of data.data.categoryGridRetrieve.products.entries()) {
          const position = offset + index
          if (position < 54) item.price = psUnavailable()
          else if (position < 58) item.price = psTrial()
          else if (position === 58) item.price = psIncluded()
        }
        if (mode === 'ambiguous' && offset === 24) data.data.categoryGridRetrieve.products[0].price = psPrice({ basePrice: null })
        if (mode === 'discount') data.data.categoryGridRetrieve.products[0].price = psReduced()
        return Response.json(data)
      } })
    const result = await runPlayStationStoreAdapter({ now: new Date('2026-10-04T00:00:00Z'), fetch: fixture.fetch,
      knownCampaigns: mode === 'no-known' ? [] : [known] })
    assert.deepEqual(result.explicitlyEndedSourceUids, mode === 'zero' ? [known.sourceUid] : [], mode)
    assert.equal(result.campaigns.length, mode === 'rediscovered' ? 1 : 0, 'products never become campaigns')
    if (mode === 'zero') assert.equal(gridCalls, 181, 'complete Tokyo-shaped collection with 59 non-sale commercial states')
    if (['rediscovered','upcoming','foreign','no-known'].includes(mode)) assert.equal(gridCalls, 0)
    if (mode === 'rediscovered') assert.equal(result.campaigns[0].state, 'live')
    const diagnostic = result.diagnostics?.find(d => d.sourceUrl === known.officialUrl)
    if (['zero', 'discount', 'ambiguous', 'failure'].includes(mode)) {
      assert.equal(diagnostic.code, `PLAYSTATION_COMMERCIAL_${mode === 'zero' ? 'VERIFIED_ZERO_DISCOUNTS' : mode === 'discount' ? 'ACTIVE_DISCOUNT_FOUND' : 'UNKNOWN'}`)
      if (mode === 'ambiguous') assert.equal(diagnostic.reason, 'AMBIGUOUS_PRICE')
      if (mode === 'failure') assert.equal(diagnostic.reason, 'HTTP_403')
    } else assert.equal(diagnostic, undefined)
  }
})

test('PlayStation approved artwork name is guarded, subordinate to structured names and never discovers', async () => {
  for (const mode of ['approved','structured','mismatch','unrelated','absent','duplicate']) {
    const id = mode === 'unrelated' ? psTokyo : psUnder15
    const view = psDefaultView(mode === 'structured' ? 'New Autumn Sale' : 'Deals')
    view.data.emsDefaultViewRetrieve.reportingName = mode === 'mismatch' ? 'AM_OTHER_SALE' : 'AM_GAMES_UNDER_15'
    const candidate = psDealsCampaign({ categoryId: id, label: 'Deals', action: 'GAMES_UNDER_15_PROMO' })
    const fixture = psFixtureFetch({ dealsViews: mode === 'absent' ? undefined : mode === 'duplicate' ? [candidate,candidate] : [candidate], defaultViews: { [id]: view } })
    const result = await runPlayStationStoreAdapter({ now: new Date('2026-10-04T00:00:00Z'), fetch: fixture.fetch })
    const publish = ['approved','structured','duplicate'].includes(mode)
    assert.equal(result.campaigns.length, publish ? 1 : 0, mode)
    if (publish) {
      assert.equal(result.campaigns[0].name, mode === 'structured' ? 'New Autumn Sale' : 'Games Under $15')
      assert.equal(result.campaigns[0].sourceUid, psCategoryUrl(psUnder15))
    }
  }
})

test('PlayStation October 12 artwork identity requires current US category, exact artwork and reporting name', async () => {
  const under20 = '3e5a4aeb-33af-442a-ab10-61d946d3b33c'
  const artwork = 'https://image.api.playstation.com/pr/bam-art/234/820/b9eb2ddd-0fda-42b0-accf-f74fb1d9d4f9.png'
  for (const mode of ['verified', 'structured', 'other-artwork', 'other-category', 'other-reporting', 'absent', 'navigation', 'duplicate']) {
    const id = mode === 'other-category' ? psUnder15 : under20
    const view = psDefaultView(mode === 'structured' ? 'Replacement Sale' : 'Deals')
    view.data.emsDefaultViewRetrieve.reportingName = mode === 'other-reporting' ? 'AM_GAMES_UNDER_15' : 'AM_GAMES_UNDER_20'
    const candidate = psDealsCampaign({ categoryId: id, label: 'Deals',
      artwork: mode === 'other-artwork' ? 'https://image.api.playstation.com/replacement.png' : artwork,
      action: '[CRO]_1007_GAMES_UNDER_20_20_2000_(GLOBAL)_-_WEB_TD_S26' })
    if (mode === 'navigation') candidate.reportingName = 'DEALSLINKS'
    const fixture = psFixtureFetch({ dealsViews: mode === 'absent' ? undefined :
      [psDealsNavigation(), candidate, ...(mode === 'duplicate' ? [candidate] : [])], defaultViews: { [id]: view } })
    const result = await runPlayStationStoreAdapter({ now: new Date('2026-10-12T18:00:00Z'), fetch: fixture.fetch })
    const publish = ['verified', 'structured', 'duplicate'].includes(mode)
    assert.equal(result.campaigns.length, publish ? 1 : 0, mode)
    assert.deepEqual(result.explicitlyEndedSourceUids, [], mode)
    if (publish) {
      assert.equal(result.campaigns[0].name, mode === 'structured' ? 'Replacement Sale' : 'Games Under $20')
      assert.equal(result.campaigns[0].sourceUid, psCategoryUrl(under20))
      assert.equal(result.campaigns[0].ends, undefined, 'ENDS 10/21 pixels cannot invent a year or instant')
      assert.equal(result.campaigns[0].starts, undefined)
    } else if (!['absent', 'navigation'].includes(mode)) {
      assert.ok(result.diagnostics.some(d => d.code === 'PLAYSTATION_CURRENT_IDENTITY_UNRESOLVED'))
    }
    assert.equal(fixture.calls.some(c => c.href.includes('categoryGridRetrieve')), false, 'no product discovery')
  }
})

test('PlayStation complementary Blog failure is observable without removing valid Store campaigns', async () => {
  const fixture = psFixtureFetch({ dealsViews: [psDealsCampaign()], intercept: async href => {
    if (href === psBlogUrl) return new Response('', { status: 503 })
  } })
  const result = await runPlayStationStoreAdapter({ now: new Date('2026-10-12T18:00:00Z'), fetch: fixture.fetch })
  assert.equal(result.campaigns.length, 1)
  assert.equal(result.coverage, 'partial')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.deepEqual(result.diagnostics, [{ code: 'PLAYSTATION_BLOG_DISCOVERY_FAILED', sourceUrl: psBlogUrl }])
})

test('PlayStation valid absence is scoped to intact EMS surfaces, not partial arrays or commercial discounts', async () => {
  const player = '52e149ff-ec0d-4492-8fd9-a7df289f0ec9'
  for (const [oldId, name] of [['56f636cb-c476-40b8-9ffd-b17f3f5cf5ad', 'Autumn Adventures'], [psUnder15, 'Games Under $15']]) {
    for (const mode of ['absent', 'discount', 'observed-placeholder', 'observed-concept', 'reappeared', 'unknown-node', 'missing-link', 'missing-hero', 'linked-but-unresolved', 'upcoming', 'dated', 'foreign', 'failed']) {
      const current = psDealsCampaign({ categoryId: player, label: "Player's Choice" })
      const known = { campaignKey: 'known', sourceUid: psCategoryUrl(oldId), officialUrl: psCategoryUrl(oldId),
        sourceUrl: 'https://store.playstation.com/en-us/pages/deals', name, state: 'live' }
      const dealsViews = [current]
      if (mode === 'observed-placeholder') dealsViews.push({ __typename: 'EMSView', purpose: null, reportingName: null, components: [] })
      if (mode === 'unknown-node') current.components.push({ __typename: 'NewComponent' })
      if (mode === 'missing-link') {
        delete current.components[0].link
        dealsViews.push(psDealsCampaign({ categoryId: '3e5a4aeb-33af-442a-ab10-61d946d3b33c', label: 'Games Under $20' }))
      }
      if (mode === 'reappeared') dealsViews.push(psDealsCampaign({ categoryId: oldId, label: name }))
      if (mode === 'linked-but-unresolved') dealsViews.push(psDealsCampaign({ categoryId: oldId, label: 'Deals' }))
      if (mode === 'upcoming') known.state = 'upcoming'
      if (mode === 'dated') known.endsOn = '2026-10-21'
      if (mode === 'foreign') known.sourceUrl = 'https://store.playstation.com/en-gb/pages/deals'
      const latestViews = mode === 'missing-hero' ? [psLatestNavigation()] : [psHero({ categoryId: player, title: "Player's Choice" })]
      if (mode === 'observed-concept') latestViews.push(psView({ purpose: 'COLLECTION', reportingName: 'LATESTWHATSHOT',
        components: [{ __typename: 'EMSImageComponent', link: { type: 'CONCEPT', target: '10017332' } }] }))
      const fixture = psFixtureFetch({ dealsViews, latestViews,
        defaultViews: { [oldId]: psDefaultView('Deals') }, intercept: async href => {
          const u = new URL(href)
          if (mode === 'failed' && u.searchParams.get('operationName') === 'getExperience') return new Response('', { status: 503 })
          if (u.searchParams.get('operationName') !== 'categoryGridRetrieve') return
          if (mode !== 'discount') return new Response('', { status: 503 })
          const grid = psGrid(oldId, 0, 1); grid.data.categoryGridRetrieve.products[0].price = psReduced()
          return Response.json(grid)
        } })
      const run = () => runPlayStationStoreAdapter({ now: new Date('2026-10-12T18:00:00Z'), fetch: fixture.fetch, knownCampaigns: [known] })
      if (mode === 'failed') { await assert.rejects(run); continue }
      const result = await run()
      assert.deepEqual(result.explicitlyEndedSourceUids, [])
      if (['reappeared', 'upcoming', 'dated', 'foreign'].includes(mode)) assert.deepEqual(result.absenceChecks, [], mode)
      else assert.equal(result.absenceChecks[0].outcome, ['absent', 'discount', 'observed-placeholder', 'observed-concept'].includes(mode) ? 'absent' : 'inconclusive', mode)
      if (mode === 'reappeared') assert.ok(result.campaigns.some(c => c.sourceUid === known.sourceUid))
    }
  }
})

test('PlayStation uses the exact official persisted GET contract, correlates Deals with Latest, and prefers Deals artwork', async () => {
  const dealsArtwork = 'https://image.api.playstation.com/deals-gamescom.jpg'
  const latestArtwork = 'https://image.api.playstation.com/latest-gamescom.jpg'
  const fixture = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'gamescom',
        label: 'Promotion',
        artwork: dealsArtwork,
        action: '0826_GAMESCOM_WEB_TOP_DEALS_PROMO',
      }),
      psDealsNavigation(),
    ],
    latestViews: [
      psHero({ categoryId: 'gamescom', artwork: latestArtwork }),
      psLatestNavigation(),
    ],
  })
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: fixture.fetch,
  })

  const operations = fixture.calls.filter(({ href }) =>
    href.startsWith(`${psGraphqlUrl}?`)
  )
  assert.equal(operations.length, 2)
  assert.deepEqual(
    operations.map(({ href }) => {
      const url = new URL(href)
      return JSON.parse(url.searchParams.get('variables')).alias
    }).sort(),
    ['deals', 'latest']
  )
  for (const { href, init } of operations) {
    const url = new URL(href)
    const headers = new Headers(init.headers)
    assert.equal(init.method, 'GET')
    assert.equal(init.body, undefined)
    assert.equal(url.searchParams.get('operationName'), 'getExperience')
    assert.deepEqual(JSON.parse(url.searchParams.get('extensions')), {
      persistedQuery: { version: 1, sha256Hash: psExperienceHash },
    })
    assert.equal(headers.get('accept'), 'application/json')
    assert.equal(headers.get('content-type'), 'application/json')
    assert.equal(headers.get('accept-language'), 'en-US')
    assert.equal(headers.get('x-apollo-operation-name'), 'getExperience')
    assert.equal(headers.get('apollo-require-preflight'), 'true')
    assert.equal(headers.get('x-psn-store-locale-override'), 'en-us')
  }
  assert.equal(result.coverage, 'partial')
  assert.equal(result.sourceUrl, 'https://store.playstation.com/en-us/pages/deals')
  assert.deepEqual(result.sourceUrls, [
    'https://store.playstation.com/en-us/pages/deals',
    psGraphqlUrl,
    'https://store.playstation.com/en-us/pages/latest',
    psBlogUrl,
  ])
  assert.deepEqual(result.campaigns, [
    {
      sourceUid: psCategoryUrl('gamescom'),
      name: 'Gamescom',
      storeSlug: 'playstation-store',
      state: 'live',
      lifecycleBasis: 'official-source',
      officialUrl: psCategoryUrl('gamescom'),
      sourceUrl: 'https://store.playstation.com/en-us/pages/deals',
      artworkUrl: dealsArtwork,
    },
  ])
})

test('PlayStation validates GraphQL errors, malformed EMS and blocked HTTP responses', async () => {
  const graphqlErrors = psFixtureFetch({
    intercept: (href) =>
      href.includes('alias%22%3A%22deals')
        ? Response.json({ errors: [{ message: 'PersistedQueryNotFound' }] })
        : undefined,
  })
  await assert.rejects(
    runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: graphqlErrors.fetch,
    }),
    (error) =>
      error.code === 'OFFICIAL_STORE_CONTRACT_UNAVAILABLE' && !error.blocked
  )

  const malformed = psFixtureFetch({
    intercept: (href) =>
      href.includes('alias%22%3A%22deals')
        ? Response.json({ data: { emsExperienceRetrieve: { views: [] } } })
        : undefined,
  })
  await assert.rejects(
    runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: malformed.fetch,
    }),
    (error) =>
      error.code === 'OFFICIAL_STORE_CONTRACT_UNAVAILABLE' && !error.blocked
  )

  const blocked = psFixtureFetch({
    intercept: (href) =>
      href.startsWith(psGraphqlUrl)
        ? new Response('Forbidden', { status: 403 })
        : undefined,
  })
  await assert.rejects(
    runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: blocked.fetch,
    }),
    (error) => error.code === 'HTTP_403' && error.blocked
  )
})

test('PlayStation distinguishes a valid zero-campaign surface from a broken discovery contract', async () => {
  const valid = psFixtureFetch()
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: valid.fetch,
  })
  assert.deepEqual(result.campaigns, [])

  const broken = psFixtureFetch({
    intercept: (href) => {
      const url = new URL(href)
      if (url.searchParams.get('operationName') !== 'getExperience') return undefined
      const { alias } = JSON.parse(url.searchParams.get('variables'))
      if (alias !== 'deals') return undefined
      const response = psExperience('deals', [psDealsNavigation()])
      response.data.emsExperienceRetrieve.views[0].reportingName = 'UNKNOWN'
      return Response.json(response)
    },
  })
  await assert.rejects(
    runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: broken.fetch,
    }),
    (error) => error.code === 'OFFICIAL_STORE_CONTRACT_UNAVAILABLE'
  )

  const unrelatedDeals = psFixtureFetch({
    dealsViews: [
      psView({
        purpose: 'HERO',
        reportingName: 'DEALSFEAT',
        components: [
          {
            __typename: 'EMSImageComponent',
            altText: 'PlayStation Visa Credit Card',
            link: {
              __typename: 'EMSLink',
              target: 'https://www.playstation.com/en-us/playstation-credit-card/',
              type: 'URI',
            },
            telemetryData: { interactAction: 'CREDIT_CARD_OTHER' },
          },
        ],
      }),
    ],
  })
  await assert.rejects(
    runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: unrelatedDeals.fetch,
    }),
    (error) =>
      error.code === 'OFFICIAL_STORE_CONTRACT_UNAVAILABLE' && !error.blocked
  )

  const wrongRegion = psFixtureFetch({
    dealsViews: [
      psView({
        purpose: 'COLLECTION',
        reportingName: 'DEALS_SIEE_EN_GB',
        components: [{ __typename: 'EMSTextComponent', text: 'Deals' }],
      }),
    ],
  })
  await assert.rejects(
    runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: wrongRegion.fetch,
    }),
    (error) => error.code === 'OFFICIAL_STORE_CONTRACT_UNAVAILABLE'
  )
})

test('PlayStation excludes permanent navigation, non-Sales and product-level EMS links', async () => {
  const excluded = [
    'All Deals',
    'Free To Play',
    'PlayStation Plus',
    'Add-ons by Game',
    'PlayStation Visa Credit Card',
    'Hardware Sale',
    'Controller Promotion',
    'Merch Sale',
  ]
  for (const label of excluded) {
    const fixture = psFixtureFetch({
      dealsViews: [psDealsCampaign({ label }), psDealsNavigation()],
    })
    const result = await runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: fixture.fetch,
    })
    assert.deepEqual(result.campaigns, [], label)
  }

  const concept = psFixtureFetch({
    latestViews: [
      psHero({
        categoryId: 'UP0000-PRODUCT-ID',
        title: 'Individual Game Sale',
        linkType: 'CONCEPT',
      }),
      psLatestNavigation(),
    ],
  })
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: concept.fetch,
  })
  assert.deepEqual(result.campaigns, [])
  assert.equal(
    concept.calls.some(({ href }) =>
      /(?:\/product\/|\/concept\/|\/catalog\/|category.?grid)/i.test(href)
    ),
    false
  )
})

test('PlayStation separates permanent navigation from mixed digital-game campaigns', async () => {
  const blackFriday = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'black-friday',
        label: 'Black Friday Sale - save on games, consoles and accessories',
        action: 'BLACK_FRIDAY_PROMO',
      }),
      psDealsNavigation(),
    ],
  })
  const blackFridayResult = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: blackFriday.fetch,
  })
  assert.deepEqual(blackFridayResult.campaigns.map(({ name }) => name), [
    'Black Friday Sale - save on games, consoles and accessories',
  ])

  const doubleDiscounts = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'double-discounts',
        label: 'PlayStation Plus Double Discounts Sale',
        description: 'Save on select games and titles with campaign discounts.',
        action: 'PS_PLUS_DOUBLE_DISCOUNTS_PROMO',
      }),
      psDealsNavigation(),
    ],
  })
  const doubleDiscountsResult = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: doubleDiscounts.fetch,
  })
  assert.deepEqual(doubleDiscountsResult.campaigns.map(({ name }) => name), [
    'PlayStation Plus Double Discounts Sale',
  ])
})

test('PlayStation accepts a campaign-level themed promotion but omits an ambiguous internal identity', async () => {
  const publisher = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'publisher-week',
        label: 'Publisher Spotlight',
        action: 'PUBLISHER_WEEK_PROMO',
      }),
      psDealsNavigation(),
    ],
  })
  const published = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: publisher.fetch,
  })
  assert.deepEqual(published.campaigns.map(({ name }) => name), [
    'Publisher Spotlight',
  ])

  const ambiguous = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'ambiguous',
        label: 'Promotion',
        action: 'INTERNAL_FRANCHISE_PROMO',
      }),
      psDealsNavigation(),
    ],
    defaultViews: { ambiguous: psDefaultView('Promotion') },
  })
  const omitted = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: ambiguous.fetch,
  })
  assert.deepEqual(omitted.campaigns, [])
  const defaultCall = ambiguous.calls.find(({ href }) =>
    href.includes('operationName=getDefaultView')
  )
  assert.ok(defaultCall)
  const defaultUrl = new URL(defaultCall.href)
  assert.deepEqual(JSON.parse(defaultUrl.searchParams.get('extensions')), {
    persistedQuery: { version: 1, sha256Hash: psDefaultViewHash },
  })
  assert.deepEqual(JSON.parse(defaultUrl.searchParams.get('variables')), {
    categoryId: 'ambiguous',
    experienceId: 'experience-us',
    localizedKeyId: 'cat.gma.ambiguous',
  })

  const defaultNamed = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'default-named',
        label: 'Promotion',
        action: 'THEMED_PROMO',
      }),
      psDealsNavigation(),
    ],
    defaultViews: {
      'default-named': psDefaultView('Franchise Festival'),
    },
  })
  const named = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: defaultNamed.fetch,
  })
  assert.deepEqual(named.campaigns.map(({ name }) => name), [
    'Franchise Festival',
  ])
})

test('PlayStation applies conservative exact lifecycle rules without reviving history', async () => {
  async function detect(description, now = '2026-09-05T00:00:00Z') {
    const fixture = psFixtureFetch({
      latestViews: [
        psHero({
          categoryId: 'timed-sale',
          title: 'Timed Sale',
          description,
          cta: null,
        }),
        psLatestNavigation(),
      ],
    })
    return runPlayStationStoreAdapter({ now: new Date(now), fetch: fixture.fetch })
  }

  const exact = await detect(
    'The sale starts September 1, 2026 at 10:00 AM UTC and ends September 10, 2026 at 1:00 PM UTC.'
  )
  assert.deepEqual(exact.campaigns[0], {
    sourceUid: psCategoryUrl('timed-sale'),
    name: 'Timed Sale',
    storeSlug: 'playstation-store',
    state: 'live',
    lifecycleBasis: 'exact-time',
    starts: { precision: 'datetime', value: '2026-09-01T10:00:00+00:00' },
    ends: { precision: 'datetime', value: '2026-09-10T13:00:00+00:00' },
    officialUrl: psCategoryUrl('timed-sale'),
    sourceUrl: 'https://store.playstation.com/en-us/pages/latest',
    artworkUrl: 'https://image.api.playstation.com/gamescom.jpg',
  })

  const dateOnlyFixture = psFixtureFetch({
    latestViews: [
      psHero({
        categoryId: 'calendar-sale',
        title: 'Calendar Sale',
        description: 'The sale runs August 31 through September 10, 2026.',
      }),
      psLatestNavigation(),
    ],
  })
  const dateOnly = await runPlayStationStoreAdapter({
    now: new Date('2026-09-05T00:00:00Z'),
    fetch: dateOnlyFixture.fetch,
  })
  assert.deepEqual(dateOnly.campaigns[0].starts, {
    precision: 'date',
    value: '2026-08-31',
  })
  assert.deepEqual(dateOnly.campaigns[0].ends, {
    precision: 'date',
    value: '2026-09-10',
  })
  assert.equal(dateOnly.campaigns[0].lifecycleBasis, 'official-source')

  const futureDateOnlyFixture = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'future-calendar-sale',
        label: 'Future Calendar Sale',
        description: 'The sale runs September 10 through September 20, 2026.',
      }),
      psDealsNavigation(),
    ],
  })
  const futureDateOnly = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T12:00:00Z'),
    fetch: futureDateOnlyFixture.fetch,
  })
  assert.equal(futureDateOnly.campaigns[0].state, 'upcoming')
  assert.deepEqual(futureDateOnly.campaigns[0].starts, {
    precision: 'date',
    value: '2026-09-10',
  })
  assert.deepEqual(futureDateOnly.campaigns[0].ends, {
    precision: 'date',
    value: '2026-09-20',
  })

  assert.deepEqual(
    (
      await detect('The sale ends September 10, 2026 at 1:00 PM UTC.')
    ).campaigns,
    []
  )
  assert.equal(
    (
      await detect(
        'The sale starts September 10, 2026 at 1:00 PM UTC.',
        '2026-09-05T00:00:00Z'
      )
    ).campaigns[0].state,
    'upcoming'
  )
  assert.deepEqual(
    (
      await detect(
        'The sale starts September 1, 2026 at 10:00 AM UTC.',
        '2026-09-05T00:00:00Z'
      )
    ).campaigns,
    []
  )
  assert.deepEqual(
    (
      await detect(
        'The sale starts July 1, 2026 at 10:00 AM UTC and ends July 10, 2026 at 1:00 PM UTC. The sale is live now.'
      )
    ).campaigns,
    []
  )
})

test('PlayStation Blog adds only qualifying upcoming campaigns and deduplicates Store categories', async () => {
  const validArticle =
    'https://blog.playstation.com/2026/08/31/holiday-sale-coming-soon/'
  const singleGameArticle =
    'https://blog.playstation.com/2026/08/31/individual-game-sale/'
  const sharedCategory = 'holiday-sale'
  const fixture = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: sharedCategory,
        label: 'Holiday Sale',
        action: 'HOLIDAY_SALE_PROMO',
      }),
      psDealsNavigation(),
    ],
    blogHtml: `
      <a href="${validArticle}">Holiday Sale coming soon</a>
      <a href="${singleGameArticle}">Individual Game Sale</a>
    `,
    blogArticles: {
      [validArticle]: `
        <meta property="og:title" content="Holiday Sale">
        <meta property="og:image" content="https://blog.playstation.com/holiday.jpg">
        <p>The PlayStation Store Holiday Sale is live now with games and discounts.</p>
        <a href="${psCategoryUrl(sharedCategory)}">Shop the sale</a>
      `,
      [singleGameArticle]: `
        <meta property="og:title" content="Individual Game Sale">
        <p>This PlayStation Store single-game discount is coming soon.</p>
      `,
    },
  })
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: fixture.fetch,
  })
  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].sourceUid, psCategoryUrl(sharedCategory))
  assert.equal(result.campaigns[0].state, 'live')

  const upcomingFixture = psFixtureFetch({
    blogHtml: `<a href="${validArticle}">Holiday Sale coming soon</a>`,
    blogArticles: {
      [validArticle]: `
        <meta property="og:title" content="Holiday Sale">
        <meta property="og:image" content="https://blog.playstation.com/holiday.jpg">
        <p>The PlayStation Store Holiday Sale starts September 2, 2026 at 10:00 AM UTC with games and discounts.</p>
      `,
    },
  })
  const upcoming = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: upcomingFixture.fetch,
  })
  assert.deepEqual(
    upcoming.campaigns.map(({ name, state, starts, artworkUrl }) => ({
      name,
      state,
      starts,
      artworkUrl,
    })),
    [
      {
        name: 'Holiday Sale',
        state: 'upcoming',
        starts: {
          precision: 'datetime',
          value: '2026-09-02T10:00:00+00:00',
        },
        artworkUrl: 'https://blog.playstation.com/holiday.jpg',
      },
    ]
  )
})

test('PlayStation Blog campaign-page links deduplicate one exact Store public name', async () => {
  const categoryUrl = psCategoryUrl('summer-category')
  const pageUrls = [
    'https://store.playstation.com/en-us/pages/SummerSale2026',
    'https://store.playstation.com/pages/SummerSale2026',
  ]

  for (const [index, pageUrl] of pageUrls.entries()) {
    const article = `https://blog.playstation.com/2026/08/31/summer-sale-page-${index}/`
    const fixture = psFixtureFetch({
      dealsViews: [
        psDealsCampaign({
          categoryId: 'summer-category',
          label: 'Summer Sale 2026',
          action: 'SUMMER_SALE_2026_PROMO',
        }),
        psDealsNavigation(),
      ],
      blogHtml: `<a href="${article}">Summer Sale 2026</a>`,
      blogArticles: {
        [article]: `
          <meta property="og:title" content="Summer Sale 2026">
          <article class="post-single">
            <p>The Summer Sale 2026 promotion is live now with select games and titles.</p>
            <a href="${pageUrl}">Shop the campaign</a>
          </article>
        `,
      },
    })
    const result = await runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: fixture.fetch,
    })

    assert.equal(result.campaigns.length, 1, pageUrl)
    assert.equal(result.campaigns[0].sourceUid, categoryUrl, pageUrl)
    assert.equal(result.campaigns[0].officialUrl, categoryUrl, pageUrl)
    assert.equal(
      fixture.calls.some(({ href }) =>
        /(?:\/product\/|\/concept\/|\/catalog\/|category.?grid)/i.test(href)
      ),
      false,
      pageUrl
    )
  }

  const conflictingArticle =
    'https://blog.playstation.com/2026/08/31/summer-sale-conflicting-state/'
  const conflicting = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'summer-category',
        label: 'Summer Sale 2026',
        action: 'SUMMER_SALE_2026_PROMO',
      }),
      psDealsNavigation(),
    ],
    blogHtml: `<a href="${conflictingArticle}">Summer Sale 2026</a>`,
    blogArticles: {
      [conflictingArticle]: `
        <meta property="og:title" content="Summer Sale 2026">
        <article class="post-single">
          <p>The Summer Sale 2026 promotion starts September 10, 2026 at 10 AM UTC with select games and titles.</p>
          <a href="${pageUrls[0]}">Shop the campaign</a>
        </article>
      `,
    },
  })
  const conflictingResult = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: conflicting.fetch,
  })
  assert.equal(conflictingResult.campaigns.length, 1)
  assert.equal(conflictingResult.campaigns[0].sourceUid, categoryUrl)
  assert.equal(conflictingResult.campaigns[0].state, 'live')
  assert.equal(conflictingResult.campaigns[0].starts, undefined)
})

test('PlayStation Blog campaign-page name fallback rejects year mismatches and ambiguous Store names', async () => {
  const wrongYearArticle =
    'https://blog.playstation.com/2026/08/31/summer-sale-2025-page/'
  const wrongYear = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'summer-2026',
        label: 'Summer Sale 2026',
        action: 'SUMMER_2026_PROMO',
      }),
      psDealsNavigation(),
    ],
    blogHtml: `<a href="${wrongYearArticle}">Summer Sale 2025</a>`,
    blogArticles: {
      [wrongYearArticle]: `
        <meta property="og:title" content="Summer Sale 2025">
        <article class="post-single">
          <p>The Summer Sale 2025 promotion is live now with select games and titles.</p>
          <a href="https://store.playstation.com/en-us/pages/SummerSale2025">Shop the campaign</a>
        </article>
      `,
    },
  })
  const wrongYearResult = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: wrongYear.fetch,
  })
  assert.equal(wrongYearResult.campaigns.length, 2)
  assert.deepEqual(
    wrongYearResult.campaigns.map(({ sourceUid }) => sourceUid),
    [psCategoryUrl('summer-2026'), wrongYearArticle]
  )

  const ambiguousArticle =
    'https://blog.playstation.com/2026/08/31/shared-summer-sale-page/'
  const ambiguous = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'shared-summer-a',
        label: 'Shared Summer Sale',
        action: 'SHARED_SUMMER_A_PROMO',
      }),
      psDealsCampaign({
        categoryId: 'shared-summer-b',
        label: 'Shared Summer Sale',
        action: 'SHARED_SUMMER_B_PROMO',
      }),
      psDealsNavigation(),
    ],
    blogHtml: `<a href="${ambiguousArticle}">Shared Summer Sale</a>`,
    blogArticles: {
      [ambiguousArticle]: `
        <meta property="og:title" content="Shared Summer Sale">
        <article class="post-single">
          <p>The Shared Summer Sale is live now with select games and titles.</p>
          <a href="https://store.playstation.com/en-us/pages/SharedSummerSale">Shop the campaign</a>
        </article>
      `,
    },
  })
  const ambiguousResult = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: ambiguous.fetch,
  })
  assert.equal(ambiguousResult.campaigns.length, 3)
  assert.equal(
    ambiguousResult.campaigns.some(({ sourceUid }) => sourceUid === ambiguousArticle),
    true
  )
})

test('PlayStation Blog name fallback requires a non-navigation Store campaign-page link', async () => {
  const standaloneArticle =
    'https://blog.playstation.com/2026/08/31/autumn-festival-blog-only/'
  const standalone = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'autumn-store',
        label: 'Autumn Festival',
        action: 'AUTUMN_FESTIVAL_PROMO',
      }),
      psDealsNavigation(),
    ],
    blogHtml: `<a href="${standaloneArticle}">Autumn Festival</a>`,
    blogArticles: {
      [standaloneArticle]: `
        <meta property="og:title" content="Autumn Festival">
        <article class="post-single">
          <p>The PlayStation Store Autumn Festival promotion is live now with select games and titles.</p>
        </article>
      `,
    },
  })
  const standaloneResult = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: standalone.fetch,
  })
  assert.equal(standaloneResult.campaigns.length, 2)
  assert.equal(
    standaloneResult.campaigns.some(({ sourceUid }) => sourceUid === standaloneArticle),
    true
  )

  for (const slug of ['latest', 'deals', 'collections']) {
    const article = `https://blog.playstation.com/2026/08/31/generic-${slug}-page/`
    const generic = psFixtureFetch({
      blogHtml: `<a href="${article}">Generic Page Sale</a>`,
      blogArticles: {
        [article]: `
          <meta property="og:title" content="Generic Page Sale">
          <article class="post-single">
            <p>The Generic Page Sale is live now with select games and titles.</p>
            <a href="https://store.playstation.com/en-us/pages/${slug}">Shop now</a>
          </article>
        `,
      },
    })
    const genericResult = await runPlayStationStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: generic.fetch,
    })
    assert.deepEqual(genericResult.campaigns, [], slug)
  }
})

test('PlayStation Blog discovers dated articles before strict campaign-level classification', async () => {
  const daysOfPlay =
    'https://blog.playstation.com/2026/08/31/days-of-play-2026/'
  const astroBot =
    'https://blog.playstation.com/2026/08/31/astro-bot-sale/'
  const doubleDiscounts =
    'https://blog.playstation.com/2026/08/31/playstation-plus-double-discounts/'
  const monthlyGames =
    'https://blog.playstation.com/2026/08/31/ps-plus-monthly-games/'
  const blackFriday =
    'https://blog.playstation.com/2026/08/31/black-friday-2026/'
  const ambiguous =
    'https://blog.playstation.com/2026/08/31/ambiguous-promotion/'
  const fixture = psFixtureFetch({
    blogHtml: `
      <a href="${daysOfPlay}">Days of Play 2026</a>
      <a href="${astroBot}">Astro Bot Sale</a>
      <a href="${doubleDiscounts}">PlayStation Plus Double Discounts</a>
      <a href="${monthlyGames}">PS Plus Monthly Games</a>
      <a href="${blackFriday}">Black Friday 2026</a>
      <a href="${ambiguous}">Official promotion</a>
    `,
    blogArticles: {
      [daysOfPlay]: `
        <meta property="og:title" content="Days of Play 2026">
        <p>The Days of Play 2026 PlayStation Store promotion is coming soon with select games and titles.</p>
      `,
      [astroBot]: `
        <meta property="og:title" content="Astro Bot Sale">
        <p>PlayStation Store offers Astro Bot at 30% off.</p>
      `,
      [doubleDiscounts]: `
        <meta property="og:title" content="PlayStation Plus Double Discounts">
        <p>The PlayStation Plus Double Discounts PlayStation Store promotion is live now with multiple games discounted.</p>
      `,
      [monthlyGames]: `
        <meta property="og:title" content="PS Plus Monthly Games">
        <p>The PlayStation Store PS Plus Monthly Games are available now.</p>
      `,
      [blackFriday]: `
        <meta property="og:title" content="Black Friday 2026">
        <p>The Black Friday 2026 PlayStation Store promotion is live now with select games discounted, alongside consoles and accessories.</p>
      `,
      [ambiguous]: `
        <meta property="og:title" content="Promotion">
        <p>The PlayStation Store promotion is live now with select games discounted.</p>
      `,
    },
  })
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: fixture.fetch,
  })

  assert.deepEqual(
    result.campaigns.map(({ name, state }) => ({ name, state })),
    [
      { name: 'Days of Play 2026', state: 'upcoming' },
      { name: 'PlayStation Plus Double Discounts', state: 'live' },
      { name: 'Black Friday 2026', state: 'live' },
    ]
  )
  assert.equal(
    fixture.calls.filter(({ href }) => href.startsWith('https://blog.playstation.com/2026/')).length,
    6
  )
})

test('PlayStation Blog accepts list breadth only when the list is introduced as campaign games', async () => {
  const singleGame =
    'https://blog.playstation.com/2026/08/31/astro-bot-editions-sale/'
  const publisher =
    'https://blog.playstation.com/2026/08/31/publisher-sale-games/'
  const oneGame =
    'https://blog.playstation.com/2026/08/31/publisher-sale-one-game/'
  const editorial =
    'https://blog.playstation.com/2026/08/31/editorial-sale-bullets/'
  const fixture = psFixtureFetch({
    blogHtml: `
      <a href="${singleGame}">Astro Bot Sale</a>
      <a href="${publisher}">Publisher Sale</a>
      <a href="${oneGame}">One Game Sale</a>
      <a href="${editorial}">Editorial Sale</a>
    `,
    blogArticles: {
      [singleGame]: `
        <meta property="og:title" content="Astro Bot Sale">
        <article class="post-single">
          <p>The Astro Bot Sale is live now on PlayStation Store with Astro Bot at 30% off.</p>
          <ul>
            <li>Standard Edition</li>
            <li>Digital Deluxe Edition</li>
            <li>Bonus Content</li>
          </ul>
        </article>
        <footer>
          <p>The sale includes the following games:</p>
          <ul><li>Nav Game A</li><li>Nav Game B</li><li>Nav Game C</li></ul>
        </footer>
      `,
      [publisher]: `
        <meta property="og:title" content="Publisher Sale">
        <article>
          <p>The PlayStation Store Publisher Sale is live now.</p>
          <p>The sale includes the following games:</p>
          <ul><li>Game A</li><li>Game B</li></ul>
        </article>
      `,
      [oneGame]: `
        <meta property="og:title" content="One Game Sale">
        <article>
          <p>The PlayStation Store One Game Sale is live now.</p>
          <p>The sale includes the following game:</p>
          <ul><li>Game A</li></ul>
        </article>
      `,
      [editorial]: `
        <meta property="og:title" content="Editorial Sale">
        <article>
          <p>The Editorial Sale is live now on PlayStation Store with Astro Bot at 30% off.</p>
          <p>Article highlights:</p>
          <ul>
            <li>Developer interview</li>
            <li>Accessibility features</li>
            <li>Launch trailer</li>
          </ul>
        </article>
      `,
    },
  })

  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: fixture.fetch,
  })

  assert.deepEqual(result.campaigns.map(({ name }) => name), ['Publisher Sale'])
})

test('PlayStation Blog timing ignores historical promotions and dates from other events', async () => {
  const article =
    'https://blog.playstation.com/2026/08/31/holiday-campaign-preview/'
  const fixture = psFixtureFetch({
    blogHtml: `<a href="${article}">Holiday campaign preview</a>`,
    blogArticles: {
      [article]: `
        <meta property="og:title" content="Holiday Sale">
        <p>The PlayStation Store Holiday Sale is coming soon with select games and titles.</p>
        <p>Last year's promotion ran July 1 through July 10, 2025.</p>
        <p>The Gamescom event begins September 5, 2026 at 10:00 AM UTC.</p>
      `,
    },
  })
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: fixture.fetch,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, 'Holiday Sale')
  assert.equal(result.campaigns[0].state, 'upcoming')
  assert.equal(result.campaigns[0].starts, undefined)
  assert.equal(result.campaigns[0].ends, undefined)
})

test('PlayStation Blog timing matches campaign names by words instead of weak substrings', async () => {
  const daysOfPlay =
    'https://blog.playstation.com/2026/08/31/days-of-play-timing/'
  const blackFriday =
    'https://blog.playstation.com/2026/08/31/black-friday-timing/'
  const fixture = psFixtureFetch({
    blogHtml: `
      <a href="${daysOfPlay}">Days of Play 2026</a>
      <a href="${blackFriday}">Black Friday 2026</a>
    `,
    blogArticles: {
      [daysOfPlay]: `
        <meta property="og:title" content="Days of Play 2026">
        <article class="post-single">
          <p>The PlayStation Store promotion includes select games and titles.</p>
          <p>Days of Play 2025 promotion starts June 1, 2025 at 10 AM UTC and ends June 12, 2025 at 10 AM UTC.</p>
          <p>The Summer Sale starts September 5, 2026 at 10 AM UTC and features new gameplay.</p>
          <p>Days of Play 2026 is coming soon.</p>
        </article>
      `,
      [blackFriday]: `
        <meta property="og:title" content="Black Friday 2026">
        <article class="post-single">
          <p>The PlayStation Store promotion includes select games and titles.</p>
          <p>Black Friday 2025 promotion starts November 20, 2025 at 10 AM UTC.</p>
          <p>The Friday gameplay event starts September 5, 2026 at 10 AM UTC.</p>
          <p>Black Friday 2026 is coming soon.</p>
        </article>
      `,
    },
  })

  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: fixture.fetch,
  })
  const byName = new Map(result.campaigns.map((entry) => [entry.name, entry]))

  assert.equal(byName.get('Days of Play 2026').state, 'upcoming')
  assert.equal(byName.get('Days of Play 2026').starts, undefined)
  assert.equal(byName.get('Black Friday 2026').state, 'upcoming')
  assert.equal(byName.get('Black Friday 2026').starts, undefined)

  const exactDaysOfPlay =
    'https://blog.playstation.com/2026/08/31/days-of-play-exact-timing/'
  const exactFixture = psFixtureFetch({
    blogHtml: `<a href="${exactDaysOfPlay}">Days of Play 2026</a>`,
    blogArticles: {
      [exactDaysOfPlay]: `
        <meta property="og:title" content="Days of Play 2026">
        <article class="post-single">
          <p>The PlayStation Store promotion includes select games and titles.</p>
          <p>The Days of Play 2026 promotion starts September 10, 2026 at 10 AM UTC.</p>
        </article>
      `,
    },
  })
  const exactResult = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: exactFixture.fetch,
  })
  assert.deepEqual(exactResult.campaigns[0].starts, {
    precision: 'datetime',
    value: '2026-09-10T10:00:00+00:00',
  })
})

test('PlayStation Store timing remains authoritative while Blog only enriches compatible fields', async () => {
  const exactArticle =
    'https://blog.playstation.com/2026/09/05/exact-merge-sale/'
  const exactFixture = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'exact-merge',
        label: 'Exact Merge Sale',
        description:
          'The Exact Merge Sale starts September 1, 2026 at 10:00 AM UTC and ends September 10, 2026 at 1:00 PM UTC.',
      }),
      psDealsNavigation(),
    ],
    blogHtml: `<a href="${exactArticle}">Exact Merge Sale</a>`,
    blogArticles: {
      [exactArticle]: `
        <meta property="og:title" content="Exact Merge Sale">
        <p>The PlayStation Store Exact Merge Sale is live now with select games and titles.</p>
        <p>The Exact Merge Sale ends September 9, 2026 at 5:00 PM UTC.</p>
        <a href="${psCategoryUrl('exact-merge')}">Shop the sale</a>
      `,
    },
  })
  const exact = await runPlayStationStoreAdapter({
    now: new Date('2026-09-05T00:00:00Z'),
    fetch: exactFixture.fetch,
  })
  assert.deepEqual(exact.campaigns[0].starts, {
    precision: 'datetime',
    value: '2026-09-01T10:00:00+00:00',
  })
  assert.deepEqual(exact.campaigns[0].ends, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
  assert.equal(exact.campaigns[0].lifecycleBasis, 'exact-time')

  const endOnlyArticle =
    'https://blog.playstation.com/2026/09/05/end-only-merge-sale/'
  const endOnlyFixture = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'end-only-merge',
        label: 'End Only Merge Sale',
      }),
      psDealsNavigation(),
    ],
    blogHtml: `<a href="${endOnlyArticle}">End Only Merge Sale</a>`,
    blogArticles: {
      [endOnlyArticle]: `
        <meta property="og:title" content="End Only Merge Sale">
        <p>The PlayStation Store End Only Merge Sale is live now with select games and titles.</p>
        <p>The End Only Merge Sale ends September 10, 2026 at 1:00 PM UTC.</p>
        <a href="${psCategoryUrl('end-only-merge')}">Shop the sale</a>
      `,
    },
  })
  const endOnly = await runPlayStationStoreAdapter({
    now: new Date('2026-09-05T00:00:00Z'),
    fetch: endOnlyFixture.fetch,
  })
  assert.equal(endOnly.campaigns[0].starts, undefined)
  assert.deepEqual(endOnly.campaigns[0].ends, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
  assert.equal(endOnly.campaigns[0].lifecycleBasis, 'official-source')

  const dateArticle =
    'https://blog.playstation.com/2026/08/31/date-merge-sale/'
  const dateFixture = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({
        categoryId: 'date-merge',
        label: 'Date Merge Sale',
        description:
          'The Date Merge Sale starts September 10, 2026 at 1:00 PM UTC.',
      }),
      psDealsNavigation(),
    ],
    blogHtml: `<a href="${dateArticle}">Date Merge Sale</a>`,
    blogArticles: {
      [dateArticle]: `
        <meta property="og:title" content="Date Merge Sale">
        <p>The PlayStation Store Date Merge Sale runs September 10 through September 20, 2026 with select games and titles.</p>
        <a href="${psCategoryUrl('date-merge')}">Shop the sale</a>
      `,
    },
  })
  const dateMerge = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: dateFixture.fetch,
  })
  assert.deepEqual(dateMerge.campaigns[0].starts, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
  assert.deepEqual(dateMerge.campaigns[0].ends, {
    precision: 'date',
    value: '2026-09-20',
  })
})

test('PlayStation partial absence and complementary Blog failure preserve known campaigns', async () => {
  const knownCategory = psCategoryUrl('known-sale')
  const knownCampaign = {
    campaignKey: 'playstation-known-sale',
    sourceUid: knownCategory,
    name: 'Known Sale',
    state: 'live',
    officialUrl: knownCategory,
    sourceUrl: 'https://store.playstation.com/en-us/pages/deals',
  }
  const fixture = psFixtureFetch({
    dealsViews: [
      psDealsCampaign({ categoryId: 'current-sale', label: 'Current Sale' }),
      psDealsNavigation(),
    ],
    intercept: (href) =>
      href === psBlogUrl ? new Response('Unavailable', { status: 503 }) : undefined,
  })
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [knownCampaign],
    fetch: fixture.fetch,
  })
  assert.deepEqual(result.campaigns.map(({ name }) => name), ['Current Sale'])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: result.coverage,
      activeCampaigns: [
        active({
          campaign_key: knownCampaign.campaignKey,
          source_uid: knownCampaign.sourceUid,
        }),
      ],
      detectedCampaigns: result.campaigns,
      explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
      now: new Date('2026-08-31T00:00:00Z'),
    }),
    []
  )
})

test('PlayStation can explicitly end a known campaign from its persisted exact end', async () => {
  const knownCategory = psCategoryUrl('finished-sale')
  const fixture = psFixtureFetch()
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [
      {
        campaignKey: 'playstation-finished-sale',
        sourceUid: knownCategory,
        name: 'Finished Sale',
        state: 'live',
        officialUrl: knownCategory,
        sourceUrl: 'https://store.playstation.com/en-us/pages/deals',
        endsAt: '2026-08-30T23:59:00Z',
      },
    ],
    fetch: fixture.fetch,
  })
  assert.deepEqual(result.explicitlyEndedSourceUids, [knownCategory])
  assert.equal(
    fixture.calls.some(({ href }) =>
      /(?:\/product\/|\/concept\/|\/catalog\/|category.?grid)/i.test(href)
    ),
    false
  )
})

test('PlayStation current detection overrides stale exact and historical Blog endings', async () => {
  const categoryId = 'current-wins'
  const categoryUrl = psCategoryUrl(categoryId)
  const knownCampaign = {
    campaignKey: 'playstation-current-wins',
    sourceUid: categoryUrl,
    name: 'Current Wins Sale',
    state: 'live',
    officialUrl: categoryUrl,
    sourceUrl: 'https://store.playstation.com/en-us/pages/deals',
  }
  const currentViews = [
    psDealsCampaign({
      categoryId,
      label: 'Current Wins Sale',
      action: 'CURRENT_WINS_PROMO',
    }),
    psDealsNavigation(),
  ]

  const staleExactFixture = psFixtureFetch({ dealsViews: currentViews })
  const staleExact = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [
      { ...knownCampaign, endsAt: '2026-08-30T23:59:00Z' },
    ],
    fetch: staleExactFixture.fetch,
  })
  assert.equal(staleExact.campaigns[0].sourceUid, categoryUrl)
  assert.equal(staleExact.campaigns[0].state, 'live')
  assert.deepEqual(staleExact.explicitlyEndedSourceUids, [])

  const historicArticle =
    'https://blog.playstation.com/2026/08/20/current-wins-sale-ended/'
  const historicBlogFixture = psFixtureFetch({
    dealsViews: currentViews,
    blogHtml: `<a href="${historicArticle}">Current Wins Sale</a>`,
    blogArticles: {
      [historicArticle]: `
        <meta property="og:title" content="Current Wins Sale">
        <article class="post-single">
          <p>The PlayStation Store Current Wins Sale includes select games and titles.</p>
          <p>The Current Wins Sale starts August 1, 2026 at 10 AM UTC and ends August 20, 2026 at 10 AM UTC.</p>
          <a href="${categoryUrl}">Shop the sale</a>
        </article>
      `,
    },
  })
  const historicBlog = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [knownCampaign],
    fetch: historicBlogFixture.fetch,
  })
  assert.equal(historicBlog.campaigns[0].sourceUid, categoryUrl)
  assert.equal(historicBlog.campaigns[0].state, 'live')
  assert.deepEqual(historicBlog.explicitlyEndedSourceUids, [])
})

test('PlayStation anchors known Blog endings to the persisted campaign identity', async () => {
  const otherEnded =
    'https://blog.playstation.com/2026/08/01/holiday-sale-continues/'
  const knownEnded =
    'https://blog.playstation.com/2026/08/02/holiday-sale-ended/'
  const referentEnded =
    'https://blog.playstation.com/2026/08/03/holiday-sale-referent-ended/'
  const failed =
    'https://blog.playstation.com/2026/08/04/holiday-sale-unavailable/'
  const fixture = psFixtureFetch({
    blogArticles: {
      [otherEnded]: `
        <meta property="og:title" content="Holiday Sale">
        <article class="post-single">
          <p>The Summer Sale has ended. Holiday Sale continues with select games.</p>
        </article>
      `,
      [knownEnded]: `
        <meta property="og:title" content="Holiday Sale">
        <article class="post-single"><p>The Holiday Sale has now ended.</p></article>
      `,
      [referentEnded]: `
        <meta property="og:title" content="Holiday Sale">
        <article class="post-single"><p>This sale has now ended.</p></article>
      `,
    },
    intercept: (href) =>
      href === failed ? new Response('Unavailable', { status: 503 }) : undefined,
  })
  const knownCampaigns = [otherEnded, knownEnded, referentEnded, failed].map(
    (articleUrl) => ({
      campaignKey: `playstation-${new URL(articleUrl).pathname.split('/').at(-2)}`,
      sourceUid: articleUrl,
      name: 'Holiday Sale',
      state: 'live',
      officialUrl: articleUrl,
      sourceUrl: articleUrl,
    })
  )
  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns,
    fetch: fixture.fetch,
  })
  assert.deepEqual(result.explicitlyEndedSourceUids, [
    knownEnded,
    referentEnded,
  ])
  for (const articleUrl of [otherEnded, knownEnded, referentEnded, failed]) {
    assert.equal(
      fixture.calls.filter(({ href }) => href === articleUrl).length,
      1,
      articleUrl
    )
  }
})

test('PlayStation known Blog endings require matching recurring-campaign years', async () => {
  const wrongYear =
    'https://blog.playstation.com/2026/08/05/days-of-play-wrong-year/'
  const wrongIdentityYear =
    'https://blog.playstation.com/2026/08/06/days-of-play-wrong-identity-year/'
  const matchingYear =
    'https://blog.playstation.com/2026/08/07/days-of-play-matching-year/'
  const fixture = psFixtureFetch({
    blogArticles: {
      [wrongYear]: `
        <meta property="og:title" content="Days of Play 2026">
        <article class="post-single">
          <p>Days of Play 2025 has ended. Days of Play 2026 continues.</p>
        </article>
      `,
      [wrongIdentityYear]: `
        <meta property="og:title" content="Days of Play 2025">
        <article class="post-single"><p>This sale has ended.</p></article>
      `,
      [matchingYear]: `
        <meta property="og:title" content="Days of Play 2026">
        <article class="post-single"><p>Days of Play 2026 has ended.</p></article>
      `,
    },
  })
  const knownCampaigns = [wrongYear, wrongIdentityYear, matchingYear].map(
    (articleUrl) => ({
      campaignKey: `playstation-${new URL(articleUrl).pathname.split('/').at(-2)}`,
      sourceUid: articleUrl,
      name: 'Days of Play 2026',
      state: 'live',
      officialUrl: articleUrl,
      sourceUrl: articleUrl,
    })
  )

  const result = await runPlayStationStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns,
    fetch: fixture.fetch,
  })

  assert.deepEqual(result.explicitlyEndedSourceUids, [matchingYear])
})

test('Nintendo discovers campaign tabs without traversing the product catalog', async () => {
  const salesUrl = 'https://www.nintendo.com/us/store/sales-and-deals/'
  const calls = []
  const fetcher = async (input) => {
    const url = input.toString()
    calls.push(url)
    if (url === salesUrl) {
      return new Response(`
        <a href="/us/store/sales-and-deals/">All deals</a>
        <a href="/us/store/sales-and-deals/best-sellers/">Best sellers</a>
        <a href="/us/store/sales-and-deals/sega/">SEGA</a>
        <a href="/us/store/products/example-switch/">$39.99 game</a>
      `)
    }
    if (url === 'https://www.nintendo.com/us/store/sales-and-deals/sega/') {
      return new Response(
        '<meta property="og:title" content="SEGA - Nintendo Sales Deals – Digital Games DLC | Nintendo Official Site">'
      )
    }
    if (url === 'https://www.nintendo.com/us/whatsnew/') {
      return new Response(
        '<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialApolloState":{}}}}</script>'
      )
    }
    throw new Error(`Unexpected product traversal: ${url}`)
  }
  const result = await runNintendoEshopAdapter({
    now: new Date('2026-08-26T00:00:00Z'),
    fetch: fetcher,
  })

  assert.deepEqual(result.campaigns.map(({ name }) => name), ['SEGA Sale'])
  assert.equal(result.sourceUrls.length, 2)
  assert.equal(calls.some((url) => url.includes('/products/')), false)
})

test('Nintendo ends a missing Sales tab only when its official URL redirects to the Sales index', async () => {
  const salesUrl = 'https://www.nintendo.com/us/store/sales-and-deals/'
  const known = nintendoKnown({
    sourceUid: `${salesUrl}indie-io/`,
    officialUrl: `${salesUrl}indie-io`,
    sourceUrl: salesUrl.slice(0, -1),
  })
  const result = await runNintendoEshopAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input) => {
      const url = input.toString()
      if (url === salesUrl) return new Response('<main>Current tabs</main>')
      if (url === 'https://www.nintendo.com/us/whatsnew/') {
        return new Response(emptyNintendoNews)
      }
      if (url === known.officialUrl) {
        return responseAt('<main>Nintendo Sales & Deals</main>', salesUrl)
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.deepEqual(result.explicitlyEndedSourceUids, [known.sourceUid])
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: result.coverage,
      activeCampaigns: [
        active({
          campaign_key: known.campaignKey,
          source_uid: known.sourceUid,
        }),
      ],
      detectedCampaigns: result.campaigns,
      explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
      now: new Date('2026-08-30T00:00:00Z'),
    }),
    [known.campaignKey]
  )
})

test('Nintendo preserves a missing Sales tab when its specific page still resolves', async () => {
  const salesUrl = 'https://www.nintendo.com/us/store/sales-and-deals/'
  const known = nintendoKnown()
  const result = await runNintendoEshopAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input) => {
      const url = input.toString()
      if (url === salesUrl) return new Response('<main>Current tabs</main>')
      if (url === 'https://www.nintendo.com/us/whatsnew/') {
        return new Response(emptyNintendoNews)
      }
      if (url === known.officialUrl) {
        return responseAt('<h1>Indie.io Sale</h1>', known.officialUrl)
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Nintendo preserves a missing Sales tab when verification fails', async () => {
  const salesUrl = 'https://www.nintendo.com/us/store/sales-and-deals/'
  const known = nintendoKnown()
  const result = await runNintendoEshopAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input) => {
      const url = input.toString()
      if (url === salesUrl) return new Response('<main>Current tabs</main>')
      if (url === 'https://www.nintendo.com/us/whatsnew/') {
        return new Response(emptyNintendoNews)
      }
      if (url === known.officialUrl) {
        return new Response('Unavailable', { status: 503 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Nintendo does not end a known campaign that is still a detected Sales tab', async () => {
  const salesUrl = 'https://www.nintendo.com/us/store/sales-and-deals/'
  const known = nintendoKnown({
    sourceUid: `${salesUrl}indie-io`,
    officialUrl: `${salesUrl}indie-io`,
  })
  const result = await runNintendoEshopAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input) => {
      const url = input.toString()
      if (url === salesUrl) {
        return new Response(
          '<a href="/us/store/sales-and-deals/indie-io/">Indie.io</a>'
        )
      }
      if (url === 'https://www.nintendo.com/us/whatsnew/') {
        return new Response(emptyNintendoNews)
      }
      if (url.startsWith(`${salesUrl}indie-io`)) {
        return responseAt(
          '<meta property="og:title" content="Indie.io Sale">',
          `${salesUrl}indie-io/`
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('GOG News discovers an official Sale campaign page without traversing products', async () => {
  const articleUrl =
    'https://www.gog.com/en/news/back_to_school_sale_brings_another_giveaway'
  const campaignUrl = 'https://www.gog.com/promo/2026_back_to_school_sale'
  const calls = []
  const result = await runGogAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: async (input) => {
      const url = input.toString()
      if (url === gogCurrentUrl) return Response.json({ tabs: [] })
      calls.push(url)
      if (url === 'https://www.gog.com/en/') {
        return new Response(validGogHome())
      }
      if (url === 'https://www.gog.com/frontpage/rss') {
        return new Response(
          gogFeed(`
            <item>
              <title>Back to School Sale brings another giveaway!</title>
              <link>${articleUrl}</link>
              <description><![CDATA[
                <a href="https://www.gog.com/game/example?source=news">Example</a>
              ]]></description>
            </item>
          `)
        )
      }
      if (url === articleUrl) {
        return responseAt(
          `
            <meta property="og:title" content="Back to School Sale brings another giveaway!">
            <meta property="og:image" content="//images.gog.com/news-sale.jpg">
            <time class="article__date" datetime="2026-08-26T16:00"></time>
            <a href="${campaignUrl}?source=news">Back to School Sale</a>
            <a href="https://www.gog.com/game/example?source=news">Example game</a>
            <p>Back to School Sale ends on September 10th, 1 PM UTC.</p>
            <p>The Sale also includes a giveaway.</p>
          `,
          articleUrl
        )
      }
      if (url === campaignUrl) {
        return responseAt(
          `
            <meta property="og:image" content="https://images.gog.com/back-to-school-art.jpg">
            <h1>Back to School Sale</h1>
          `,
          'https://www.gog.com/es/promo/2026_back_to_school_sale?source=news'
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.deepEqual(result.campaigns[0], {
    sourceUid: campaignUrl,
    name: 'Back to School Sale',
    storeSlug: 'gog',
    state: 'live',
    lifecycleBasis: 'official-source',
    ends: {
      precision: 'datetime',
      value: '2026-09-10T13:00:00+00:00',
    },
    officialUrl: campaignUrl,
    sourceUrl: articleUrl,
    artworkUrl: 'https://images.gog.com/back-to-school-art.jpg',
  })
  assert.equal(calls.some((url) => url.includes('/game/')), false)
})

test('GOG accepts the current locale-less Sale links exposed by its Home', async () => {
  const campaignUrl = 'https://www.gog.com/back-to-school-sale'
  const result = await runGogAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: async (input) => {
      const url = input.toString()
      if (url === gogCurrentUrl) return Response.json({ tabs: [] })
      if (url === 'https://www.gog.com/en/') {
        return new Response(
          validGogHome(
            `<a href="${campaignUrl}">8000+ deals up to -95%</a>`
          )
        )
      }
      if (url === 'https://www.gog.com/frontpage/rss') {
        return new Response(gogFeed())
      }
      if (url === campaignUrl) {
        return responseAt('<h1>Back to School Sale</h1>', campaignUrl)
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns.map(({ name, sourceUid }) => ({
    name,
    sourceUid,
  })), [
    {
      name: 'Back to School Sale',
      sourceUid: 'https://www.gog.com/back-to-school-sale',
    },
  ])
})

test('GOG uses official campaign hero artwork when social metadata is absent', async () => {
  const campaignUrl = 'https://www.gog.com/back-to-school-sale'
  const hero =
    'https://images.gog-statics.com/back-to-school_hero_768x423.webp'

  const result = await runGogAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: async (input) => {
      const url = input.toString()
      if (url === gogCurrentUrl) return Response.json({ tabs: [] })

      if (url === 'https://www.gog.com/en/') {
        return new Response(
          validGogHome(
            `<a href="${campaignUrl}">8000+ deals up to -95%</a>`
          )
        )
      }

      if (url === 'https://www.gog.com/frontpage/rss') {
        return new Response(gogFeed())
      }

      if (url === campaignUrl) {
        return responseAt(
          `
            <h1>Back To School Sale</h1>
            <picture>
              <source
                srcset="${hero}, https://images.gog-statics.com/back-to-school_hero_768x423_2x.webp 2x"
                type="image/webp">
              <source
                srcset="https://images.gog-statics.com/back-to-school_hero_1440x423.webp"
                type="image/webp">
              <img
                selenium-id="heroBackgroundImage"
                alt="Back To School Sale - background image">
            </picture>
          `,
          campaignUrl
        )
      }

      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].artworkUrl, hero)
})

test('GOG reuses a locale-bearing source UID from an equivalent known campaign', async () => {
  const currentUrl = 'https://www.gog.com/back-to-school-sale'
  const persistedUrl = 'https://www.gog.com/en/back-to-school-sale'
  const knownCampaign = {
    campaignKey: 'gog-persisted-back-to-school',
    sourceUid: persistedUrl,
    name: 'Back to School Sale',
    state: 'live',
    officialUrl: persistedUrl,
    sourceUrl: 'https://www.gog.com/en/',
  }
  const result = await runGogAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns: [knownCampaign],
    fetch: async (input) => {
      const url = input.toString()
      if (url === gogCurrentUrl) return Response.json({ tabs: [] })
      if (url === 'https://www.gog.com/en/') {
        return new Response(
          validGogHome(
            `<a href="${currentUrl}">8000+ deals up to -95%</a>`
          )
        )
      }
      if (url === 'https://www.gog.com/frontpage/rss') {
        return new Response(gogFeed())
      }
      if (url === currentUrl || url === persistedUrl) {
        return responseAt('<h1>Back to School Sale</h1>', currentUrl)
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].sourceUid, persistedUrl)
  assert.equal(result.campaigns[0].officialUrl, currentUrl)
})

test('GOG ignores a giveaway-only News item without fetching product links', async () => {
  const articleUrl = 'https://www.gog.com/en/news/free_game_giveaway'
  const calls = []
  const result = await runGogAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: async (input) => {
      const url = input.toString()
      if (url === gogCurrentUrl) return Response.json({ tabs: [] })
      calls.push(url)
      if (url === 'https://www.gog.com/en/') {
        return new Response(validGogHome())
      }
      if (url === 'https://www.gog.com/frontpage/rss') {
        return new Response(
          gogFeed(`
            <item>
              <title>Giveaway: claim a free game</title>
              <link>${articleUrl}</link>
              <description><![CDATA[
                <a href="https://www.gog.com/game/free_example">Free game</a>
              ]]></description>
            </item>
          `)
        )
      }
      throw new Error(`Unexpected traversal: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(calls, [
    'https://www.gog.com/en/',
    'https://www.gog.com/frontpage/rss',
  ])
})

test('GOG returns an empty healthy result for recognized surfaces with no campaigns', async () => {
  const result = await runGogAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: async (input) =>
      input.toString() === gogCurrentUrl ? Response.json({ tabs: [] }) : new Response(
        input.toString() === 'https://www.gog.com/en/'
          ? validGogHome()
          : gogFeed()
      ),
  })

  assert.deepEqual(result.campaigns, [])
  assert.equal(result.sourceUrls.length, 3)
})

test('GOG rejects an HTTP 200 response whose News discovery contract is unrecognizable', async () => {
  await assert.rejects(
    runGogAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: async (input) =>
        input.toString() === gogCurrentUrl ? Response.json({ tabs: [] }) : new Response(
          input.toString() === 'https://www.gog.com/en/'
            ? validGogHome()
            : '<html><main>GOG News is unavailable</main></html>'
        ),
    }),
    (error) => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )
})

test('EA returns a successful partial empty result for recognized official surfaces', async () => {
  const calls = []
  const result = await runEaAppAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: async (input) => {
      const url = input.toString()
      calls.push(url)
      if (url === eaDealsUrl) return new Response(validEaDeals())
      if (url === eaNewsUrl) return new Response(validEaNews())
      throw new Error(`Unexpected traversal: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [])
  assert.equal(result.coverage, 'partial')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.deepEqual(calls, [eaDealsUrl, eaNewsUrl])
})

test('EA rejects HTTP 200 Deals markup without the recognized discovery contract', async () => {
  await assert.rejects(
    runEaAppAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: async (input) =>
        new Response(
          input.toString() === eaDealsUrl
            ? `<html><head><link rel="canonical" href="${eaDealsUrl}"></head><body><main>Featured games</main></body></html>`
            : validEaNews()
        ),
    }),
    (error) =>
      error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE' &&
      error.blocked === false
  )
})

test('EA rejects HTTP 200 News markup without the recognized discovery contract', async () => {
  await assert.rejects(
    runEaAppAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: async (input) =>
        new Response(
          input.toString() === eaDealsUrl
            ? validEaDeals()
            : `<html><head><link rel="canonical" href="${eaNewsUrl}"></head><body><main>News unavailable</main><script id="__NEXT_DATA__">{}</script></body></html>`
        ),
    }),
    (error) =>
      error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE' &&
      error.blocked === false
  )
})

test('EA preserves blocked semantics when either official source returns HTTP 403', async () => {
  for (const blockedUrl of [eaDealsUrl, eaNewsUrl]) {
    await assert.rejects(
      runEaAppAdapter({
        now: new Date('2026-08-30T00:00:00Z'),
        fetch: async (input) => {
          const url = input.toString()
          if (url === blockedUrl) {
            return new Response('Forbidden', { status: 403 })
          }
          return new Response(
            url === eaDealsUrl ? validEaDeals() : validEaNews()
          )
        },
      }),
      (error) => error.code === 'HTTP_403' && error.blocked === true
    )
  }
})

test('EA partial empty discovery does not end a known campaign by absence', async () => {
  const known = {
    campaignKey: 'ea-known-sale',
    sourceUid: 'https://www.ea.com/sales/summer-sale',
    name: 'EA Summer Sale',
    state: 'live',
    officialUrl: 'https://www.ea.com/sales/summer-sale',
    sourceUrl: eaDealsUrl,
  }
  const result = await runEaAppAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input) => {
      const url = input.toString()
      if (url === eaDealsUrl) return new Response(validEaDeals())
      if (url === eaNewsUrl) return new Response(validEaNews())
      if (url === known.officialUrl) {
        return new Response('<main>EA Summer Sale remains available.</main>')
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: result.coverage,
      activeCampaigns: [
        active({
          campaign_key: known.campaignKey,
          source_uid: known.sourceUid,
        }),
      ],
      detectedCampaigns: result.campaigns,
      explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
      now: new Date('2026-08-30T00:00:00Z'),
    }),
    []
  )
})

test('EA still detects a valid official campaign-level Sale link', async () => {
  const campaignUrl = 'https://www.ea.com/sales/summer-sale'
  const calls = []
  const result = await runEaAppAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: async (input) => {
      const url = input.toString()
      calls.push(url)
      if (url === eaDealsUrl) {
        return new Response(
          validEaDeals(`<a href="${campaignUrl}">EA Summer Sale</a>`)
        )
      }
      if (url === eaNewsUrl) return new Response(validEaNews())
      if (url === campaignUrl) {
        return new Response(
          '<meta property="og:title" content="EA Summer Sale"><main>The EA Summer Sale is live now.</main>'
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, 'EA Summer Sale')
  assert.equal(result.campaigns[0].officialUrl, campaignUrl)
  assert.deepEqual(calls, [eaDealsUrl, eaNewsUrl, campaignUrl])
})

test('EA does not convert or traverse ordinary game links that mention a Sale', async () => {
  const productUrl = 'https://www.ea.com/games/example/buy'
  const calls = []
  const result = await runEaAppAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: async (input) => {
      const url = input.toString()
      calls.push(url)
      if (url === eaDealsUrl) {
        return new Response(
          validEaDeals(`<a href="${productUrl}">Summer Sale: Save 75%</a>`)
        )
      }
      if (url === eaNewsUrl) return new Response(validEaNews())
      throw new Error(`Unexpected product traversal: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [])
  assert.equal(calls.includes(productUrl), false)
})

test('Rockstar returns a healthy partial empty result for a verified historical Sales surface', async () => {
  const calls = []
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({ calls }),
  })

  assert.deepEqual(result.campaigns, [])
  assert.equal(result.coverage, 'partial')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.equal(result.sourceUrl, rockstarSalesUrl)
  assert.deepEqual(result.sourceUrls, [
    rockstarSalesUrl,
    'https://graph.rockstargames.com?origin=https%3A%2F%2Fwww.rockstargames.com',
  ])

  const listCall = calls.find(({ operation }) => operation === 'NewswireList')
  assert.equal(listCall.query, null)
  assert.equal(listCall.variables.tagIdHash, '661')
  assert.equal(listCall.variables.tagId, undefined)
  assert.equal(
    listCall.extensions.persistedQuery.sha256Hash,
    rockstarListHash
  )
  assert.equal(
    calls.some(({ url }) =>
      /(?:tag_id=43|[?&]tag=43(?:&|$))/i.test(url.toString())
    ),
    false
  )
})

test('Rockstar retries an APQ cache miss with the canonical full query', async () => {
  const calls = []
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({ calls, apqMiss: ['NewswireList'] }),
  })

  assert.deepEqual(result.campaigns, [])
  const listCalls = calls.filter(
    ({ operation }) => operation === 'NewswireList'
  )
  assert.equal(listCalls.length, 2)
  assert.equal(listCalls[0].query, null)
  assert.match(listCalls[1].query, /^query NewswireList\(/)
  assert.equal(
    listCalls[1].extensions.persistedQuery.sha256Hash,
    rockstarListHash
  )
})

test('Rockstar fails safely on non-APQ GraphQL errors', async () => {
  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: async () =>
        Response.json({ errors: [{ message: 'FieldsOnCorrectType' }] }),
    }),
    (error) =>
      error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE' &&
      error.blocked === false
  )
})

test('Rockstar preserves HTTP failure and blocked semantics', async () => {
  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: async () => new Response('Forbidden', { status: 403 }),
    }),
    (error) => error.code === 'HTTP_403' && error.blocked === true
  )

  for (const fetcher of [
    async () => new Response('Unavailable', { status: 500 }),
    async () => {
      throw new Error('network unavailable')
    },
  ]) {
    await assert.rejects(
      runRockstarStoreAdapter({
        now: new Date('2026-08-30T00:00:00Z'),
        fetch: fetcher,
      }),
      (error) => error.blocked === false
    )
  }
})

test('Rockstar rejects an HTTP 200 response with a broken GraphQL shape', async () => {
  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: async () =>
        Response.json({ data: { meta: { title: 'Newswire' }, posts: null } }),
    }),
    (error) => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )
})

test('Rockstar does not report false healthy when Sales 661 loses historical evidence', async () => {
  const noTagSummary = rockstarSummary({ tags: [] })
  const noTagPost = rockstarPost({ tags: [] })
  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: createRockstarFetcher({
        pages: new Map([[1, rockstarListPage([noTagSummary])]]),
        posts: new Map([['historic-sale', noTagPost]]),
      }),
    }),
    (error) => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )

  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: createRockstarFetcher({
        pages: new Map([[1, rockstarListPage([])]]),
        posts: new Map(),
      }),
    }),
    (error) => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )

  const unrecognizable = rockstarSummary({
    id: 'unrecognizable-sales-post',
    title: 'Special Offers This Week',
    url: '/newswire/article/unrecognizable-sales-post/special-offers',
  })
  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: createRockstarFetcher({
        pages: new Map([[1, rockstarListPage([unrecognizable])]]),
        posts: new Map([
          [
            'unrecognizable-sales-post',
            rockstarPost({
              id: 'unrecognizable-sales-post',
              title: unrecognizable.title,
              body: '<p>Read about this week at Rockstar Games.</p>',
            }),
          ],
        ]),
      }),
    }),
    (error) => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )
})

test('Rockstar does not treat a Humble Bundle Sale as historical Store health evidence', async () => {
  const id = 'humble-bundle-sale'
  const summary = rockstarSummary({
    id,
    title: 'Humble Bundle Sale',
    url: `/newswire/article/${id}/${id}`,
  })

  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: createRockstarFetcher({
        pages: new Map([[1, rockstarListPage([summary])]]),
        posts: new Map([
          [
            id,
            rockstarPost({
              id,
              title: summary.title,
              body: `
                <p>The Humble Bundle Sale includes multiple PC games.</p>
                <a href="https://www.humblebundle.com/games/rockstar">View bundle</a>
              `,
            }),
          ],
        ]),
      }),
    }),
    (error) => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )
})

test('Rockstar processes every declared Sales page', async () => {
  const calls = []
  const unrelated = rockstarSummary({
    id: 'mobile-sale',
    title: 'San Andreas Anniversary Mobile Sale',
    url: '/newswire/article/mobile-sale/san-andreas-mobile-sale',
  })
  const pages = new Map([
    [
      1,
      rockstarListPage([unrelated], {
        page: 1,
        pageCount: 2,
        count: 2,
        perPage: 1,
        nextPage: true,
        prevPage: false,
      }),
    ],
    [
      2,
      rockstarListPage([rockstarSummary()], {
        page: 2,
        pageCount: 2,
        count: 2,
        perPage: 1,
        nextPage: false,
        prevPage: true,
      }),
    ],
  ])
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({
      pages,
      posts: new Map([
        [
          'mobile-sale',
          rockstarPost({
            id: 'mobile-sale',
            title: unrelated.title,
            body: '<p>Save on the App Store and Google Play.</p>',
          }),
        ],
        ['historic-sale', rockstarPost()],
      ]),
      calls,
    }),
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(
    calls
      .filter(({ operation }) => operation === 'NewswireList')
      .map(({ variables }) => variables.page),
    [1, 2]
  )
})

test('Rockstar rejects incoherent or looping pagination', async () => {
  const repeatedPage = rockstarListPage([rockstarSummary()], {
    page: 1,
    pageCount: 2,
    count: 2,
    perPage: 1,
    nextPage: true,
    prevPage: false,
  })
  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: createRockstarFetcher({
        pages: new Map([
          [1, repeatedPage],
          [2, repeatedPage],
        ]),
      }),
    }),
    (error) => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )

  const prematureEnd = rockstarListPage([rockstarSummary()], {
    page: 1,
    pageCount: 2,
    count: 2,
    perPage: 1,
    nextPage: false,
    prevPage: false,
  })
  await assert.rejects(
    runRockstarStoreAdapter({
      now: new Date('2026-08-30T00:00:00Z'),
      fetch: createRockstarFetcher({
        pages: new Map([[1, prematureEnd]]),
      }),
    }),
    (error) => error.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )
})

test('Rockstar detects a campaign-level Store Sale with exact lifecycle and stable identity', async () => {
  const calls = []
  const id = 'summer-sale'
  const summary = rockstarSummary({
    id,
    title: 'Rockstar Store Summer Sale',
    url: `http://www.rockstargames.com/newswire/article/${id}/rockstar-store-summer-sale/?tracking=ignored#hero`,
    artwork:
      'https://media-rockstargames-com.akamaized.net/tina-uploads/posts/summer-sale/art.jpg',
  })
  const post = rockstarPost({
    id,
    title: 'Rockstar Store Summer Sale',
    body: `
      <p>The Rockstar Store Summer Sale is live with select games for PC.</p>
      <p>Sale starts August 30, 2026 at 10:00 AM UTC and ends September 10, 2026 at 1:00 PM UTC.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
      <a href="https://store.rockstargames.com/game/two">Game two</a>
    `,
  })
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T12:00:00Z'),
    fetch: createRockstarFetcher({
      pages: new Map([[1, rockstarListPage([summary])]]),
      posts: new Map([[id, post]]),
      calls,
    }),
  })

  assert.deepEqual(result.campaigns, [
    {
      sourceUid:
        'https://www.rockstargames.com/newswire/article/summer-sale/rockstar-store-summer-sale',
      name: 'Rockstar Store Summer Sale',
      storeSlug: 'rockstar-store',
      state: 'live',
      lifecycleBasis: 'exact-time',
      starts: {
        precision: 'datetime',
        value: '2026-08-30T10:00:00+00:00',
      },
      ends: {
        precision: 'datetime',
        value: '2026-09-10T13:00:00+00:00',
      },
      officialUrl:
        'https://www.rockstargames.com/newswire/article/summer-sale/rockstar-store-summer-sale',
      sourceUrl: rockstarSalesUrl,
      artworkUrl:
        'https://media-rockstargames-com.akamaized.net/tina-uploads/posts/summer-sale/art.jpg',
    },
  ])
  const postCall = calls.find(({ operation }) => operation === 'NewswirePost')
  assert.equal(
    postCall.extensions.persistedQuery.sha256Hash,
    rockstarPostHash
  )
  assert.equal(
    calls.every(({ url }) => url.hostname === rockstarGraphHost),
    true
  )
})

test('Rockstar publishes a qualifying Sale explicitly reported live without timing', async () => {
  const id = 'live-without-timing'
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({
      pages: new Map([
        [
          1,
          rockstarListPage([
            rockstarSummary({
              id,
              title: 'Rockstar Store Summer Sale',
              url: `/newswire/article/${id}/rockstar-store-summer-sale`,
            }),
          ]),
        ],
      ]),
      posts: new Map([
        [
          id,
          rockstarPost({
            id,
            title: 'Rockstar Store Summer Sale',
            body: `
              <p>The Rockstar Store Summer Sale is live now with select games for PC.</p>
              <a href="https://store.rockstargames.com/game/one">Game one</a>
            `,
          }),
        ],
      ]),
    }),
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'live')
  assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
  assert.equal(result.campaigns[0].starts, undefined)
  assert.equal(result.campaigns[0].ends, undefined)
})

test('Rockstar publishes a qualifying Sale explicitly reported upcoming without timing', async () => {
  const id = 'upcoming-without-timing'
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({
      pages: new Map([
        [
          1,
          rockstarListPage([
            rockstarSummary({
              id,
              title: 'Rockstar Warehouse Holiday Sale',
              url: `/newswire/article/${id}/rockstar-warehouse-holiday-sale`,
            }),
          ]),
        ],
      ]),
      posts: new Map([
        [
          id,
          rockstarPost({
            id,
            title: 'Rockstar Warehouse Holiday Sale',
            body: `
              <p>The Rockstar Warehouse Holiday Sale is coming soon with multiple PC games.</p>
              <a href="https://warehouse.rockstargames.com/game/one">Game one</a>
            `,
          }),
        ],
      ]),
    }),
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'upcoming')
  assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
  assert.equal(result.campaigns[0].starts, undefined)
  assert.equal(result.campaigns[0].ends, undefined)
})

test('Rockstar preserves a future exact end while explicit source state remains upcoming', async () => {
  const result = await runRockstarTestPost({
    id: 'upcoming-with-future-end',
    summaryTitle: 'Rockstar Store Holiday Sale',
    body: `
      <p>The Rockstar Store Holiday Sale is coming soon with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
      <p>Sale ends September 10, 2026 at 1:00 PM UTC.</p>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'upcoming')
  assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
  assert.equal(result.campaigns[0].starts, undefined)
  assert.deepEqual(result.campaigns[0].ends, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
})

test('Rockstar preserves a future exact end while explicit source state remains live', async () => {
  const result = await runRockstarTestPost({
    id: 'live-with-future-end',
    summaryTitle: 'Rockstar Store Holiday Sale',
    body: `
      <p>The Rockstar Store Holiday Sale is live now with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
      <p>Sale ends September 10, 2026 at 1:00 PM UTC.</p>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'live')
  assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
  assert.equal(result.campaigns[0].starts, undefined)
  assert.deepEqual(result.campaigns[0].ends, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
})

test('Rockstar does not revive an explicit live claim after its exact end', async () => {
  const result = await runRockstarTestPost({
    id: 'historic-live-with-exact-end',
    summaryTitle: 'Rockstar Store Holiday Sale',
    body: `
      <p>The Rockstar Store Holiday Sale is live now with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
      <p>Sale ends January 7, 2025 at 11:59 PM UTC.</p>
    `,
  })

  assert.deepEqual(result.campaigns, [])
})

test('Rockstar derives upcoming from an exact future start without inventing an end', async () => {
  const result = await runRockstarTestPost({
    id: 'future-start-only',
    summaryTitle: 'Rockstar Store Holiday Sale',
    body: `
      <p>The Rockstar Store Holiday Sale includes select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
      <p>Sale starts September 10, 2026 at 1:00 PM UTC.</p>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'upcoming')
  assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
  assert.deepEqual(result.campaigns[0].starts, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
  assert.equal(result.campaigns[0].ends, undefined)
})

test('Rockstar preserves a passed exact start when explicit source state is live', async () => {
  const result = await runRockstarTestPost({
    id: 'passed-start-explicit-live',
    summaryTitle: 'Rockstar Store Holiday Sale',
    now: new Date('2026-09-11T00:00:00Z'),
    body: `
      <p>The Rockstar Store Holiday Sale is live now with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
      <p>Sale starts September 10, 2026 at 1:00 PM UTC.</p>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'live')
  assert.equal(result.campaigns[0].lifecycleBasis, 'official-source')
  assert.deepEqual(result.campaigns[0].starts, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
  assert.equal(result.campaigns[0].ends, undefined)
})

test('Rockstar does not publish a passed exact start without current source state', async () => {
  const result = await runRockstarTestPost({
    id: 'passed-start-no-current-state',
    summaryTitle: 'Rockstar Store Holiday Sale',
    now: new Date('2026-09-11T00:00:00Z'),
    body: `
      <p>The Rockstar Store Holiday Sale includes select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
      <p>Sale starts September 10, 2026 at 1:00 PM UTC.</p>
    `,
  })

  assert.deepEqual(result.campaigns, [])
})

test('Rockstar does not publish a qualifying Sale without timing or explicit state', async () => {
  const id = 'no-state-or-timing'
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({
      pages: new Map([
        [
          1,
          rockstarListPage([
            rockstarSummary({
              id,
              title: 'Rockstar Store Summer Sale',
              url: `/newswire/article/${id}/rockstar-store-summer-sale`,
            }),
          ]),
        ],
      ]),
      posts: new Map([
        [
          id,
          rockstarPost({
            id,
            title: 'Rockstar Store Summer Sale',
            body: `
              <p>Explore select games for PC in the Rockstar Store Summer Sale. Shop now.</p>
              <a href="https://store.rockstargames.com/game/one">Game one</a>
            `,
          }),
        ],
      ]),
    }),
  })

  assert.deepEqual(result.campaigns, [])
})

test('Rockstar does not revive a clearly historical date-only range from stale live prose', async () => {
  const result = await runRockstarTestPost({
    id: 'historic-date-only-live',
    summaryTitle: 'Rockstar Store Holiday Sale',
    body: `
      <p>The Rockstar Store Holiday Sale is live now with select PC games.</p>
      <p>December 3, 2024 through January 7, 2025.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
    `,
  })

  assert.deepEqual(result.campaigns, [])
})

test('Rockstar inspects every Sales summary before strict Store campaign classification', async () => {
  const id = 'broad-summary'
  const title = 'Save Big This Weekend'
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({
      pages: new Map([
        [
          1,
          rockstarListPage([
            rockstarSummary({
              id,
              title,
              url: `/newswire/article/${id}/holiday-sale`,
            }),
          ]),
        ],
      ]),
      posts: new Map([
        [
          id,
          rockstarPost({
            id,
            title,
            body: `
              <p>The Rockstar Store Holiday Sale is live now with a selection of PC games.</p>
              <a href="https://store.rockstargames.com/game/one">Game one</a>
            `,
          }),
        ],
      ]),
    }),
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, title)
  assert.equal(result.campaigns[0].state, 'live')
})

test('Rockstar accepts explicit Rockstar Games Sale identity with qualifying Store evidence', async () => {
  const result = await runRockstarTestPost({
    id: 'rockstar-games-holiday-sale',
    summaryTitle: 'Rockstar Games Holiday Sale',
    body: `
      <p>The Rockstar Games Holiday Sale is live now with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, 'Rockstar Games Holiday Sale')
  assert.equal(result.campaigns[0].state, 'live')
})

test('Rockstar rejects Rockstar Games Sale identity without an official Store CTA', async () => {
  const result = await runRockstarTestPost({
    id: 'rockstar-games-sale-without-cta',
    summaryTitle: 'Rockstar Games Sale',
    includeHistoricalHealthEvidence: true,
    body: `
      <p>The Rockstar Games Sale is live now with select PC games.</p>
    `,
  })

  assert.deepEqual(result.campaigns, [])
})

test('Rockstar accepts a GTA Franchise Sale with strict Store campaign evidence', async () => {
  const result = await runRockstarTestPost({
    id: 'gta-franchise-sale',
    summaryTitle: 'GTA Franchise Sale',
    body: `
      <p>The GTA Franchise Sale is live now with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, 'GTA Franchise Sale')
  assert.equal(result.campaigns[0].state, 'live')
})

test('Rockstar accepts a Publisher Sale with strict Store campaign evidence', async () => {
  const result = await runRockstarTestPost({
    id: 'rockstar-publisher-sale',
    summaryTitle: 'Rockstar Publisher Sale',
    body: `
      <p>The Rockstar Publisher Sale is live now with multiple PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, 'Rockstar Publisher Sale')
  assert.equal(result.campaigns[0].state, 'live')
})

test('Rockstar still rejects an individual Sale with one game link and no breadth', async () => {
  const result = await runRockstarTestPost({
    id: 'individual-red-dead-sale',
    summaryTitle: 'Red Dead Redemption Sale',
    includeHistoricalHealthEvidence: true,
    body: `
      <p>The Red Dead Redemption Sale is live now for PC.</p>
      <a href="https://store.rockstargames.com/game/red-dead-redemption">Buy now</a>
    `,
  })

  assert.deepEqual(result.campaigns, [])
})

test('Rockstar recognizes plural Deals as explicit live campaign state', async () => {
  const result = await runRockstarTestPost({
    id: 'rockstar-games-deals-live',
    summaryTitle: 'Rockstar Games Deals',
    body: `
      <p>Rockstar Games Deals are live now with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'live')
})

test('Rockstar recognizes plural Savings as explicit upcoming campaign state', async () => {
  const result = await runRockstarTestPost({
    id: 'holiday-savings-upcoming',
    summaryTitle: 'Holiday Savings',
    body: `
      <p>Holiday Savings are coming soon with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'upcoming')
})

test('Rockstar accepts Holiday Offers with strict Store campaign evidence', async () => {
  const result = await runRockstarTestPost({
    id: 'holiday-offers',
    summaryTitle: 'Holiday Offers',
    body: `
      <p>Holiday Offers are live now with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, 'Holiday Offers')
  assert.equal(result.campaigns[0].state, 'live')
})

test('Rockstar accepts Spring Promotion with strict Store campaign evidence', async () => {
  const result = await runRockstarTestPost({
    id: 'spring-promotion',
    summaryTitle: 'Spring Promotion',
    body: `
      <p>Spring Promotion is live now with multiple PC games and savings.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, 'Spring Promotion')
  assert.equal(result.campaigns[0].state, 'live')
})

test('Rockstar rejects a generic Event without commercial campaign evidence', async () => {
  const eventId = 'gta-online-event'
  const eventSummary = rockstarSummary({
    id: eventId,
    title: 'GTA Online Event',
    url: `/newswire/article/${eventId}/${eventId}`,
  })
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({
      pages: new Map([
        [1, rockstarListPage([eventSummary, rockstarSummary()])],
      ]),
      posts: new Map([
        [
          eventId,
          rockstarPost({
            id: eventId,
            title: eventSummary.title,
            body: `
              <p>The GTA Online Event is live now with select PC games.</p>
              <a href="https://store.rockstargames.com/game/one">Game one</a>
            `,
          }),
        ],
        ['historic-sale', rockstarPost()],
      ]),
    }),
  })

  assert.deepEqual(result.campaigns, [])
})

test('Rockstar preserves an exact Deals end with explicit live campaign state', async () => {
  const result = await runRockstarTestPost({
    id: 'rockstar-games-deals-end',
    summaryTitle: 'Rockstar Games Deals',
    body: `
      <p>Rockstar Games Deals are live now with select PC games.</p>
      <a href="https://store.rockstargames.com/game/one">Game one</a>
      <p>Deals end September 10, 2026 at 1:00 PM UTC.</p>
    `,
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'live')
  assert.deepEqual(result.campaigns[0].ends, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
})

test('Rockstar excludes merch, rewards, GTA+, giveaways and individual discounts', async () => {
  const summaries = [
    rockstarSummary({
      id: 'merch-sale',
      title: 'Rockstar Store Holiday Sale',
      url: '/newswire/article/merch-sale/rockstar-store-holiday-sale',
    }),
    rockstarSummary({
      id: 'individual-sale',
      title: 'Rockstar Store Red Dead Redemption Sale',
      url: '/newswire/article/individual-sale/red-dead-redemption-sale',
    }),
    rockstarSummary({
      id: 'rewards',
      title: 'GTA Online Triple Rewards Sale',
      url: '/newswire/article/rewards/gta-online-triple-rewards',
    }),
    rockstarSummary({
      id: 'giveaway',
      title: 'GTA+ Giveaway Sale',
      url: '/newswire/article/giveaway/gta-plus-giveaway',
    }),
    rockstarSummary(),
  ]
  const posts = new Map([
    [
      'merch-sale',
      rockstarPost({
        id: 'merch-sale',
        title: 'Rockstar Store Holiday Sale',
        body: `
          <p>Apparel, collectibles, and merchandise are on sale now.</p>
          <a href="https://store.rockstargames.com/merchandise/hat">Hat</a>
          <p>Sale ends September 10, 2026 at 1:00 PM UTC.</p>
        `,
      }),
    ],
    [
      'individual-sale',
      rockstarPost({
        id: 'individual-sale',
        title: 'Rockstar Store Red Dead Redemption Sale',
        body: `
          <p>Save 20% on Red Dead Redemption for PC. Explore Rockstar Games titles.</p>
          <a href="https://store.rockstargames.com/game/red-dead-redemption">Buy now</a>
          <p>Sale ends September 10, 2026 at 1:00 PM UTC.</p>
        `,
      }),
    ],
    [
      'rewards',
      rockstarPost({
        id: 'rewards',
        title: 'GTA Online Triple Rewards Sale',
        body: '<p>Earn GTA Online rewards this week.</p>',
      }),
    ],
    [
      'giveaway',
      rockstarPost({
        id: 'giveaway',
        title: 'GTA+ Giveaway Sale',
        body: '<p>Claim a GTA+ subscription giveaway.</p>',
      }),
    ],
    ['historic-sale', rockstarPost()],
  ])
  const calls = []
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    fetch: createRockstarFetcher({
      pages: new Map([[1, rockstarListPage(summaries)]]),
      posts,
      calls,
    }),
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(
    calls
      .filter(({ operation }) => operation === 'NewswirePost')
      .map(({ variables }) => variables.id_hash),
    ['merch-sale', 'individual-sale', 'rewards', 'giveaway', 'historic-sale']
  )
})

test('Rockstar partial absence and failed article verification preserve known campaigns', async () => {
  const knownId = 'known-sale'
  const known = {
    campaignKey: 'rockstar-known',
    sourceUid: `https://www.rockstargames.com/newswire/article/${knownId}/known-sale`,
    name: 'Rockstar Store Known Sale',
    state: 'live',
    officialUrl: `https://www.rockstargames.com/newswire/article/${knownId}/known-sale`,
    sourceUrl: rockstarSalesUrl,
  }
  const posts = new Map([
    ['historic-sale', rockstarPost()],
    [
      knownId,
      rockstarPost({
        id: knownId,
        title: known.name,
        body: '<p>The Rockstar Store Known Sale remains announced.</p>',
      }),
    ],
  ])
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns: [known],
    fetch: createRockstarFetcher({ posts }),
  })
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: result.coverage,
      activeCampaigns: [
        active({
          campaign_key: known.campaignKey,
          source_uid: known.sourceUid,
        }),
      ],
      detectedCampaigns: result.campaigns,
      explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
      now: new Date('2026-08-30T00:00:00Z'),
    }),
    []
  )

  const failedVerification = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input, init) => {
      const request = rockstarGraphRequest(input)
      if (
        request.operation === 'NewswirePost' &&
        request.variables.id_hash === knownId
      ) {
        return new Response('Unavailable', { status: 500 })
      }
      return createRockstarFetcher()(input, init)
    },
  })
  assert.deepEqual(failedVerification.explicitlyEndedSourceUids, [])
})

test('Rockstar ends a known campaign only from explicit article evidence or an exact passed end', async () => {
  const explicitId = 'explicit-ended'
  const exactId = 'exact-ended'
  const knownCampaigns = [
    {
      campaignKey: explicitId,
      sourceUid: `https://www.rockstargames.com/newswire/article/${explicitId}/sale`,
      name: 'Rockstar Store Explicit Sale',
      state: 'live',
      officialUrl: `https://www.rockstargames.com/newswire/article/${explicitId}/sale`,
      sourceUrl: rockstarSalesUrl,
    },
    {
      campaignKey: exactId,
      sourceUid: `https://www.rockstargames.com/newswire/article/${exactId}/sale`,
      name: 'Rockstar Store Exact Sale',
      state: 'live',
      officialUrl: `https://www.rockstargames.com/newswire/article/${exactId}/sale`,
      sourceUrl: rockstarSalesUrl,
    },
  ]
  const posts = new Map([
    ['historic-sale', rockstarPost()],
    [
      explicitId,
      rockstarPost({
        id: explicitId,
        title: knownCampaigns[0].name,
        body: '<p>The sale has ended.</p>',
      }),
    ],
    [
      exactId,
      rockstarPost({
        id: exactId,
        title: knownCampaigns[1].name,
        body: `
          <p>The Rockstar Store Exact Sale includes select games for PC.</p>
          <p>Sale ends January 7, 2025 at 11:59 p.m. ET.</p>
        `,
      }),
    ],
  ])
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns,
    fetch: createRockstarFetcher({ posts }),
  })

  assert.deepEqual(result.explicitlyEndedSourceUids, [
    knownCampaigns[0].sourceUid,
    knownCampaigns[1].sourceUid,
  ])
})

test('Rockstar explicit known-campaign ending supports plural Sales vocabulary conservatively', async () => {
  const endedId = 'plural-deals-ended'
  const futureId = 'plural-deals-future-end'
  const knownCampaigns = [endedId, futureId].map((id) => ({
    campaignKey: id,
    sourceUid: `https://www.rockstargames.com/newswire/article/${id}/deals`,
    name: 'Rockstar Games Deals',
    state: 'live',
    officialUrl: `https://www.rockstargames.com/newswire/article/${id}/deals`,
    sourceUrl: rockstarSalesUrl,
  }))
  const result = await runRockstarStoreAdapter({
    now: new Date('2026-08-30T00:00:00Z'),
    knownCampaigns,
    fetch: createRockstarFetcher({
      posts: new Map([
        ['historic-sale', rockstarPost()],
        [
          endedId,
          rockstarPost({
            id: endedId,
            title: knownCampaigns[0].name,
            body: '<p>Rockstar Games Deals have ended.</p>',
          }),
        ],
        [
          futureId,
          rockstarPost({
            id: futureId,
            title: knownCampaigns[1].name,
            body: '<p>Deals end September 10, 2026 at 1:00 PM UTC.</p>',
          }),
        ],
      ]),
    }),
  })

  assert.deepEqual(result.explicitlyEndedSourceUids, [
    knownCampaigns[0].sourceUid,
  ])
})

test('Epic uses the official persisted GraphQL GET and detects only Deals of the Week', async () => {
  const calls = []
  const modules = [
    epicDealsOfTheWeek(),
    {
      __typename: 'StorefrontBreaker',
      type: 'breaker',
      title: 'Sonic Racing: CrossWorlds',
      description: 'Save on one game.',
      offer: { namespace: 'sonic', id: 'sonic-offer' },
      link: { src: '/p/sonic-racing-crossworlds', linkText: 'Buy now' },
    },
    {
      __typename: 'StorefrontBreaker',
      type: 'breaker',
      title: 'Dead by Daylight',
      description: 'Individual discount.',
      offer: { namespace: 'dbd', id: 'dbd-offer' },
      link: { src: '/p/dead-by-daylight', linkText: 'Buy now' },
    },
    {
      __typename: 'StorefrontCardGroup',
      type: 'cardGroup',
      title: 'Current Sales & Specials',
      offers: [
        { id: 'one', price: { discount: 50 } },
        { id: 'two', price: { discount: 30 } },
      ],
    },
    {
      __typename: 'StorefrontBreaker',
      title: 'Free Games',
      description: 'Claim free games this week.',
      link: { href: '/free-games' },
    },
    {
      __typename: 'StorefrontBreaker',
      title: 'Epic Hardware Sale',
      description: 'Save on controllers and headsets.',
      link: { href: '/browse?tag=hardware' },
    },
  ]
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async (input, init) => {
      const request = epicGraphqlRequest(input, init)
      calls.push(request)
      assert.equal(request.url.origin + request.url.pathname, epicGraphqlUrl)
      assert.equal(request.init?.method, 'GET')
      assert.equal(request.operationName, 'storefrontDiscover')
      assert.deepEqual(request.variables, {
        layoutSlug: null,
        locale: 'en-US',
        country: 'US',
        layoutType: 'sale',
      })
      assert.deepEqual(request.extensions, {
        persistedQuery: {
          version: 1,
          sha256Hash: epicStorefrontDiscoverHash,
        },
      })
      return new Response(epicMain(modules))
    },
  })

  assert.equal(calls.length, 1)
  assert.equal(result.sourceUrl, epicSalesUrl)
  assert.deepEqual(result.sourceUrls, [epicSalesUrl, epicGraphqlUrl])
  assert.equal(result.coverage, 'partial')
  assert.equal(result.campaigns.length, 1)
  assert.deepEqual(result.campaigns[0], {
    sourceUid: 'epic-storefront:deals-of-the-week',
    name: 'Deals of the Week',
    storeSlug: 'epic-games-store',
    state: 'live',
    lifecycleBasis: 'official-source',
    officialUrl: epicDealsUrl,
    sourceUrl: epicSalesUrl,
    artworkUrl: 'https://cdn1.epicgames.com/deals-of-the-week.jpg',
  })
  assert.equal(
    calls.some(({ url }) =>
      /(?:\/news\/|egs-platform-service|\/browse|\/p\/|catalog|offer|price)/i.test(
        url.toString()
      )
    ),
    false
  )
})

test('Epic accepts a recognized Sales & Specials layout with zero campaigns', async () => {
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async () => new Response(epicMain()),
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Epic preserves a named primary campaign when landing enrichment fails', async () => {
  const campaignUrl = `${epicSalesUrl}/publisher-sale`
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) {
        return new Response(
          epicMain([
            {
              __typename: 'StorefrontBreaker',
              type: 'breaker',
              title: 'Publisher Sale',
              description: 'Save on a selection of games.',
              link: { src: campaignUrl, linkText: 'Browse' },
            },
          ])
        )
      }
      if (url === campaignUrl) return new Response('Unavailable', { status: 503 })
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [
    {
      sourceUid: 'epic-storefront:publisher%20sale',
      name: 'Publisher Sale',
      storeSlug: 'epic-games-store',
      state: 'live',
      lifecycleBasis: 'official-source',
      officialUrl: campaignUrl,
      sourceUrl: epicSalesUrl,
    },
  ])
})

test('Epic omits a landing-dependent candidate when enrichment fails without a safe public name', async () => {
  const campaignUrl = `${epicSalesUrl}/unnamed-campaign`
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) {
        return new Response(
          epicMain([
            {
              __typename: 'StorefrontBreaker',
              type: 'breaker',
              description: 'Save on a selection of games during our sale.',
              link: { src: campaignUrl, linkText: 'Browse' },
            },
          ])
        )
      }
      if (url === campaignUrl) return new Response('Unavailable', { status: 503 })
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [])
})

test('Epic keeps the primary identity when a valid landing names a different ended campaign', async () => {
  const campaignUrl = `${epicSalesUrl}/publisher-sale`
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) {
        return new Response(
          epicMain([
            {
              __typename: 'StorefrontBreaker',
              title: 'Publisher Sale',
              description: 'Save on a selection of games.',
              link: { src: campaignUrl },
            },
          ])
        )
      }
      if (url === campaignUrl) {
        return new Response(
          epicLanding({
            title: 'Summer Sale',
            description: 'Summer Sale has ended, but more deals await.',
          })
        )
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [
    {
      sourceUid: 'epic-storefront:publisher%20sale',
      name: 'Publisher Sale',
      storeSlug: 'epic-games-store',
      state: 'live',
      lifecycleBasis: 'official-source',
      officialUrl: campaignUrl,
      sourceUrl: epicSalesUrl,
    },
  ])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Epic still enriches a current campaign from an exact-name landing', async () => {
  const campaignUrl = `${epicSalesUrl}/publisher-sale`
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) {
        return new Response(
          epicMain([
            {
              __typename: 'StorefrontBreaker',
              title: 'Publisher Sale',
              description: 'Save on a selection of games.',
              link: { src: campaignUrl },
            },
          ])
        )
      }
      if (url === campaignUrl) {
        return new Response(
          epicLanding({
            title: 'Publisher Sale',
            description: 'Publisher Sale ends September 10, 2026 at 1:00 PM UTC.',
          })
        )
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].name, 'Publisher Sale')
  assert.equal(result.campaigns[0].sourceUid, 'epic-storefront:publisher%20sale')
  assert.deepEqual(result.campaigns[0].ends, {
    precision: 'datetime',
    value: '2026-09-10T13:00:00+00:00',
  })
  assert.equal(
    result.campaigns[0].artworkUrl,
    'https://static-assets-prod.epicgames.com/campaign.jpg'
  )
})

test('Epic separates concise public names from campaign-level qualification', async () => {
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async () =>
      new Response(
        epicMain([
          {
            __typename: 'StorefrontBreaker',
            title: 'Black Friday',
            description: 'Save on a selection of games and DLC.',
          },
          {
            __typename: 'StorefrontBreaker',
            title: 'Publisher Week',
            description: 'Save on select games.',
          },
          {
            __typename: 'StorefrontBreaker',
            title: 'Gamescom',
            description: 'Discounts on multiple titles.',
          },
          {
            __typename: 'StorefrontBreaker',
            title: 'Holiday Event',
            description: 'Save on a range of games.',
          },
          {
            __typename: 'StorefrontBreaker',
            title: 'Game Spotlight',
            description: 'Explore a selection of games.',
          },
        ])
      ),
  })

  assert.deepEqual(
    result.campaigns.map(({ name }) => name),
    ['Black Friday', 'Publisher Week', 'Gamescom', 'Holiday Event']
  )
})

test('Epic reuses a unique known source UID when the same named campaign gains a landing', async () => {
  const campaignUrl = `${epicSalesUrl}/publisher-sale`
  const known = epicKnown({
    campaignKey: 'publisher-sale',
    sourceUid: 'epic-existing:publisher-sale',
    name: 'Publisher Sale',
    officialUrl: epicSalesUrl,
    endsAt: '2026-08-30T18:00:00Z',
  })
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) {
        return new Response(
          epicMain([
            {
              __typename: 'StorefrontBreaker',
              title: 'Publisher Sale',
              description: 'Save on a selection of games.',
              link: { src: campaignUrl },
            },
          ])
        )
      }
      if (url === campaignUrl) {
        return new Response(
          epicLanding({
            title: 'Publisher Sale',
            description: 'Publisher Sale has ended, but more deals await.',
          })
        )
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].sourceUid, known.sourceUid)
  assert.equal(result.campaigns[0].officialUrl, campaignUrl)
  assert.equal(result.campaigns[0].state, 'live')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Epic reuses a unique known source UID when the same named campaign loses its landing', async () => {
  const campaignUrl = `${epicSalesUrl}/publisher-sale`
  const known = epicKnown({
    campaignKey: 'publisher-sale',
    sourceUid: 'epic-existing:publisher-sale-with-landing',
    name: 'Publisher Sale',
    officialUrl: campaignUrl,
  })
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) {
        return new Response(
          epicMain([
            {
              __typename: 'StorefrontBreaker',
              title: 'Publisher Sale',
              description: 'Save on a selection of games.',
            },
          ])
        )
      }
      if (url === campaignUrl) {
        return new Response(
          epicLanding({
            title: 'Publisher Sale',
            description: 'Publisher Sale remains live.',
          })
        )
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].sourceUid, known.sourceUid)
})

test('Epic never chooses arbitrarily between duplicate known public names', async () => {
  const knownCampaigns = ['one', 'two'].map((sourceUid) =>
    epicKnown({
      campaignKey: sourceUid,
      sourceUid: `epic-existing:${sourceUid}`,
      name: 'Publisher Sale',
      officialUrl: epicSalesUrl,
    })
  )
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns,
    fetch: async () =>
      new Response(
        epicMain([
          {
            __typename: 'StorefrontBreaker',
            title: 'Publisher Sale',
            description: 'Save on a selection of games.',
          },
        ])
      ),
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].sourceUid, 'epic-storefront:publisher%20sale')
  assert.equal(
    knownCampaigns.some(
      ({ sourceUid }) => sourceUid === result.campaigns[0].sourceUid
    ),
    false
  )
})

test('Epic source UID matching never correlates substring-only campaign names', async () => {
  const known = epicKnown({
    campaignKey: 'publisher-sale',
    sourceUid: 'epic-existing:publisher-sale',
    name: 'Publisher Sale',
    officialUrl: epicSalesUrl,
  })
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async () =>
      new Response(
        epicMain([
          {
            __typename: 'StorefrontBreaker',
            title: 'Publisher Sale Deluxe',
            description: 'Save on a selection of games.',
          },
        ])
      ),
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(
    result.campaigns[0].sourceUid,
    'epic-storefront:publisher%20sale%20deluxe'
  )
})

test('Epic new source UIDs preserve punctuation, symbols, and campaign years', async () => {
  const names = [
    'Games & Add-ons Sale',
    'Games Add-ons Sale',
    'Publisher Sale 2025',
    'Publisher Sale 2026',
  ]
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async () =>
      new Response(
        epicMain(
          names.map((title) => ({
            __typename: 'StorefrontBreaker',
            title,
            description: 'Save on a selection of games.',
          }))
        )
      ),
  })

  assert.deepEqual(
    result.campaigns.map(({ name }) => name),
    names
  )
  assert.deepEqual(
    result.campaigns.map(({ sourceUid }) => sourceUid),
    [
      'epic-storefront:games%20%26%20add-ons%20sale',
      'epic-storefront:games%20add-ons%20sale',
      'epic-storefront:publisher%20sale%202025',
      'epic-storefront:publisher%20sale%202026',
    ]
  )
})

test('Epic rejects invalid JSON, GraphQL errors, and malformed envelopes', async (t) => {
  const cases = [
    ['invalid JSON', '{"data":'],
    ['GraphQL errors', JSON.stringify({ errors: [{ message: 'Unavailable' }] })],
    ['missing data', JSON.stringify({})],
    ['missing Storefront', JSON.stringify({ data: {} })],
    ['missing discoverLayout', JSON.stringify({ data: { Storefront: {} } })],
    [
      'malformed discoverLayout',
      JSON.stringify({ data: { Storefront: { discoverLayout: [] } } }),
    ],
    [
      'wrong layout identity',
      epicMain().replace('Epic Games Sales & Specials', 'Epic Games Store'),
    ],
  ]

  for (const [name, html] of cases) {
    await t.test(name, async () => {
      await assert.rejects(
        runEpicGamesStoreAdapter({
          now: new Date('2026-08-31T00:00:00Z'),
          fetch: async () => new Response(html),
        }),
        (error) =>
          error?.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
      )
    })
  }
})

test('Epic rejects PersistedQueryNotFound without a POST fallback', async () => {
  const calls = []
  await assert.rejects(
    runEpicGamesStoreAdapter({
      now: new Date('2026-08-31T00:00:00Z'),
      fetch: async (input, init) => {
        calls.push(epicGraphqlRequest(input, init))
        return Response.json({
          errors: [
            {
              message: 'PersistedQueryNotFound',
              extensions: { code: 'PERSISTED_QUERY_NOT_FOUND' },
            },
          ],
        })
      },
    }),
    (error) => error?.code === 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE'
  )

  assert.equal(calls.length, 1)
  assert.equal(calls[0].init?.method, 'GET')
  assert.equal(calls[0].operationName, 'storefrontDiscover')
})

test('Epic ends a matching known campaign only from its anchored official landing', async () => {
  const campaignUrl = `${epicSalesUrl}/epic-savings`
  const calls = []
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [epicKnown()],
    fetch: async (input, init) => {
      const request = epicGraphqlRequest(input, init)
      const url = epicRequestedPublicUrl(input)
      calls.push(request)
      if (url === epicSalesUrl) return new Response(epicMain())
      if (url === campaignUrl) {
        return new Response(
          epicLanding({
            title: 'Epic Savings Sale',
            description: 'Epic Savings Sale has ended, but more deals await.',
          })
        )
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [campaignUrl])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].variables.layoutSlug, null)
  assert.equal(calls[1].variables.layoutSlug, 'epic-savings')
  assert.equal(calls[1].url.origin + calls[1].url.pathname, epicGraphqlUrl)
  assert.equal(calls[1].init?.method, 'GET')
})

test('Epic requires an exact known name even when its official landing URL matches', async () => {
  const summerUrl = `${epicSalesUrl}/summer-sale`
  const known = epicKnown({ officialUrl: summerUrl })
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [known],
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) return new Response(epicMain())
      if (url === summerUrl) {
        return new Response(
          epicLanding({
            title: 'Summer Sale',
            description: 'Summer Sale has ended, but more deals await.',
          })
        )
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Epic preserves a known campaign when its landing verification fails', async () => {
  const campaignUrl = `${epicSalesUrl}/epic-savings`
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [epicKnown()],
    fetch: async (input) =>
      epicRequestedPublicUrl(input) === epicSalesUrl
        ? new Response(epicMain())
        : new Response('Unavailable', { status: 503 }),
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.equal(campaignUrl, epicKnown().officialUrl)
})

test('Epic current evidence dominates a stale known exact end', async () => {
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [
      epicKnown({
        sourceUid: 'epic-storefront:deals-of-the-week',
        name: 'Deals of the Week',
        officialUrl: epicDealsUrl,
        endsAt: '2026-08-30T18:00:00Z',
      }),
    ],
    fetch: async () => new Response(epicMain([epicDealsOfTheWeek()])),
  })

  assert.equal(result.campaigns.length, 1)
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Epic partial coverage does not end a known campaign absent from the main surface', async () => {
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    knownCampaigns: [
      epicKnown({
        sourceUid: 'epic-storefront:deals-of-the-week',
        name: 'Deals of the Week',
        officialUrl: epicDealsUrl,
      }),
    ],
    fetch: async () => new Response(epicMain()),
  })

  assert.equal(result.coverage, 'partial')
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
})

test('Epic validates a linked campaign landing once and deduplicates its stable identity', async () => {
  const campaignUrl = `${epicSalesUrl}/epic-savings`
  const calls = []
  const currentModule = {
    __typename: 'StorefrontBreaker',
    type: 'breaker',
    title: 'Epic Savings Sale',
    description: 'Save on a selection of games and add-ons.',
    link: { src: `${campaignUrl}?lang=en-US#hero`, linkText: 'Browse' },
  }
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      calls.push(url)
      if (url === epicSalesUrl) {
        return new Response(epicMain([currentModule, currentModule]))
      }
      if (url === campaignUrl) {
        return new Response(
          epicLanding({
            title: 'Epic Savings Sale',
            description: 'Epic Savings Sale is live with deals on select games.',
          })
        )
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.equal(result.campaigns.length, 1)
  assert.equal(
    result.campaigns[0].sourceUid,
    'epic-storefront:epic%20savings%20sale'
  )
  assert.equal(result.campaigns[0].name, 'Epic Savings Sale')
  assert.equal(result.campaigns[0].officialUrl, campaignUrl)
  assert.equal(result.campaigns[0].state, 'live')
  assert.equal(
    calls.filter((url) => url === campaignUrl).length,
    1
  )
})

test('Epic accepts a campaign-level games and add-ons sale but excludes free and hardware-only modules', async () => {
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-08-31T00:00:00Z'),
    fetch: async () =>
      new Response(
        epicMain([
          {
            __typename: 'StorefrontBreaker',
            title: 'Games & Add-ons Sale',
            description:
              'Save on a selection of games and DLC add-ons, plus a free giveaway.',
            link: { href: '/browse?tag=games-and-add-ons-sale' },
          },
          {
            __typename: 'StorefrontBreaker',
            title: 'Free Games Sale',
            description: 'Claim free games only.',
            link: { href: '/free-games' },
          },
          {
            __typename: 'StorefrontBreaker',
            title: 'Hardware Sale',
            description: 'Controllers and headsets only.',
            link: { href: '/browse?tag=hardware' },
          },
          {
            __typename: 'StorefrontBreaker',
            title: 'Free Play Days',
            description: 'Play selected games for free this weekend.',
            link: { href: '/browse?tag=free-play-days' },
          },
        ])
      ),
  })

  assert.deepEqual(
    result.campaigns.map(({ name }) => name),
    ['Games & Add-ons Sale']
  )
})

test('Steam accepts current official seasonal headings in both English date orders', async () => {
  for (const dates of [
    '17 December, 2026 - 4 January, 2027',
    'December 17, 2026 - January 4, 2027',
  ]) {
    const result = await runSteamAdapter({
      now: new Date('2026-09-11T02:00:00Z'),
      fetch: async (input) => new Response(input.toString().includes('partner.steamgames.com')
        ? `<main>Upcoming Steam Events Seasonal Sales Winter Sale 2026 | ${dates}</main>`
        : ''),
    })
    assert.equal(result.campaigns.length, 1)
    assert.equal(result.campaigns[0].name, 'Steam Winter Sale')
    assert.equal(result.campaigns[0].state, 'upcoming')
    assert.deepEqual(result.campaigns[0].starts, { precision: 'date', value: '2026-12-17' })
    assert.deepEqual(result.campaigns[0].ends, { precision: 'date', value: '2027-01-04' })
  }
})

test('Steam retires a known sale from official partner timing after partial discovery loses it', async () => {
  const url = 'https://store.steampowered.com/sale/ExampleFranchiseSale'
  const known = { ...currentCampaign, sourceUid: url, officialUrl: url, campaignKey: 'known', state: 'live' }
  for (const fail of [false, true]) {
    const result = await runSteamAdapter({
      now: new Date('2026-09-11T02:00:00Z'), knownCampaigns: [known],
      fetch: async (input) => {
        if (input.toString().includes('partner.steamgames.com')) return new Response('<main>Upcoming Steam Events</main>')
        if (input.toString().startsWith(url)) {
          if (fail) return new Response('', { status: 503 })
          return new Response(`<div data-partnereventstore='[{"rtime32_start_time":${Date.parse('2026-08-21T00:43:00Z') / 1000},"rtime32_end_time":${Date.parse('2026-09-01T17:00:00Z') / 1000}}]'></div>`)
        }
        return new Response('')
      },
    })
    assert.deepEqual(result.campaigns, [])
    assert.deepEqual(result.explicitlyEndedSourceUids, fail ? [] : [url])
  }
})

test('Steam preserves publisher campaign identity despite discount taglines and anniversary headlines', () => {
  assert.equal(extractSteamCampaignTitle('<title>Blizzard Publisher Sale – Save up to 75% off</title>'), 'Blizzard Publisher Sale')
  const anniversary = `<title>20 YEARS OF EXAMPLE GAMES</title>
    <div data-groupvanityinfo='[{"group_name":"Example Games Official"}]'></div>`
  assert.equal(extractSteamCampaignTitle(anniversary, 'Publisher Sale'), 'Example Games Publisher Sale')
  assert.equal(extractSteamCampaignTitle(anniversary, 'Learn more'), null)
  assert.equal(extractSteamCampaignTitle('<title>Publisher Sale</title>', 'Publisher Sale'), null)
})

test('Steam News is-here announcement confirms Live without using publication time as start', async () => {
  const result = await runSteamAdapter({
    now: new Date('2026-09-11T02:00:00Z'),
    fetch: async (input) => {
      const url = input.toString()
      if (url.includes('partner.steamgames.com')) return new Response('<main>Upcoming Steam Events 2026 Fests Sep 10 Sep 14 Programming Fest Registration details Next Fest</main>')
      if (url.includes('api.steampowered.com')) return Response.json({ appnews: { newsitems: [{
        title: 'Steam Programming Fest is here!',
        contents: 'See you NOW for Steam Programming Fest, on through September 14th at 10 am PT.',
        feedname: 'steam_community_blog',
        date: Date.parse('2026-09-10T17:12:58Z') / 1000,
        url: 'https://steamcommunity.com/ogg/593110/announcements/detail/696523723786682499',
      }] } })
      return new Response('')
    },
  })
  assert.equal(result.campaigns.length, 1)
  assert.equal(result.campaigns[0].state, 'live')
  assert.deepEqual(result.campaigns[0].starts, { precision: 'date', value: '2026-09-10' })
  assert.deepEqual(result.campaigns[0].ends, { precision: 'datetime', value: '2026-09-14T10:00:00-07:00' })
})

test('Steam preserves date-only announcements as upcoming until a live surface confirms them', async () => {
  const html = `
    <main>Upcoming Steam Events
      Seasonal Sales Autumn Sale | October 1 - October 8, 2026
      2026 Fests Oct 26 Nov 2 Steam Scream V Registration details Next Fest
    </main>
  `

  const result = await runSteamAdapter({
    now: new Date('2026-10-03T00:00:00Z'),
    fetch: async (input) =>
      new Response(
        input
          .toString()
          .includes('partner.steamgames.com')
          ? html
          : ''
      ),
  })

  const autumn = result.campaigns.find(
    ({ name }) =>
      name === 'Steam Autumn Sale'
  )

  assert.equal(autumn?.state, 'upcoming')

  assert.deepEqual(autumn?.starts, {
    precision: 'date',
    value: '2026-10-01',
  })

  assert.deepEqual(autumn?.ends, {
    precision: 'date',
    value: '2026-10-08',
  })

  assert.equal(result.sourceUrls.length, 3)
})

test('Steam News officially confirms a calendar Fest live with an exact Pacific end', async () => {
  const calendarHtml = `
    <main>Upcoming Steam Events
      2026 Fests Aug 31 Sep 7 Steam PvE Survival Crafting Fest Registration details Next Fest
    </main>
  `

  const announcementUrl =
    'https://steamcommunity.com/ogg/593110/announcements/detail/713410954077929731'

  const newsPayload = {
    appnews: {
      newsitems: [
        {
          title:
            'Steam PvE Survival Crafting Fest is here!',
          contents:
            "Steam's PvE Survival Crafting Fest is on now through September 7th at 10 a.m. PT, with a full week of discounts.",
          feedname:
            'steam_community_blog',
          date:
            Date.parse(
              '2026-08-31T17:09:41Z'
            ) / 1000,
          url: announcementUrl,
        },
      ],
    },
  }

  const fetcher = async (input) => {
    const url = input.toString()

    if (
      url.includes(
        'partner.steamgames.com'
      )
    ) {
      return new Response(calendarHtml)
    }

    if (
      url.startsWith(
        'https://store.steampowered.com/'
      )
    ) {
      return new Response('')
    }

    if (
      url.startsWith(
        'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/'
      )
    ) {
      return Response.json(newsPayload)
    }

    throw new Error(
      `Unexpected Steam URL: ${url}`
    )
  }

  const current = await runSteamAdapter({
    now: new Date(
      '2026-09-06T22:00:00Z'
    ),
    fetch: fetcher,
  })

  const live = current.campaigns.find(
    ({ name }) =>
      name ===
      'Steam PvE Survival Crafting Fest'
  )

  assert.equal(live?.state, 'live')

  assert.equal(
    live?.lifecycleBasis,
    'official-source'
  )

  assert.deepEqual(live?.starts, {
    precision: 'date',
    value: '2026-08-31',
  })

  assert.deepEqual(live?.ends, {
    precision: 'datetime',
    value:
      '2026-09-07T10:00:00-07:00',
  })

  assert.equal(
    live?.officialUrl,
    announcementUrl
  )

  assert.match(
    live?.sourceUrl ?? '',
    /^https:\/\/api\.steampowered\.com\/ISteamNews\/GetNewsForApp\/v2\//
  )

  const afterExactEnd =
    await runSteamAdapter({
      now: new Date(
        '2026-09-07T17:00:01Z'
      ),
      fetch: fetcher,
      knownCampaigns: [{ ...live, campaignKey: 'known' }],
    })

  assert.deepEqual(afterExactEnd.campaigns, [])
  assert.deepEqual(afterExactEnd.explicitlyEndedSourceUids, [live.sourceUid])
})

test('Ubisoft evaluates every campaign link and does not retain the former ten-item cap', async () => {
  const sourceUrl = 'https://store.ubisoft.com/us/deals'
  const links = Array.from(
    { length: 11 },
    (_, index) =>
      `<a href="https://store.ubisoft.com/us/campaign-${index}-sale">Campaign ${index} sale</a>`
  ).join('')
  const result = await runUbisoftStoreAdapter({
    now: new Date('2026-08-26T00:00:00Z'),
    fetch: async (input) =>
      new Response(
        input.toString() === sourceUrl
          ? links
          : '<meta property="og:title" content="Campaign Sale"><p>Save now.</p>'
      ),
  })
  assert.equal(result.campaigns.length, 11)
})

test('Battle.net follows feed pagination and does not truncate qualifying campaigns', async () => {
  const articleBase = 'https://news.blizzard.com/en-us/article/'
  const fetcher = async (input) => {
    const url = input.toString()
    if (url.includes('/api/feed/blizzard')) {
      const offset = Number(new URL(url).searchParams.get('offset'))
      return Response.json({
        contentItems:
          offset === 15
            ? Array.from({ length: 13 }, (_, index) => ({
                properties: {
                  title: `Battle.net Campaign ${index} Sale`,
                  summary: 'Save on multiple Battle.net games.',
                  newsUrl: `${articleBase}${index}/campaign-${index}-sale`,
                },
              }))
            : [],
        pagination: {
          offset,
          limit: 15,
          hasNextPage: offset < 30,
        },
      })
    }
    if (url.startsWith(articleBase)) {
      return new Response(
        '<meta property="og:title" content="Battle.net Campaign Sale"><p>Sale ends on September 14, 2026 at 10:00 am PDT.</p>'
      )
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const result = await runBattleNetAdapter({
    now: new Date('2026-08-26T00:00:00Z'),
    fetch: fetcher,
  })

  assert.equal(result.campaigns.length, 13)
  assert.equal(result.sourceUrls.length, 3)
})

test('known campaigns leaving a partial discovery feed remain active', () => {
  assert.deepEqual(
    campaignKeysToEnd({
      sourceSucceeded: true,
      coverage: 'partial',
      activeCampaigns: [active({ campaign_key: 'battle-known' })],
      detectedCampaigns: [],
      explicitlyEndedSourceUids: [],
      now: new Date('2026-08-26T00:00:00Z'),
    }),
    []
  )
})

test('Xbox Store reads a date-only end from embedded channel metadata for a known campaign', async () => {
  const sourceUrl =
    'https://www.xbox.com/en-US/promotions/sales/sales-and-specials'
  const campaignKey =
    'CampsiteChannel.Games.Sale.2026.gamescomsale0825'
  const sourceUid = campaignKey.toLowerCase()
  const officialUrl =
    `https://www.xbox.com/games/browse/${campaignKey}`

  const landingHtml = `
    <html>
      <head>
        <title>gamescom Sale | XBOX</title>
      </head>
      <body>
        <script>
          {
            "channels": {
              "channelMetadata": {
                "CAMPSITECHANNEL.GAMES.SALE.2026.GAMESCOMSALE0825": {
                  "type": 2,
                  "data": {
                    "channelTitleModuleData": {
                      "title": "gamescom Sale",
                      "backgroundColor": "#000000",
                      "description": "Save up to 50%. Sale ends 8\\u002F31.",
                      "foregroundColor": "#ffffff"
                    },
                    "isFilterable": true
                  }
                }
              }
            }
          }
        </script>
      </body>
    </html>
  `

  const result = await runMicrosoftStoreAdapter({
    now: new Date('2026-09-06T12:00:00Z'),
    knownCampaigns: [
      {
        campaignKey: 'microsoft-store-known-gamescom',
        sourceUid,
        name: 'gamescom Sale',
        state: 'live',
        officialUrl,
        sourceUrl,
      },
    ],
    fetch: async (input) => {
      const url = input.toString()

      if (url === sourceUrl) {
        return responseAt(
          '<html><body><h1>XBOX Sales & Specials</h1></body></html>',
          sourceUrl,
          { status: 200 }
        )
      }

      if (url === officialUrl) {
        return responseAt(
          landingHtml,
          officialUrl,
          { status: 200 }
        )
      }

      throw new Error(`Unexpected Xbox URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns, [])
  assert.deepEqual(
    result.explicitlyEndedSourceUids,
    [sourceUid]
  )
})


// SALES COVERAGE INTEGRITY PASS - STAGE 1A

test('Nintendo News preserves an announced date-only eShop campaign as upcoming without inventing an hour', async () => {
  const salesUrl =
    'https://www.nintendo.com/us/store/sales-and-deals/'

  const newsUrl =
    'https://www.nintendo.com/us/whatsnew/'

  const articleUrl =
    'https://www.nintendo.com/us/whatsnew/adventure-awaits-nintendo-of-america-announces-customer-appreciation-sale/'

  const newsIndex = `
    <script id="__NEXT_DATA__">${JSON.stringify({
      props: {
        pageProps: {
          initialApolloState: {
            'NewsArticle:customer-appreciation': {
              __typename: 'NewsArticle',
              tags: [
                {
                  __ref:
                    'ContentTag:articleCategoryPromotions',
                },
              ],
              title:
                'Adventure awaits! Nintendo of America announces Customer Appreciation Sale',
              'url({"relative":true})':
                '/us/whatsnew/adventure-awaits-nintendo-of-america-announces-customer-appreciation-sale/',
            },
          },
        },
      },
    })}</script>
  `

  const result =
    await runNintendoEshopAdapter({
      now: new Date(
        '2026-09-10T18:00:00Z'
      ),
      fetch: async (input) => {
        const url = input.toString()

        if (url === salesUrl) {
          return responseAt(
            '<html><body></body></html>',
            salesUrl
          )
        }

        if (url === newsUrl) {
          return responseAt(
            newsIndex,
            newsUrl
          )
        }

        if (url === articleUrl) {
          return responseAt(
            `
              <html>
                <head>
                  <meta
                    property="og:title"
                    content="Adventure awaits! Nintendo of America announces Customer Appreciation Sale"
                  >
                </head>
                <body>
                  <p>09/10/26</p>

                  <p>
                    Nintendo of America is excited
                    to announce the Customer
                    Appreciation Sale.
                  </p>

                  <p>
                    The sale runs from September 12
                    through September 26 across
                    Nintendo eShop, Nintendo Store,
                    and participating retail
                    locations.
                  </p>
                </body>
              </html>
            `,
            articleUrl
          )
        }

        throw new Error(
          `Unexpected Nintendo URL: ${url}`
        )
      },
    })

  const detected =
    result.campaigns.find((entry) =>
      /Customer Appreciation Sale/i.test(
        entry.name
      )
    )

  assert.ok(detected)

  assert.equal(
    detected.name,
    'Customer Appreciation Sale'
  )

  assert.equal(
    detected.state,
    'upcoming'
  )

  assert.equal(
    detected.lifecycleBasis,
    'official-source'
  )

  assert.deepEqual(
    detected.starts,
    {
      precision: 'date',
      value: '2026-09-12',
    }
  )

  assert.deepEqual(
    detected.ends,
    {
      precision: 'date',
      value: '2026-09-26',
    }
  )
})

test('GOG rejects old discovery without retiring known campaigns from slug years', async () => {
  const homeUrl =
    'https://www.gog.com/en/'

  const feedUrl =
    'https://www.gog.com/frontpage/rss'

  const compactDateUrl =
    'https://www.gog.com/promo/20240105_classic_winter_sale'

  const standaloneYearUrl =
    'https://www.gog.com/promo/weekly_deals_1_january_2024'

  const result = await runGogAdapter({
    now: new Date(
      '2026-09-10T18:00:00Z'
    ),

    knownCampaigns: [
      {
        campaignKey:
          'gog-classic-winter',
        sourceUid:
          compactDateUrl,
        name:
          'Classic Winter Sale',
        state:
          'live',
        officialUrl:
          compactDateUrl,
        sourceUrl:
          homeUrl,
      },
      {
        campaignKey:
          'gog-weekly-2024',
        sourceUid:
          standaloneYearUrl,
        name:
          'Weekly Sale',
        state:
          'live',
        officialUrl:
          standaloneYearUrl,
        sourceUrl:
          homeUrl,
      },
    ],

    fetch: async (input) => {
      const url = input.toString()
      if (url === gogCurrentUrl) return Response.json({ tabs: [] })

      if (url === homeUrl) {
        return responseAt(
          validGogHome(
            `
              <a href="${compactDateUrl}">
                Classic Winter Sale
              </a>

              <a href="${standaloneYearUrl}">
                Weekly Sale
              </a>
            `
          ),
          homeUrl
        )
      }

      if (url === feedUrl) {
        return responseAt(
          gogFeed(),
          feedUrl
        )
      }

      if (
        url === compactDateUrl ||
        url === standaloneYearUrl
      ) {
        return responseAt(
          `
            <html>
              <head>
                <meta
                  property="og:title"
                  content="Historical Sale"
                >
              </head>

              <body>
                <h1>Historical Sale</h1>
                <p>
                  %hours%h %minutes%m
                  %seconds%s left
                </p>
              </body>
            </html>
          `,
          url
        )
      }

      throw new Error(
        `Unexpected GOG URL: ${url}`
      )
    },
  })

  assert.equal(
    result.campaigns.length,
    0
  )

  assert.deepEqual(
    result.explicitlyEndedSourceUids,
    []
  )
})

test('GOG rejects and retires a campaign whose official landing explicitly says it is over', async () => {
  const homeUrl =
    'https://www.gog.com/en/'

  const feedUrl =
    'https://www.gog.com/frontpage/rss'

  const campaignUrl =
    'https://www.gog.com/back-to-school-sale'

  const persistedUid =
    'https://www.gog.com/en/back-to-school-sale'

  const result = await runGogAdapter({
    now: new Date(
      '2026-09-10T18:00:00Z'
    ),

    knownCampaigns: [
      {
        campaignKey:
          'gog-back-to-school',
        sourceUid:
          persistedUid,
        name:
          'Back To School Sale',
        state:
          'live',
        officialUrl:
          campaignUrl,
        sourceUrl:
          homeUrl,
      },
    ],

    fetch: async (input) => {
      const url = input.toString()
      if (url === gogCurrentUrl) return Response.json({ tabs: [] })

      if (url === homeUrl) {
        return responseAt(
          validGogHome(
            `
              <a href="${campaignUrl}">
                Back To School Sale
              </a>
            `
          ),
          homeUrl
        )
      }

      if (url === feedUrl) {
        return responseAt(
          gogFeed(),
          feedUrl
        )
      }

      if (url === campaignUrl) {
        return responseAt(
          `
            <html>
              <head>
                <meta
                  property="og:title"
                  content="Back To School Sale"
                >
              </head>

              <body>
                <h1>
                  Back To School Sale
                </h1>

                <p>
                  Aaaand it\u2019s over!
                </p>
              </body>
            </html>
          `,
          campaignUrl
        )
      }

      throw new Error(
        `Unexpected GOG URL: ${url}`
      )
    },
  })

  assert.equal(
    result.campaigns.length,
    0
  )

  assert.deepEqual(
    result.explicitlyEndedSourceUids,
    [persistedUid]
  )
})

test('GOG current exact official evidence overrides an old year-stamped URL identity', async () => {
  const homeUrl =
    'https://www.gog.com/en/'

  const feedUrl =
    'https://www.gog.com/frontpage/rss'

  const reusedUrl =
    'https://www.gog.com/promo/20240105_classic_winter_sale'

  const result = await runGogAdapter({
    now: new Date(
      '2026-09-10T18:00:00Z'
    ),

    knownCampaigns: [
      {
        campaignKey:
          'gog-reused-url',
        sourceUid:
          reusedUrl,
        name:
          'Classic Winter Sale',
        state:
          'live',
        officialUrl:
          reusedUrl,
        sourceUrl:
          homeUrl,
      },
    ],

    fetch: async (input) => {
      const url = input.toString()
      if (url === gogCurrentUrl) return Response.json({ tabs: [] })

      if (url === homeUrl) {
        return responseAt(
          validGogHome(
            `
              <a href="${reusedUrl}">
                Classic Winter Sale
              </a>
            `
          ),
          homeUrl
        )
      }

      if (url === feedUrl) {
        return responseAt(
          gogFeed(),
          feedUrl
        )
      }

      if (url === reusedUrl) {
        return responseAt(
          `
            <html>
              <head>
                <meta
                  property="og:title"
                  content="Classic Winter Sale"
                >
              </head>

              <body>
                <h1>
                  Classic Winter Sale
                </h1>

                <p>
                  The sale ends September 20,
                  2026 at 1:00 PM UTC.
                </p>
              </body>
            </html>
          `,
          reusedUrl
        )
      }

      throw new Error(
        `Unexpected GOG URL: ${url}`
      )
    },
  })

  assert.equal(
    result.campaigns.length,
    1
  )

  assert.equal(
    result.campaigns[0].sourceUid,
    reusedUrl
  )

  assert.deepEqual(
    result.explicitlyEndedSourceUids,
    []
  )
})


// SALES COVERAGE INTEGRITY PASS - STAGE 1A FINALIZE

test('Nintendo Store live evidence replaces the matching News upcoming identity without duplicating the campaign', async () => {
  const salesUrl =
    'https://www.nintendo.com/us/store/sales-and-deals/'

  const newsUrl =
    'https://www.nintendo.com/us/whatsnew/'

  const storeUrl =
    'https://www.nintendo.com/us/store/sales-and-deals/customer-appreciation/'

  const articleUrl =
    'https://www.nintendo.com/us/whatsnew/adventure-awaits-nintendo-of-america-announces-customer-appreciation-sale/'

  const newsIndex = `
    <script id="__NEXT_DATA__">${JSON.stringify({
      props: {
        pageProps: {
          initialApolloState: {
            'NewsArticle:customer-appreciation-transition': {
              __typename: 'NewsArticle',
              tags: [
                {
                  __ref:
                    'ContentTag:articleCategoryPromotions',
                },
              ],
              title:
                'Adventure awaits! Nintendo of America announces Customer Appreciation Sale',
              'url({"relative":true})':
                '/us/whatsnew/adventure-awaits-nintendo-of-america-announces-customer-appreciation-sale/',
            },
          },
        },
      },
    })}</script>
  `

  const result =
    await runNintendoEshopAdapter({
      now: new Date(
        '2026-09-13T18:00:00Z'
      ),

      fetch: async (input) => {
        const url = input.toString()

        if (url === salesUrl) {
          return responseAt(
            `
              <html>
                <body>
                  <a href="/us/store/sales-and-deals/customer-appreciation/">
                    Customer Appreciation Sale
                  </a>
                </body>
              </html>
            `,
            salesUrl
          )
        }

        if (url === storeUrl) {
          return responseAt(
            `
              <html>
                <head>
                  <meta
                    property="og:title"
                    content="Customer Appreciation Sale - Nintendo"
                  >
                </head>
                <body>
                  <h1>Customer Appreciation Sale</h1>
                </body>
              </html>
            `,
            storeUrl
          )
        }

        if (url === newsUrl) {
          return responseAt(
            newsIndex,
            newsUrl
          )
        }

        if (url === articleUrl) {
          return responseAt(
            `
              <html>
                <head>
                  <meta
                    property="og:title"
                    content="Adventure awaits! Nintendo of America announces Customer Appreciation Sale \u2014 News \u2014 Nintendo Official Site"
                  >
                </head>
                <body>
                  <p>09/10/26</p>
                  <p>
                    The sale runs from September 12
                    through September 26 across
                    Nintendo eShop.
                  </p>
                </body>
              </html>
            `,
            articleUrl
          )
        }

        throw new Error(
          `Unexpected Nintendo transition URL: ${url}`
        )
      },
    })

  const matching =
    result.campaigns.filter(
      (entry) =>
        entry.name.toLowerCase() ===
        'customer appreciation sale'
    )

  assert.equal(
    matching.length,
    1
  )

  assert.equal(
    matching[0].state,
    'live'
  )

  assert.equal(
    matching[0].officialUrl,
    storeUrl
  )

  assert.equal(
    matching[0].sourceUrl,
    salesUrl
  )
})


// SALES COVERAGE INTEGRITY PASS - STAGE 1B

test('Epic discovers an official campaign landing nested inside a spotlight card group without traversing product offers', async () => {
  const campaignUrl =
    `${epicSalesUrl}/end-of-summer-sale`

  const calls = []

  const result =
    await runEpicGamesStoreAdapter({
      now: new Date(
        '2026-09-10T20:30:00Z'
      ),

      fetch: async (input, init) => {
        const request =
          epicGraphqlRequest(
            input,
            init
          )

        calls.push(request)

        const url =
          epicRequestedPublicUrl(
            input
          )

        if (url === epicSalesUrl) {
          return new Response(
            epicMain([
              {
                __typename:
                  'StorefrontSubModules',
                type:
                  'subModules',
                title:
                  'Featured Sales',
                cards: [
                  {
                    __typename:
                      'StorefrontCardGroup',
                    type:
                      'cardGroup',
                    title:
                      'End of Summer Sale Spotlight',
                    link: {
                      src:
                        campaignUrl,
                      linkText:
                        'Save Now',
                    },
                    offers: [
                      {
                        id:
                          'individual-product-must-not-be-used',
                        price: {
                          discount:
                            50,
                        },
                      },
                    ],
                  },
                  {
                    __typename:
                      'StorefrontCard',
                    title:
                      'Example Individual Game',
                    offer: {
                      namespace:
                        'example-game',
                      id:
                        'example-offer',
                    },
                    link: {
                      src:
                        '/p/example-individual-game',
                      linkText:
                        'Buy Now',
                    },
                  },
                ],
              },
            ])
          )
        }

        if (url === campaignUrl) {
          return new Response(
            epicLanding({
              title:
                'End of Summer Sale',

              description:
                'Enjoy limited-time offers on a wide selection of games with savings up to 75% in the End of Summer Sale. Deals end September 17, 11am ET.',
            })
          )
        }

        throw new Error(
          `Unexpected Epic URL: ${url}`
        )
      },
    })

  assert.equal(
    result.campaigns.length,
    1
  )

  assert.deepEqual(
    result.campaigns[0],
    {
      sourceUid:
        'epic-storefront:end%20of%20summer%20sale',

      name:
        'End of Summer Sale',

      storeSlug:
        'epic-games-store',

      state:
        'live',

      lifecycleBasis:
        'official-source',

      officialUrl:
        campaignUrl,

      sourceUrl:
        epicSalesUrl,

      artworkUrl:
        'https://static-assets-prod.epicgames.com/campaign.jpg',
    }
  )

  assert.equal(
    calls.length,
    2
  )

  assert.deepEqual(
    calls.map(
      ({ variables }) =>
        variables.layoutSlug
    ),
    [
      null,
      'end-of-summer-sale',
    ]
  )

  assert.equal(
    calls.some(
      ({ url }) =>
        /\/p\/|catalog|offer|price/i.test(
          url.toString()
        )
    ),
    false
  )
})


// SALES COVERAGE INTEGRITY PASS - STAGE 1E

test('Nintendo retains a known announcement identity through Store takeover and later News absence', async () => {
  const article = 'https://www.nintendo.com/us/whatsnew/autumn-sale/'
  const store = 'https://www.nintendo.com/us/store/sales-and-deals/autumn-sale/'
  const news = 'https://www.nintendo.com/us/whatsnew/'
  const sales = 'https://www.nintendo.com/us/store/sales-and-deals/'
  let known = { campaignKey: 'known', sourceUid: article, name: 'Autumn Sale', state: 'upcoming', officialUrl: article, sourceUrl: news }
  for (const hasNews of [true, false]) {
    const result = await runNintendoEshopAdapter({
      now: new Date('2026-09-13T18:00:00Z'), knownCampaigns: [known],
      fetch: async (input) => {
        const url = input.toString()
        if (url === sales) return new Response(`<a href="${store}">Autumn Sale</a>`)
        if (url === store) return new Response('<meta property="og:title" content="Autumn Sale - Nintendo">')
        if (url === article) return new Response('<meta property="og:title" content="Autumn Sale"><p>09/10/26</p><p>Nintendo eShop sale runs September 12 through September 26.</p>')
        if (url === news) return new Response(`<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { initialApolloState: hasNews ? { article: {
          __typename: 'NewsArticle', title: 'Autumn Sale', tags: [{ __ref: 'ContentTag:articleCategoryPromotions' }], 'url({"relative":true})': '/us/whatsnew/autumn-sale/',
        } } : {} } } })}</script>`)
        throw new Error(`Unexpected URL ${url}`)
      },
    })
    assert.equal(result.campaigns.length, 1)
    assert.equal(result.campaigns[0].sourceUid, article)
    assert.equal(result.campaigns[0].officialUrl, store)
    assert.equal(result.campaigns[0].state, 'live')
    assert.deepEqual(result.explicitlyEndedSourceUids, [])
    known = { ...result.campaigns[0], campaignKey: 'known' }
  }
})

test('EA future dates override live wording and discovery provenance follows the linking surface', async () => {
  const url = 'https://www.ea.com/news/ea-autumn-sale'
  const fetcher = async (input) => {
    if (input.toString() === eaDealsUrl) return new Response(validEaDeals(`<a href="${url}">EA Autumn Sale</a>`))
    if (input.toString() === eaNewsUrl) return new Response(validEaNews())
    return new Response(`<meta property="og:title" content="EA Autumn Sale">
      <p>The EA Autumn Sale is live now, from September 12 through September 26, 2026.</p>`)
  }
  const future = await runEaAppAdapter({ now: new Date('2026-09-10T18:00:00Z'), fetch: fetcher })
  assert.equal(future.campaigns[0].state, 'upcoming')
  assert.equal(future.campaigns[0].sourceUrl, eaDealsUrl)
  assert.deepEqual(future.campaigns[0].starts, { precision: 'date', value: '2026-09-12' })
  const live = await runEaAppAdapter({ now: new Date('2026-09-15T18:00:00Z'), fetch: fetcher })
  assert.equal(live.campaigns[0].state, 'live')
  const expired = await runEaAppAdapter({ now: new Date('2026-10-01T18:00:00Z'), fetch: fetcher,
    knownCampaigns: [{ ...live.campaigns[0], campaignKey: 'known' }],
  })
  assert.deepEqual(expired.campaigns, [])
  assert.deepEqual(expired.explicitlyEndedSourceUids, [url])
  const fresh = await runEaAppAdapter({ now: new Date('2026-10-01T18:00:00Z'), fetch: fetcher })
  assert.deepEqual(fresh.campaigns, [])
  assert.deepEqual(fresh.explicitlyEndedSourceUids, [])
})

test('EA preserves an official date-only News campaign as upcoming without inventing an hour and accepts live source evidence separately', async () => {
  const campaignUrl =
    'https://www.ea.com/news/ea-autumn-sale'

  const article = `
    <html>
      <head>
        <meta
          property="og:title"
          content="EA Autumn Sale"
        >
        <meta
          property="article:published_time"
          content="2026-09-10T08:00:00Z"
        >
      </head>

      <body>
        <h1>EA Autumn Sale</h1>

        <p>
          The EA Autumn Sale runs from
          Saturday, September 12th through
          Saturday, September 26th with
          savings on multiple EA games
          in the EA app.
        </p>
      </body>
    </html>
  `

  const upcoming =
    await runEaAppAdapter({
      now: new Date(
        '2026-09-10T18:00:00Z'
      ),

      fetch: async (input) => {
        const url = input.toString()

        if (url === eaDealsUrl) {
          return new Response(
            validEaDeals()
          )
        }

        if (url === eaNewsUrl) {
          return new Response(
            validEaNews(
              `<a href="${campaignUrl}">
                EA Autumn Sale
              </a>`
            )
          )
        }

        if (url === campaignUrl) {
          return responseAt(
            article,
            campaignUrl
          )
        }

        throw new Error(
          `Unexpected EA URL: ${url}`
        )
      },
    })

  assert.equal(
    upcoming.campaigns.length,
    1
  )

  const {
    artworkUrl:
      upcomingArtworkUrl,
    ...upcomingCampaign
  } = upcoming.campaigns[0]

  assert.equal(
    upcomingArtworkUrl,
    undefined
  )

  assert.deepEqual(
    upcomingCampaign,
    {
      sourceUid:
        campaignUrl,
      name:
        'EA Autumn Sale',
      storeSlug:
        'ea-app',
      state:
        'upcoming',
      lifecycleBasis:
        'official-source',
      starts: {
        precision:
          'date',
        value:
          '2026-09-12',
      },
      ends: {
        precision:
          'date',
        value:
          '2026-09-26',
      },
      officialUrl:
        campaignUrl,
      sourceUrl:
        eaNewsUrl,
    }
  )

  const liveArticle =
    article.replace(
      'The EA Autumn Sale runs from',
      'The EA Autumn Sale is live now and runs from'
    )

  const live =
    await runEaAppAdapter({
      now: new Date(
        '2026-09-12T18:00:00Z'
      ),

      fetch: async (input) => {
        const url = input.toString()

        if (url === eaDealsUrl) {
          return new Response(
            validEaDeals()
          )
        }

        if (url === eaNewsUrl) {
          return new Response(
            validEaNews(
              `<a href="${campaignUrl}">
                EA Autumn Sale
              </a>`
            )
          )
        }

        if (url === campaignUrl) {
          return responseAt(
            liveArticle,
            campaignUrl
          )
        }

        throw new Error(
          `Unexpected EA live URL: ${url}`
        )
      },
    })

  assert.equal(
    live.campaigns.length,
    1
  )

  assert.equal(
    live.campaigns[0].state,
    'live'
  )

  assert.deepEqual(
    live.campaigns[0].starts,
    {
      precision:
        'date',
      value:
        '2026-09-12',
    }
  )

  assert.deepEqual(
    live.campaigns[0].ends,
    {
      precision:
        'date',
      value:
        '2026-09-26',
    }
  )

  assert.equal(
    live.campaigns[0].artworkUrl,
    undefined
  )

  assert.equal(
    'startsAt' in live.campaigns[0],
    false
  )

  assert.equal(
    'endsAt' in live.campaigns[0],
    false
  )
})


// SALES COVERAGE INTEGRITY PASS - STAGE 1H

test('Battle.net preserves official Upcoming precision and ends known historical campaigns without rediscovering history', async () => {
  const articleBase =
    'https://news.blizzard.com/en-us/article/'

  const exactUpcomingUrl =
    `${articleBase}30000001/battle-net-autumn-sale`

  const dateUpcomingUrl =
    `${articleBase}30000002/battle-net-fall-sale`

  const currentDateEndUrl =
    `${articleBase}30000003/battle-net-classics-sale`

  const historicalExactUrl =
    `${articleBase}30000004/battle-net-summer-sale`

  const historicalDateUrl =
    `${articleBase}30000005/battle-net-spring-sale`

  const knownCampaigns = [
    {
      campaignKey:
        'battle-summer-known',

      sourceUid:
        historicalExactUrl,

      name:
        'Battle.net Summer Sale',

      state:
        'live',

      officialUrl:
        historicalExactUrl,

      sourceUrl:
        'https://news.blizzard.com/en-us/api/feed/blizzard?offset=0',
    },

    {
      campaignKey:
        'battle-spring-known',

      sourceUid:
        historicalDateUrl,

      name:
        'Battle.net Spring Sale',

      state:
        'live',

      officialUrl:
        historicalDateUrl,

      sourceUrl:
        'https://news.blizzard.com/en-us/api/feed/blizzard?offset=0',
    },
  ]

  const articles =
    new Map([
      [
        exactUpcomingUrl,
        `
          <html>
            <head>
              <meta
                property="og:title"
                content="Battle.net Autumn Sale"
              >
            </head>

            <body>
              <script type="application/ld+json">
                {
                  "datePublished":
                    "2026-09-10T17:00:00Z"
                }
              </script>

              <p>
                The Battle.net Autumn Sale
                starts September 20, 2026
                at 10:00 am PDT and ends
                September 27, 2026
                at 10:00 am PDT.
              </p>
            </body>
          </html>
        `,
      ],

      [
        dateUpcomingUrl,
        `
          <html>
            <head>
              <meta
                property="og:title"
                content="Battle.net Fall Sale"
              >
            </head>

            <body>
              <script type="application/ld+json">
                {
                  "datePublished":
                    "2026-09-10T17:00:00Z"
                }
              </script>

              <p>
                The Battle.net Fall Sale
                runs from September 20
                through September 27.
              </p>
            </body>
          </html>
        `,
      ],

      [
        currentDateEndUrl,
        `
          <html>
            <head>
              <meta
                property="og:title"
                content="Battle.net Classics Sale"
              >
            </head>

            <body>
              <script type="application/ld+json">
                {
                  "datePublished":
                    "2026-09-08T17:00:00Z"
                }
              </script>

              <p>
                Battle.net Classics Sale
                ends September 18, 2026.
              </p>
            </body>
          </html>
        `,
      ],

      [
        historicalExactUrl,
        `
          <html>
            <head>
              <meta
                property="og:title"
                content="Battle.net Summer Sale"
              >
            </head>

            <body>
              <script type="application/ld+json">
                {
                  "datePublished":
                    "2026-06-18T15:55:00Z"
                }
              </script>

              <p>
                The Summer Sale is live now.
              </p>

              <p>
                Sale ends July 8, 2026
                at 10:00 am PDT.
              </p>
            </body>
          </html>
        `,
      ],

      [
        historicalDateUrl,
        `
          <html>
            <head>
              <meta
                property="og:title"
                content="Battle.net Spring Sale"
              >
            </head>

            <body>
              <script type="application/ld+json">
                {
                  "datePublished":
                    "2026-05-05T22:30:00Z"
                }
              </script>

              <p>
                Battle.net Spring Sale
                ends May 18, 2026.
              </p>
            </body>
          </html>
        `,
      ],
    ])

  const result =
    await runBattleNetAdapter({
      now:
        new Date(
          '2026-09-10T18:00:00Z'
        ),

      knownCampaigns,

      fetch:
        async (input) => {
          const url =
            input.toString()

          if (
            url.includes(
              '/api/feed/blizzard'
            )
          ) {
            const offset =
              Number(
                new URL(url)
                  .searchParams
                  .get('offset')
              )

            return Response.json({
              contentItems:
                offset === 0
                  ? [
                      {
                        properties: {
                          title:
                            'Battle.net Autumn Sale',
                          summary:
                            'Save on multiple Battle.net games.',
                          newsUrl:
                            exactUpcomingUrl,
                        },
                      },

                      {
                        properties: {
                          title:
                            'Battle.net Fall Sale',
                          summary:
                            'Save on multiple Battle.net games.',
                          newsUrl:
                            dateUpcomingUrl,
                        },
                      },

                      {
                        properties: {
                          title:
                            'Battle.net Classics Sale',
                          summary:
                            'Save on multiple Battle.net games.',
                          newsUrl:
                            currentDateEndUrl,
                        },
                      },

                      {
                        properties: {
                          title:
                            'Battle.net Summer Sale',
                          summary:
                            'Summer savings on Battle.net.',
                          newsUrl:
                            historicalExactUrl,
                        },
                      },

                      {
                        properties: {
                          title:
                            'Battle.net Spring Sale',
                          summary:
                            'Spring savings on Battle.net.',
                          newsUrl:
                            historicalDateUrl,
                        },
                      },
                    ]
                  : [],

              pagination: {
                offset,
                limit:
                  15,
                hasNextPage:
                  false,
              },
            })
          }

          const article =
            articles.get(url)

          if (article) {
            return new Response(
              article
            )
          }

          throw new Error(
            `Unexpected Battle.net URL: ${url}`
          )
        },
    })

  assert.equal(
    result.campaigns.length,
    3
  )

  assert.equal(
    result.campaigns.some(
      ({ state }) =>
        state === 'ended'
    ),
    false
  )

  assert.equal(
    result.campaigns.some(
      ({ officialUrl }) =>
        officialUrl ===
          historicalExactUrl ||
        officialUrl ===
          historicalDateUrl
    ),
    false
  )

  const exactUpcoming =
    result.campaigns.find(
      ({ officialUrl }) =>
        officialUrl ===
        exactUpcomingUrl
    )

  assert.ok(
    exactUpcoming
  )

  assert.equal(
    exactUpcoming.state,
    'upcoming'
  )

  assert.equal(
    exactUpcoming.lifecycleBasis,
    'exact-time'
  )

  assert.deepEqual(
    exactUpcoming.starts,
    {
      precision:
        'datetime',

      value:
        '2026-09-20T10:00:00-07:00',
    }
  )

  assert.deepEqual(
    exactUpcoming.ends,
    {
      precision:
        'datetime',

      value:
        '2026-09-27T10:00:00-07:00',
    }
  )

  const dateUpcoming =
    result.campaigns.find(
      ({ officialUrl }) =>
        officialUrl ===
        dateUpcomingUrl
    )

  assert.ok(
    dateUpcoming
  )

  assert.equal(
    dateUpcoming.state,
    'upcoming'
  )

  assert.deepEqual(
    dateUpcoming.starts,
    {
      precision:
        'date',

      value:
        '2026-09-20',
    }
  )

  assert.deepEqual(
    dateUpcoming.ends,
    {
      precision:
        'date',

      value:
        '2026-09-27',
    }
  )

  const currentDateEnd =
    result.campaigns.find(
      ({ officialUrl }) =>
        officialUrl ===
        currentDateEndUrl
    )

  assert.ok(
    currentDateEnd
  )

  assert.equal(
    currentDateEnd.state,
    'live'
  )

  assert.deepEqual(
    currentDateEnd.ends,
    {
      precision:
        'date',

      value:
        '2026-09-18',
    }
  )

  assert.deepEqual(
    [...result.explicitlyEndedSourceUids]
      .sort(),
    [
      historicalDateUrl,
      historicalExactUrl,
    ].sort()
  )
})

test('Epic drops free-content hubs and promo banners that duplicate a campaign landing', async () => {
  const holidayUrl = `${epicSalesUrl}/holiday-sale`
  const extrasUrl = `${epicSalesUrl}/epic-extras`
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-12-17T12:00:00Z'),
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) {
        return new Response(epicMain([
          { __typename: 'StorefrontBreaker', title: 'Holiday Sale', description: 'Save up to 75% on select games.', link: { src: holidayUrl } },
          { __typename: 'StorefrontBreaker', title: 'Epic Games Holiday Sale Is Here!', description: 'Save up to 75% on select games, DLC, and add-ons.', link: { src: holidayUrl } },
          { __typename: 'StorefrontBreaker', title: 'Epic Extras', description: 'Free packs and perks during the Holiday Sale.', link: { src: extrasUrl } },
        ]))
      }
      if (url === holidayUrl) {
        return new Response(epicLanding({ title: 'Holiday Sale', description: 'Save up to 75% on select games. Ends January 7, 2027.' }))
      }
      if (url === extrasUrl) {
        return new Response(epicLanding({
          title: 'Epic Extras',
          description: 'Unlock free cosmetic packs, exclusive perks and more with Epic Extras during Holiday Sale, available until January 7, 11am ET.',
        }))
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns.map(({ name, officialUrl }) => [name, officialUrl]), [['Holiday Sale', holidayUrl]])
})

test('Epic keeps a sale landing that also mentions free games', async () => {
  const campaignUrl = `${epicSalesUrl}/black-friday`
  const result = await runEpicGamesStoreAdapter({
    now: new Date('2026-11-25T12:00:00Z'),
    fetch: async (input) => {
      const url = epicRequestedPublicUrl(input)
      if (url === epicSalesUrl) {
        return new Response(epicMain([
          { __typename: 'StorefrontBreaker', title: 'Black Friday', description: 'Shop the sale.', link: { src: campaignUrl } },
        ]))
      }
      if (url === campaignUrl) {
        return new Response(epicLanding({ title: 'Black Friday', description: 'Save up to 80% on games, plus free games every week.' }))
      }
      throw new Error(`Unexpected Epic URL: ${url}`)
    },
  })

  assert.deepEqual(result.campaigns.map(({ name }) => name), ['Black Friday'])
})

const psHolidayView = 'df5c14f5-e4cd-11f1-acfb-7aaf57713233'
const psHolidayPost = 'https://blog.playstation.com/2026/12/21/playstation-stores-holiday-sale-promotion-starts-december-21/'
const psHolidayDeals = (link = { __typename: 'EMSLink', localizedName: null, target: psHolidayView, type: 'EMS_VIEW' }) => psView({
  purpose: 'COLLECTION', reportingName: 'DEALSTOP', components: [{
    __typename: 'EMSImageComponent', altText: 'Holiday Sale', link,
    imageUrl: 'https://image.api.playstation.com/pr/bam-art/238/326/holiday.png',
    telemetryData: { interactAction: '[CRO]_[PROMO]_JANUARY_SALE_2026_PART_1_-_WEB_-_TOP_DEALS' },
  }],
})
const psFeed = (...items) => '<rss version="2.0"><channel>' + items.map(([title, link]) =>
  '<item><title>' + title + '</title><link>' + link + '</link></item>').join('') + '</channel></rss>'
const psHolidayArticle = (window) => '<meta property="og:title" content="PlayStation Store’s Holiday Sale promotion starts December 21">' +
  '<article class="post-single"><p>Enjoy discounts across selected games.</p><p>*PlayStation Store’s Holiday Sale promotion ' + window + '</p></article>'

test('PlayStation publishes a promotion linked to its own store view with the official post dates', async () => {
  const run = async (window) => {
    const fixture = psFixtureFetch({
      dealsViews: [psHolidayDeals(), psDealsNavigation()],
      blogHtml: psFeed(['PlayStation Store’s Holiday Sale promotion starts December 21', psHolidayPost],
        ['Share of the Week', 'https://blog.playstation.com/2026/12/18/share-of-the-week/']),
      blogArticles: { [psHolidayPost]: psHolidayArticle(window) },
    })
    const result = await runPlayStationStoreAdapter({ now: new Date('2026-12-23T18:00:00Z'), fetch: fixture.fetch })
    // Unrelated posts are never opened: the fixture throws on unknown URLs.
    assert.equal(fixture.calls.some(({ href }) => href.includes('share-of-the-week')), false)
    assert.equal(result.campaigns.length, 1)
    return result.campaigns[0]
  }
  const official = await run('starts Monday December 21@ 00:00 PST/GMT/JST until Wednesday January 20 @ 23:59 PST/GMT/JST.')
  assert.equal(official.name, 'Holiday Sale')
  assert.equal(official.state, 'live')
  assert.equal(official.officialUrl, 'https://store.playstation.com/en-us/view/experience-us/' + psHolidayView)
  assert.deepEqual(official.starts, { precision: 'date', value: '2026-12-21' })
  assert.deepEqual(official.ends, { precision: 'date', value: '2027-01-20' })
  // A weekday that contradicts the date keeps the sale but never its dates.
  const contradictory = await run('starts Monday December 21 until Friday January 20 @ 23:59 PST/GMT/JST.')
  assert.equal(contradictory.name, 'Holiday Sale')
  assert.equal(contradictory.starts, undefined)
  assert.equal(contradictory.ends, undefined)
})

test('PlayStation ignores malformed view targets', async () => {
  const fixture = psFixtureFetch({ dealsViews: [
    psHolidayDeals({ __typename: 'EMSLink', target: '../account', type: 'EMS_VIEW' }), psDealsNavigation()] })
  const result = await runPlayStationStoreAdapter({ now: new Date('2026-12-23T18:00:00Z'), fetch: fixture.fetch })
  assert.deepEqual(result.campaigns, [])
})

test('Xbox reads the hub end date of a December sale as next January and still retires it afterwards', async () => {
  const hub = 'https://www.xbox.com/en-US/promotions/sales/sales-and-specials'
  const key = 'CAMPSITECHANNEL.GAMES.SALE.2026.COUNTDOWNSALE'
  const page = '<script>{"channelMetadata":{"' + key + '":{"type":2,"data":{"channelTitleModuleData":' +
    '{"title":"Countdown Sale","description":"Save up to 80%. Sale ends 1\\u002F6."}}}}}</script>'
  const run = (now) => runMicrosoftStoreAdapter({ now: new Date(now), fetch: async (input) =>
    new Response(input.toString() === hub ? page : '<title>List</title>') })
  const live = await run('2026-12-23T18:00:00Z')
  assert.equal(live.campaigns[0].name, 'Countdown Sale')
  assert.equal(live.campaigns[0].state, 'live')
  assert.deepEqual(live.campaigns[0].ends, { precision: 'date', value: '2027-01-06' })
  assert.deepEqual((await run('2027-01-09T18:00:00Z')).campaigns, [])
})
