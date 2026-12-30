export { generateStaticParams } from '@/components/sale-series-page'
import SaleSeriesPage, { generateMetadata as metadataForSeries } from '@/components/sale-series-page'

export const dynamicParams = false

export async function generateMetadata({ params }: { params: Promise<{ store: string; series: string }> }) {
  return metadataForSeries({ params, locale: 'en' })
}
export default function Page({ params }: { params: Promise<{ store: string; series: string }> }) {
  return <SaleSeriesPage params={params} locale="en" />
}
