'use client'

import type { Locale } from '@/lib/locale'
import { t } from '@/lib/i18n'
import { localizedHref } from '@/lib/localized-routes'

import { useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { CampaignCard } from '@/components/campaign-card'
import type { AnalyticsSurface } from '@/lib/analytics'
import { UpcomingCampaignList } from '@/components/upcoming-campaign-list'
import { selectHomeCampaigns } from '@/lib/home-campaign-selection'
import {
  getPlatformSalesState,
  getSalesSelectionState,
  type HomeSalesAvailability,
  type SalesAvailability,
} from '@/lib/sales-availability'
import {
  getNextExactBoundary,
  groupPublicCampaigns,
} from '@/lib/public-sales-runtime'
import type {
  CampaignStore,
  PublicOfficialCampaign,
} from '@/lib/sales'

type CampaignAvailability = {
  availability: readonly SalesAvailability[]
  sourceUnavailable: boolean
  unavailableContent: ReactNode
  availabilityNotice: ReactNode
} & (
  | { scope: 'platform' }
  | { scope: 'store'; selectedStoreSlug: string | null; emptyContent?: ReactNode }
)

type CampaignSectionsProps = {
  initialTime: number
  campaignAvailability?: CampaignAvailability
  locale?: Locale
  campaigns: readonly PublicOfficialCampaign[]
  stores: readonly CampaignStore[]
  idPrefix: string
  analyticsSurface: AnalyticsSurface
  showStore?: boolean
  dataUnavailable?: boolean
  homePreview?: boolean
  betweenSections?: ReactNode
  homeAvailability?: HomeSalesAvailability
  emptyLiveMessage?: string
  emptyUpcomingMessage?: string
}

const MAX_TIMEOUT_DELAY = 2_147_000_000
const BOUNDARY_SETTLE_DELAY = 50

export function CampaignSections({
  locale = 'en',
  initialTime,
  campaignAvailability,
  campaigns,
  stores,
  idPrefix,
  analyticsSurface,
  showStore = true,
  dataUnavailable = false,
  homePreview = false,
  betweenSections,
  homeAvailability = 'available',
  emptyLiveMessage = t(locale, 'No live official store campaigns are available in the current Sales feed.'),
  emptyUpcomingMessage = t(locale, 'No upcoming official store campaigns are available in the current Sales feed.'),
}: CampaignSectionsProps) {
  // SSR and hydration start from the same request time. A newer RSC payload
  // can also advance the clock when React preserves this component.
  const [currentTime, setCurrentTime] = useState(initialTime)

  useEffect(() => {
    let boundaryUpdate: number | undefined

    const updateCurrentTime = () => {
      const now = Math.max(initialTime, Date.now())
      setCurrentTime(now)

      const nextBoundary = getNextExactBoundary(campaigns, now)

      if (nextBoundary !== null) {
        const delay = Math.min(
          nextBoundary - now + BOUNDARY_SETTLE_DELAY,
          MAX_TIMEOUT_DELAY
        )

        boundaryUpdate = window.setTimeout(updateCurrentTime, delay)
      }
    }

    const initialUpdate = window.setTimeout(updateCurrentTime, 0)

    return () => {
      window.clearTimeout(initialUpdate)
      if (boundaryUpdate !== undefined) window.clearTimeout(boundaryUpdate)
    }
  }, [campaigns, initialTime])

  const grouped = groupPublicCampaigns(
    campaigns,
    stores,
    new Date(Math.max(initialTime, currentTime))
  )
  const campaignCount = grouped.live.length + grouped.upcoming.length
  let availabilityNotice: ReactNode = null

  if (campaignAvailability) {
    const { availability, sourceUnavailable } = campaignAvailability
    const state = campaignAvailability.scope === 'platform'
      ? getPlatformSalesState({
          storeSlugs: stores.map((store) => store.slug), campaignCount, availability, sourceUnavailable,
        })
      : getSalesSelectionState({
          selectedStoreSlug: campaignAvailability.selectedStoreSlug, campaignCount, availability, sourceUnavailable,
        })
    if (state === 'unavailable') return campaignAvailability.unavailableContent
    if (state === 'empty' && campaignAvailability.scope === 'store' && campaignAvailability.emptyContent) {
      return campaignAvailability.emptyContent
    }
    if (state === 'content-with-availability-notice') {
      availabilityNotice = campaignAvailability.availabilityNotice
    }
  }

  const groups = homePreview ? selectHomeCampaigns(grouped) : grouped
  const unavailable = dataUnavailable || homeAvailability !== 'available'

  return (
    <>
      {availabilityNotice}
      {dataUnavailable && !homePreview ? (
        <aside
          aria-label={t(locale, "Sales data availability")}
          className="border-t border-amber-200/15 bg-amber-100/[0.035]"
        >
          <p className="mx-auto w-full max-w-7xl px-4 py-3 text-sm text-[#c8bda7] sm:px-6 lg:px-8">
            {t(locale, "Sales data is temporarily unavailable.")}
          </p>
        </aside>
      ) : null}

      <section
        aria-labelledby={`${idPrefix}-live-heading`}
        className={`relative border-t border-white/10 ${homePreview ? '' : 'overflow-hidden'}`}
      >
        <div className={`mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8 ${homePreview ? 'py-3.5 sm:py-6' : 'py-8'}`}>
          {!homePreview ? (
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#c84b4b]">
              {t(locale, "Active official campaigns")}
            </p>
          ) : null}
          <div className={homePreview ? 'flex flex-wrap items-center justify-between gap-x-3' : undefined}>
            <h2
              id={`${idPrefix}-live-heading`}
              className={`text-2xl font-semibold tracking-tight text-white ${homePreview ? '' : 'mt-2'}`}
            >
              {t(locale, "Live now")}
            </h2>
            {homePreview ? (
              <Link
                href={localizedHref('/sales', locale)}
                className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[#f4efeb] underline decoration-[#c84b4b] underline-offset-4 hover:text-[#ffb9b9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f87171]"
              >
                {t(locale, 'View all sales')} <span aria-hidden="true">→</span>
              </Link>
            ) : null}
          </div>
          {homePreview && unavailable ? (
            <aside
              aria-label={t(locale, 'Sales data availability')}
              className="mt-1 rounded-md border border-amber-200/20 border-l-2 border-l-amber-500/65 bg-amber-100/[0.035] px-3 py-2 text-sm leading-snug text-[#e0d3b9]"
            >
              {homeAvailability === 'partial'
                ? t(locale, 'Some current campaign availability cannot be refreshed right now. Previously confirmed campaigns remain visible.')
                : t(locale, 'Sales data is temporarily unavailable.')}
            </aside>
          ) : null}
          {groups.live.length > 0 ? (
            <div
              className={`grid ${
                homePreview
                  ? 'mt-2 gap-2 sm:gap-3 md:grid-cols-2 lg:grid-cols-4'
                  : 'mt-5 gap-4 lg:grid-cols-2'
              }`}
            >
              {groups.live.map(({ campaign, store }) => (
                <CampaignCard
                  locale={locale}
                  key={campaign.id}
                  campaign={campaign}
                  store={store}
                  state="live"
                  showStore={showStore}
                  analyticsSurface={analyticsSurface}
                  compact={homePreview}
                />
              ))}
            </div>
          ) : (
            <p className="mt-5 rounded-lg border border-dashed border-white/15 bg-[#171717] px-5 py-5 text-sm leading-6 text-[#9b9a98]">
              {unavailable
                ? t(locale, "Current campaign availability cannot be confirmed right now.")
                : emptyLiveMessage}
            </p>
          )}
        </div>
      </section>

      {betweenSections}

      <section
        aria-labelledby={`${idPrefix}-upcoming-heading`}
        className="overflow-x-clip border-t border-white/10"
      >
        <div className={`mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8 ${homePreview ? 'py-5 sm:py-6' : 'py-8'}`}>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              {!homePreview ? (
                <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#71706e]">
                  {t(locale, "Announced official campaigns")}
                </p>
              ) : null}
              <h2
                id={`${idPrefix}-upcoming-heading`}
                className="mt-2 text-2xl font-semibold tracking-tight text-white"
              >
                {t(locale, "Upcoming")}
              </h2>
            </div>
            {homePreview ? (
              <Link
                href={`${localizedHref("/sales", locale)}#sales-upcoming-heading`}
                className="inline-flex min-h-11 items-center text-sm font-bold text-white underline decoration-[#990303] decoration-2 underline-offset-4 transition-colors hover:text-[#ef7777]"
              >
                {t(locale, "View all upcoming sales")} <span className="ml-2" aria-hidden="true">→</span>
              </Link>
            ) : null}
          </div>
          {groups.upcoming.length > 0 ? (
            <UpcomingCampaignList
              locale={locale}
              campaigns={groups.upcoming}
              showStore={showStore}
              analyticsSurface={analyticsSurface}
              compact={homePreview}
            />
          ) : (
            <p className="mt-5 rounded-lg border border-dashed border-white/15 bg-[#171717] px-5 py-5 text-sm leading-6 text-[#9b9a98]">
              {unavailable
                ? t(locale, "Upcoming campaign availability cannot be confirmed right now.")
                : emptyUpcomingMessage}
            </p>
          )}
        </div>
      </section>
    </>
  )
}
