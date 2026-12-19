import type { Locale } from './locale'
import type { CampaignBoundary, OfficialCampaign } from './sales'
import type { Store } from './stores'

// schema.org Event markup for official sale campaigns (17 Dec 2026). Only
// campaigns with an official start are described: monitor observations are
// never published as event dates.

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://lobodeals.com').replace(/\/$/, '')

function isoValue(boundary: CampaignBoundary): string {
  return boundary.precision === 'date' ? boundary.date : boundary.dateTime
}

export function saleEventData(campaign: OfficialCampaign, store: Pick<Store, 'name' | 'officialUrl'>, pageUrl: string, locale: Locale = 'en') {
  if (!campaign.starts) return null
  return {
    '@type': 'Event',
    name: `${campaign.name} (${store.name})`,
    startDate: isoValue(campaign.starts),
    ...(campaign.ends ? { endDate: isoValue(campaign.ends) } : {}),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
    location: { '@type': 'VirtualLocation', url: campaign.officialUrl },
    organizer: { '@type': 'Organization', name: store.name, url: store.officialUrl },
    ...(campaign.artworkUrl ? { image: [campaign.artworkUrl] } : {}),
    url: `${siteUrl}${pageUrl}`,
    description: locale === 'es'
      ? `Campaña oficial de ${store.name} registrada por LoboDeals.`
      : `Official ${store.name} sale campaign tracked by LoboDeals.`,
  }
}

/** JSON-LD graph for a page, or null when no campaign has official dates. */
export function saleEventsGraph(campaigns: readonly OfficialCampaign[], store: Pick<Store, 'name' | 'officialUrl'>, pageUrl: string, locale: Locale = 'en') {
  const events = campaigns.map((campaign) => saleEventData(campaign, store, pageUrl, locale)).filter(Boolean)
  return events.length > 0 ? { '@context': 'https://schema.org', '@graph': events } : null
}

/** Serializes JSON-LD safely for an inline script element. */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}
