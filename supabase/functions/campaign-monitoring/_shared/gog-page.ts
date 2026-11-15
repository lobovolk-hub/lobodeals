import { extractMeta, textFromHtml } from './html.ts'
import { sourceExplicitlyEndsCampaign } from './verification.ts'
import type { OfficialPage } from './http.ts'

export function normalizedGogUrl(value: string): string | null {
  try {
    const url = new URL(value)
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username ||
      url.password ||
      (url.hostname !== 'www.gog.com' && url.hostname !== 'gog.com')
    ) {
      return null
    }
    url.protocol = 'https:'
    url.hostname = 'www.gog.com'
    url.port = ''
    url.search = ''
    url.hash = ''
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    return url.toString()
  } catch {
    return null
  }
}

export function campaignIdentityUrl(value: string): string | null {
  const normalized = normalizedGogUrl(value)
  if (!normalized) return null

  const url = new URL(normalized)
  url.pathname = url.pathname.replace(
    /^\/(?:en|de|es|fr|pl|ru|zh-hans)(?=\/)/i,
    ''
  )
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url.toString()
}

export function gogCampaignExplicitlyEnded(
  html: string
): boolean {
  const text = textFromHtml(html)

  return (
    sourceExplicitlyEndsCampaign(html) ||
    /\bit(?:['\u2019])s\s+(?:now\s+)?over\b/i.test(text)
  )
}

// A generic title alone is also used by active promos. Require the observed
// SSR soft-404 contract and no campaign content, not merely missing headings.
export function gogPromoPageEvidence(
  page: OfficialPage,
  officialUrl: string,
  name: string
): Readonly<{ kind: 'present' | 'generic' | 'unknown'; country?: string }> {
  const identity = campaignIdentityUrl(officialUrl)
  if (!identity || !/^\/promo\/[^/]+$/i.test(new URL(identity).pathname) ||
      campaignIdentityUrl(page.url) !== identity) return { kind: 'unknown' }

  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const normalizedName = normalize(name)
  const identityText = `${textFromHtml(page.text)} ${extractMeta(page.text, 'og:title') ?? ''}`
  if (normalizedName && normalize(identityText).includes(normalizedName)) {
    return { kind: 'present' }
  }
  const raw = /<script\b[^>]*id=["']gogcom-store-state["'][^>]*>([\s\S]*?)<\/script>/i.exec(page.text)?.[1]
  if (!raw) return { kind: 'unknown' }
  let state: Record<string, unknown>
  try { state = JSON.parse(raw) } catch { return { kind: 'unknown' } }
  if (!state || typeof state !== 'object' || Array.isArray(state)) return { kind: 'unknown' }
  // Any retained page/section state is reason to preserve. Do not inspect or
  // traverse the embedded catalog, products, prices, or individual offers.
  if (Object.keys(state).some(key => key.startsWith('sections.gog/v1/pages/')) ||
      /<app-page\b|<hero\b/i.test(page.text)) return { kind: 'present' }

  const metadata = state.pageMetadata as Record<string, unknown> | undefined
  const config = state.consulConfig
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) ||
      typeof metadata.country !== 'string' || typeof metadata.locale !== 'string' ||
      typeof metadata.currency !== 'string' || !config || typeof config !== 'object' ||
      Array.isArray(config) || Object.keys(state).some(key => !['consulConfig', 'pageMetadata'].includes(key))) {
    return { kind: 'unknown' }
  }
  const root = /<app-root\b[^>]*ng-server-context=["']ssr["'][^>]*>([\s\S]*?)<\/app-root>/i.exec(page.text)?.[1]
  if (!root || !/<page-not-found\b[^>]*>\s*<\/page-not-found>/i.test(root) ||
      !/<title>\s*GOG\.COM\s*<\/title>/i.test(page.text)) return { kind: 'unknown' }
  return { kind: 'generic', country: metadata.country }
}
