import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { CampaignSections } from '@/components/campaign-sections'
import {
  CalendarHeader,
  CalendarNote,
  CalendarSection,
  PastCampaignList,
  SeriesAnswer,
  SeriesLinks,
} from '@/components/sale-calendar-parts'
import { notFoundMetadata } from '@/components/sale-calendar-page'
import { t } from '@/lib/i18n'
import type { Locale } from '@/lib/locale'
import { localizedHref } from '@/lib/localized-routes'
import { summarizeNextSale, type NextSaleSummary } from '@/lib/next-sale'
import {
  boundaryDay,
  campaignStartDay,
  formatDay,
  formatDayRange,
  pastCampaigns,
  withoutCurrentEditions,
  type HistoryCampaign,
} from '@/lib/sale-calendar'
import {
  getSaleSeries,
  getSeriesForStore,
  saleSeries,
  saleSeriesPath,
  storeCalendarPath,
  storeCalendarSlugs,
  type SaleSeries,
} from '@/lib/sale-series'
import {
  getCampaignsByStore,
  projectCampaignStores,
  projectPublicCampaigns,
  type OfficialCampaign,
} from '@/lib/sales'
import { getSalesRenderTime } from '@/lib/sales-render-time'
import { loadSalesFeed, loadSalesHistory } from '@/lib/sales-source'
import { createPageMetadata } from '@/lib/seo'
import { getStoreBySlug, type StoreSlug } from '@/lib/stores'

type SeriesPageProps = {
  locale?: Locale
  params: Promise<{ store: string; series: string }>
}

export function generateStaticParams() {
  return saleSeries.map((series) => ({ store: storeCalendarSlugs[series.storeSlug], series: series.slug }))
}

function campaignDay(campaign: OfficialCampaign, history: readonly HistoryCampaign[]): string | undefined {
  if (campaign.starts) return boundaryDay(campaign.starts)
  const seen = history.find((entry) => entry.id === campaign.id)
  return seen ? campaignStartDay(seen) : campaign.ends ? boundaryDay(campaign.ends) : undefined
}

async function loadSeries(series: SaleSeries) {
  const [salesFeed, history] = await Promise.all([loadSalesFeed(), loadSalesHistory()])
  const now = await getSalesRenderTime(salesFeed.sourceUnavailable || history.unavailable)
  const current = getCampaignsByStore(salesFeed.campaigns, series.storeSlug)
    .filter((campaign) => series.match.test(campaign.name.trim()))
  const matchedHistory = history.campaigns.filter((campaign) =>
    campaign.storeSlug === series.storeSlug && series.match.test(campaign.name))
  const past = withoutCurrentEditions(
    pastCampaigns(matchedHistory, new Set(current.map((campaign) => campaign.id)), now, Infinity),
    current, matchedHistory,
  )
  const summary = summarizeNextSale(current, new Date(now))
  const days = current.map((campaign) => campaignDay(campaign, matchedHistory)).filter(Boolean) as string[]
  const year = days.length > 0 ? days.sort()[0].slice(0, 4) : undefined
  return { salesFeed, history, now, current, past, summary, year }
}

// Search results show this sentence, so lead with the official dates.
function datesSentence(sale: string, { live, next }: NextSaleSummary, locale: Locale): string | undefined {
  if (live?.to) return t(locale, '{sale} is live now until {date}.', { sale, date: formatDay(live.to, locale) })
  if (!next) return undefined
  return t(locale, 'Next {sale}: {dates}.', {
    sale, dates: formatDayRange({ basis: 'official', from: next.from, to: next.to }, locale),
  })
}

export async function generateMetadata({ params, locale = 'en' }: SeriesPageProps): Promise<Metadata> {
  const { store, series: seriesSlug } = await params
  const series = getSaleSeries(store, seriesSlug)
  if (!series) return notFoundMetadata(locale)
  const { year, summary } = await loadSeries(series)
  const sale = year ? `${series.name} ${year}` : series.name
  return createPageMetadata({
    locale,
    localizedDescription: true,
    title: t(locale, '{sale}: dates and status', { sale }),
    description: `${datesSentence(series.name, summary, locale) ?? series.about[locale]} ${t(locale, 'See whether it is live, its official dates and past editions.')}`,
    canonical: saleSeriesPath(series),
  })
}

export default async function SaleSeriesPage({ params, locale = 'en' }: SeriesPageProps) {
  const { store: storeSlug, series: seriesSlug } = await params
  const series = getSaleSeries(storeSlug, seriesSlug)
  const store = series ? getStoreBySlug(series.storeSlug) : undefined
  if (!series || !store) notFound()

  const { salesFeed, history, now, current, past, summary, year } = await loadSeries(series)
  const siblings = getSeriesForStore(series.storeSlug).filter((entry) => entry !== series)

  return (
    <main>
      <CalendarHeader eyebrow={`${store.name} · ${t(locale, 'Recurring sales')}`} title={year ? `${series.name} ${year}` : series.name}>
        <SeriesAnswer locale={locale} summary={summary} last={past[0]} />
        <p className="mt-3 max-w-3xl text-base leading-7 text-[#d5d2cd]">{series.about[locale]}</p>
        <p className="mt-3 text-sm">
          <Link
            href={localizedHref(storeCalendarPath(series.storeSlug as StoreSlug), locale)}
            className="font-semibold text-white underline decoration-[#990303] decoration-2 underline-offset-4 hover:text-[#ef7777]"
          >
            {t(locale, 'View the {store} sale calendar', { store: store.name })}
          </Link>
        </p>
      </CalendarHeader>

      <CampaignSections locale={locale}
        initialTime={now}
        campaigns={projectPublicCampaigns(current)}
        stores={projectCampaignStores([store])}
        idPrefix={`series-${series.storeSlug}-${series.slug}`}
        analyticsSurface="store_profile"
        showStore={false}
        linkSeries={false}
        emptyLiveMessage={t(locale, 'No live official store campaigns right now.')}
        emptyUpcomingMessage={t(locale, 'Dates for the next edition have not been announced yet.')}
        campaignAvailability={{
          selectedStoreSlug: store.slug,
          availability: salesFeed.availability,
          sourceUnavailable: salesFeed.sourceUnavailable,
        }}
      />

      <CalendarSection id="series-past-heading" title={t(locale, 'Past editions')}>
        {history.unavailable ? (
          <CalendarNote>{t(locale, 'Sale history is temporarily unavailable.')}</CalendarNote>
        ) : past.length > 0 ? (
          <PastCampaignList locale={locale} campaigns={past} linkSeries={false} />
        ) : (
          <CalendarNote>{t(locale, 'No past editions recorded yet.')}</CalendarNote>
        )}
      </CalendarSection>

      {siblings.length > 0 ? (
        <CalendarSection id="series-siblings-heading" title={t(locale, 'More recurring sales at {store}', { store: store.name })}>
          <SeriesLinks locale={locale} series={siblings} />
        </CalendarSection>
      ) : null}
    </main>
  )
}
