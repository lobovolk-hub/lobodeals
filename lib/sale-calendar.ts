import type { Locale } from './locale'
import { spanishMonths } from './date-format'
import { matchSaleSeries } from './sale-series'
import { isCampaignBoundary, type CampaignBoundary, type OfficialCampaign } from './sales'
import { getStoreBySlug } from './stores'

// Dates always come from stored official boundaries; when a campaign has none,
// the monitor's own observation window is shown and labelled as such.

export type HistoryCampaign = Readonly<{
  id: string
  storeSlug: string
  name: string
  starts?: CampaignBoundary
  ends?: CampaignBoundary
  firstSeen: string
  lastSeen: string
  officialUrl: string
}>

// The tracked stores print US dates: 11:59 PM PST on January 3 is January 3,
// even though it is already January 4 in UTC.
const usDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
})

/** Calendar day of an official boundary, as the US storefront prints it. */
export function boundaryDay(boundary: CampaignBoundary): string {
  return boundary.precision === 'date' ? boundary.date : usDay.format(new Date(boundary.dateTime))
}

function utcDay(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10)
}

function addDays(day: string, days: number): string {
  return utcDay(Date.parse(`${day}T00:00:00Z`) + days * 24 * 60 * 60 * 1000)
}

// Some stores reuse one address for every edition of a sale, so the first
// sighting can belong to an older edition. Past this length an undated window
// is not one continuous sale and only its last sighting is stated.
const LONGEST_OBSERVED_WINDOW_DAYS = 45

function hasReliableFirstSighting(campaign: HistoryCampaign): boolean {
  return addDays(campaign.firstSeen, LONGEST_OBSERVED_WINDOW_DAYS) >= campaign.lastSeen
}

/** First day of a campaign's edition: official start, else a reliable sighting. */
export function campaignStartDay(campaign: HistoryCampaign): string {
  if (campaign.starts) return boundaryDay(campaign.starts)
  return hasReliableFirstSighting(campaign) ? campaign.firstSeen : campaign.lastSeen
}

/**
 * A campaign is past when it is not in the current public snapshot and either
 * its official end has passed or, without one, the monitor stopped seeing it.
 */
export function isPastCampaign(campaign: HistoryCampaign, currentIds: ReadonlySet<string>, now: number): boolean {
  if (currentIds.has(campaign.id)) return false
  const today = utcDay(now)
  if (campaign.ends) {
    return campaign.ends.precision === 'datetime'
      ? Date.parse(campaign.ends.dateTime) <= now
      : campaign.ends.date < today
  }
  return campaign.lastSeen < utcDay(now - 24 * 60 * 60 * 1000)
}

export function pastCampaigns(
  history: readonly HistoryCampaign[], currentIds: ReadonlySet<string>, now: number, sinceDays = 365,
): HistoryCampaign[] {
  const endDay = (campaign: HistoryCampaign) => (campaign.ends ? boundaryDay(campaign.ends) : campaign.lastSeen)
  const since = Number.isFinite(sinceDays) ? utcDay(now - sinceDays * 24 * 60 * 60 * 1000) : ''
  return history
    .filter((campaign) => isPastCampaign(campaign, currentIds, now) && endDay(campaign) >= since)
    .sort((a, b) => endDay(b).localeCompare(endDay(a)) || a.name.localeCompare(b.name))
}

/**
 * Drops undated past rows that are the current edition under an older address
 * (a store can move a running sale to a new page), so one sale is not listed
 * as both live and past.
 */
export function withoutCurrentEditions(
  past: readonly HistoryCampaign[], current: readonly OfficialCampaign[], history: readonly HistoryCampaign[],
): HistoryCampaign[] {
  return past.filter((campaign) => {
    if (campaign.starts || campaign.ends) return true
    const series = matchSaleSeries(campaign.storeSlug, campaign.name)
    return !series || !current.some((live) => {
      if (matchSaleSeries(live.storeSlug, live.name) !== series) return false
      const seen = history.find((entry) => entry.id === live.id)
      const start = live.starts ? boundaryDay(live.starts) : seen && campaignStartDay(seen)
      return start !== undefined && campaign.lastSeen >= addDays(start, -7)
    })
  })
}

// Steam runs a "Winter Sale 2026 Featured Deep Discounts" page inside the Steam
// Winter Sale. While the seasonal sale is listed, that page is not a second sale.
export function withoutSeasonalDuplicates(campaigns: readonly OfficialCampaign[]): readonly OfficialCampaign[] {
  const seasonal = campaigns.flatMap((campaign) => {
    const name = campaign.storeSlug === 'steam' ? /^Steam ((?:Winter|Spring|Summer|Autumn) Sale)$/i.exec(campaign.name)?.[1] : undefined
    return name && campaign.ends ? [{ campaign, name: name.toLowerCase(), end: boundaryDay(campaign.ends) }] : []
  })
  return campaigns.filter((campaign) => !seasonal.some((sale) =>
    campaign !== sale.campaign && campaign.storeSlug === 'steam' && campaign.ends &&
    campaign.name.toLowerCase().startsWith(`${sale.name} `) && boundaryDay(campaign.ends) === sale.end))
}

const englishShortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

export function formatDay(day: string, locale: Locale): string {
  const [year, month, date] = day.split('-').map(Number)
  return locale === 'es'
    ? `${date} ${spanishMonths[month - 1]} ${year}`
    : `${englishShortMonths[month - 1]} ${date}, ${year}`
}

export type CampaignDates = Readonly<{
  basis: 'official' | 'observed' | 'last-seen'
  from?: string
  to?: string
}>

export function campaignDates(campaign: HistoryCampaign): CampaignDates {
  if (campaign.starts || campaign.ends) {
    return {
      basis: 'official',
      from: campaign.starts ? boundaryDay(campaign.starts) : undefined,
      to: campaign.ends ? boundaryDay(campaign.ends) : undefined,
    }
  }
  return hasReliableFirstSighting(campaign)
    ? { basis: 'observed', from: campaign.firstSeen, to: campaign.lastSeen }
    : { basis: 'last-seen', to: campaign.lastSeen }
}

export function formatDayRange(dates: CampaignDates, locale: Locale): string {
  const from = dates.from ? formatDay(dates.from, locale) : undefined
  const to = dates.to ? formatDay(dates.to, locale) : undefined
  if (from && to) return from === to ? from : `${from} – ${to}`
  return (from ?? to)!
}

function boundaryOrUndefined(date: unknown, dateTime: unknown): CampaignBoundary | undefined {
  const candidate = typeof dateTime === 'string' && dateTime
    ? { precision: 'datetime', dateTime }
    : typeof date === 'string' && date ? { precision: 'date', date } : undefined
  return candidate && isCampaignBoundary(candidate) ? candidate : undefined
}

/** Validates one row of read_sales_public_history; invalid rows are dropped. */
export function toHistoryCampaign(row: unknown): HistoryCampaign | undefined {
  if (!row || typeof row !== 'object') return undefined
  const value = row as Record<string, unknown>
  if (
    typeof value.campaign_key !== 'string' || typeof value.store_slug !== 'string' ||
    typeof value.name !== 'string' || !value.name.trim() ||
    typeof value.first_seen_at !== 'string' || typeof value.last_confirmed_at !== 'string' ||
    typeof value.official_url !== 'string' || !value.official_url.startsWith('https://') ||
    !getStoreBySlug(value.store_slug)
  ) return undefined
  const firstSeen = Date.parse(value.first_seen_at)
  const lastSeen = Date.parse(value.last_confirmed_at)
  if (!Number.isFinite(firstSeen) || !Number.isFinite(lastSeen)) return undefined
  const starts = boundaryOrUndefined(value.starts_on, value.starts_at)
  const ends = boundaryOrUndefined(value.ends_on, value.ends_at)
  return {
    id: value.campaign_key,
    storeSlug: value.store_slug,
    name: value.name.trim(),
    ...(starts ? { starts } : {}),
    ...(ends ? { ends } : {}),
    firstSeen: utcDay(firstSeen),
    lastSeen: utcDay(lastSeen),
    officialUrl: value.official_url,
  }
}
