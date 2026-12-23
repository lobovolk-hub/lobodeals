import Link from 'next/link'
import type { ReactNode } from 'react'
import { t } from '@/lib/i18n'
import type { Locale } from '@/lib/locale'
import { localizedHref } from '@/lib/localized-routes'
import type { NextSaleSummary, SaleAnswer } from '@/lib/next-sale'
import { campaignDates, formatDay, formatDayRange, type HistoryCampaign } from '@/lib/sale-calendar'
import { matchSaleSeries, saleSeriesPath, storeCalendarPath, type SaleSeries } from '@/lib/sale-series'
import type { Store, StoreSlug } from '@/lib/stores'

const linkClass =
  'underline decoration-white/30 underline-offset-4 hover:text-white focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f87171]'

export function CalendarHeader({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <header className="relative isolate overflow-hidden border-b border-white/10 bg-[#121212]">
      <span className="absolute inset-x-0 top-0 h-px bg-[#990303]" aria-hidden="true" />
      <div className="mx-auto w-full max-w-7xl px-4 py-7 sm:px-6 sm:py-8 lg:px-8">
        <p className="text-xs font-bold uppercase tracking-[0.22em] text-[#8d8b87]">{eyebrow}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white sm:text-4xl">{title}</h1>
        {children}
      </div>
    </header>
  )
}

export function CalendarSection({ id, eyebrow, title, children }: { id: string; eyebrow?: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="border-t border-white/10">
      <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        {eyebrow ? (
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#71706e]">{eyebrow}</p>
        ) : null}
        <h2 id={id} className="mt-2 text-2xl font-semibold tracking-tight text-white">{title}</h2>
        {children}
      </div>
    </section>
  )
}

export function CalendarNote({ children }: { children: ReactNode }) {
  return (
    <p className="mt-5 rounded-lg border border-dashed border-white/15 bg-[#171717] px-5 py-5 text-sm leading-6 text-[#9b9a98]">
      {children}
    </p>
  )
}

export function PastCampaignList({
  locale,
  campaigns,
  linkSeries = true,
}: {
  locale: Locale
  campaigns: readonly HistoryCampaign[]
  linkSeries?: boolean
}) {
  return (
    <ol className="mt-5 divide-y divide-white/10 overflow-hidden rounded-lg border border-white/10 bg-[#141414]" data-past-campaigns>
      {campaigns.map((campaign) => {
        const dates = campaignDates(campaign)
        const series = linkSeries ? matchSaleSeries(campaign.storeSlug, campaign.name) : undefined
        return (
          <li key={campaign.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
            <span className="min-w-0 break-words text-sm font-semibold text-[#f4efeb]">
              {series ? (
                <Link href={localizedHref(saleSeriesPath(series), locale)} className={linkClass}>{campaign.name}</Link>
              ) : campaign.name}
            </span>
            <span className="text-sm text-[#b9b6b1]" data-date-basis={dates.basis}>
              {formatDayRange(dates, locale)}
              <span className="ml-2 text-xs uppercase tracking-[0.12em] text-[#71706e]">
                {t(locale, dates.basis === 'official' ? 'Official dates'
                  : dates.basis === 'observed' ? 'Seen live on LoboDeals' : 'Last seen live')}
              </span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function SeriesLinks({ locale, series }: { locale: Locale; series: readonly SaleSeries[] }) {
  return (
    <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-1">
      {series.map((entry) => (
        <li key={saleSeriesPath(entry)}>
          <Link
            href={localizedHref(saleSeriesPath(entry), locale)}
            className={`inline-flex min-h-11 items-center text-sm text-[#d5d2cd] ${linkClass}`}
          >
            {entry.name}
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** Compact link row to store sale calendars, for internal discovery. */
export function SaleCalendarLinks({ locale, stores }: { locale: Locale; stores: readonly Store[] }) {
  return (
    <section
      aria-labelledby="sale-calendars-heading"
      className="mx-auto w-full max-w-7xl border-t border-white/10 py-4 sm:py-5"
      data-sale-calendar-links
    >
      <div className="mx-auto w-[calc(100%-2rem)] max-w-7xl sm:w-[calc(100%-3rem)] lg:w-[calc(100%-4rem)]">
        <h2 id="sale-calendars-heading" className="text-sm font-semibold text-white">
          {t(locale, stores.length === 1 ? 'Sale calendar' : 'Sale calendars')}
        </h2>
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
          {stores.map((store) => (
            <li key={store.slug}>
              <Link
                href={localizedHref(storeCalendarPath(store.slug as StoreSlug), locale)}
                className={`inline-flex min-h-11 items-center text-sm text-[#d5d2cd] ${linkClass}`}
              >
                {stores.length === 1 ? t(locale, 'View the {store} sale calendar', { store: store.name }) : store.name}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

function SaleName({ locale, entry }: { locale: Locale; entry: SaleAnswer }) {
  return entry.series ? (
    <Link href={localizedHref(saleSeriesPath(entry.series), locale)} className={`font-semibold text-white ${linkClass}`}>
      {entry.campaign.name}
    </Link>
  ) : <span className="font-semibold text-white">{entry.campaign.name}</span>
}

// Renders a message whose {sale} placeholder becomes the (linked) sale name.
function withSale(text: string, sale: ReactNode) {
  const [before, after] = text.split('\u0000')
  return <>{before}{sale}{after}</>
}

/** Direct answer to "when is this sale?": live or next edition, then the last one. */
export function SeriesAnswer({ locale, summary, last }: {
  locale: Locale
  summary: NextSaleSummary
  last?: HistoryCampaign
}) {
  const { live, next } = summary
  const lines: string[] = []
  if (live) {
    lines.push(live.to
      ? t(locale, 'Live now until {date}.', { date: formatDay(live.to, locale) })
      : t(locale, 'Live now. The store has not published an end date.'))
  }
  if (next) {
    lines.push(t(locale, 'Next edition: {dates}.', {
      dates: formatDayRange({ basis: 'official', from: next.from, to: next.to }, locale),
    }))
  }
  if (!live && !next) lines.push(t(locale, 'Dates for the next edition have not been announced yet.'))
  if (last) {
    const dates = campaignDates(last)
    lines.push(dates.basis === 'last-seen'
      ? t(locale, 'Last edition: last seen live on {date}.', { date: formatDay(last.lastSeen, locale) })
      : t(locale, dates.basis === 'official' ? 'Last edition: {dates}.' : 'Last edition, as seen on LoboDeals: {dates}.',
        { dates: formatDayRange(dates, locale) }))
  }
  return (
    <ul className="mt-4 max-w-3xl space-y-1.5 text-base leading-7 font-semibold text-white" data-series-answer>
      {lines.map((line) => <li key={line}>{line}</li>)}
    </ul>
  )
}

/** Direct answer to "when is the next {store} sale?", from official dates only. */
export function NextSaleAnswer({ locale, storeName, summary }: {
  locale: Locale
  storeName: string
  summary: NextSaleSummary
}) {
  const sale = '\u0000'
  const dates = (entry: SaleAnswer) => formatDayRange({ basis: 'official', from: entry.from, to: entry.to }, locale)
  const lines: ReactNode[] = []
  if (summary.live) {
    lines.push(withSale(summary.live.to
      ? t(locale, 'Live now: {sale}, until {date}.', { sale, date: formatDay(summary.live.to, locale) })
      : t(locale, 'Live now: {sale}.', { sale }), <SaleName locale={locale} entry={summary.live} />))
  }
  if (summary.next) {
    lines.push(withSale(t(locale, 'Next sale: {sale}, {dates}.', { sale, dates: dates(summary.next) }),
      <SaleName locale={locale} entry={summary.next} />))
  }
  if (summary.nextMajor) {
    lines.push(withSale(t(locale, 'Next major sale: {sale}, {dates}.', { sale, dates: dates(summary.nextMajor) }),
      <SaleName locale={locale} entry={summary.nextMajor} />))
  }
  if (!summary.next) lines.push(t(locale, '{store} has not announced its next sale yet.', { store: storeName }))
  return (
    <ul className="mt-4 max-w-3xl space-y-1.5 text-base leading-7 text-[#d5d2cd]" data-next-sale-answer>
      {lines.map((line, index) => <li key={index}>{line}</li>)}
    </ul>
  )
}

