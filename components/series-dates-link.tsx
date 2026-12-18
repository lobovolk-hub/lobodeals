import Link from 'next/link'
import { t } from '@/lib/i18n'
import type { Locale } from '@/lib/locale'
import { localizedHref } from '@/lib/localized-routes'
import { matchSaleSeries, saleSeriesPath } from '@/lib/sale-series'

const linkClass =
  'underline decoration-white/30 underline-offset-4 hover:text-white focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f87171]'

/** Internal link from a campaign to its recurring-sale page, when it has one. */
export function SeriesDatesLink({ locale, storeSlug, campaignName, className = '' }: {
  locale: Locale
  storeSlug: string
  campaignName: string
  className?: string
}) {
  const series = matchSaleSeries(storeSlug, campaignName)
  if (!series) return null
  return (
    <Link
      href={localizedHref(saleSeriesPath(series), locale)}
      data-series-dates-link={saleSeriesPath(series)}
      className={`inline-flex min-h-9 items-center text-xs font-semibold text-[#d5d2cd] ${linkClass} ${className}`}
    >
      {t(locale, 'Dates & history')} <span className="ml-1.5" aria-hidden="true">→</span>
    </Link>
  )
}
