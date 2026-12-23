import {
  campaign,
  canonicalDate,
  dateBoundary,
  expireAtExactEnd,
  isExcludedCampaignText,
  isSaleCampaignText,
  monthNumber,
} from '../_shared/campaign.ts'
import { discoverOfficialArtwork } from '../_shared/artwork.ts'
import { extractAnchors, textFromHtml, uniqueBy } from '../_shared/html.ts'
import { fetchOfficialText } from '../_shared/http.ts'
import { extractExactEnglishDateTimes } from '../_shared/time.ts'
import { campaignTimingPhrases } from '../_shared/timing-phrases.ts'
import { currentCampaignEvidence, sourceExplicitlyEndsCampaign } from '../_shared/verification.ts'
import type {
  AdapterDiagnostic,
  AdapterResult,
  KnownCampaign,
  SourceBoundary,
  StoreAdapter,
} from '../_shared/types.ts'

const SOURCE_URL =
  'https://www.xbox.com/en-US/promotions/sales/sales-and-specials'

type PublishedModule = Readonly<{
  campsiteType?: unknown
  heading?: unknown
  description?: unknown
  showPlatforms?: unknown
  collectionDataSource?: { collectionId?: unknown }
  headingCTA?: { label?: unknown; url?: unknown }
}>

type PublishedCampaign = Readonly<{
  key: string
  name: string
  officialUrl: string
  timingText?: string
}>

const WEEKLY_CHANNEL = 'DynamicChannel.GameDeals'
const DYNAMIC_CHANNEL = /^DynamicChannel\.([a-z0-9][a-z0-9-]*)$/i
const GAME_SCOPE = /\b(?:games|gaming titles|digital titles)\b/i
const NON_GAME_OFFER = /\b(?:hardware|accessor(?:y|ies)|consoles?|controllers?|headsets?|game pass|subscriptions?|giveaways?|free(?:bies?| games?| weekends?| play days?)|demos?|merch|apparel|collectibles?|gift cards?)\b/i
const OFFER_DESCRIPTION = /^(?:save|shop|browse|explore|get|discover)\b/i

function publishedModules(html: string): readonly (PublishedModule | null)[] {
  for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const assignment = /window\.__PRELOADED_STATE__\s*=\s*([\s\S]*?)\s*;\s*(?:window\.|$)/.exec(script[1])
    if (!assignment) continue
    try {
      const state = JSON.parse(assignment[1])
      // Only published module metadata supplies evidence, never product collections.
      const modules = state?.content?.contentPages?.['promotions/sales/sales-and-specials']?.published?.data?.moduleList
      if (Array.isArray(modules)) return modules
    } catch {
      // Unrecognized state does not establish campaign absence.
    }
  }
  return []
}

function compactIdentity(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function publishedChannelUrl(
  destination: unknown,
  key: string,
  channel: string,
): string | undefined {
  if (typeof destination !== 'string') return
  try {
    const url = new URL(destination, SOURCE_URL)
    if (url.protocol !== 'https:' || url.hostname !== 'www.xbox.com' ||
        url.username || url.password || url.port) return

    const slug = /^\/(?:en-us\/)?games\/browse\/([a-z0-9.-]+)$/i.exec(url.pathname)?.[1]
    if (!slug) return
    const explicitChannel = slug.toLowerCase() === key.toLowerCase()
    const matchingAlias = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(slug) &&
      compactIdentity(slug) === compactIdentity(channel)
    if (!explicitChannel && (key === WEEKLY_CHANNEL || !matchingAlias)) return

    // Locale-less links geolocate. Keep the published destination in the US.
    return `https://www.xbox.com/en-US/games/browse/${key === WEEKLY_CHANNEL ? key : slug.toLowerCase()}`
  } catch {
    return undefined
  }
}

function namedSale(title: string): boolean {
  return isSaleCampaignText(title) && !OFFER_DESCRIPTION.test(title)
}

function publishedBanner(module: PublishedModule | null | undefined): { name: string; text: string } | undefined {
  if (module?.campsiteType !== 'HtmlContentBlock' || typeof module.description !== 'string') return
  const headings = [...module.description.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi)]
  if (headings.length !== 1) return
  try {
    return { name: textFromHtml(headings[0][1]), text: textFromHtml(module.description) }
  } catch (error) {
    // An invalid numeric HTML entity in one block must not hide other placements.
    if (!(error instanceof RangeError)) throw error
    return undefined
  }
}

function publishedCampaigns(html: string): {
  campaigns: readonly PublishedCampaign[]
  diagnostics: readonly AdapterDiagnostic[]
} {
  const modules = publishedModules(html)
  const campaigns: PublishedCampaign[] = []
  let unrecognized = 0

  for (const [index, module] of modules.entries()) {
    const heading = typeof module?.heading === 'string' ? module.heading.trim() : ''
    const key = module?.collectionDataSource?.collectionId
    const channel = typeof key === 'string' ? DYNAMIC_CHANNEL.exec(key)?.[1] : undefined
    const isPlacement = module?.campsiteType === 'ChannelProductPlacement'
    const cta = module?.headingCTA
    const destination = typeof cta?.label === 'string' && cta.label.trim() && typeof key === 'string' && channel
      ? publishedChannelUrl(cta.url, key, channel)
      : undefined

    if (key === WEEKLY_CHANNEL) {
      if (isPlacement && /\bdigital\s+game\s+deals\b/i.test(heading) &&
          !isExcludedCampaignText(heading) && destination) {
        campaigns.push({ key, name: heading, officialUrl: destination })
      } else if (isSaleCampaignText(heading) && !NON_GAME_OFFER.test(heading)) {
        unrecognized += 1
      }
      continue
    }

    // Console games describe a supported platform, not a hardware offer.
    if (NON_GAME_OFFER.test(heading.replace(/\bconsole games\b/gi, 'games'))) continue
    const hasGameCopy = GAME_SCOPE.test(heading)
    const hasPlatformMetadata = module?.showPlatforms === true || module?.showPlatforms === 'true'
    if (typeof key === 'string' && /^CampsiteChannel\.Games\.Sale\./i.test(key)) continue
    if (!isPlacement && !channel) continue

    // Some campaigns publish their official name in the block immediately
    // before the game placement. Require that name to identify this channel.
    const banner = channel ? publishedBanner(modules[index - 1]) : undefined
    const matchedBanner = banner && channel && namedSale(banner.name) &&
      compactIdentity(banner.name).includes(compactIdentity(channel)) ? banner : undefined
    const hasOffer = isSaleCampaignText(heading)
    if (!hasOffer && !matchedBanner) continue

    const gameBanner = hasGameCopy ? matchedBanner : undefined
    const ownTitle = namedSale(heading) && (hasGameCopy || hasPlatformMetadata)
    const name = gameBanner?.name ?? (ownTitle ? heading : '')
    if (isPlacement && typeof key === 'string' && destination && name) {
      const timingText = gameBanner ? gameBanner.text + ' ' + heading : heading
      campaigns.push({ key, name, officialUrl: destination, timingText })
    } else {
      unrecognized += 1
    }
  }

  const diagnostics: AdapterDiagnostic[] = [{ code: 'XBOX_SALES_HUB_FETCHED', sourceUrl: SOURCE_URL }]
  if (campaigns.length) diagnostics.push({
    code: 'XBOX_COMMERCIAL_MODULES_RECOGNIZED', sourceUrl: SOURCE_URL, inspected: campaigns.length,
  })
  if (unrecognized) diagnostics.push({
    code: 'XBOX_COMMERCIAL_MODULES_UNRECOGNIZED', sourceUrl: SOURCE_URL, inspected: unrecognized,
  })
  return { campaigns, diagnostics }
}

function identityYear(value: string): number | undefined {
  const match = /\b(20\d{2})\b/.exec(value)
  return match ? Number(match[1]) : undefined
}

function validDateBoundary(
  year: number,
  month: number,
  day: number
): SourceBoundary | undefined {
  const parsed = new Date(Date.UTC(year, month - 1, day))

  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    return undefined
  }

  return dateBoundary(canonicalDate(year, month, day))
}

// Xbox prints ends such as "Sale ends 1/6" without a year, while the channel
// identity carries the year the sale was created. A Countdown Sale created in
// December therefore ends the following January: take whichever of those two
// years puts the printed day closest to today.
function yearlessEnd(year: number, month: number, day: number, now: Date): SourceBoundary | undefined {
  return [year, year + 1]
    .flatMap((candidate) => validDateBoundary(candidate, month, day) ?? [])
    .sort((left, right) =>
      Math.abs(Date.parse(left.value) - now.getTime()) - Math.abs(Date.parse(right.value) - now.getTime())
    )[0]
}

function dateOnlyEnd(
  phrase: string,
  defaultYear: number | undefined,
  now: Date
): SourceBoundary | undefined {
  const numeric =
    /\b(?:ends?|until|through)\s+(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?\b/i.exec(
      phrase
    )

  if (numeric) {
    const month = Number(numeric[1])
    const day = Number(numeric[2])
    if (numeric[3]) return validDateBoundary(Number(numeric[3]), month, day)
    return defaultYear ? yearlessEnd(defaultYear, month, day, now) : undefined
  }

  const named =
    /\b(?:ends?|until|through)\s+(?:on\s+)?(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s*(20\d{2}))?\b/i.exec(
      phrase
    )

  if (!named) return undefined

  const month = monthNumber(named[1])
  if (!month) return undefined
  if (named[3]) return validDateBoundary(Number(named[3]), month, Number(named[2]))
  return defaultYear ? yearlessEnd(defaultYear, month, Number(named[2]), now) : undefined
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function embeddedChannelTitleText(
  html: string,
  identity: string
): string {
  const escapedIdentity = escapeRegex(identity)
  const pattern = new RegExp(
    `"${escapedIdentity}"\\s*:\\s*\\{\\s*"type"\\s*:\\s*2\\s*,\\s*"data"\\s*:\\s*\\{\\s*"channelTitleModuleData"\\s*:\\s*(\\{[^{}]*\\})`,
    'i'
  )
  const match = pattern.exec(html)

  if (!match) return ''

  try {
    const metadata = JSON.parse(match[1]) as {
      title?: unknown
      description?: unknown
    }

    return [metadata.title, metadata.description]
      .filter(
        (value): value is string =>
          typeof value === 'string' &&
          value.trim().length > 0
      )
      .map((value) => value.trim())
      .join(' ')
  } catch {
    return ''
  }
}
function campaignEndBoundary(
  text: string,
  identity: string,
  now: Date
): SourceBoundary | undefined {
  const defaultYear = identityYear(identity)

  const phrases = campaignTimingPhrases(text)

  for (const phrase of phrases) {
    const endCue = /\b(?:ends?|until|through)\b/i.exec(phrase)
    if (!endCue) continue
    const endText = phrase.slice(endCue.index)
    const exact = extractExactEnglishDateTimes(endText, defaultYear)
    if (exact.length > 0) {
      return exact[exact.length - 1]
    }
    const dateOnly = dateOnlyEnd(endText, defaultYear, now)
    if (dateOnly) return dateOnly
  }

  return undefined
}

function clearlyEnded(
  ends: SourceBoundary | undefined,
  now: Date
): boolean {
  if (!ends) return false

  if (ends.precision === 'datetime') {
    return expireAtExactEnd('live', ends, now) === 'ended'
  }

  // A date-only official fact contains no end instant or timezone.
  // Wait until that calendar day is unambiguously past rather than
  // inventing an artificial hour.
  const conservativePastCutoff = new Date(
    now.getTime() - 86_400_000
  )
    .toISOString()
    .slice(0, 10)

  return ends.value < conservativePastCutoff
}

async function discoverCampaignTiming(
  fetcher: typeof fetch,
  officialUrl: string,
  identity: string,
  now: Date
): Promise<
  Readonly<{
    ended: boolean
    ends?: SourceBoundary
  }>
> {
  try {
    const html = await fetchOfficialText(
      fetcher,
      officialUrl
    )

    const ends = campaignEndBoundary(
      `${textFromHtml(html)} ${embeddedChannelTitleText(
        html,
        identity
      )}`,
      identity,
      now
    )

    return {
      ended:
        sourceExplicitlyEndsCampaign(html) ||
        clearlyEnded(ends, now),
      ...(ends ? { ends } : {}),
    }
  } catch {
    // Timing enrichment is best-effort and must not invalidate
    // successful discovery from the official Sales hub.
    return { ended: false }
  }
}

async function verifyKnownXboxCampaigns(
  fetcher: typeof fetch,
  knownCampaigns: readonly KnownCampaign[],
  now: Date
): Promise<readonly string[]> {
  const byUrl = new Map<string, KnownCampaign[]>()

  for (const known of knownCampaigns) {
    try {
      if (
        known.officialUrl === known.sourceUrl ||
        new URL(known.officialUrl).hostname !== 'www.xbox.com'
      ) {
        continue
      }
    } catch {
      continue
    }

    const group =
      byUrl.get(known.officialUrl) ?? []

    group.push(known)
    byUrl.set(known.officialUrl, group)
  }

  const settled = await Promise.allSettled(
    [...byUrl.entries()].map(
      async ([officialUrl, knownAtUrl]) => {
        const html = await fetchOfficialText(
          fetcher,
          officialUrl
        )

        if (sourceExplicitlyEndsCampaign(html)) {
          return knownAtUrl.map(
            ({ sourceUid }) => sourceUid
          )
        }

        const visibleText = textFromHtml(html)

        return knownAtUrl.flatMap((known) => {
          const ends = campaignEndBoundary(
            `${visibleText} ${embeddedChannelTitleText(
              html,
              known.sourceUid
            )}`,
            known.sourceUid,
            now
          )

          return clearlyEnded(ends, now)
            ? [known.sourceUid]
            : []
        })
      }
    )
  )

  return [
    ...new Set(
      settled.flatMap((result) =>
        result.status === 'fulfilled'
          ? result.value
          : []
      )
    ),
  ]
}

export const runMicrosoftStoreAdapter: StoreAdapter = async ({
  now,
  fetch,
  knownCampaigns = [],
}) => {
  const html = await fetchOfficialText(
    fetch,
    SOURCE_URL
  )

  const anchors = extractAnchors(
    html,
    SOURCE_URL
  )

  const metadataPattern =
    /"(CampsiteChannel\.Games\.Sale\.[^"]+)"\s*:\s*\{"type":2,"data":\{"channelTitleModuleData":(\{[^{}]*\})/gi

  const published = publishedCampaigns(html)
  const detected: {
    key: string
    name: string
    officialUrl?: string
    timingText?: string
  }[] = [...published.campaigns]

  for (const match of html.matchAll(metadataPattern)) {
    try {
      const metadata = JSON.parse(
        match[2]
      ) as {
        title?: unknown
        description?: unknown
      }

      const name =
        typeof metadata.title === 'string'
          ? metadata.title.trim()
          : ''

      if (
        name &&
        isSaleCampaignText(name) &&
        !isExcludedCampaignText(name)
      ) {
        detected.push({
          key: match[1],
          name,
          // The hub itself prints the end ("Save up to 80%. Sale ends 1/6.").
          ...(typeof metadata.description === 'string'
            ? { timingText: metadata.description }
            : {}),
        })
      }
    } catch {
      // Ignore malformed embedded metadata rather than reading the product grid.
    }
  }

  const campaigns = await Promise.all(
    uniqueBy(
      detected,
      ({ key }) => key.toLowerCase()
    ).map(async ({ key, name, officialUrl: publishedUrl, timingText }) => {
      if (publishedUrl) {
        const ends = timingText ? campaignEndBoundary(timingText, name + ' ' + key, now) : undefined
        return campaign({
          sourceUid: key.toLowerCase(), name, storeSlug: 'microsoft-store',
          state: clearlyEnded(ends, now) ? 'ended' : 'live', lifecycleBasis: 'official-source',
          ...(ends ? { ends } : {}),
          officialUrl: publishedUrl, sourceUrl: SOURCE_URL,
        })
      }
      const matchingLink =
        anchors.find(({ href }) =>
          new URL(href)
            .pathname
            .toLowerCase()
            .includes(key.toLowerCase())
        )

      const officialUrl =
        matchingLink?.href ??
        `https://www.xbox.com/games/browse/${key}`

      const [timing, artworkUrl] =
        await Promise.all([
          discoverCampaignTiming(
            fetch,
            officialUrl,
            key,
            now
          ),
          discoverOfficialArtwork(
            fetch,
            officialUrl
          ),
        ])

      const ends = timing.ends ??
        (timingText ? campaignEndBoundary(timingText, key, now) : undefined)

      return campaign({
        sourceUid: key.toLowerCase(),
        name,
        storeSlug: 'microsoft-store',
        state: timing.ended || clearlyEnded(ends, now)
          ? 'ended'
          : 'live',
        lifecycleBasis: 'official-source',
        ...(ends ? { ends } : {}),
        officialUrl,
        sourceUrl: SOURCE_URL,
        ...(artworkUrl
          ? { artworkUrl }
          : {}),
      })
    })
  )

  const explicitlyEndedSourceUids =
    await verifyKnownXboxCampaigns(
      fetch,
      knownCampaigns,
      now
    )

  return {
    storeSlug: 'microsoft-store',
    sourceUrl: SOURCE_URL,
    sourceUrls: [SOURCE_URL],
    coverage: 'partial',
    diagnostics: published.diagnostics,
    ...currentCampaignEvidence(campaigns, knownCampaigns, explicitlyEndedSourceUids),
  } satisfies AdapterResult
}
