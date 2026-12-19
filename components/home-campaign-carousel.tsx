'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CampaignArtwork } from '@/components/campaign-artwork'
import { CampaignCard } from '@/components/campaign-card'
import { t } from '@/lib/i18n'
import { getStoreVisualClassName } from '@/lib/store-visuals'
import type { Locale } from '@/lib/locale'
import type { CampaignWithStore } from '@/lib/sales'

const ROTATION_DELAY = 8_000
const reducedMotionQuery = '(prefers-reduced-motion: reduce)'
const controlClass = 'grid min-h-11 min-w-11 place-items-center rounded-md border border-white/15 bg-[#171717] px-2 text-white hover:border-white/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f87171]'
const arrowClass = `${controlClass} lg:absolute lg:top-[calc(50%-1.75rem)] lg:z-10 lg:-translate-y-1/2 lg:border-white/25 lg:bg-[#171717]/95`

function subscribeToMotionPreference(onChange: () => void) {
  const query = window.matchMedia(reducedMotionQuery)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function getReducedMotion() {
  return window.matchMedia(reducedMotionQuery).matches
}

type Selection = { id: string | undefined; order: string[] }
type Rotation = 'automatic' | 'playing' | 'paused'

type Props = {
  campaigns: readonly CampaignWithStore[]
  headingId: string
  locale: Locale
  emptyMessage: string
}

export function HomeCampaignCarousel({ campaigns, headingId, locale, emptyMessage }: Props) {
  const order = campaigns.map(({ campaign }) => campaign.id)
  const [initialId] = useState(() => order[0])
  const [selection, setSelection] = useState<Selection>(() => ({ id: order[0], order }))
  const [rotation, setRotation] = useState<Rotation>('automatic')
  const [hovered, setHovered] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const reducedMotion = useSyncExternalStore(subscribeToMotionPreference, getReducedMotion, () => null)
  const ctaFocused = useRef(false)
  const pointerWasPlaying = useRef<boolean | null>(null)

  let activeId = selection.id
  if (order.length !== selection.order.length || order.some((id, index) => id !== selection.order[index])) {
    if (activeId === undefined || !order.includes(activeId)) {
      const previousIndex = selection.order.indexOf(activeId ?? '')
      activeId = selection.order.slice(previousIndex + 1).find((id) => order.includes(id)) ?? order[0]
    }
    setSelection({ id: activeId, order })
  }

  const index = activeId === undefined ? -1 : order.indexOf(activeId)
  const active = campaigns[index]
  const total = campaigns.length
  const hasControls = total > 1
  const playing = reducedMotion !== null && (rotation === 'playing' || (rotation === 'automatic' && !reducedMotion))
  const nextId = hasControls ? order[(index + 1) % total] : undefined

  useEffect(() => {
    if (!nextId || !playing || hovered) return
    const timer = window.setTimeout(() => {
      setSelection((current) => current.id === activeId && current.order.includes(nextId)
        ? { ...current, id: nextId }
        : current)
    }, ROTATION_DELAY)
    return () => window.clearTimeout(timer)
  }, [playing, hovered, activeId, nextId])

  useEffect(() => {
    // An expiring campaign may replace or remove the focused CTA. Do not
    // silently leave focus on an anchor whose official destination changed.
    if (ctaFocused.current) {
      ctaFocused.current = false
      document.getElementById(headingId)?.focus({ preventScroll: true })
    }
  }, [activeId, headingId])

  function selectCampaign(position: number) {
    const next = campaigns[position]
    setRotation('paused')
    setSelection({ id: next.campaign.id, order })
    setAnnouncement(`${t(locale, 'Campaign {current} of {total}', { current: position + 1, total })}. ${next.campaign.name}`)
  }

  if (!active) {
    return <p className="mt-5 rounded-lg border border-dashed border-white/15 bg-[#171717] px-5 py-5 text-sm leading-6 text-[#9b9a98]">{emptyMessage}</p>
  }

  const previous = campaigns[(index + total - 1) % total]
  const next = campaigns[(index + 1) % total]

  return (
    <div
      role="group"
      aria-labelledby={headingId}
      data-home-campaign-carousel
      className="relative mt-2 flex flex-col gap-2 sm:gap-3"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setRotation('paused')
      }}
    >
      <CampaignBackdrop entry={active} />
      {hasControls ? (
        <div className="order-last flex min-h-11 flex-wrap items-center justify-center gap-1 sm:gap-2">
          {reducedMotion !== null ? (
            <>
              <button type="button" className={controlClass}
                aria-label={t(locale, playing ? 'Pause slideshow' : 'Play slideshow')}
                onPointerDown={() => { pointerWasPlaying.current = playing }}
                onPointerCancel={() => { pointerWasPlaying.current = null }}
                onClick={(event) => {
                  const wasPlaying = event.detail ? pointerWasPlaying.current ?? playing : playing
                  pointerWasPlaying.current = null
                  setRotation(wasPlaying ? 'paused' : 'playing')
                }}>
                <span aria-hidden="true" className="text-sm">{playing ? 'Ⅱ' : '▶'}</span>
              </button>
              <button type="button" className={`${arrowClass} lg:left-2`} aria-label={t(locale, 'Previous campaign')}
                onClick={() => selectCampaign((index + total - 1) % total)}>
                <span aria-hidden="true">←</span>
              </button>
              {campaigns.map(({ campaign }, position) => (
                <button
                  key={campaign.id}
                  type="button"
                  className="grid size-11 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f87171]"
                  aria-label={t(locale, 'Show campaign {current} of {total}', { current: position + 1, total })}
                  aria-current={position === index ? 'true' : undefined}
                  onClick={() => selectCampaign(position)}
                >
                  {position === index ? (
                    <span aria-hidden="true" data-home-campaign-progress className="relative h-1.5 w-8 overflow-hidden rounded-full bg-white/20">
                      <span key={activeId} className="home-campaign-progress absolute inset-0 origin-left rounded-full bg-[#d35353]"
                        style={playing ? { animationDuration: `${ROTATION_DELAY}ms`, animationPlayState: hovered ? 'paused' : 'running' } : { animation: 'none' }} />
                    </span>
                  ) : <span aria-hidden="true" className="size-2 rounded-full bg-white/30" />}
                </button>
              ))}
              <button type="button" className={`${arrowClass} lg:right-2`} aria-label={t(locale, 'Next campaign')}
                onClick={() => selectCampaign((index + 1) % total)}>
                <span aria-hidden="true">→</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <div className={hasControls ? 'grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,7fr)_minmax(0,1fr)]' : 'mx-auto w-full md:w-4/5'}>
        {hasControls ? <CampaignPreview entry={total > 2 ? previous : undefined} locale={locale} side="previous"
          onSelect={() => selectCampaign((index + total - 1) % total)} /> : null}
        <div
          className="min-w-0"
          onFocusCapture={() => { ctaFocused.current = true }}
          onBlurCapture={(event) => { if (event.relatedTarget) ctaFocused.current = false }}
        >
          <CampaignCard {...active} locale={locale} state="live" showStore analyticsSurface="home" hero
            priorityArtwork={activeId === initialId} />
        </div>
        {hasControls ? <CampaignPreview entry={next} locale={locale} side="next"
          onSelect={() => selectCampaign((index + 1) % total)} /> : null}
      </div>
      {hasControls ? (
        <>
          <span className="sr-only">{t(locale, 'Campaign {current} of {total}', { current: index + 1, total })}</span>
          <span className="sr-only" role="status">{announcement}</span>
        </>
      ) : null}
    </div>
  )
}

// Ambient spotlight: the active campaign's own artwork, blurred far behind the
// carousel and faded into the page. Purely decorative; no extra <img>.
function CampaignBackdrop({ entry }: { entry: CampaignWithStore }) {
  const artwork = entry.campaign.artworkUrl
  return (
    <div aria-hidden="true" data-home-campaign-backdrop
      className="pointer-events-none absolute -top-20 -bottom-10 left-1/2 -z-10 w-screen -translate-x-1/2 overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,black_18%,black_70%,transparent)]">
      <div key={entry.campaign.id}
        className={`absolute inset-0 scale-110 opacity-55 blur-3xl saturate-150 motion-safe:animate-[home-campaign-backdrop_700ms_ease-out] ${artwork ? 'bg-cover bg-center' : `bg-gradient-to-br ${getStoreVisualClassName(entry.store.slug)}`}`}
        style={artwork ? { backgroundImage: `url(${JSON.stringify(artwork)})` } : undefined} />
    </div>
  )
}

function CampaignPreview({ entry, locale, side, onSelect }: {
  entry?: CampaignWithStore
  locale: Locale
  side: 'previous' | 'next'
  onSelect: () => void
}) {
  if (!entry) return <div aria-hidden="true" className="hidden md:block" />
  // Decorative neighbors: smaller, blurred and fading toward the screen edge.
  // Mouse users may click them; keyboard and screen readers use the arrows.
  return (
    <div data-home-campaign-preview={side} aria-hidden="true" onClick={onSelect}
      className={`relative my-6 hidden cursor-pointer overflow-hidden rounded-xl opacity-55 blur-[1.5px] transition duration-300 hover:opacity-90 hover:blur-0 md:block ${side === 'previous'
        ? '[mask-image:linear-gradient(to_left,black_35%,transparent)]'
        : '[mask-image:linear-gradient(to_right,black_35%,transparent)]'}`}>
      <div className={`absolute inset-y-0 w-[260%] lg:w-[155%] ${side === 'previous' ? 'right-0' : 'left-0'}`}>
        <CampaignArtwork key={entry.campaign.artworkUrl} locale={locale} artworkUrl={entry.campaign.artworkUrl}
          campaignName={entry.campaign.name} store={entry.store} compact={false} fill state="live" />
      </div>
    </div>
  )
}
