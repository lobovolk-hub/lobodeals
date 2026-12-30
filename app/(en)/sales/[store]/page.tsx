export { generateStaticParams } from '@/components/sale-calendar-page'
import SaleCalendarPage, { generateMetadata as metadataForCalendar } from '@/components/sale-calendar-page'

export const dynamicParams = false

export async function generateMetadata({ params }: { params: Promise<{ store: string }> }) {
  return metadataForCalendar({ params, locale: 'en' })
}
export default function Page({ params }: { params: Promise<{ store: string }> }) {
  return <SaleCalendarPage params={params} locale="en" />
}
