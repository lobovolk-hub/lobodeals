import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { CampaignSections } from '@/components/campaign-sections'
import {
  CalendarHeader,
  CalendarNote,
  CalendarSection,
  NextSaleAnswer,
  PastCampaignList,
  SaleCalendarLinks,
  SeriesLinks,
} from '@/components/sale-calendar-parts'
import { t } from '@/lib/i18n'
import type { Locale } from '@/lib/locale'
import { localizedHref } from '@/lib/localized-routes'
import { summarizeNextSale } from '@/lib/next-sale'
import { pastCampaigns } from '@/lib/sale-calendar'
import { jsonLdScript, saleEventsGraph } from '@/lib/structured-data'
import { getSeriesForStore, getStoreByCalendarSlug, storeCalendarPath, storeCalendarSlugs } from '@/lib/sale-series'
import { getCampaignsByStore, projectCampaignStores, projectPublicCampaigns } from '@/lib/sales'
import { getSalesRenderTime } from '@/lib/sales-render-time'
import { loadSalesFeed, loadSalesHistory } from '@/lib/sales-source'
import { createPageMetadata } from '@/lib/seo'
import { getStorePublicHref, stores, type StoreSlug } from '@/lib/stores'

type CalendarPageProps = {
  locale?: Locale
  params: Promise<{ store: string }>
}

export function generateStaticParams() {
  return Object.values(storeCalendarSlugs).map((store) => ({ store }))
}

export function notFoundMetadata(locale: Locale): Metadata {
  return {
    title: t(locale, '404 · Not found'),
    robots: { index: false, follow: true },
    alternates: { canonical: null },
    openGraph: null,
    twitter: null,
  }
}

export async function generateMetadata({ params, locale = 'en' }: CalendarPageProps): Promise<Metadata> {
  const store = getStoreByCalendarSlug((await params).store)
  if (!store) return notFoundMetadata(locale)
  return createPageMetadata({
    locale,
    localizedDescription: true,
    title: locale === 'en'
      ? `Next ${store.name} Sale: Dates & Sale Calendar`
      : `Próxima oferta de ${store.name}: fechas y calendario`,
    description: t(locale, 'When is the next {store} sale? Live, upcoming and past official sale campaigns.', { store: store.name }),
    canonical: storeCalendarPath(store.slug as StoreSlug),
  })
}

export default async function SaleCalendarPage({ params, locale = 'en' }: CalendarPageProps) {
  const store = getStoreByCalendarSlug((await params).store)
  if (!store) notFound()

  const [salesFeed, history, initialTime] = await Promise.all([
    loadSalesFeed(), loadSalesHistory(), getSalesRenderTime(),
  ])
  const campaigns = getCampaignsByStore(salesFeed.campaigns, store.slug)
  const currentIds = new Set(campaigns.map((campaign) => campaign.id))
  const past = pastCampaigns(history.campaigns.filter((campaign) => campaign.storeSlug === store.slug), currentIds, initialTime)
  const series = getSeriesForStore(store.slug)
  const summary = summarizeNextSale(campaigns, new Date(initialTime))
  const events = saleEventsGraph(campaigns, store, localizedHref(storeCalendarPath(store.slug as StoreSlug), locale), locale)

  return (
    <main>
      {events ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(events) }} /> : null}
      <CalendarHeader
        eyebrow={t(locale, 'Sale calendar')}
        title={t(locale, 'Next {store} sale', { store: store.name })}
      >
        <NextSaleAnswer locale={locale} storeName={store.name} summary={summary} />
        <p className="mt-3 max-w-3xl text-sm leading-6 text-[#9b9a98]">
          {t(locale, 'Live, upcoming and past official sale campaigns of {store}.', { store: store.name })}
        </p>
        <p className="mt-3 text-sm">
          <Link
            href={localizedHref(getStorePublicHref(store), locale)}
            className="font-semibold text-white underline decoration-[#990303] decoration-2 underline-offset-4 hover:text-[#ef7777]"
          >
            {t(locale, 'More about {store}', { store: store.name })}
          </Link>
        </p>
      </CalendarHeader>

      <CampaignSections locale={locale}
        initialTime={initialTime}
        campaigns={projectPublicCampaigns(campaigns)}
        stores={projectCampaignStores([store])}
        idPrefix={`calendar-${store.slug}`}
        analyticsSurface="store_profile"
        showStore={false}
        emptyLiveMessage={t(locale, 'No live official store campaigns right now.')}
        emptyUpcomingMessage={t(locale, 'No upcoming official store campaigns are currently announced.')}
        campaignAvailability={{
          selectedStoreSlug: store.slug,
          availability: salesFeed.availability,
          sourceUnavailable: salesFeed.sourceUnavailable,
        }}
      />

      {series.length > 0 ? (
        <CalendarSection id="calendar-series-heading" title={t(locale, 'Recurring sales')}>
          <SeriesLinks locale={locale} series={series} />
        </CalendarSection>
      ) : null}

      <CalendarSection id="calendar-past-heading" eyebrow={t(locale, 'Last 12 months')} title={t(locale, 'Past sales')}>
        {history.unavailable ? (
          <CalendarNote>{t(locale, 'Sale history is temporarily unavailable.')}</CalendarNote>
        ) : past.length > 0 ? (
          <>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-[#9b9a98]">
              {t(locale, 'When a store publishes no official dates, LoboDeals shows the days its monitor saw the campaign live.')}
            </p>
            <PastCampaignList locale={locale} campaigns={past} />
          </>
        ) : (
          <CalendarNote>{t(locale, 'No past sales recorded in the last 12 months.')}</CalendarNote>
        )}
      </CalendarSection>

      <SaleCalendarLinks locale={locale} stores={stores.filter((entry) => entry.slug !== store.slug)} />
    </main>
  )
}
