'use client'

import type { Locale } from '@/lib/locale'
import { t } from '@/lib/i18n'

import { useCallback, useState } from 'react'
import { StoreIdentity } from '@/components/store-identity'
import { getStoreVisualClassName } from '@/lib/store-visuals'
import type { CampaignState, CampaignStore } from '@/lib/sales'

type CampaignArtworkProps = {
  locale?: Locale
  artworkUrl?: string
  campaignName: string
  compact: boolean
  fill?: boolean
  priority?: boolean
  // Hero only: fills the letterbox around contained artwork with its own blur.
  ambient?: boolean
  state: Extract<CampaignState, 'live' | 'upcoming'>
  store: CampaignStore
}

function ArtworkFallback({ locale = 'en',
  campaignName,
  compact,
  fill,
  state,
  store,
}: Omit<CampaignArtworkProps, 'artworkUrl' | 'priority' | 'ambient'>) {
  const xboxBrandFallback = store.slug === 'microsoft-store'

  return (
    <div
      data-artwork-fallback
      className={`${fill ? 'absolute inset-0' : 'relative aspect-video'} overflow-hidden bg-gradient-to-br ${compact && !fill ? 'max-md:absolute max-md:inset-0 max-md:aspect-auto' : ''} ${getStoreVisualClassName(
        store.slug
      )}`}
    >
      <div
        className={`pointer-events-none absolute -right-12 -top-20 h-52 w-52 rounded-full blur-3xl ${
          state === 'live' ? 'bg-[#990303]/35' : 'bg-white/10'
        }`}
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-20 -left-14 h-48 w-48 rounded-full bg-black/45 blur-3xl"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-x-5 top-1/2 h-px -rotate-6 bg-gradient-to-r from-transparent via-white/20 to-transparent"
        aria-hidden="true"
      />

      {xboxBrandFallback ? (
        <div
          data-xbox-campaign-brand-fallback
          className="pointer-events-none absolute right-3 top-1/2 w-40 -translate-y-1/2 opacity-[0.13] sm:right-5 sm:w-48"
          aria-hidden="true"
        >
          <StoreIdentity store={store} variant="campaign" />
        </div>
      ) : null}

      <div className={`relative flex h-full flex-col justify-between p-4 sm:p-5 ${compact ? 'max-md:items-center max-md:justify-center max-md:p-1' : ''}`}>
        <div className="flex min-w-0 items-center gap-2 text-white/70">
          <div className="rounded-md border border-white/10 bg-black/15 px-1">
            <StoreIdentity store={store} variant="mini" />
          </div>
          <span className={`truncate text-[0.62rem] font-black uppercase tracking-[0.14em] ${compact ? 'max-md:hidden' : ''}`}>
            {store.name}
          </span>
        </div>

        <p
          data-campaign-title-art
          aria-hidden="true"
          className={`line-clamp-3 max-w-[92%] text-balance font-black uppercase leading-[0.92] tracking-[-0.045em] text-white drop-shadow-[0_8px_24px_rgba(0,0,0,0.45)] transition-transform duration-200 group-hover:translate-x-0.5 ${
            compact ? 'text-[clamp(1rem,2vw,1.7rem)] max-md:hidden' : 'text-3xl sm:text-[2rem]'
          }`}
        >
          {campaignName}
        </p>

        <div className={`flex items-center gap-2 text-[0.6rem] font-bold uppercase tracking-[0.18em] text-white/55 ${compact ? 'max-md:hidden' : ''}`}>
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              state === 'live' ? 'bg-[#ef7777]' : 'bg-white/45'
            }`}
            aria-hidden="true"
          />
          {t(locale, "Official sale campaign")}
        </div>
      </div>
    </div>
  )
}

export function CampaignArtwork({ locale = 'en',
  artworkUrl,
  campaignName,
  compact,
  fill,
  priority = false,
  ambient = false,
  state,
  store,
}: CampaignArtworkProps) {
  const [failed, setFailed] = useState(false)
  const checkHydratedImage = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth === 0) setFailed(true)
  }, [])

  if (!artworkUrl || failed) {
    return (
      <ArtworkFallback locale={locale}
        campaignName={campaignName}
        compact={compact}
        fill={fill}
        state={state}
        store={store}
      />
    )
  }

  return (
    <div className={`${fill ? 'absolute inset-0' : 'relative aspect-video'} overflow-hidden bg-[#111] ${compact && !fill ? 'max-md:absolute max-md:inset-0 max-md:aspect-auto' : ''}`}>
      {ambient ? (
        <div aria-hidden="true" data-artwork-ambient
          className="pointer-events-none absolute inset-0 scale-125 bg-cover bg-center opacity-70 blur-2xl saturate-150"
          style={{ backgroundImage: `url(${JSON.stringify(artworkUrl)})` }} />
      ) : null}
      {/* Official remote metadata can use many first-party CDNs, so this MVP
          intentionally avoids a server image proxy and its SSRF surface. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={checkHydratedImage}
        src={artworkUrl}
        alt={t(locale, "{value0} official campaign artwork", { value0: campaignName })}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : undefined}
        decoding="async"
        referrerPolicy="no-referrer"
        className={`${ambient ? 'relative drop-shadow-[0_18px_40px_rgba(0,0,0,0.55)] transition-transform duration-500 group-hover:scale-[1.015]' : ''} h-full w-full ${compact || fill ? 'object-contain' : 'object-cover transition-transform duration-300 group-hover:scale-[1.02]'}`}
        onError={(event) => {
          event.currentTarget.hidden = true
          setFailed(true)
        }}
      />
      {!compact && !fill ? (
        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/30 via-transparent to-transparent"
          aria-hidden="true"
        />
      ) : null}
    </div>
  )
}
