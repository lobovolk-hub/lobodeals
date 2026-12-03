
import type { Locale } from '@/lib/locale'
import { PcStoreProfiles } from '@/components/pc-store-profiles'
import { t } from '@/lib/i18n'
import { CampaignSections } from '@/components/campaign-sections'
import { HomeIntro } from '@/components/home-intro'
import { PlatformCard } from '@/components/platform-card'
import {
  projectCampaignStores,
  projectPublicCampaigns,
} from '@/lib/sales'
import { getHomeSalesAvailability } from '@/lib/sales-availability'
import { getSalesRenderTime } from '@/lib/sales-render-time'
import { loadSalesFeed } from '@/lib/sales-source'
import { stores, type Platform } from '@/lib/stores'
const platforms = [
  'pc',
  'playstation',
  'nintendo',
  'xbox',
] as const satisfies readonly Platform[]

export default async function HomePage({ locale = 'en' }: { locale?: Locale }) {
  const salesFeed = await loadSalesFeed()
  const initialTime = await getSalesRenderTime()
  const publicCampaigns = projectPublicCampaigns(salesFeed.campaigns)
  const campaignStores = projectCampaignStores(stores)

  const platformsSection = (
    <section
      key="platforms"
      id="platforms"
      aria-labelledby="platforms-heading"
      className="mx-auto w-full max-w-7xl scroll-mt-24 px-4 py-5 sm:px-6 sm:py-8 lg:px-8"
    >
      <div className="border-b border-white/10 pb-3 sm:pb-5">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#a2a19e]">
            {t(locale, "Directory")}
          </p>
          <h2
            id="platforms-heading"
            className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl"
          >
            {t(locale, "Explore by Platform")}
          </h2>
        </div>
      </div>

      <nav aria-label={t(locale, "Platform directories")} className="mt-3 sm:mt-5">
        <ul className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
          {platforms.map((platform) => (
            <li key={platform}>
              <PlatformCard locale={locale} platform={platform} />
            </li>
          ))}
        </ul>
      </nav>
      <PcStoreProfiles locale={locale} />
    </section>
  )

  return (
    <main>
      <HomeIntro locale={locale} />
      <CampaignSections
        initialTime={initialTime}
        locale={locale}
        campaigns={publicCampaigns}
        stores={campaignStores}
        idPrefix="home"
        analyticsSurface="home"
        showStore
        homePreview
        betweenSections={platformsSection}
        homeAvailability={getHomeSalesAvailability(
          salesFeed.availability,
          stores.map((store) => store.slug),
          salesFeed.sourceUnavailable
        )}
      />
    </main>
  )
}
