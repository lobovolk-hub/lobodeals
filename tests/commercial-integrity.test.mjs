import assert from 'node:assert/strict'
import test from 'node:test'
import { runSteamAdapter } from '../supabase/functions/campaign-monitoring/adapters/steam.ts'
import { campaignBaseRow } from '../supabase/functions/campaign-monitoring/_shared/persistence.ts'
import { campaignKeysToEnd } from '../supabase/functions/campaign-monitoring/_shared/reconcile.ts'
import { adapters } from '../supabase/functions/campaign-monitoring/adapters/index.ts'

const calendar = 'https://partner.steamgames.com/doc/marketing/upcoming_events?l=english'
const home = 'https://store.steampowered.com/?cc=us&l=english'
const nextfest = 'https://store.steampowered.com/sale/nextfest'
const now = new Date('2026-10-25T12:00:00Z')
const known = { campaignKey: 'steam-a915d665ddc03f92423a3eca', sourceUid: nextfest,
  name: 'Next Fest October 2026 - LIVE NOW', state: 'live', officialUrl: nextfest, sourceUrl: home,
  startsAt: '2026-10-19T17:00:00Z', endsAt: '2026-10-26T17:00:00Z' }
const calendarHtml = `<main>Upcoming Steam Events Seasonal Sales
Winter Sale 2026 | December 17, 2026 - January 4, 2027
2026 Fests Oct 26 Nov 2 Steam Scream V Registration details
Nov 16 Nov 23 Auto-Battler RPG Fest Registration details
Next Fest | October 19 - 26, 2026</main>`
function page(name, description = '', start = known.startsAt, end = known.endsAt) {
  return `<meta property="og:title" content="${name}"><meta property="og:description" content="${description}">
  <div data-partnereventstore='${JSON.stringify([{ event_name: name,
    rtime32_start_time: Date.parse(start) / 1000, rtime32_end_time: Date.parse(end) / 1000 }])}'></div>`
}
async function fixture({ now: referenceTime = now, title = known.name,
  description = 'Steam Next Fest is a week-long celebration featuring hundreds of FREE playable demos.',
  html = calendarHtml, knownCampaigns = [known], news = [], sale = true, landing = nextfest,
  landingHtml } = {}) {
  const calls = []
  const result = await runSteamAdapter({ now: referenceTime, knownCampaigns, fetch: async input => {
    const url = String(input); calls.push(url)
    if (url === calendar) return new Response(html)
    if (url === home) return new Response(sale ? `<a href="${landing}">${title}</a>` : '<main>Steam</main>')
    if (url.startsWith('https://api.steampowered.com/ISteamNews/')) return Response.json({ appnews: { newsitems: news } })
    if (url.split('?')[0] === landing) return new Response(landingHtml ?? page(title, description))
    throw new Error(`Unexpected request: ${url}`)
  } })
  return { result, calls }
}

test('Steam official Next Fest demos are excluded without inventing END or modifying the known identity', async () => {
  const { result } = await fixture()
  assert.equal(result.campaigns.some(c => c.sourceUid === nextfest), false)
  assert.deepEqual(result.explicitlyEndedSourceUids, [])
  assert.equal(result.coverage, 'partial')
  assert.deepEqual(result.diagnostics, [{ code: 'STEAM_EVENT_OUTSIDE_SALES_SCOPE', sourceUrl: nextfest }])
  assert.deepEqual(campaignKeysToEnd({ sourceSucceeded: true, coverage: result.coverage,
    activeCampaigns: [{ campaign_key: known.campaignKey, source_uid: nextfest, ends_at: known.endsAt, ends_on: null }],
    detectedCampaigns: result.campaigns, explicitlyEndedSourceUids: result.explicitlyEndedSourceUids, now }), [])
})

for (const title of ['Steam Next Fest October 2026', 'Next Fest October 2026 - LIVE NOW']) {
  test(`Steam excludes the named demo event even with missing or noisy description: ${title}`, async () => {
    for (const description of ['', 'Browse the Steam Store sale and deals navigation']) {
      const { result } = await fixture({ title, description })
      assert.equal(result.campaigns.some(c => c.sourceUid === nextfest), false)
      assert.deepEqual(result.explicitlyEndedSourceUids, [])
    }
  })
}

for (const [title, description] of [
  ['Example Demo Fest', 'Play a free demo'],
  ['Example Festival Fest', 'Thousands of free playable demos'],
  ['Example Showcase Fest', 'Watch livestreams and upcoming announcements'],
]) test(`Steam generic or demo-only events need commercial evidence: ${title}`, async () => {
  const { result } = await fixture({ title, description, knownCampaigns: [] })
  assert.equal(result.campaigns.some(c => c.sourceUid === nextfest), false)
})

for (const description of ['Discounts on released games.', 'Discounts on released games and playable demos.',
  'Discounts on released games and a playable demo.']) {
  test(`Steam commercial festival remains eligible with ${description}`, async () => {
    const { result } = await fixture({ title: 'Example RPG Fest', description, knownCampaigns: [] })
    assert.ok(result.campaigns.some(c => c.name === 'Example RPG Fest'))
  })
}

test('Steam themed calendar Sales preserve names, identities and date-only precision, excluding Next Fest', async () => {
  const { result, calls } = await fixture({ sale: false, knownCampaigns: [] })
  assert.deepEqual(result.campaigns.map(c => [c.sourceUid, c.name, c.starts, c.ends, c.officialUrl, c.sourceUrl]), [
    ['steamworks-winter-sale-2026', 'Steam Winter Sale', { precision: 'date', value: '2026-12-17' }, { precision: 'date', value: '2027-01-04' }, calendar, calendar],
    ['steamworks-steam-scream-v-2026', 'Steam Scream V', { precision: 'date', value: '2026-10-26' }, { precision: 'date', value: '2026-11-02' }, calendar, calendar],
    ['steamworks-steam-auto-battler-rpg-fest-2026', 'Steam Auto-Battler RPG Fest', { precision: 'date', value: '2026-11-16' }, { precision: 'date', value: '2026-11-23' }, calendar, calendar],
  ])
  assert.equal(calls.length, 3, 'No guessed future landing or catalog requests')
  const entry = result.campaigns[0]
  const row = campaignBaseRow(entry, 'stable-winter-key', now.toISOString(), {
    campaignKey: 'stable-winter-key', sourceUid: entry.sourceUid, name: entry.name, state: 'upcoming',
    officialUrl: calendar, sourceUrl: calendar, startsOn: '2026-12-17', endsOn: '2027-01-04',
  })
  assert.equal(row.campaign_key, 'stable-winter-key')
  assert.equal(row.source_uid, entry.sourceUid)
  assert.equal(row.starts_at, null)
  assert.equal(row.ends_at, null)
})

test('Steam Upcoming ignores general Store links and third-party announcements without promoting guessed URLs', async () => {
  const { result, calls } = await fixture({ sale: false, knownCampaigns: [],
    html: calendarHtml + '<a href="https://store.steampowered.com/">Steam</a>',
    news: [{ title: 'Steam Winter Sale', contents: 'is on now', feedname: 'third_party', date: now.getTime() / 1000,
      url: 'https://example.com/winter' }] })
  assert.equal(result.campaigns.every(c => c.state === 'upcoming' && c.officialUrl === calendar), true)
  assert.equal(calls.length, 3)
})

test('Steam commercial detection is deterministic across repeated calls', async () => {
  assert.deepEqual((await fixture()).result, (await fixture()).result)
})

test('Steam retains the seasonal date when a different announcement only mentions the sale', async () => {
  const news = {
    title: 'Nominations are open for the 2026 Steam Awards!',
    contents: 'From now through November 30th at 10 a.m. Pacific, nominate games. Voting opens during the Steam Winter Sale on December 17th.',
    feedname: 'steam_community_blog',
    date: Date.parse('2026-11-23T18:13:45Z') / 1000,
    url: 'https://steamcommunity.com/ogg/593110/announcements/detail/685271070563893998',
  }
  const at = new Date('2026-11-28T05:00:00Z')
  const { result } = await fixture({ sale: false, knownCampaigns: [], news: [news], now: at })
  const winter = result.campaigns.find(entry => entry.sourceUid === 'steamworks-winter-sale-2026')
  assert.equal(winter.state, 'upcoming')
  assert.equal(winter.officialUrl, calendar)
  const row = campaignBaseRow(winter, 'winter-key', at.toISOString(), {
    campaignKey: 'winter-key', sourceUid: winter.sourceUid, name: winter.name, state: 'live',
    officialUrl: news.url, sourceUrl: news.url,
    startsOn: '2026-12-17', endsAt: '2027-11-30T18:00:00Z',
  })
  assert.equal(row.campaign_key, 'winter-key')
  assert.equal(row.state, 'upcoming')
  assert.equal(row.ends_on, '2027-01-04')
  assert.equal(row.ends_at, null)
})

test('Steam News respects edition, cross-year windows and conflicting or incomplete timing', async () => {
  for (const [variant, state, end] of [
    ['valid', 'live', { precision: 'datetime', value: '2027-01-04T10:00:00-08:00' }],
    ['early', 'upcoming', { precision: 'date', value: '2027-01-04' }],
    ['future-publication', 'upcoming', { precision: 'date', value: '2027-01-04' }],
    ['wrong-edition', 'upcoming', { precision: 'date', value: '2027-01-04' }],
    ['wrong-end', 'live', { precision: 'date', value: '2027-01-04' }],
    ['no-zone', 'live', { precision: 'date', value: '2027-01-04' }],
    ['http-error', 'upcoming', { precision: 'date', value: '2027-01-04' }],
  ]) {
    const result = await runSteamAdapter({
      now: new Date('2027-01-02T12:00:00Z'),
      fetch: async input => {
        const url = String(input)
        if (url === calendar) return new Response(calendarHtml)
        if (!url.includes('api.steampowered.com')) return new Response('<main>Steam</main>')
        if (variant === 'http-error') return new Response('', { status: 503 })
        return Response.json({ appnews: { newsitems: [{
          title: 'Steam Winter Sale ' + (variant === 'wrong-edition' ? '2025' : '2026') + ' is here!',
          contents: 'Steam Winter Sale is on now through ' +
            (variant === 'wrong-end' ? 'November 30th' : 'January 4th') +
            (variant === 'no-zone' ? '.' : ' at 10 a.m. Pacific.'),
          feedname: 'steam_community_blog',
          date: Date.parse(variant === 'early' ? '2026-12-16T17:00:00Z'
            : variant === 'future-publication' ? '2027-01-03T18:00:00Z'
            : '2027-01-01T18:00:00Z') / 1000,
          url: 'https://steamcommunity.com/ogg/593110/announcements/detail/12345',
        }] } })
      },
    })
    const winter = result.campaigns.find(entry => entry.sourceUid === 'steamworks-winter-sale-2026')
    assert.equal(winter.state, state, variant)
    assert.deepEqual(winter.starts, { precision: 'date', value: '2026-12-17' })
    assert.deepEqual(winter.ends, end, variant)
  }
})

test('v42 monitor propagates Steam exclusion diagnostics while preserving the historical row', async () => {
  const { result } = await fixture()
  const saved = { fetch: globalThis.fetch, Deno: globalThis.Deno, steam: adapters.steam }
  const writes = []
  globalThis.Deno = { env: { get: key => ({ SUPABASE_URL: 'https://monitor.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'local-test-only' })[key] }, serve() {} }
  try {
    const { runStore } = await import('../supabase/functions/campaign-monitoring/index.ts')
    adapters.steam = async () => result
    globalThis.fetch = async (input, init) => {
      const url = new URL(input)
      assert.equal(url.origin, 'https://monitor.invalid')
      assert.ok(['/rest/v1/sales_campaigns', '/rest/v1/sales_source_health'].includes(url.pathname))
      if (init.method === 'GET') return Response.json(url.pathname.endsWith('sales_campaigns') ? [{
        campaign_key: known.campaignKey, source_uid: known.sourceUid, name: known.name, state: known.state,
        official_url: known.officialUrl, source_url: known.sourceUrl, starts_at: known.startsAt, ends_at: known.endsAt,
      }] : [{ consecutive_failures: 0 }])
      assert.equal(init.method, 'POST', 'Exclusion must not issue an END PATCH')
      writes.push({ path: url.pathname, body: JSON.parse(init.body) })
      return Response.json(null)
    }
    const outcome = await runStore('steam', 'persist', now)
    assert.equal(outcome.ok, true)
    assert.equal(outcome.coverage, 'partial')
    assert.equal(outcome.persistenceStatus, 'completed')
    assert.deepEqual(outcome.diagnostics, result.diagnostics)
    assert.equal(outcome.campaignsEnded, 0)
    const rows = writes.filter(w => w.path.endsWith('sales_campaigns')).flatMap(w => w.body)
    assert.equal(rows.length, 3)
    assert.equal(rows.some(row => row.source_uid === nextfest), false)
  } finally {
    globalThis.fetch = saved.fetch; globalThis.Deno = saved.Deno; adapters.steam = saved.steam
  }
})
