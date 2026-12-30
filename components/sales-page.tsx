
import type { Locale } from '@/lib/locale'
import { PcStoreProfiles } from '@/components/pc-store-profiles'
import { SaleCalendarLinks } from '@/components/sale-calendar-parts'
import { SalesBrowser } from '@/components/sales-browser'
import {
  projectCampaignStores,
  projectPublicCampaigns,
} from '@/lib/sales'
import { getSalesRenderTime } from '@/lib/sales-render-time'
import { loadSalesFeed } from '@/lib/sales-source'
import { stores } from '@/lib/stores'



export default async function SalesPage({ locale = 'en' }: { locale?: Locale }) {
  const salesFeed = await loadSalesFeed()
  const initialTime = await getSalesRenderTime(salesFeed.sourceUnavailable)
  const publicCampaigns = projectPublicCampaigns(salesFeed.campaigns)
  const campaignStores = projectCampaignStores(stores)

  return (
    <main>
      <SalesBrowser locale={locale}
        initialTime={initialTime}
        campaigns={publicCampaigns}
        stores={campaignStores}
        availability={salesFeed.availability}
        sourceUnavailable={salesFeed.sourceUnavailable}
      />
      <PcStoreProfiles locale={locale} />
      <SaleCalendarLinks locale={locale} stores={stores} />
    </main>
  )
}
