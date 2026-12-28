import { boundaryDay } from './sale-calendar'
import { matchSaleSeries, type SaleSeries } from './sale-series'
import { getCampaignState, type OfficialCampaign } from './sales'

export type SaleAnswer = Readonly<{
  campaign: OfficialCampaign
  series?: SaleSeries
  from?: string
  to?: string
}>

export type NextSaleSummary = Readonly<{
  live?: SaleAnswer
  next?: SaleAnswer
  nextMajor?: SaleAnswer
}>

function answer(campaign: OfficialCampaign): SaleAnswer {
  return {
    campaign,
    series: matchSaleSeries(campaign.storeSlug, campaign.name),
    from: campaign.starts ? boundaryDay(campaign.starts) : undefined,
    to: campaign.ends ? boundaryDay(campaign.ends) : undefined,
  }
}

/**
 * Year for a store calendar title. The announced next sale decides it; without
 * one, a live sale that ends next year means the following one is next year too.
 */
export function nextSaleYear({ live, next }: NextSaleSummary, now: Date): string {
  if (next?.from) return next.from.slice(0, 4)
  const today = boundaryDay({ precision: 'datetime', dateTime: now.toISOString() }).slice(0, 4)
  const liveEnd = live?.to?.slice(0, 4) ?? today
  return liveEnd > today ? liveEnd : today
}

/**
 * Answers "when is the next sale?" for one store from its current official
 * campaigns only. Upcoming campaigns need an official start to be ordered;
 * "major" means one of the recurring sales in lib/sale-series.ts.
 */
export function summarizeNextSale(campaigns: readonly OfficialCampaign[], now: Date): NextSaleSummary {
  const live = campaigns.filter((campaign) => getCampaignState(campaign, now) === 'live').map(answer)
  const upcoming = campaigns
    .filter((campaign) => getCampaignState(campaign, now) === 'upcoming' && campaign.starts)
    .map(answer)
    .sort((a, b) => a.from!.localeCompare(b.from!) || a.campaign.name.localeCompare(b.campaign.name))
  const next = upcoming[0]
  const nextMajor = upcoming.find((entry) => entry.series)
  return {
    // A sale with a published end outranks permanent rotations such as weekly deals.
    live: live.find((entry) => entry.series) ?? live.find((entry) => entry.to) ?? live[0],
    next,
    nextMajor: nextMajor && nextMajor !== next ? nextMajor : undefined,
  }
}
