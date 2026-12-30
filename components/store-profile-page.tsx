
import type { Locale } from '@/lib/locale'
import { t } from '@/lib/i18n'
import { localizedStoreDescription } from '@/lib/store-copy'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { CampaignSections } from '@/components/campaign-sections'
import { SaleCalendarLinks } from '@/components/sale-calendar-parts'
import { createPageMetadata } from '@/lib/seo'
import { StoreProfileHero } from '@/components/store-profile-hero'
import {
  getCampaignsByStore,
  projectCampaignStores,
  projectPublicCampaigns,
} from '@/lib/sales'
import { getSalesRenderTime } from '@/lib/sales-render-time'
import { loadSalesFeed } from '@/lib/sales-source'
import { getStoreBySlug, storeProfileStaticParams } from '@/lib/stores'

type StorePageProps = {
  locale?: Locale
  params: Promise<{ slug: string }>
}

export function generateStaticParams() {
  return storeProfileStaticParams
}

export async function generateMetadata({
  params,
  locale = 'en',
}: StorePageProps): Promise<Metadata> {
  const { slug } = await params
  const store = getStoreBySlug(slug)

  // The page owns the 404; invalid profiles must not inherit a Home canonical.
  if (!store || !storeProfileStaticParams.some((entry) => entry.slug === slug)) {
    return {
      title: t(locale, '404 · Not found'),
      robots: { index: false, follow: true },
      alternates: { canonical: null },
      openGraph: null,
      twitter: null,
    }
  }

  return createPageMetadata({
    locale,
    localizedDescription: true,
    title: locale === 'en' ? `${store.name} Sales — Live & Upcoming` : `Ofertas de ${store.name} — activas y próximas`,
    description: locale === 'en'
      ? `${localizedStoreDescription(locale, store)} Follow its live and officially announced sale campaigns.`
      : localizedStoreDescription(locale, store),
    canonical: `/services/${store.slug}`,
  })
}

export default async function StoreProfilePage({ params, locale = 'en' }: StorePageProps) {
  const { slug } = await params
  const store = getStoreBySlug(slug)

  if (!store || !storeProfileStaticParams.some((entry) => entry.slug === slug)) notFound()

  const salesFeed = await loadSalesFeed()
  const initialTime = await getSalesRenderTime(salesFeed.sourceUnavailable)
  const campaigns = getCampaignsByStore(salesFeed.campaigns, store.slug)
  const publicCampaigns = projectPublicCampaigns(campaigns)
  const campaignStores = projectCampaignStores([store])

  return (
    <main>
      <article>
        <StoreProfileHero locale={locale} store={store} />
      </article>

      <CampaignSections locale={locale}
        initialTime={initialTime}
        campaigns={publicCampaigns}
        stores={campaignStores}
        idPrefix={`store-${store.slug}`}
        analyticsSurface="store_profile"
        showStore={false}
        emptyLiveMessage={t(locale, "No live official store campaigns right now.")}
        emptyUpcomingMessage={t(locale, "No upcoming official store campaigns are currently announced.")}
        campaignAvailability={{
          selectedStoreSlug: store.slug,
          availability: salesFeed.availability,
          sourceUnavailable: salesFeed.sourceUnavailable,
        }}
      />
      <SaleCalendarLinks locale={locale} stores={[store]} />
    </main>
  )
}
