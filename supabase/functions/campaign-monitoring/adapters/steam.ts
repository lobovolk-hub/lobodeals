import {
  campaign,
  canonicalDate,
  exactBoundary,
  exactTimeState,
  expireAtExactEnd,
  isExcludedCampaignText,
  isSaleCampaignText,
  monthNumber,
} from '../_shared/campaign.ts'
import {
  decodeHtml,
  extractAnchors,
  extractMeta,
  textFromHtml,
  uniqueBy,
} from '../_shared/html.ts'
import { extractOfficialArtwork } from '../_shared/artwork.ts'
import { fetchOfficialPage, fetchOfficialText } from '../_shared/http.ts'
import { extractExactEnglishDateTimes } from '../_shared/time.ts'
import { currentCampaignEvidence, sourceExplicitlyEndsCampaign, verifyKnownCampaigns } from '../_shared/verification.ts'
import type {
  AdapterDiagnostic,
  AdapterResult,
  DetectedCampaign,
  KnownCampaign,
  SourceBoundary,
  StoreAdapter,
} from '../_shared/types.ts'

const CALENDAR_URL =
  'https://partner.steamgames.com/doc/marketing/upcoming_events?l=english'
const STORE_HOME_URL = 'https://store.steampowered.com/?cc=us&l=english'
const NEWS_API_URL =
  'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=593110&count=30&maxlength=0'
const MONTH =
  '(January|February|March|April|May|June|July|August|September|October|November|December)'
const CAMPAIGN_KIND = '(?:sale|fest|festival|promotion|deals?)'

// Valve defines Next Fest as a demo event, separately from themed sale events.
// Classification is not lifecycle evidence: never manufacture END for exclusions.
function steamCommercialEligibility(name: string, description: string): boolean {
  if (/\bnext\s+fest\b/i.test(name)) return false
  const text = `${name} ${description}`
  const commercial = /\b(?:sales?|deals?|discounts?|savings|save up to)\b/i.test(text)
  if (/\b(?:demos?|free games?|free weekends?|giveaways?)\b/i.test(text) && !commercial) return false
  // A sale may also offer demos; demos alone are insufficient, not a veto on
  // an independently established commercial campaign.
  return isSaleCampaignText(text) &&
    !isExcludedCampaignText(text.replace(/\bdemos?\b/gi, '')) && commercial
}

type SteamPartnerEvent = Readonly<{
  event_name?: unknown
  rtime32_start_time?: unknown
  rtime32_end_time?: unknown
  jsondata?: unknown
}>

type SteamGroup = Readonly<{
  group_name?: unknown
}>

type SteamNewsItem = Readonly<{
  title?: unknown
  contents?: unknown
  feedname?: unknown
  date?: unknown
  url?: unknown
}>

function normalizeTitle(value: string): string {
  return decodeHtml(value).replace(/\s+/g, ' ').trim()
}

function extractDataAttributeJson(html: string, attribute: string): unknown {
  const escaped = attribute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(
    `\\b${escaped}=(?:"([^"]*)"|'([^']*)')`,
    'i'
  ).exec(html)
  if (!match) return null

  try {
    return JSON.parse(decodeHtml(match[1] ?? match[2])) as unknown
  } catch {
    return null
  }
}

function firstRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!Array.isArray(value) || !value[0] || typeof value[0] !== 'object') {
    return null
  }
  return value[0] as Readonly<Record<string, unknown>>
}

function partnerEvent(html: string): SteamPartnerEvent | null {
  return firstRecord(
    extractDataAttributeJson(html, 'data-partnereventstore')
  ) as SteamPartnerEvent | null
}

function officialGroupName(html: string): string | null {
  const group = firstRecord(
    extractDataAttributeJson(html, 'data-groupvanityinfo')
  ) as SteamGroup | null
  if (typeof group?.group_name !== 'string') return null

  const name = normalizeTitle(group.group_name).replace(/^official\s+/i, '')
  return name || null
}

function localizedSubtitle(event: SteamPartnerEvent | null): string | null {
  if (typeof event?.jsondata !== 'string') return null

  try {
    const data = JSON.parse(event.jsondata) as {
      localized_subtitle?: unknown
    }
    const subtitle = Array.isArray(data.localized_subtitle)
      ? data.localized_subtitle[0]
      : null
    return typeof subtitle === 'string' ? normalizeTitle(subtitle) : null
  } catch {
    return null
  }
}

function titleFromCampaignSentence(value: string): string | null {
  const normalized = normalizeTitle(value)
    .replace(/\s+[|–—-]\s+Steam(?:\s+Store)?$/i, '')
    .replace(/\s+Advertising App$/i, '')
    .replace(/\s+[–—-]\s+Save\s+up\s+to\b.*$/i, '')
  const sentence = new RegExp(
    `^(?:the|a|an)\\s+(.+?\\b${CAMPAIGN_KIND})\\b(?=\\s+(?:is|are|starts?|runs?|returns?|has|ends?)\\b|\\s*[.!–—-]|$)`,
    'i'
  ).exec(normalized)
  const candidate = normalizeTitle(sentence?.[1] ?? normalized).replace(
    /^(?:the|a|an)\s+/i,
    ''
  )

  if (candidate.length < 6 || candidate.length > 120) return null
  if (!new RegExp(`\\b${CAMPAIGN_KIND}\\b`, 'i').test(candidate)) return null
  if (/[,;:]$/.test(candidate)) return null
  if (
    /^(?:steam|steam store|store|home|featured|special offers?|publisher sale)$/i.test(
      candidate
    )
  ) {
    return null
  }
  if (
    /\b(?:click here|learn more|shop now|save up to|happening now|we(?:'|’)re|going shopping)\b/i.test(
      candidate
    )
  ) {
    return null
  }

  return candidate
}

function completePublisherTitle(
  candidate: string,
  groupName: string | null
): string {
  if (!groupName || !/\sPublisher Sale$/i.test(candidate)) return candidate

  const prefix = candidate.replace(/\s+Publisher Sale$/i, '').trim()
  if (
    prefix.length >= 3 &&
    groupName.toLowerCase().startsWith(prefix.toLowerCase())
  ) {
    return `${groupName} Publisher Sale`
  }
  return candidate
}

export function extractSteamCampaignTitle(
  html: string,
  fallbackLabel = ''
): string | null {
  const event = partnerEvent(html)
  const eventName =
    typeof event?.event_name === 'string' ? normalizeTitle(event.event_name) : ''
  const subtitle =
    localizedSubtitle(event) ??
    extractMeta(html, 'og:description') ??
    extractMeta(html, 'description') ??
    ''
  const documentTitle = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''
  const groupName = officialGroupName(html)

  for (const source of [
    eventName,
    subtitle,
    extractMeta(html, 'og:title') ?? '',
    documentTitle,
    fallbackLabel,
  ]) {
    const candidate = titleFromCampaignSentence(source)
    if (candidate) return completePublisherTitle(candidate, groupName)
  }
  // The Store can label a campaign "Publisher Sale" while its landing uses
  // an anniversary headline. Combine only official campaign and group labels.
  if (groupName && /^publisher sale$/i.test(fallbackLabel.trim())) {
    return `${groupName.replace(/\s+Official$/i, '')} Publisher Sale`
  }
  return null
}

export function extractSteamPartnerTiming(
  html: string
): Readonly<{
  starts: { precision: 'datetime'; value: string }
  ends: { precision: 'datetime'; value: string }
}> | null {
  const event = partnerEvent(html)
  const start = Number(event?.rtime32_start_time)
  const end = Number(event?.rtime32_end_time)
  if (!Number.isInteger(start) || !Number.isInteger(end) || start <= 0 || end <= start) {
    return null
  }

  return {
    starts: { precision: 'datetime', value: new Date(start * 1_000).toISOString() },
    ends: { precision: 'datetime', value: new Date(end * 1_000).toISOString() },
  }
}

function parseUpcomingCalendar(html: string): readonly DetectedCampaign[] {
  const text = textFromHtml(html)
  const contentStart = text.lastIndexOf('Upcoming Steam Events')
  if (contentStart < 0) throw new Error('Steam event calendar content was not found')
  const content = text.slice(contentStart).replace(
    new RegExp(`\\b(\\d{1,2}) ${MONTH},? (20\\d{2})\\b`, 'g'),
    '$2 $1, $3'
  )
  const campaigns: DetectedCampaign[] = []

  const seasonalPattern = new RegExp(
    `([A-Z][A-Za-z ]+ Sale)(?: 20\\d{2})? \\| ${MONTH} (\\d{1,2})(?:, (20\\d{2}))? - (?:${MONTH} )?(\\d{1,2}), (\\d{4})`,
    'g'
  )
  for (const match of content.matchAll(seasonalPattern)) {
    const seasonalName = /(Autumn|Winter|Spring|Summer) Sale$/i.exec(match[1])
    const saleName = seasonalName
      ? `${seasonalName[1]} Sale`
      : match[1].replace(/^Seasonal Sales\s+/i, '').trim()
    const startMonth = monthNumber(match[2])
    const endMonth = monthNumber(match[5] ?? match[2])
    const endYear = Number(match[7])
    if (!startMonth || !endMonth) continue
    const startYear = match[4]
      ? Number(match[4])
      : startMonth > endMonth ? endYear - 1 : endYear
    campaigns.push(
      campaign({
        sourceUid: `steamworks-${saleName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${startYear}`,
        name: `Steam ${saleName}`,
        storeSlug: 'steam',
        state: 'upcoming',
        lifecycleBasis: 'official-source',
        starts: {
          precision: 'date',
          value: canonicalDate(startYear, startMonth, Number(match[3])),
        },
        ends: {
          precision: 'date',
          value: canonicalDate(endYear, endMonth, Number(match[6])),
        },
        officialUrl: CALENDAR_URL,
        sourceUrl: CALENDAR_URL,
      })
    )
  }

  for (const yearMatch of content.matchAll(/\b(20\d{2}) Fests\b/g)) {
    const year = Number(yearMatch[1])
    const nextYear = content.indexOf(`${year + 1} Fests`, yearMatch.index)
    const nextFest = content.indexOf('Next Fest', yearMatch.index)
    const sectionEnd = [nextYear, nextFest]
      .filter((index) => index >= 0)
      .sort((left, right) => left - right)[0]
    const section = content.slice(yearMatch.index, sectionEnd)
    const festPattern = /\b([A-Z][a-z]{2}) (\d{1,2}) ([A-Z][a-z]{2}) (\d{1,2}) ([A-Za-z][A-Za-z0-9 '&:.-]+?) Registration details/g
    for (const match of section.matchAll(festPattern)) {
      const startMonth = monthNumber(match[1])
      const endMonth = monthNumber(match[3])
      if (!startMonth || !endMonth) continue
      const officialName = match[5].trim()
      const name = /^Steam\b/i.test(officialName)
        ? officialName
        : `Steam ${officialName}`
      campaigns.push(
        campaign({
          sourceUid: `steamworks-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${year}`,
          name,
          storeSlug: 'steam',
          state: 'upcoming',
          lifecycleBasis: 'official-source',
          starts: {
            precision: 'date',
            value: canonicalDate(year, startMonth, Number(match[2])),
          },
          ends: {
            precision: 'date',
            value: canonicalDate(year, endMonth, Number(match[4])),
          },
          officialUrl: CALENDAR_URL,
          sourceUrl: CALENDAR_URL,
        })
      )
    }
  }

  return uniqueBy(campaigns, (entry) => entry.sourceUid)
}

function comparableName(value: string): string {
  return value
    .toLowerCase()
    .replace(/\bsteam\b|\b20\d{2}\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function steamNewsItems(payload: unknown): readonly SteamNewsItem[] {
  if (!payload || typeof payload !== 'object') return []

  const appnews = (payload as { appnews?: unknown }).appnews
  if (!appnews || typeof appnews !== 'object') return []

  const items = (appnews as { newsitems?: unknown }).newsitems
  if (!Array.isArray(items)) return []

  return items.filter(
    (item): item is SteamNewsItem =>
      Boolean(item) && typeof item === 'object'
  )
}

function normalizeSteamNewsText(value: unknown): string {
  if (typeof value !== 'string') return ''

  return normalizeTitle(
    value
      .replace(/\[\/?[a-z][^\]]*\]/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
}

function steamNewsReportsLive(value: string): boolean {
  return /\b(?:is\s+here|is\s+on\s+now|is\s+live\s+now|has\s+begun|has\s+started|from\s+now\s+through|join\s+us\s+now)\b/i.test(
    value
  )
}

function pacificOffset(
  year: number,
  month: number,
  day: number
): '-07:00' | '-08:00' | null {
  const probe = new Date(
    Date.UTC(year, month - 1, day, 19, 0, 0)
  )

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(probe)

  const values = new Map(
    parts.map(({ type, value }) => [type, value])
  )

  const localAsUtc = Date.UTC(
    Number(values.get('year')),
    Number(values.get('month')) - 1,
    Number(values.get('day')),
    Number(values.get('hour')),
    Number(values.get('minute'))
  )

  const offsetMinutes = Math.round(
    (localAsUtc - probe.getTime()) / 60_000
  )

  if (offsetMinutes === -420) return '-07:00'
  if (offsetMinutes === -480) return '-08:00'

  return null
}

function steamNewsExactEnd(
  text: string,
  starts: SourceBoundary | undefined
): SourceBoundary | undefined {
  if (starts?.precision !== 'date') return undefined

  const match = new RegExp(
    `\\b(?:through|until)\\s+${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?\\s+at\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?)\\s*(PT|Pacific(?: Time)?|PST|PDT)\\b`,
    'i'
  ).exec(text)

  if (!match) return undefined

  const endMonth = monthNumber(match[1])
  if (!endMonth) return undefined

  const startYear = Number(starts.value.slice(0, 4))
  const startMonth = Number(starts.value.slice(5, 7))

  let year = match[3]
    ? Number(match[3])
    : startYear

  if (!match[3] && endMonth < startMonth) {
    year += 1
  }

  const day = Number(match[2])
  let hour = Number(match[4])
  const minute = Number(match[5] ?? '0')
  const meridiem =
    match[6].toLowerCase().replaceAll('.', '')

  if (meridiem === 'pm' && hour < 12) hour += 12
  if (meridiem === 'am' && hour === 12) hour = 0

  if (hour > 23 || minute > 59) return undefined

  const zoneToken = match[7]
    .toUpperCase()
    .replace(/\s+TIME$/, '')

  const offset =
    zoneToken === 'PDT'
      ? '-07:00'
      : zoneToken === 'PST'
        ? '-08:00'
        : zoneToken === 'PT' ||
            zoneToken === 'PACIFIC'
          ? pacificOffset(year, endMonth, day)
          : null

  if (!offset) return undefined

  try {
    return exactBoundary(
      `${canonicalDate(year, endMonth, day)}T${hour
        .toString()
        .padStart(2, '0')}:${minute
        .toString()
        .padStart(2, '0')}:00${offset}`
    )
  } catch {
    return undefined
  }
}

function steamCommunityAnnouncementUrl(
  value: unknown
): string | null {
  if (typeof value !== 'string') return null

  try {
    const url = new URL(value)

    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'steamcommunity.com' ||
      !/^\/ogg\/593110\/announcements\/detail\/\d+\/?$/i.test(
        url.pathname
      )
    ) {
      return null
    }

    url.search = ''
    url.hash = ''

    return url.toString()
  } catch {
    return null
  }
}

function steamNewsMatchesUpcoming(
  item: SteamNewsItem,
  entry: DetectedCampaign,
  now: Date
): boolean {
  if (item.feedname !== 'steam_community_blog' || entry.starts?.precision !== 'date') return false
  if (!steamCommunityAnnouncementUrl(item.url) || typeof item.title !== 'string') return false

  const publishedAt = new Date(Number(item.date) * 1_000)
  if (!(publishedAt.getTime() > 0) || publishedAt.getTime() > now.getTime()) return false

  // The announcement must be about this edition and published during its
  // announced Pacific calendar window. The publication is never a start time.
  const publishedDay = steamCalendarDay({ precision: 'datetime', value: publishedAt.toISOString() })
  if (publishedDay < entry.starts.value || (entry.ends && publishedDay > steamCalendarDay(entry.ends))) {
    return false
  }

  const title = normalizeSteamNewsText(item.title)
  const edition = seasonalYear(entry)
  if (edition && !matchesSeasonalEdition(title, edition)) return false

  const needle = comparableName(entry.name)
  const subject = comparableName(title)
  if (needle.length < 6 || !(' ' + subject + ' ').includes(' ' + needle + ' ')) return false

  const content = normalizeSteamNewsText(item.contents)
  // An unrelated "from now" earlier in the article does not confirm the sale.
  const directlyReportsLive = new RegExp(
    '(?:^| )' + needle + ' (?:is here|is on now|is live now|has begun|has started)(?: |$)' +
    '|(?:^| )join us now for ' + needle + '(?: |$)'
  )
  if (directlyReportsLive.test(subject) || directlyReportsLive.test(comparableName(content))) return true

  // A campaign headline such as "Now simmering: Cooking Fest" can use a
  // generic label in its invitation. Require its published end to agree.
  const exactEnd = steamNewsExactEnd(content, entry.starts)
  return subject.startsWith('now ') && subject.endsWith(' ' + needle) &&
    steamNewsReportsLive(content) && Boolean(exactEnd && compatibleSteamBoundary(exactEnd, entry.ends))
}

async function discoverSteamNewsCampaigns(
  now: Date,
  fetcher: typeof fetch,
  upcoming: readonly DetectedCampaign[],
  matchedNews: Map<string, SteamNewsItem>
): Promise<readonly DetectedCampaign[]> {
  let response: Response

  try {
    response = await fetcher(NEWS_API_URL, {
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    })
  } catch {
    return []
  }

  if (!response.ok) return []

  let payload: unknown

  try {
    payload = await response.json()
  } catch {
    return []
  }

  const items = steamNewsItems(payload)
  const campaigns: DetectedCampaign[] = []

  for (const entry of upcoming) {
    const item = items.find((candidate) =>
      steamNewsMatchesUpcoming(candidate, entry, now)
    )

    if (!item) continue

    const officialUrl =
      steamCommunityAnnouncementUrl(item.url)

    if (!officialUrl) continue
    matchedNews.set(entry.sourceUid, item)

    const text = normalizeSteamNewsText(
      `${typeof item.title === 'string'
        ? item.title
        : ''} ${
        typeof item.contents === 'string'
          ? item.contents
          : ''
      }`
    )

    const exactEnd = steamNewsExactEnd(text, entry.starts)
    const ends = exactEnd && (!entry.ends || compatibleSteamBoundary(exactEnd, entry.ends))
      ? exactEnd
      : entry.ends

    campaigns.push(
      campaign({
        sourceUid: entry.sourceUid,
        name: entry.name,
        storeSlug: 'steam',
        state: expireAtExactEnd(
          'live',
          ends,
          now
        ),
        lifecycleBasis: 'official-source',
        starts: entry.starts,
        ends,
        officialUrl,
        sourceUrl: NEWS_API_URL,
      })
    )
  }

  return Promise.all(campaigns.map(entry =>
    seasonalYear(entry) ? entry : steamNewsPresentation(entry, matchedNews.get(entry.sourceUid)!, now, fetcher)
  ))
}

async function steamNewsPresentation(
  entry: DetectedCampaign,
  item: SteamNewsItem,
  now: Date,
  fetcher: typeof fetch
): Promise<DetectedCampaign> {
  // Reusable category hubs are presentation only, never timing authority.
  // Require a current dated announcement, its named link, and matching landing
  // metadata. Neither a category slug nor embedded product/event rows suffice.
  if (entry.state !== 'live' || entry.starts?.precision !== 'date' || !entry.ends) return entry
  const year = entry.starts.value.slice(0, 4)
  const today = steamCalendarDay({ precision: 'datetime', value: now.toISOString() })
  const published = new Date(Number(item.date) * 1_000)
  const publishedDay = steamCalendarDay({ precision: 'datetime', value: published.toISOString() })
  if (today < entry.starts.value || today > steamCalendarDay(entry.ends) ||
      publishedDay < entry.starts.value || publishedDay > today ||
      !matchesSeasonalEdition(normalizeSteamNewsText(item.title), year)) return entry

  const destinations = uniqueBy(steamNewsLinks(item).flatMap(link => {
    try {
      const url = new URL(link.href)
      if (url.protocol !== 'https:' || url.hostname !== 'store.steampowered.com' ||
          url.username || url.password || url.port ||
          !/^\/(?:sale|category)\/[^/]+\/?$/.test(url.pathname) ||
          comparableName(link.label) !== comparableName(entry.name) ||
          !matchesSeasonalEdition(link.label, year)) return []
      url.search = ''; url.hash = ''
      return [url.toString()]
    } catch { return [] }
  }), url => url)
  const verified = await Promise.all(destinations.map(async destination => {
    try {
      const page = await fetchOfficialPage(fetcher, `${destination}?cc=us&l=english`)
      const finalUrl = new URL(page.url)
      finalUrl.search = ''; finalUrl.hash = ''
      if (finalUrl.toString() !== destination) return null
      // Top-level campaign metadata only: category event timestamps may belong
      // to an old content hub or to individual games, not this sale campaign.
      const identity = extractMeta(page.text, 'og:description') ?? extractMeta(page.text, 'description') ?? ''
      const title = extractMeta(page.text, 'og:title') ?? ''
      if (![identity, title].some(value => comparableName(value) === comparableName(entry.name) &&
          matchesSeasonalEdition(value, year)) ||
          !matchesSeasonalEdition(identity, year) || !matchesSeasonalEdition(title, year) ||
          isExcludedCampaignText(`${title} ${identity}`)) return null
      return { destination, artworkUrl: extractOfficialArtwork(page.text, destination) }
    } catch { return null /* Optional landing failure retains confirmed News. */ }
  }))
  const matches = verified.filter(candidate => candidate !== null)
  if (matches.length !== 1) return entry
  return { ...entry, officialUrl: matches[0].destination,
    sourceUrl: entry.officialUrl, artworkUrl: matches[0].artworkUrl ?? entry.artworkUrl }
}

function seasonalYear(entry: DetectedCampaign): string | undefined {
  return /^steamworks-(?:spring|summer|autumn|winter)-sale-(20\d{2})$/.exec(entry.sourceUid)?.[1]
}

function matchesSeasonalEdition(text: string, year: string): boolean {
  return [...text.matchAll(/\b(20\d{2})\b/g)].every(match => match[1] === year)
}

function steamCalendarDay(boundary: SourceBoundary): string {
  if (boundary.precision === 'date') return boundary.value
  // Steam's seasonal calendar and commercial announcements use Pacific time.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(boundary.value))
}

function compatibleSteamBoundary(left?: SourceBoundary, right?: SourceBoundary): boolean {
  if (!left || !right) return false
  if (left.precision === 'datetime' && right.precision === 'datetime') {
    return Date.parse(left.value) === Date.parse(right.value)
  }
  return steamCalendarDay(left) === steamCalendarDay(right)
}

function isSteamRoot(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'store.steampowered.com' &&
      !url.username && !url.password && url.pathname === '/'
  } catch { return false }
}

function steamNewsLinks(item: SteamNewsItem): readonly { href: string; label: string }[] {
  if (typeof item.contents !== 'string') return []
  return [
    ...extractAnchors(item.contents, NEWS_API_URL),
    ...[...item.contents.matchAll(/\[url=(?:"([^"]+)"|([^\]]+))\]([\s\S]*?)\[\/url\]/gi)]
      .map(match => ({ href: decodeHtml(match[1] ?? match[2]), label: normalizeSteamNewsText(match[3]) })),
  ]
}

function newsLinksParentDestination(item: SteamNewsItem, parent: DetectedCampaign, destination: string): boolean {
  return steamNewsLinks(item).some(link => {
    try {
      const url = new URL(link.href)
      const target = new URL(destination)
      return url.protocol === 'https:' && url.hostname === 'store.steampowered.com' &&
        !url.username && !url.password && url.pathname === target.pathname &&
        comparableName(link.label) === comparableName(parent.name) &&
        matchesSeasonalEdition(link.label, seasonalYear(parent)!)
    } catch { return false }
  })
}

async function seasonalPresentation(
  store: readonly DetectedCampaign[],
  news: readonly DetectedCampaign[],
  calendar: readonly DetectedCampaign[],
  matchedNews: ReadonlyMap<string, SteamNewsItem>,
  homeHtml: string,
  homeUrl: string,
  now: Date,
  fetcher: typeof fetch
): Promise<readonly DetectedCampaign[]> {
  const detected = uniqueBy([...store, ...news], entry => entry.sourceUid)
  const homeName = /\bbIsSeasonalSale\s*:\s*1\b/.test(homeHtml)
    ? /^The (.+?\bSale(?:\s+20\d{2})?) is on now\b/i.exec(extractMeta(homeHtml, 'og:description') ?? '')?.[1]
    : undefined
  const homeParents = calendar.filter(entry => seasonalYear(entry) && homeName &&
    comparableName(entry.name) === comparableName(homeName))

  return Promise.all(detected.map(async entry => {
    const year = seasonalYear(entry)
    const canonical = calendar.find(candidate => candidate.sourceUid === entry.sourceUid)
    if (!year || !canonical) return entry

    const announcement = news.find(candidate => candidate.sourceUid === entry.sourceUid)
    const candidates = [...store, ...news].filter(candidate => candidate.sourceUid === entry.sourceUid)
    const item = matchedNews.get(entry.sourceUid)
    // Establish parent scope before comparing precision. A subsection has its
    // own UID/name; a different edition or calendar range must not be merged.
    const sameParent = (!item || matchesSeasonalEdition(normalizeSteamNewsText(item.title), year)) && candidates.every(candidate =>
      comparableName(candidate.name) === comparableName(canonical.name) &&
      matchesSeasonalEdition(candidate.name, year) &&
      compatibleSteamBoundary(candidate.starts, canonical.starts) &&
      compatibleSteamBoundary(candidate.ends, canonical.ends))
    if (!sameParent) return entry

    // Field-specific commercial authority, only within this proven parent:
    // exact beats date-only; conflicting exact facts retain discovery's Store
    // precedence (then source order). News event metadata is never read here.
    const boundary = (field: 'starts' | 'ends') =>
      candidates.find(candidate => candidate[field]?.precision === 'datetime')?.[field] ?? entry[field]
    const starts = boundary('starts')
    const ends = boundary('ends')
    const exactInterval = starts?.precision === 'datetime' && ends?.precision === 'datetime'
    const parent: DetectedCampaign = {
      ...entry,
      name: canonical.name,
      starts,
      ends,
      state: exactInterval ? exactTimeState(starts, ends, now)
        : expireAtExactEnd(entry.state === 'upcoming' ? 'upcoming' : 'live', ends, now),
      lifecycleBasis: exactInterval ? 'exact-time' : entry.lifecycleBasis,
    }

    // A shared UID/name is not enough to promote an arbitrary Store subsection.
    // When News is present, it must link the full parent by name to that landing.
    const storeParents = candidates.filter(candidate => candidate.sourceUrl === STORE_HOME_URL &&
      (!announcement || (item && newsLinksParentDestination(item, canonical, candidate.officialUrl))))
    const storeParent = storeParents[0]
    let enriched: DetectedCampaign = {
      ...parent,
      name: canonical.name,
      officialUrl: storeParent?.officialUrl ?? announcement?.officialUrl ?? parent.officialUrl,
      artworkUrl: storeParents.find(candidate => candidate.artworkUrl)?.artworkUrl ?? announcement?.artworkUrl,
    }
    const today = steamCalendarDay({ precision: 'datetime', value: now.toISOString() })
    const published = Number(item?.date)
    const publishedDay = Number.isFinite(published) && published > 0
      ? steamCalendarDay({ precision: 'datetime', value: new Date(published * 1_000).toISOString() })
      : ''
    // The reusable root is a destination only for this currently corroborated
    // edition. The dated parent announcement must explicitly link it by name.
    const rootMatches = !(!announcement || !item || !homeName || !isSteamRoot(homeUrl) ||
        homeParents.length !== 1 || homeParents[0].sourceUid !== entry.sourceUid ||
        !matchesSeasonalEdition(homeName, year) ||
        !matchesSeasonalEdition(normalizeSteamNewsText(item.title), year) ||
        !newsLinksParentDestination(item, canonical, STORE_HOME_URL) || parent.state !== 'live' ||
        canonical.starts?.precision !== 'date' || canonical.ends?.precision !== 'date' ||
        parent.ends?.precision !== 'datetime' || Date.parse(parent.ends.value) <= now.getTime() ||
        today < canonical.starts.value || today > canonical.ends.value ||
        publishedDay < canonical.starts.value || publishedDay > today)

    if (rootMatches) enriched = { ...enriched, officialUrl: STORE_HOME_URL,
      artworkUrl: extractOfficialArtwork(homeHtml, STORE_HOME_URL) ?? enriched.artworkUrl }
    if (!enriched.artworkUrl && announcement && item) {
      // Optional parent metadata only. No child image is inherited on similarity.
      try {
        const page = await fetchOfficialPage(fetcher, announcement.officialUrl)
        const title = extractMeta(page.text, 'og:title') ?? ''
        if (steamCommunityAnnouncementUrl(page.url) === announcement.officialUrl &&
            typeof item.title === 'string' && normalizeTitle(title).endsWith(normalizeTitle(item.title))) {
          enriched = { ...enriched, artworkUrl: extractOfficialArtwork(page.text, page.url) }
        }
      } catch { /* Missing artwork must not fail successful campaign discovery. */ }
    }
    return enriched
  }))
}

async function discoverLiveCampaigns(
  now: Date,
  fetcher: typeof fetch,
  homeHtml: string,
  upcoming: readonly DetectedCampaign[],
  inspectedPages: Map<string, string>,
  diagnostics: AdapterDiagnostic[]
): Promise<readonly DetectedCampaign[]> {
  const links = uniqueBy(
    extractAnchors(homeHtml, STORE_HOME_URL).filter(({ href }) => {
      const url = new URL(href)
      return (
        url.hostname === 'store.steampowered.com' &&
        /^\/sale\/[^/]+/i.test(url.pathname)
      )
    }),
    ({ href }) => new URL(href).pathname.toLowerCase()
  )

  const settled = await Promise.allSettled(
    links.map(async ({ href, label }): Promise<DetectedCampaign | null> => {
      const officialUrl = new URL(href)
      officialUrl.search = ''
      officialUrl.hash = ''
      const html = await fetchOfficialText(
        fetcher,
        `${officialUrl.toString()}?cc=us&l=english`
      )
      inspectedPages.set(officialUrl.toString(), html)
      const title = extractSteamCampaignTitle(html, label)
      const description =
        extractMeta(html, 'og:description') ?? extractMeta(html, 'description') ?? ''
      if (!title) return null
      // The official calendar's themed Sales section is positive commercial
      // evidence. A generic Store "Fest" label alone is not.
      const calendarSale = upcoming.some(entry => comparableName(entry.name) === comparableName(title))
      if (/\bnext\s+fest\b/i.test(title) ||
          (!calendarSale && !steamCommercialEligibility(title, description))) {
        diagnostics.push({ code: 'STEAM_EVENT_OUTSIDE_SALES_SCOPE', sourceUrl: officialUrl.toString() })
        return null
      }

      const matchingUpcoming = upcoming.find(
        (entry) => comparableName(entry.name) === comparableName(title)
      )
      const partnerTiming = extractSteamPartnerTiming(html)
      const exact = partnerTiming
        ? [partnerTiming.starts, partnerTiming.ends]
        : extractExactEnglishDateTimes(textFromHtml(html))
      if (exact.length >= 2) {
        const starts = exact[0]
        const ends = exact[exact.length - 1]
        if (Date.parse(ends.value) <= Date.parse(starts.value)) return null
        return campaign({
          sourceUid: matchingUpcoming?.sourceUid ?? officialUrl.toString(),
          name: title,
          storeSlug: 'steam',
          state: exactTimeState(starts, ends, now),
          lifecycleBasis: 'exact-time',
          starts,
          ends,
          officialUrl: officialUrl.toString(),
          sourceUrl: STORE_HOME_URL,
          artworkUrl: extractOfficialArtwork(html, officialUrl.toString()),
        })
      }

      const ends = exact.length === 1 ? exact[0] : undefined
      return campaign({
        sourceUid: matchingUpcoming?.sourceUid ?? officialUrl.toString(),
        name: title,
        storeSlug: 'steam',
        state: expireAtExactEnd('live', ends, now),
        lifecycleBasis: 'official-source',
        starts: matchingUpcoming?.starts,
        ends: ends ?? matchingUpcoming?.ends,
        officialUrl: officialUrl.toString(),
        sourceUrl: STORE_HOME_URL,
        artworkUrl: extractOfficialArtwork(html, officialUrl.toString()),
      })
    })
  )
  const rejected = settled.find((result) => result.status === 'rejected')
  if (rejected?.status === 'rejected') throw rejected.reason
  return settled.flatMap((result) =>
    result.status === 'fulfilled' && result.value ? [result.value] : []
  )
}

function seasonalSubsectionUids(
  homeHtml: string,
  live: readonly DetectedCampaign[],
  inspectedPages: ReadonlyMap<string, string>
): ReadonlySet<string> {
  const children = new Set<string>()
  if (!/\bbIsSeasonalSale\s*:\s*1\b/.test(homeHtml)) return children
  const description = extractMeta(homeHtml, 'og:description') ?? ''
  const parentName = /^The (.+?\bSale) is on now\b/i.exec(description)?.[1]
  if (!parentName) return children
  const parents = live.filter(entry => entry.state === 'live' && comparableName(entry.name) === comparableName(parentName))
  if (parents.length !== 1) return children
  const parent = parents[0]
  if (parent.ends?.precision !== 'datetime' || !parent.starts) return children

  // Read only section headings and their "See All" links, never the product rows.
  for (const start of homeHtml.matchAll(/<div\b[^>]*class=["'][^"']*\btitle_grid\b[^"']*["'][^>]*>/gi)) {
    let depth = 1
    let block = ''
    const offset = start.index! + start[0].length
    for (const tag of homeHtml.slice(offset).matchAll(/<\/?div\b[^>]*>/gi)) {
      depth += /^<\//.test(tag[0]) ? -1 : 1
      if (depth === 0) { block = homeHtml.slice(offset, offset + tag.index); break }
    }
    const heading = /<div\b[^>]*class=["'][^"']*\bhome_section_title\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(block)?.[1]
    if (!heading || !/\bsee_more_link\b/.test(block)) continue
    const sectionName = textFromHtml(heading)
    for (const link of extractAnchors(block, STORE_HOME_URL).filter(link => /^see all$/i.test(link.label.trim()))) {
      const url = new URL(link.href)
      if (url.hostname !== 'store.steampowered.com' || !/^\/sale\/[^/]+\/?$/.test(url.pathname)) continue
      url.search = ''; url.hash = ''
      const child = live.find(entry => entry.officialUrl === url.toString() && entry.sourceUid !== parent.sourceUid)
      if (!child || child.state !== 'live' || child.starts?.value.slice(0, 10) !== parent.starts.value.slice(0, 10) ||
          child.ends?.precision !== 'datetime' || Date.parse(child.ends.value) !== Date.parse(parent.ends.value) ||
          comparableName(child.name) !== `${comparableName(parentName)} ${comparableName(sectionName)}`) continue
      const event = partnerEvent(inspectedPages.get(child.officialUrl) ?? '')
      if (typeof event?.jsondata !== 'string') continue
      try {
        const data = JSON.parse(event.jsondata)
        // The child event itself links back to the seasonal Store home.
        const returnsToParent = Array.isArray(data.sale_sections) && data.sale_sections.some(
          (section: { section_type?: unknown; links?: unknown }) => section?.section_type === 'links' &&
            Array.isArray(section.links) && section.links.some(link => {
              if (typeof link?.url !== 'string') return false
              try {
                const target = new URL(link.url)
                return target.protocol === 'https:' && target.hostname === 'store.steampowered.com' && target.pathname === '/'
              } catch { return false }
            })
        )
        if (returnsToParent) children.add(child.sourceUid)
      } catch { /* Ambiguous event data is not deduplication evidence. */ }
    }
  }
  return children
}

async function verifyKnownSteamCampaigns(
  fetcher: typeof fetch,
  knownCampaigns: readonly KnownCampaign[],
  now: Date
): Promise<readonly string[]> {
  const salePages = new Map<string, KnownCampaign[]>()
  const otherPages: KnownCampaign[] = []
  for (const known of knownCampaigns) {
    try {
      const url = new URL(known.officialUrl)
      // A later sale (or unrelated END text) on the reusable Store root is not
      // campaign-specific end evidence. Exact commercial ends still reconcile.
      if (isSteamRoot(known.officialUrl)) continue
      if (url.hostname === 'store.steampowered.com' && /^\/sale\/[^/]+\/?$/i.test(url.pathname)) {
        url.search = '?cc=us&l=english'
        url.hash = ''
        salePages.set(url.toString(), [...(salePages.get(url.toString()) ?? []), known])
      } else {
        otherPages.push(known)
      }
    } catch {
      // An invalid saved URL is not end evidence.
    }
  }
  const [explicit, settled] = await Promise.all([
    verifyKnownCampaigns(fetcher, otherPages, ['partner.steamgames.com', 'store.steampowered.com', 'steamcommunity.com']),
    Promise.allSettled([...salePages].map(async ([url, knownAtUrl]) => {
      const html = await fetchOfficialText(fetcher, url)
      const timing = extractSteamPartnerTiming(html)
      const ended = sourceExplicitlyEndsCampaign(html) ||
        (timing !== null && Date.parse(timing.ends.value) <= now.getTime())
      return ended ? knownAtUrl.map(({ sourceUid }) => sourceUid) : []
    })),
  ])
  return [...explicit, ...settled.flatMap((entry) => entry.status === 'fulfilled' ? entry.value : [])]
}

export const runSteamAdapter: StoreAdapter = async ({
  now,
  fetch,
  knownCampaigns = [],
}) => {
  const [calendarHtml, homePage] = await Promise.all([
    fetchOfficialText(fetch, CALENDAR_URL),
    fetchOfficialPage(fetch, STORE_HOME_URL),
  ])
  const homeHtml = homePage.text
  const upcoming = parseUpcomingCalendar(calendarHtml)
  const inspectedPages = new Map<string, string>()
  const matchedNews = new Map<string, SteamNewsItem>()
  const diagnostics: AdapterDiagnostic[] = []
  const [storeLive, newsConfirmed, explicitlyEndedSourceUids] =
    await Promise.all([
      discoverLiveCampaigns(
        now,
        fetch,
        homeHtml,
        upcoming,
        inspectedPages,
        diagnostics
      ),
      discoverSteamNewsCampaigns(
        now,
        fetch,
        upcoming,
        matchedNews
      ),
      verifyKnownSteamCampaigns(
        fetch,
        knownCampaigns,
        now
      ),
    ])

  const detectedLive = await seasonalPresentation(
    storeLive, newsConfirmed, upcoming, matchedNews, homeHtml, homePage.url, now, fetch
  )
  const subsectionUids = seasonalSubsectionUids(homeHtml, detectedLive, inspectedPages)
  const live = detectedLive.filter(entry => !subsectionUids.has(entry.sourceUid))
  const duplicateUids = knownCampaigns.flatMap(known => {
    const child = detectedLive.find(entry => subsectionUids.has(entry.sourceUid) && entry.sourceUid === known.sourceUid)
    return child && child.officialUrl === known.officialUrl && child.name === known.name &&
      (!known.startsAt || Date.parse(known.startsAt) === Date.parse(child.starts!.value)) &&
      (!known.endsAt || Date.parse(known.endsAt) === Date.parse(child.ends!.value)) ? [known.sourceUid] : []
  })

  const liveUids = new Set(
    live.map((entry) => entry.sourceUid)
  )

  return {
    storeSlug: 'steam',
    sourceUrl: CALENDAR_URL,
    sourceUrls: [
      CALENDAR_URL,
      STORE_HOME_URL,
      NEWS_API_URL,
    ],
    coverage: 'partial',
    ...(diagnostics.length ? { diagnostics } : {}),
    ...currentCampaignEvidence([
      ...live,
      ...upcoming.filter(
        (entry) => !liveUids.has(entry.sourceUid)
      ),
    ], knownCampaigns, [...explicitlyEndedSourceUids, ...duplicateUids]),
  } satisfies AdapterResult
}
