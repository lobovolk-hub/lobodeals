import { normalizedGogUrl, campaignIdentityUrl, gogCampaignExplicitlyEnded, gogPromoPageEvidence } from '../_shared/gog-page.ts'
import { calendarDateIsPast } from '../_shared/calendar-date.ts'
import { assessGogPublication, type GogDiscovery } from '../_shared/gog-publication.ts'
import {
  findGogHomePromotions, findGogPressroomAnnouncements, GOG_PRESSROOM_FEED, verifiesGogPromotionHero,
} from '../_shared/gog-pressroom.ts'
export { campaignIdentityUrl, gogCampaignExplicitlyEnded, gogPromoPageEvidence } from '../_shared/gog-page.ts'
import {
  campaign,
  expireAtExactEnd,
  isExcludedCampaignText,
  isSaleCampaignText,
} from '../_shared/campaign.ts'
import {
  decodeHtml,
  extractAnchors,
  extractMeta,
  textFromHtml,
  uniqueBy,
} from '../_shared/html.ts'
import {
  extractOfficialArtwork,
  isSafeArtworkUrl,
} from '../_shared/artwork.ts'
import { fetchOfficialPage, fetchOfficialText, type OfficialPage } from '../_shared/http.ts'
import { extractExactEnglishDateTimes } from '../_shared/time.ts'
import { campaignTimingPhrases } from '../_shared/timing-phrases.ts'
import { currentCampaignEvidence } from '../_shared/verification.ts'
import {
  AdapterError,
  type AdapterResult,
  type AdapterDiagnostic,
  type DetectedCampaign,
  type KnownCampaign,
  type SourceBoundary,
  type StoreAdapter,
} from '../_shared/types.ts'

const HOME_URL = 'https://www.gog.com/en/'
const NEWS_FEED_URL = 'https://www.gog.com/frontpage/rss'
const CURRENT_PROMOTIONS_URL =
  'https://www.gog.com/en/now_on_sale?countryCode=US&locale=en-US&currencyCode=USD'

type CampaignCandidate = Readonly<{
  officialUrl: string
  label: string
  sourceUrl: string
  articleHtml?: string
  announcement?: ReturnType<typeof findGogPressroomAnnouncements>[number]
  promotionName?: string
  artworkUrl?: string
}>

function isGogPromotionText(value: string): boolean {
  const words = value.replace(/[_/-]+/g, ' ')
  return isSaleCampaignText(words) || /\bpromo(?:tion)?\b/i.test(words)
}

function usefulCampaignName(value: string, structured = false): boolean {
  const name = value.trim()
  // Reject marketing sentences rather than editing them into invented titles.
  if (name.length < 3 || name.length > 120 ||
      /%|\{\{|\}\}|\b(?:browse deals|shop now|buy now|learn more|view all|up to|on sale)\b|\b\d+\s*(?:h|m|s|hours?|minutes?|seconds?)\s+left\b/i.test(name) ||
      /^(?:over|more than|save|discover|browse|shop|buy|check out|there are|we |you )\b/i.test(name)) return false
  return (structured || isGogPromotionText(value)) && !isGiveawayOnly(value) &&
    !/^(?:\d[\d,+.]*\+?\s+)?(?:games?|deals|titles|products)(?:\s+(?:on sale|up to\b.*))?$/i.test(value.trim()) &&
    !/^(?:all\s+)?(?:sales|deals|promotions|promos)$/i.test(value.trim())
}

function currentPromotionCandidates(raw: string): readonly CampaignCandidate[] {
  const unavailable = () => new AdapterError(
    'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE',
    'GOG current promotions no longer expose recognizable promotion tabs'
  )
  let data: { tabs?: unknown }
  try { data = JSON.parse(raw) } catch { throw unavailable() }
  if (!data || !Array.isArray(data.tabs)) throw unavailable()
  return data.tabs.flatMap((tab: unknown): CampaignCandidate[] => {
    if (!tab || typeof tab !== 'object') throw unavailable()
    const { title, bigThingy } = tab as {
      title?: unknown
      bigThingy?: { url?: unknown; text?: unknown; background?: unknown }
    }
    if (typeof title !== 'string' || !title.trim() || !bigThingy ||
        typeof bigThingy.url !== 'string') throw unavailable()
    const officialUrl = normalizedGogUrl(bigThingy.url)
    if (!officialUrl || !/^\/promo\/[^/]+$/i.test(new URL(campaignIdentityUrl(officialUrl)!).pathname)) {
      throw unavailable()
    }
    const name = [title, bigThingy.text].find((value): value is string =>
      typeof value === 'string' && usefulCampaignName(value, true)
    )
    if (isGiveawayOnly(`${title} ${bigThingy.text ?? ''}`)) return []
    let artworkUrl: string | undefined
    if (typeof bigThingy.background === 'string') {
      try {
        const url = new URL(bigThingy.background, CURRENT_PROMOTIONS_URL)
        if (/^images(?:-\d+)?\.gog-statics\.com$/i.test(url.hostname) && isSafeArtworkUrl(url.href)) artworkUrl = url.href
      } catch { /* Optional banner metadata. */ }
    }
    return [{ officialUrl, label: name?.trim() ?? title.trim(), promotionName: name?.trim(),
      sourceUrl: CURRENT_PROMOTIONS_URL, artworkUrl }]
  })
}

type PublicationDate = Readonly<{
  year: number
  month: number
  day: number
}>

function knownSourceUidsByIdentity(
  knownCampaigns: readonly KnownCampaign[]
): ReadonlyMap<string, string> {
  const sourceUids = new Map<string, string>()

  for (const known of knownCampaigns) {
    for (const value of [known.sourceUid, known.officialUrl]) {
      const identity = campaignIdentityUrl(value)?.toLowerCase()
      if (identity && !sourceUids.has(identity)) {
        sourceUids.set(identity, known.sourceUid)
      }
    }
  }

  return sourceUids
}

function isCampaignPageUrl(value: string): boolean {
  const normalized = campaignIdentityUrl(value)
  if (!normalized) return false
  const pathname = new URL(normalized).pathname
  return (
    /^\/promo\/[^/]+\/?$/i.test(pathname) ||
    /^\/[^/]*(?:sale|sales|deals|savings)[^/]*\/?$/i.test(pathname)
  )
}

function isNewsArticleUrl(value: string): boolean {
  const normalized = normalizedGogUrl(value)
  if (!normalized) return false
  return /^\/(?:[a-z]{2}(?:-[a-z]+)?\/)?news\/[^/]+\/?$/i.test(
    new URL(normalized).pathname
  )
}

function isGiveawayOnly(value: string): boolean {
  return isExcludedCampaignText(value) && !isSaleCampaignText(value)
}

function campaignLinks(
  html: string,
  baseUrl: string,
  context = ''
): readonly { href: string; label: string }[] {
  return uniqueBy(
    extractAnchors(html, baseUrl).filter(({ href, label }) => {
      if (!isCampaignPageUrl(href)) return false
      // The routing segment /promo/ is not commercial evidence. Retain named
      // campaign vocabulary in the slug, label, or related official article.
      const path = new URL(campaignIdentityUrl(href)!).pathname.replace(/^\/promo\//i, '/')
      const identity = `${context} ${label} ${path}`.replace(/[_/-]+/g, ' ')
      const promoContract = /^\/promo\//i.test(new URL(campaignIdentityUrl(href)!).pathname)
      return (promoContract ? isGogPromotionText(identity) : isSaleCampaignText(identity)) && !isGiveawayOnly(identity)
    }),
    ({ href }) => campaignIdentityUrl(href)?.toLowerCase() ?? href.toLowerCase()
  )
}

function assertHomeDiscoveryContract(html: string): void {
  const hasStoreState =
    /<script\b[^>]*id=["']gogcom-store-state["'][^>]*>/i.test(html)
  const hasPromotionSurface =
    /<promo-banner-section\b|PROMO_BANNER_SECTION/i.test(html)

  if (!hasStoreState || !hasPromotionSurface) {
    throw new AdapterError(
      'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE',
      'GOG Home no longer exposes the recognized campaign discovery surface'
    )
  }
}

function feedItems(
  xml: string
): readonly Readonly<{ title: string; link: string; description: string }>[] {
  const hasRssContract =
    /<rss\b[^>]*>[\s\S]*<channel\b[^>]*>/i.test(xml) &&
    /<title>\s*GOG\.com News\s*<\/title>/i.test(xml)
  if (!hasRssContract) {
    throw new AdapterError(
      'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE',
      'GOG News no longer exposes the recognized RSS discovery contract'
    )
  }

  const rawItems = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)]
  const parsedItems = rawItems.flatMap((match) => {
    const item = match[1]
    const title = textFromHtml(
      /<title>([\s\S]*?)<\/title>/i.exec(item)?.[1] ?? ''
    )
    const rawLink = decodeHtml(
      /<link>([\s\S]*?)<\/link>/i.exec(item)?.[1] ?? ''
    ).trim()
    const link = normalizedGogUrl(rawLink)
    const description =
      /<description>([\s\S]*?)<\/description>/i.exec(item)?.[1] ?? ''
    return title && link && isNewsArticleUrl(link)
      ? [{ title, link, description }]
      : []
  })

  if (parsedItems.length !== rawItems.length) {
    throw new AdapterError(
      'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE',
      'GOG News RSS items no longer expose recognizable article identity'
    )
  }

  return parsedItems
}

type GogPages = Map<string, Promise<OfficialPage | null>>

function fetchCandidatePage(fetcher: typeof fetch, url: string, pages: GogPages): Promise<OfficialPage | null> {
  const key = campaignIdentityUrl(url) ?? url
  let page = pages.get(key)
  if (!page) { page = fetchCandidatePageUncached(fetcher, url); pages.set(key, page) }
  return page
}

// Use only at individual article/landing boundaries, never required roots.
// Parsing and identity validation remain outside this transport-only catch.
async function fetchCandidatePageUncached(
  fetcher: typeof fetch,
  url: string
): Promise<OfficialPage | null> {
  try {
    return await fetchOfficialPage(fetcher, url)
  } catch (error) {
    if (error instanceof AdapterError &&
        (/^HTTP_\d{3}$/.test(error.code) ||
          error.code === 'SOURCE_TIMEOUT')) return null
    if (error instanceof AdapterError && error.code === 'SOURCE_FETCH_FAILED') {
      // The shared code also wraps application errors. Only recognized native
      // fetch network signatures permit omission; preserve all other causes.
      const cause = error.cause
      if (cause instanceof TypeError &&
          /^(?:fetch failed|Failed to fetch|NetworkError when attempting to fetch resource\.)$|^(?:Fetch failed: |error sending request for url \()/.test(cause.message)) return null
      throw cause ?? error
    }
    throw error
  }
}

async function discoverNewsCandidates(
  fetcher: typeof fetch,
  feedXml: string,
  pages: GogPages
): Promise<Readonly<{
  candidates: readonly CampaignCandidate[]
  failedArticleIdentities: ReadonlySet<string>
}>> {
  const failedArticleIdentities = new Set<string>()
  const candidates = feedItems(feedXml).filter((item) => {
    const describedCampaign = campaignLinks(
      item.description,
      item.link,
      item.title
    ).length > 0
    return (
      describedCampaign ||
      (isSaleCampaignText(item.title) && !isGiveawayOnly(item.title))
    )
  })

  const settled = await Promise.allSettled(
    candidates.map(async (item): Promise<readonly CampaignCandidate[]> => {
      const article = await fetchCandidatePage(fetcher, item.link, pages)
      if (!article) {
        failedArticleIdentities.add(campaignIdentityUrl(item.link)!.toLowerCase())
        return []
      }
      const articleUrl = normalizedGogUrl(article.url)
      if (!articleUrl || !isNewsArticleUrl(articleUrl) ||
          campaignIdentityUrl(articleUrl) !== campaignIdentityUrl(item.link)) {
        // The final destination controls authority, never the pre-redirect URL.
        failedArticleIdentities.add(campaignIdentityUrl(item.link)!.toLowerCase())
        return []
      }

      const articleTitle = extractMeta(article.text, 'og:title') ?? item.title
      const links = campaignLinks(article.text, articleUrl, articleTitle)
      return links.map(({ href, label }) => ({
        officialUrl: normalizedGogUrl(href) ?? href,
        label,
        sourceUrl: articleUrl,
        articleHtml: article.text,
      }))
    })
  )
  const rejected = settled.find((result) => result.status === 'rejected')
  if (rejected?.status === 'rejected') throw rejected.reason
  return {
    candidates: settled.flatMap((result) =>
      result.status === 'fulfilled' ? result.value : []
    ),
    failedArticleIdentities,
  }
}

function gogCampaignDesktopArtwork(html: string): string | undefined {
  // GOG publishes separate mobile and desktop artwork, not compositing layers.
  // The desktop asset contains the campaign montage missing from some mobile
  // backgrounds. Read only the campaign hero, never promotional sidebars.
  const hero = /<hero\b[^>]*>([\s\S]*?)<\/hero>/i.exec(html)?.[1]
  const desktop = hero && /<div\b[^>]*class=["'][^"']*\bhero-background--desktop\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(hero)?.[1]
  return desktop ? gogCampaignHeroArtwork(desktop) : undefined
}

function gogCampaignHeroArtwork(html: string): string | undefined {
  const picture = [...html.matchAll(/<picture\b[^>]*>[\s\S]*?<\/picture>/gi)]
    .map((match) => match[0])
    .find((value) =>
      /\bselenium-id=["']heroBackgroundImage["']/i.test(value)
    )

  if (!picture) return undefined

  const candidates = [...picture.matchAll(/\bsrcset=["']([^"']+)["']/gi)]
    .flatMap((match) =>
      decodeHtml(match[1])
        .split(',')
        .map((entry) => entry.trim().split(/\s+/)[0])
        .filter(Boolean)
    )
    .flatMap((value, index) => {
      try {
        const url = new URL(value)

        if (
          url.protocol !== 'https:' ||
          !/^images(?:-\d+)?\.gog-statics\.com$/i.test(url.hostname) ||
          !isSafeArtworkUrl(url.toString())
        ) {
          return []
        }

        const dimensions =
          /_hero_(\d+)x(\d+)(?:_2x)?\.(webp|jpe?g)$/i.exec(
            url.pathname
          )

        if (!dimensions) return []

        return [
          {
            url: url.toString(),
            width: Number(dimensions[1]),
            height: Number(dimensions[2]),
            webp: dimensions[3].toLowerCase() === 'webp',
            index,
          },
        ]
      } catch {
        return []
      }
    })
    .sort((left, right) => {
      const targetRatio = 16 / 9
      const leftRatioDistance =
        Math.abs(left.width / left.height - targetRatio)
      const rightRatioDistance =
        Math.abs(right.width / right.height - targetRatio)

      return (
        leftRatioDistance - rightRatioDistance ||
        Number(right.webp) - Number(left.webp) ||
        right.width - left.width ||
        left.index - right.index
      )
    })

  return candidates[0]?.url
}

function articlePublicationDate(html: string): PublicationDate | null {
  const tags = [...html.matchAll(/<time\b[^>]*>/gi)]
  const articleDate = tags.find((match) => /article__date/i.test(match[0]))
  const datetime = articleDate?.[0].match(
    /\bdatetime=["'](\d{4})-(\d{2})-(\d{2})/i
  )
  if (!datetime) return null

  return {
    year: Number(datetime[1]),
    month: Number(datetime[2]),
    day: Number(datetime[3]),
  }
}

function exactSaleEnd(
  html: string,
  fallbackPublication?: PublicationDate | null
): SourceBoundary | undefined {
  const text = textFromHtml(html)
  const publication = articlePublicationDate(html) ?? fallbackPublication ?? null
  const phrases = campaignTimingPhrases(text, true)

  for (const phrase of phrases) {
    if (/\bgiveaway\b[^.!?]{0,100}\b(?:ends?|until|through)\b/i.test(phrase)) {
      continue
    }

    const explicit = extractExactEnglishDateTimes(phrase)
    if (explicit.length > 0) return explicit[explicit.length - 1]
    if (!publication) continue

    let contextual = extractExactEnglishDateTimes(phrase, publication.year)
    let end = contextual[contextual.length - 1]
    if (!end) continue

    const [, month, day] = /^(\d{4})-(\d{2})-(\d{2})/.exec(end.value) ?? []
    if (
      Number(month) < publication.month &&
      Date.UTC(publication.year, Number(month) - 1, Number(day)) <
        Date.UTC(publication.year, publication.month - 1, publication.day)
    ) {
      contextual = extractExactEnglishDateTimes(phrase, publication.year + 1)
      end = contextual[contextual.length - 1]
    }

    if (end) return end
  }

  return undefined
}

function embeddedGogCampaignYear(
  value: string
): number | undefined {
  const normalized = campaignIdentityUrl(value)

  if (!normalized) return undefined

  const pathname =
    new URL(normalized).pathname.toLowerCase()

  const compactDate =
    /(?:^|[\/_-])(20\d{2})(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?=[\/_-]|$)/.exec(
      pathname
    )

  if (compactDate) {
    return Number(compactDate[1])
  }

  const standaloneYear =
    /(?:^|[\/_-])(20\d{2})(?=[\/_-]|$)/.exec(
      pathname
    )

  return standaloneYear
    ? Number(standaloneYear[1])
    : undefined
}

function campaignName(
  pageHtml: string,
  label: string,
  articleHtml?: string
): string | null {
  const headings = [
    ...pageHtml.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi),
  ]
    .map((match) => textFromHtml(match[1]))
    .filter(Boolean)
  const candidates = [
    ...headings,
    label,
    extractMeta(pageHtml, 'og:title') ?? '',
    articleHtml ? extractMeta(articleHtml, 'og:title') ?? '' : '',
  ]
  return (
    candidates.find(
      (value) => usefulCampaignName(value)
    ) ?? null
  )
}

async function verifyCandidates(
  now: Date,
  fetcher: typeof fetch,
  candidates: readonly CampaignCandidate[],
  knownCampaigns: readonly KnownCampaign[],
  hasUnresolvedArticles: boolean,
  pages: GogPages
): Promise<Readonly<{
  campaigns: readonly DetectedCampaign[]
  rejectedIdentities: ReadonlySet<string>
  diagnostics: readonly AdapterDiagnostic[]
}>> {
  const knownSourceUids = knownSourceUidsByIdentity(knownCampaigns)
  const rejectedIdentities = new Set<string>()
  const diagnostics: AdapterDiagnostic[] = []
  const settled = await Promise.allSettled(
    candidates.map(async (candidate): Promise<DetectedCampaign | null> => {
      const rejectIdentity = (reason: string): null => {
        // Candidate failure is not END. A verified peer may still be published,
        // but unresolved coverage must remain explicit in the run outcome.
        diagnostics.push({ code: 'GOG_CAMPAIGN_UNVERIFIED', sourceUrl: candidate.officialUrl,
          reason: `${reason}; discovery=${candidate.sourceUrl}` })
        rejectedIdentities.add(campaignIdentityUrl(candidate.officialUrl)!.toLowerCase())
        return null
      }
      const announcedEnd = candidate.announcement?.ends
      if (announcedEnd?.precision === 'date' && calendarDateIsPast(announcedEnd.value, now)) return null
      const destination = candidate.announcement
        ? new URL('/en' + new URL(candidate.officialUrl).pathname, candidate.officialUrl).href
        : candidate.officialUrl
      const page = await fetchCandidatePage(fetcher, destination, pages)
      if (!page) {
        // Even a structured tab still needs its own successful landing under
        // the current contract. Omit it, never fabricate it from the tab alone.
        return rejectIdentity('SOURCE_UNAVAILABLE')
      }
      const identityUrl = campaignIdentityUrl(page.url || candidate.officialUrl)
      if (!identityUrl || (!candidate.announcement && !isCampaignPageUrl(identityUrl)) ||
          identityUrl.toLowerCase() !== campaignIdentityUrl(candidate.officialUrl)!.toLowerCase()) return rejectIdentity(`INCOMPATIBLE_IDENTITY; final=${page.url}`)

      if (candidate.announcement && !verifiesGogPromotionHero(page.text, candidate.announcement.name)) {
        return rejectIdentity('UNVERIFIED_CAMPAIGN_HERO')
      }
      if (gogPromoPageEvidence(page, candidate.officialUrl, candidate.promotionName ?? candidate.label).kind === 'generic') return null

      // An article title can name this campaign only when it links one identity.
      const articleLinks = candidate.articleHtml ? campaignLinks(candidate.articleHtml, candidate.sourceUrl) : []
      const articleIdentities = new Set(articleLinks.map(link => campaignIdentityUrl(link.href)))
      const namingArticle = articleIdentities.size === 1 && articleIdentities.has(identityUrl)
        ? candidate.articleHtml : undefined
      const name = candidate.announcement?.name ?? candidate.promotionName ?? campaignName(page.text, candidate.label, namingArticle)
      const pageRecognized =
        /<h[1-3]\b[^>]*>/i.test(page.text) ||
        /<script\b[^>]*id=["']gogcom-store-state["'][^>]*>/i.test(page.text) ||
        extractMeta(page.text, 'og:title') !== null
      if (!name || !pageRecognized) {
        return rejectIdentity(!name ? 'UNRELIABLE_NAME' : 'UNRECOGNIZED_PAGE')
      }

      const publication = candidate.articleHtml
        ? articlePublicationDate(candidate.articleHtml)
        : null
      const ends =
        candidate.announcement?.ends ?? (candidate.articleHtml
          ? exactSaleEnd(candidate.articleHtml)
          : undefined) ?? exactSaleEnd(page.text, publication)

      const identityYear =
        embeddedGogCampaignYear(identityUrl)

      const clearlyHistoricalIdentity =
        identityYear !== undefined &&
        identityYear < now.getUTCFullYear() &&
        !(
          ends?.precision === 'datetime' &&
          Date.parse(ends.value) > now.getTime()
        )

      if (
        gogCampaignExplicitlyEnded(page.text) ||
        clearlyHistoricalIdentity
      ) {
        return null
      }

      const artworkUrl =
        gogCampaignDesktopArtwork(page.text) ??
        extractOfficialArtwork(page.text, identityUrl) ??
        gogCampaignHeroArtwork(page.text) ??
        candidate.artworkUrl ??
        (candidate.articleHtml
          ? extractOfficialArtwork(candidate.articleHtml, candidate.sourceUrl)
          : undefined)

      return campaign({
        sourceUid:
          knownSourceUids.get(identityUrl.toLowerCase()) ?? identityUrl,
        name,
        storeSlug: 'gog',
        state: candidate.announcement?.state ?? expireAtExactEnd('live', ends, now),
        lifecycleBasis: candidate.announcement?.lifecycleBasis ?? 'official-source',
        ...(candidate.announcement?.starts ? { starts: candidate.announcement.starts } : {}),
        ends,
        officialUrl: identityUrl,
        sourceUrl: candidate.announcement || candidate.promotionName || name === candidate.label ||
          (namingArticle && name === extractMeta(namingArticle, 'og:title'))
          ? candidate.sourceUrl : identityUrl,
        artworkUrl,
      })
    })
  )
  const rejected = settled.find((result) => result.status === 'rejected')
  if (rejected?.status === 'rejected') throw rejected.reason

  const merged = new Map<string, DetectedCampaign>()
  for (const entry of settled.flatMap((result) =>
    result.status === 'fulfilled' && result.value ? [result.value] : []
  )) {
    const key = entry.sourceUid.toLowerCase()
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, entry)
      continue
    }

    const ends = existing.ends ?? entry.ends
    merged.set(
      key,
      campaign({
        sourceUid: existing.sourceUid,
        name: existing.name,
        storeSlug: 'gog',
        state: expireAtExactEnd('live', ends, now),
        lifecycleBasis: 'official-source',
        ends,
        officialUrl: existing.officialUrl,
        // Keep the provenance of the selected name when merging another source.
        sourceUrl: existing.sourceUrl,
        artworkUrl: existing.artworkUrl ?? entry.artworkUrl,
      })
    )
  }

  if (![...merged.values()].some(entry => entry.state !== 'ended') &&
      (rejectedIdentities.size > 0 || hasUnresolvedArticles)) {
    throw new AdapterError('OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE',
      'GOG discovery contains unresolved campaign candidates (including structured promotions) without independently verified campaigns')
  }
  return { campaigns: [...merged.values()], rejectedIdentities, diagnostics }
}

async function verifyKnownGogCampaigns(
  fetcher: typeof fetch,
  knownCampaigns: readonly KnownCampaign[],
  diagnostics: AdapterDiagnostic[],
  pages: GogPages
): Promise<readonly string[]> {
  const eligible = knownCampaigns.filter((known) => {
    try {
      const hostname =
        new URL(known.officialUrl).hostname

      return (
        (known.officialUrl !== known.sourceUrl || isCampaignPageUrl(known.officialUrl)) &&
        (
          hostname === 'www.gog.com' ||
          hostname === 'gog.com'
        )
      )
    } catch {
      return false
    }
  })

  const byUrl =
    new Map<string, KnownCampaign[]>()

  for (const known of eligible) {
    // A year in a slug is not official END evidence, including at New Year.
    // Verify the saved identity just like a same-year campaign.
    const group =
      byUrl.get(known.officialUrl) ?? []

    group.push(known)
    byUrl.set(
      known.officialUrl,
      group
    )
  }

  const settled = await Promise.allSettled(
    [...byUrl.entries()].map(
      async ([officialUrl, knownAtUrl]) => {
        const page =
          await fetchCandidatePage(
            fetcher,
            officialUrl,
            pages
          )
        if (!page || campaignIdentityUrl(page.url) !== campaignIdentityUrl(officialUrl)) return []
        return knownAtUrl.flatMap((known) => {
          const evidence = gogPromoPageEvidence(page, officialUrl, known.name)
          if (evidence.kind === 'generic') {
            // A missing campaign page (even a US soft-404) is not an official
            // commercial end. Preserve the known row until positive evidence.
            diagnostics.push({ code: 'GOG_CAMPAIGN_END_UNVERIFIED', sourceUrl: officialUrl })
            return []
          }
          return gogCampaignExplicitlyEnded(page.text) ? [known.sourceUid] : []
        })
      }
    )
  )

  const rejected = settled.find(result => result.status === 'rejected')
  if (rejected?.status === 'rejected') throw rejected.reason
  return uniqueBy(
    [
      ...settled.flatMap((result) =>
        result.status === 'fulfilled'
          ? result.value
          : []
      ),
    ],
    (value) => value
  )
}

async function enrichKnownGogCampaigns(
  fetcher: typeof fetch,
  knownCampaigns: readonly KnownCampaign[],
  detected: readonly DetectedCampaign[],
  now: Date,
  pages: GogPages
): Promise<readonly DetectedCampaign[]> {
  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const containsName = (text: string, name: string) =>
    normalize(name).length >= 6 && ` ${normalize(text)} `.includes(` ${normalize(name)} `)
  const settled = await Promise.allSettled(knownCampaigns.filter(known =>
    known.state === 'live' && !known.endsAt && isNewsArticleUrl(known.sourceUrl) &&
    isCampaignPageUrl(known.officialUrl) &&
    !detected.find(entry => entry.sourceUid === known.sourceUid)?.ends
  ).map(async (known): Promise<DetectedCampaign | null> => {
    const current = detected.find(entry => entry.sourceUid === known.sourceUid)
    const name = current?.name ?? known.name
    // Timing evidence does not make a previously stored descriptive name official.
    if (!usefulCampaignName(name, true)) return null
    const article = await fetchCandidatePage(fetcher, known.sourceUrl, pages)
    if (!article || campaignIdentityUrl(article.url) !== campaignIdentityUrl(known.sourceUrl)) return null
    // Scope timing to the saved announcement, never page navigation or related news.
    const body = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(article.text)?.[1]
    if (!body) return null
    const title = textFromHtml(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(body)?.[1] ?? '')
    if (!containsName(title, known.name)) return null
    const links = campaignLinks(body, known.sourceUrl, title)
    const identities = new Set(links.map(link => campaignIdentityUrl(link.href)))
    if (identities.size !== 1 || !identities.has(campaignIdentityUrl(known.officialUrl))) return null
    const publication = articlePublicationDate(body)
    // A retained article from another edition cannot refresh a recurring landing.
    if (!publication || publication.year !== now.getUTCFullYear()) return null
    const paragraphs = [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map(match => textFromHtml(match[1]))
      .filter(text => containsName(text, known.name) || /^The (?:sale|promotion|campaign|event)\s+(?:ends?|lasts|runs)\b/i.test(text))
    const boundaries = paragraphs.flatMap(text => {
      const end = exactSaleEnd(text, publication)
      return end ? [end] : []
    })
    const uniqueEnds = uniqueBy(boundaries, end => end.value)
    if (uniqueEnds.length !== 1) return null
    const ends = uniqueEnds[0]
    const page = await fetchCandidatePage(fetcher, known.officialUrl, pages)
    if (!page || campaignIdentityUrl(page.url) !== campaignIdentityUrl(known.officialUrl) ||
        gogCampaignExplicitlyEnded(page.text)) return null
    const headings = [...page.text.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
      .map(match => textFromHtml(match[1]))
    if (![...headings, extractMeta(page.text, 'og:title') ?? ''].some(text => containsName(text, known.name))) return null
    return campaign({
      sourceUid: known.sourceUid,
      name,
      storeSlug: 'gog',
      state: expireAtExactEnd('live', ends, now),
      lifecycleBasis: 'official-source',
      starts: current?.starts ?? (known.startsAt ? { precision: 'datetime', value: known.startsAt } :
        known.startsOn ? { precision: 'date', value: known.startsOn } : undefined),
      ends,
      officialUrl: known.officialUrl,
      sourceUrl: known.sourceUrl,
      artworkUrl: current?.artworkUrl,
    })
  }))
  const rejected = settled.find(result => result.status === 'rejected')
  if (rejected?.status === 'rejected') throw rejected.reason
  // Expected transport failures preserve the row; unexpected errors propagate.
  const enriched = settled.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
  return uniqueBy([...enriched, ...detected], entry => entry.sourceUid)
}

export const runGogAdapter: StoreAdapter = async ({
  now,
  fetch,
  knownCampaigns = [],
}) => {
  const pages: GogPages = new Map()
  const [homeHtml, feedXml, currentJson] = await Promise.all([
    fetchOfficialText(fetch, HOME_URL),
    fetchOfficialText(fetch, NEWS_FEED_URL),
    fetchOfficialText(fetch, CURRENT_PROMOTIONS_URL),
  ])
  assertHomeDiscoveryContract(homeHtml)
  const currentCandidates = currentPromotionCandidates(currentJson)

  const homeCandidates = campaignLinks(homeHtml, HOME_URL).map(
    ({ href, label }): CampaignCandidate => ({
      officialUrl: normalizedGogUrl(href) ?? href,
      label,
      sourceUrl: HOME_URL,
    })
  )
  const featuredPromotions = findGogHomePromotions(homeHtml, HOME_URL)
  const [news, pressroom] = await Promise.all([
    discoverNewsCandidates(fetch, feedXml, pages),
    featuredPromotions.length ? fetchCandidatePage(fetch, GOG_PRESSROOM_FEED, pages) : null,
  ])
  const { candidates: newsCandidates, failedArticleIdentities } = news
  const announcements = pressroom && campaignIdentityUrl(pressroom.url) === campaignIdentityUrl(GOG_PRESSROOM_FEED)
    ? findGogPressroomAnnouncements(pressroom.text, featuredPromotions, now) : []
  const pressroomCandidates = announcements.map((announcement): CampaignCandidate => ({
    officialUrl: announcement.officialUrl,
    label: announcement.name,
    sourceUrl: announcement.sourceUrl,
    announcement,
  }))
  const unresolvedPromotions = featuredPromotions.filter(promotion =>
    !announcements.some(announcement => announcement.officialUrl === promotion.officialUrl))
  const { campaigns: detected, rejectedIdentities, diagnostics: candidateDiagnostics } = await verifyCandidates(
    now,
    fetch,
    [...currentCandidates, ...homeCandidates, ...newsCandidates, ...pressroomCandidates],
    knownCampaigns,
    failedArticleIdentities.size > 0 || unresolvedPromotions.length > 0,
    pages
  )
  const diagnostics: AdapterDiagnostic[] = [...candidateDiagnostics,
    ...unresolvedPromotions.map(promotion => ({
      code: 'GOG_CAMPAIGN_UNVERIFIED',
      sourceUrl: promotion.officialUrl,
      reason: 'OFFICIAL_ANNOUNCEMENT_UNVERIFIED',
    })),
  ]
  // Rejection is not END evidence. Do not reinterpret the same unresolved
  // landing through auxiliary enrichment or known-campaign retirement.
  const verifiableKnown = knownCampaigns.filter(known =>
    !failedArticleIdentities.has(campaignIdentityUrl(known.sourceUrl)?.toLowerCase() ?? '') &&
    !unresolvedPromotions.some(promotion => promotion.officialUrl === campaignIdentityUrl(known.officialUrl)) &&
    ![known.sourceUid, known.officialUrl].some(value => {
      const identity = campaignIdentityUrl(value)
      return identity !== null && rejectedIdentities.has(identity.toLowerCase())
    })
  )
  const campaigns = await enrichKnownGogCampaigns(fetch, verifiableKnown, detected, now, pages)
  const currentSourceUids =
    new Set(
      campaigns.map(
        ({ sourceUid }) => sourceUid
      )
    )

  const explicitlyEndedSourceUids =
    (
      await verifyKnownGogCampaigns(
        fetch,
        verifiableKnown.filter((known) =>
          !currentSourceUids.has(known.sourceUid) &&
          !currentCandidates.some(candidate =>
            campaignIdentityUrl(candidate.officialUrl) === campaignIdentityUrl(known.officialUrl)
          )
        ),
        diagnostics,
        pages
      )
    ).filter(
      (sourceUid) =>
        !currentSourceUids.has(sourceUid)
    )

  const currentEvidence = currentCampaignEvidence(campaigns, knownCampaigns, explicitlyEndedSourceUids)
  const identities = new Map(knownCampaigns.map(known => [known.sourceUid, known]))
  for (const entry of currentEvidence.campaigns) {
    identities.set(entry.sourceUid, { ...entry, state: entry.state as 'live' | 'upcoming', campaignKey: identities.get(entry.sourceUid)?.campaignKey ?? '' })
  }
  const gogPublication = await Promise.all([...identities.values()].map(async known => {
    const identity = campaignIdentityUrl(known.officialUrl)
    const matches = (candidate: CampaignCandidate) => campaignIdentityUrl(candidate.officialUrl) === identity
    const unresolved = unresolvedPromotions.some(promotion => promotion.officialUrl === identity)
    const discovery: GogDiscovery = unresolved ? 'unavailable' : currentCandidates.some(matches) ? 'tab' :
      homeCandidates.some(matches) || pressroomCandidates.some(matches) ? 'home' :
      newsCandidates.some(matches) || (currentEvidence.campaigns.some(entry => entry.sourceUid === known.sourceUid) &&
        isNewsArticleUrl(known.sourceUrl)) ? 'news' : 'not-observed'
    const failedArticle = failedArticleIdentities.has(campaignIdentityUrl(known.sourceUrl)?.toLowerCase() ?? '')
    const page = unresolved || (failedArticle && discovery === 'not-observed')
      ? null : await fetchCandidatePage(fetch, known.officialUrl, pages)
    const check = assessGogPublication({ known, discovery, page })
    // Eligibility cannot bypass commercial admission or resurrect rejected names.
    return check.action === 'publish' && !currentEvidence.campaigns.some(entry => entry.sourceUid === known.sourceUid)
      ? { ...check, action: 'preserve' as const, reason: 'destination-unverified' as const } : check
  }))
  const publishable = new Set(gogPublication.filter(check => check.action === 'publish').map(check => check.sourceUid))
  const admitted = currentEvidence.campaigns.filter(entry => publishable.has(entry.sourceUid))
  for (const entry of currentEvidence.campaigns.filter(entry => !publishable.has(entry.sourceUid))) {
    diagnostics.push({ code: 'GOG_CAMPAIGN_UNVERIFIED', sourceUrl: entry.officialUrl, reason: 'DESTINATION_NOT_POSITIVELY_VERIFIED' })
  }
  if (currentEvidence.campaigns.length > 0 && admitted.length === 0) {
    throw new AdapterError('OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE', 'No discovered GOG campaign has a positively verified destination')
  }

  return {
    storeSlug: 'gog',
    sourceUrl: HOME_URL,
    sourceUrls: [HOME_URL, NEWS_FEED_URL, CURRENT_PROMOTIONS_URL, ...(featuredPromotions.length ? [GOG_PRESSROOM_FEED] : [])],
    coverage: 'partial',
    ...(diagnostics.length || failedArticleIdentities.size ? { diagnostics: [
      ...diagnostics,
      ...[...failedArticleIdentities].map(sourceUrl => ({ code: 'GOG_ARTICLE_UNVERIFIED', sourceUrl })),
    ] } : {}),
    ...currentEvidence,
    campaigns: admitted,
    gogPublication: gogPublication.filter(check => knownCampaigns.some(known => known.sourceUid === check.sourceUid) || publishable.has(check.sourceUid)),
  } satisfies AdapterResult
}
