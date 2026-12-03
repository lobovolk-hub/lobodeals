import { canonicalDate, exactTimeState, expireAtExactEnd, isExcludedCampaignText, isSaleCampaignText, monthNumber } from './campaign.ts'
import { campaignIdentityUrl } from './gog-page.ts'
import { extractAnchors, textFromHtml, uniqueBy } from './html.ts'
import { extractExactEnglishDateTimes } from './time.ts'
import type { CampaignState, SourceBoundary } from './types.ts'

export const GOG_PRESSROOM_FEED = 'https://www.gog.com/pressroom/feed/'

type HomePromotion = Readonly<{ officialUrl: string; name: string }>
type Announcement = HomePromotion & Readonly<{
  sourceUrl: string
  state: CampaignState
  starts?: SourceBoundary
  ends: SourceBoundary
  lifecycleBasis: 'official-source' | 'exact-time'
}>

const normalize = (value: string) =>
  value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function matchesName(value: string, name: string): boolean {
  const normalized = normalize(value)
  return normalized === normalize(name) || normalized === `gog ${normalize(name)}`
}

// A store-wide Home takeover must corroborate the named section. Generic
// navigation, editorial collections, product links and timers have no authority here.
export function findGogHomePromotions(html: string, homeUrl: string): readonly HomePromotion[] {
  const commercialTargets = new Set([...html.matchAll(/<takeover\b[^>]*>([\s\S]*?)<\/takeover>/gi)]
    .flatMap(match => extractAnchors(match[1], homeUrl))
    .filter(link => isSaleCampaignText(link.label) && !isExcludedCampaignText(link.label))
    .map(link => campaignIdentityUrl(link.href)))

  const sections = [...html.matchAll(/<section-header\b[^>]*>([\s\S]*?)<\/section-header>/gi)]
  return uniqueBy(sections.flatMap(({ 1: section }) => {
    const name = textFromHtml(/<span\b[^>]*class=["']section-header__text["'][^>]*>([\s\S]*?)<\/span>/i.exec(section)?.[1] ?? '')
    if (name.length < 3 || name.length > 120 || isExcludedCampaignText(name)) return []
    return extractAnchors(section, homeUrl).flatMap(({ href }) => {
      const officialUrl = campaignIdentityUrl(href)
      if (!officialUrl || !commercialTargets.has(officialUrl)) return []
      const pathname = new URL(officialUrl).pathname
      // Regular sale/deals routes already use the existing discovery contract.
      return /^\/[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(pathname) && !/(?:sale|deals|savings)/i.test(pathname)
        ? [{ officialUrl, name }] : []
    })
  }), entry => entry.officialUrl)
}

function announcedBoundary(value: string, publication: Date): SourceBoundary | undefined {
  const year = publication.getUTCFullYear()
  const exact = extractExactEnglishDateTimes(value, year)
  if (exact.length === 1) {
    const boundary = exact[0]
    if (Date.parse(boundary.value) >= publication.getTime() || !/^\s*January\b/i.test(value) ||
        publication.getUTCMonth() !== 11 || /\b20\d{2}\b/.test(value)) return boundary
    return extractExactEnglishDateTimes(value, year + 1)[0]
  }
  const date = /^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\.?$/i.exec(value)
  if (!date) return undefined
  const month = monthNumber(date[1])
  if (!month) return undefined
  const dateYear = Number(date[3] ?? (month === 1 && publication.getUTCMonth() === 11 ? year + 1 : year))
  const day = Number(date[2])
  if (day < 1 || day > new Date(Date.UTC(dateYear, month, 0)).getUTCDate()) return undefined
  return { precision: 'date', value: canonicalDate(dateYear, month, day) }
}

export function findGogPressroomAnnouncements(
  xml: string, promotions: readonly HomePromotion[], now: Date,
): readonly Announcement[] {
  if (!/<rss\b[^>]*>[\s\S]*?<channel\b[^>]*>\s*<title>\s*GOG Pressroom\s*<\/title>/i.test(xml)) return []
  const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)]
  const announcements = items.flatMap(({ 1: item }) => {
    const sourceUrl = campaignIdentityUrl(/<link>\s*([^<]+)\s*<\/link>/i.exec(item)?.[1]?.trim() ?? '')
    const date = new Date(/<pubDate>([^<]+)<\/pubDate>/i.exec(item)?.[1] ?? '')
    const body = /<content:encoded>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/content:encoded>/i.exec(item)?.[1]
    if (!sourceUrl || !/^\/pressroom\/[a-z0-9-]+$/i.test(new URL(sourceUrl).pathname) ||
        !body || !Number.isFinite(date.getTime()) || date > now) return []

    return promotions.flatMap((promotion): Array<Announcement & { publishedAt: number }> => {
      const statements = [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].flatMap(({ 1: paragraph }) => {
        const link = extractAnchors(paragraph, sourceUrl).find(link =>
          campaignIdentityUrl(link.href) === promotion.officialUrl && matchesName(link.label, promotion.name))
        if (!link) return []
        const prose = textFromHtml(paragraph).replace(/\b([ap])\.m\./gi, '$1m')
        const subject = link.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const timing = new RegExp(`\\b${subject}\\s+(?:will\\s+)?(starts?|begins?|ends?)\\s+(?:on\\s+)?([^.!?]+)`, 'i').exec(prose)
        if (timing) return [{ kind: /^end/i.test(timing[1]) ? 'end' : 'start', boundary: announcedBoundary(timing[2].trim(), date) }]
        return new RegExp(`\\b${subject}\\s+is\\s+(?:now\\s+)?live\\b`, 'i').test(prose)
          ? [{ kind: 'live', boundary: undefined }] : []
      })
      const starts = uniqueBy(statements.flatMap(s => s.kind === 'start' && s.boundary ? [s.boundary] : []), b => b.value)
      const ends = uniqueBy(statements.flatMap(s => s.kind === 'end' && s.boundary ? [s.boundary] : []), b => b.value)
      if (starts.length > 1 || ends.length !== 1) return []
      const [start] = starts
      const [end] = ends
      if (end.value.slice(0, 10) < date.toISOString().slice(0, 10) ||
          (start && start.value.slice(0, 10) > end.value.slice(0, 10))) return []

      const live = statements.some(s => s.kind === 'live')
      const exactRange = start?.precision === 'datetime' && end.precision === 'datetime'
      if (exactRange && Date.parse(start.value) >= Date.parse(end.value)) return []
      if (!live && !start) return []
      const state = exactRange ? exactTimeState(start, end, now) : expireAtExactEnd(live ? 'live' : 'upcoming', end, now)
      return [{ ...promotion, sourceUrl, state, starts: start, ends: end,
        lifecycleBasis: exactRange ? 'exact-time' : 'official-source', publishedAt: date.getTime() }]
    })
  })
  return uniqueBy(announcements.sort((a, b) => b.publishedAt - a.publishedAt), entry => entry.officialUrl)
}

export function verifiesGogPromotionHero(html: string, name: string): boolean {
  const hero = /<hero\b[^>]*>([\s\S]*?)<\/hero>/i.exec(html)?.[1]
  const heading = hero && /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(hero)?.[1]
  return !!heading && !/<page-not-found\b/i.test(html) && matchesName(textFromHtml(heading), name)
}
