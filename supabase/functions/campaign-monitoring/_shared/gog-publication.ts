import {
  campaignIdentityUrl,
  gogCampaignExplicitlyEnded,
  gogPromoPageEvidence,
} from './gog-page.ts'
import { extractMeta, textFromHtml } from './html.ts'
import type { OfficialPage } from './http.ts'
import type { KnownCampaign } from './types.ts'

// Persisted by the GOG-only transactional writer. Never map eligibility to END
// or to the existing complete-surface absence protocol.
export type GogDiscovery = 'tab' | 'home' | 'news' | 'not-observed' | 'unavailable'
export type GogPublicationDecision = Readonly<{
  sourceUid: string
  officialUrl: string
  discovery: GogDiscovery
  finalUrl: string | null
  action: 'publish' | 'suspend' | 'preserve'
  reason: 'verified' | 'us-soft-404' | 'identity-mismatch' | 'official-end' |
    'source-unavailable' | 'destination-unverified' | 'partial-absence'
}>

export function assessGogPublication(input: Readonly<{
  known: KnownCampaign
  discovery: GogDiscovery
  // Only a successful HTTP response belongs here. HTTP/network errors are null.
  page: OfficialPage | null
}>): GogPublicationDecision {
  const { known, discovery, page } = input
  const identity = campaignIdentityUrl(known.officialUrl)
  if (!identity) throw new TypeError('GOG publication requires an official GOG identity')
  const decision = (action: GogPublicationDecision['action'], reason: GogPublicationDecision['reason']): GogPublicationDecision => ({
    sourceUid: known.sourceUid, officialUrl: known.officialUrl, discovery, finalUrl: page?.url ?? null, action, reason,
  })
  if (discovery === 'unavailable') return decision('preserve', 'source-unavailable')
  if (!page) return decision('preserve', 'destination-unverified')
  if (campaignIdentityUrl(page.url) !== identity) return decision('suspend', 'identity-mismatch')

  const evidence = gogPromoPageEvidence(page, known.officialUrl, known.name)
  if (evidence.kind === 'generic') {
    return evidence.country === 'US'
      ? decision('suspend', 'us-soft-404')
      : decision('preserve', 'destination-unverified')
  }
  // A mixed error shell and campaign/sidebar text is contradictory, not a
  // successful landing. Do not recover from a name appearing in navigation.
  if (/<page-not-found\b/i.test(page.text)) return decision('preserve', 'destination-unverified')
  if (gogCampaignExplicitlyEnded(page.text)) return decision('suspend', 'official-end')
  if (discovery === 'not-observed') return decision('preserve', 'partial-absence')

  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const name = normalize(known.name)
  const headings = [...page.text.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
    .map(match => textFromHtml(match[1]))
  const named = name.length >= 3 && [...headings, extractMeta(page.text, 'og:title') ?? '']
    .some(value => ` ${normalize(value)} `.includes(` ${name} `))
  const structuredLanding = evidence.kind === 'present' &&
    /<hero\b|<app-page\b/i.test(page.text)
  // Generic metadata or a marketing label alone cannot recover a suspension.
  return named || structuredLanding
    ? decision('publish', 'verified')
    : decision('preserve', 'destination-unverified')
}

export type GogPublicationState = Readonly<{
  sourceUid: string
  officialUrl: string
  eligible: boolean
}>

// Pure eligibility transition for local fixtures; campaign data is not an input
// to mutate. No clock, age cutoff, title merge, or commercial lifecycle output.
export function nextGogPublicationState(
  previous: GogPublicationState | undefined,
  decision: GogPublicationDecision
): GogPublicationState {
  if (previous && (previous.sourceUid !== decision.sourceUid ||
      campaignIdentityUrl(previous.officialUrl) !== campaignIdentityUrl(decision.officialUrl))) {
    throw new TypeError('GOG publication identity changed')
  }
  return {
    sourceUid: decision.sourceUid,
    officialUrl: previous?.officialUrl ?? decision.officialUrl,
    eligible: decision.action === 'publish' ||
      (decision.action === 'preserve' && previous?.eligible === true),
  }
}
