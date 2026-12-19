
import type { Locale } from '@/lib/locale'
import { t } from '@/lib/i18n'
import { CampaignArtwork } from '@/components/campaign-artwork'
import { CampaignTiming } from '@/components/campaign-timing'
import { SeriesDatesLink } from '@/components/series-dates-link'
import { StoreIdentity } from '@/components/store-identity'
import type { AnalyticsSurface } from '@/lib/analytics'
import {
  type CampaignBoundary,
  type CampaignState,
  type CampaignWithStore,
} from '@/lib/sales'

type CampaignCardProps = CampaignWithStore & {
  locale?: Locale
  state: Extract<CampaignState, 'live' | 'upcoming'>
  showStore: boolean
  compact?: boolean
  hero?: boolean
  priorityArtwork?: boolean
  analyticsSurface: AnalyticsSurface
  linkSeries?: boolean
}

function getPrimaryTiming(
  campaign: CampaignWithStore['campaign'],
  state: CampaignCardProps['state']
): Readonly<{
  boundary: CampaignBoundary
  purpose: 'start' | 'started' | 'end'
}> | null {
  if (state === 'live') {
    if (campaign.ends) return { boundary: campaign.ends, purpose: 'end' }
    if (campaign.starts) return { boundary: campaign.starts, purpose: 'started' }
    return null
  }

  if (campaign.starts) return { boundary: campaign.starts, purpose: 'start' }
  if (campaign.ends) return { boundary: campaign.ends, purpose: 'end' }
  return null
}

export function CampaignCard({ locale = 'en',
  campaign,
  store,
  state,
  showStore,
  analyticsSurface,
  compact = false,
  hero = false,
  priorityArtwork = false,
  linkSeries = true,
}: CampaignCardProps) {
  const timing = getPrimaryTiming(campaign, state)
  const Title = hero ? 'h2' : 'h3'
  const artwork = (
    <CampaignArtwork
      key={campaign.artworkUrl}
      locale={locale}
      artworkUrl={campaign.artworkUrl}
      campaignName={campaign.name}
      compact={compact}
      fill={hero}
      ambient={hero}
      priority={priorityArtwork}
      state={state}
      store={store}
    />
  )

  return (
    <article className={hero ? 'relative h-full' : 'flex h-full flex-col'}>
      <a
        href={campaign.officialUrl}
        data-lobodeals-outbound="true"
        data-analytics-surface={analyticsSurface}
        data-outbound-type="sale"
        data-store-slug={store.slug}
        data-store-name={store.name}
        data-sale-campaign-id={campaign.id}
        data-sale-campaign-name={campaign.name}
        data-link-mode="official"
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t(locale, "View {value0} on {value1} (opens in a new tab)", { value0: campaign.name, value1: store.name })}
        className={`group min-h-0 flex-1 min-w-0 overflow-hidden border transition duration-200 ${hero ? 'border-white/15 bg-black/35 shadow-[0_30px_80px_rgba(0,0,0,0.55)] backdrop-blur-xl hover:border-white/30' : 'border-white/10 bg-[#171717] hover:border-white/25 hover:bg-[#1b1b1b]'} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f87171] ${
          hero
            ? 'grid w-full rounded-xl md:min-h-[16.5rem] md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] xl:min-h-[20.5rem] 2xl:min-h-[24.5rem]'
            : compact
            ? 'grid grid-cols-[minmax(0,30%)_minmax(0,1fr)] rounded-lg md:flex md:flex-col'
            : 'flex flex-col rounded-xl shadow-[0_16px_38px_rgba(0,0,0,0.18)] hover:-translate-y-0.5 hover:shadow-[0_20px_50px_rgba(0,0,0,0.3)]'
        }`}
      >
        <div className={hero ? 'relative aspect-[2/1] overflow-hidden bg-[#0b0b0b] md:h-full md:aspect-auto' : compact ? 'relative min-h-24 border-white/10 max-md:border-r md:border-b' : 'border-b border-white/10'}>
          {hero ? (
            <div key={campaign.id} className="absolute inset-0 motion-safe:animate-[home-campaign-enter_250ms_ease-out]">
              {artwork}
            </div>
          ) : artwork}
        </div>

        <div className={`flex min-w-0 flex-1 flex-col ${hero ? 'relative gap-1.5 p-3 pb-11 md:justify-center md:gap-2 md:p-5 md:pb-14 lg:p-6 lg:pb-14 [&>p]:mt-0 md:before:pointer-events-none md:before:absolute md:before:inset-y-0 md:before:-left-16 md:before:w-16 md:before:bg-linear-to-r md:before:from-transparent md:before:to-black/35' : compact ? 'gap-1 p-2.5 sm:p-3 [&>p]:mt-0 [&>p]:text-xs' : 'p-5'}`}>
          <div className={compact || hero ? 'flex flex-wrap items-center justify-between gap-x-2 gap-y-1' : 'flex items-center justify-between gap-3'}>
            {showStore ? (
              <div className="flex min-w-0 items-center gap-2">
                {!compact && !hero ? <StoreIdentity store={store} variant="mini" /> : null}
                <p className={compact || hero ? 'text-xs font-semibold wrap-anywhere text-[#d1cfcb]' : 'min-w-0 truncate text-xs font-bold uppercase tracking-[0.12em] text-[#bdbbb7]'}>
                  {store.name}
                </p>
              </div>
            ) : (
              <span aria-hidden="true" />
            )}
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border font-black uppercase ${compact ? 'px-1.5 py-0.5 text-[0.65rem] tracking-wide' : 'px-2.5 py-1 text-[0.66rem] tracking-[0.15em]'} ${
                state === 'live'
                  ? 'border-[#d83a3a]/60 bg-[#990303] text-white shadow-[0_0_0_1px_rgba(255,255,255,0.04)]'
                  : 'border-white/15 bg-white/[0.06] text-[#c4c2be]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  state === 'live'
                    ? 'live-indicator-dot bg-white'
                    : 'bg-[#71706e]'
                }`}
                aria-hidden="true"
              />
              {state === 'live' ? t(locale, "Live") : t(locale, "Upcoming")}
            </span>
          </div>

          <Title
            className={`font-semibold leading-tight tracking-[-0.02em] text-white ${
              hero ? 'wrap-anywhere text-lg md:text-2xl lg:text-3xl' : compact ? 'wrap-anywhere text-base' : 'mt-4 text-xl leading-snug'
            }`}
          >
            {campaign.name}
          </Title>

          {timing ? (
            <CampaignTiming locale={locale}
              boundary={timing.boundary}
              purpose={timing.purpose}
              state={state}
            />
          ) : compact || hero ? (
            <p className="text-[#b7b4ae]">{t(locale, 'Timing not published')}</p>
          ) : null}

          <span className={`mt-auto inline-flex ${hero ? 'items-center' : 'items-end'} font-bold text-white transition-colors group-hover:text-[#ef7777] ${hero ? 'min-h-8 text-sm md:mt-2' : compact ? 'pt-1 text-xs' : 'min-h-11 pt-5 text-sm'}`}>
            {t(locale, "View official sale")} <span className="ml-2" aria-hidden="true">↗</span>
            <span className="sr-only"> {t(locale, "(opens in a new tab)")}</span>
          </span>
        </div>
      </a>
      {linkSeries && !compact ? (
        hero ? (
          // Sits inside the hero's text panel, outside its official-sale link.
          <div className="absolute bottom-2 left-3 md:bottom-4 md:left-[calc(200%/3+1.25rem)] lg:left-[calc(200%/3+1.5rem)]">
            <SeriesDatesLink locale={locale} storeSlug={store.slug} campaignName={campaign.name} />
          </div>
        ) : (
          <SeriesDatesLink locale={locale} storeSlug={store.slug} campaignName={campaign.name} className="mt-1 px-1" />
        )
      ) : null}
    </article>
  )
}
