import Image from 'next/image'
import type { CSSProperties } from 'react'
import type { Store, StoreSlug } from '@/lib/stores'

type IdentityVariant = 'standard' | 'platform' | 'campaign' | 'mini'

// Interface accents around each store's official logo (Johan, 17 Dec 2026).
type Treatment = { accent: string; composition: string; suffix?: string }
const treatments = {
  'playstation-store': { accent: '#52a9f0', composition: 'precision', suffix: 'Store' },
  'nintendo-eshop': { accent: '#ed5367', composition: 'bracket', suffix: 'eShop' },
  'microsoft-store': { accent: '#79cd78', composition: 'stride', suffix: 'Store' },
  steam: { accent: '#b7c0c9', composition: 'metal' },
  'epic-games-store': { accent: '#a38af0', composition: 'cut-frame', suffix: 'Store' },
  gog: { accent: '#c090dc', composition: 'opposed' },
  'ubisoft-store': { accent: '#91c9e9', composition: 'offset', suffix: 'Store' },
} satisfies Record<StoreSlug, Treatment>

// Official logos, restored unchanged from their recorded official sources
// (docs/service-brand-assets.md). Dark marks use their light rendering on the
// dark UI: 'light' renders the mark white, 'invert' swaps its two tones.
type Logo = { src: string; width: number; height: number; tone?: 'light' | 'invert' }
const logos = {
  'playstation-store': { src: '/services/playstation-store/logo.png', width: 800, height: 800 },
  'nintendo-eshop': { src: '/services/nintendo-eshop/logo.png', width: 512, height: 512 },
  'microsoft-store': { src: '/platforms/xbox/logo.png', width: 410, height: 124 },
  steam: { src: '/services/steam/logo.png', width: 744, height: 171 },
  'epic-games-store': { src: '/services/epic-games-store/logo.png', width: 1360, height: 1360, tone: 'invert' },
  gog: { src: '/services/gog/logo.png', width: 1920, height: 1819, tone: 'light' },
  'ubisoft-store': { src: '/services/ubisoft-store/logo.svg', width: 722, height: 316, tone: 'light' },
} satisfies Record<StoreSlug, Logo>

function IdentityPlate({ name, treatment, variant, identity, logo }: {
  name: string
  treatment: Treatment
  variant: IdentityVariant
  identity: string
  logo?: Logo
}) {
  const showLogo = logo && variant !== 'mini'
  const split = variant !== 'mini' && treatment.suffix && name.endsWith(` ${treatment.suffix}`)
  const primary = split ? name.slice(0, -(treatment.suffix!.length + 1)) : name
  return (
    <div
      data-identity={identity}
      data-identity-variant={variant}
      data-composition={treatment.composition}
      className={`identity-plate identity-plate--${variant}`}
      style={{ '--identity-accent': treatment.accent } as CSSProperties}
    >
      {Array.from({ length: variant === 'mini' ? 2 : 4 }, (_, index) => (
        <span key={index} className={`identity-plate__shape identity-plate__shape--${index + 1}`} aria-hidden="true" />
      ))}
      {showLogo ? (
        <span className="identity-plate__mark" data-logo-tone={logo.tone ?? 'native'}>
          <Image src={logo.src} alt={name} width={logo.width} height={logo.height}
            sizes="(max-width: 640px) 160px, 220px" className="identity-plate__logo" />
        </span>
      ) : (
        <span className={`identity-plate__name${primary.length > 9 ? ' identity-plate__name--long' : ''}`}>
          {split ? <><span className="identity-plate__primary">{primary}</span>{' '}<span className="identity-plate__secondary">{treatment.suffix}</span></> : name}
        </span>
      )}
    </div>
  )
}

export function StoreIdentity({ store, variant = 'standard' }: {
  store: Pick<Store, 'slug' | 'name'>
  variant?: IdentityVariant
}) {
  return <IdentityPlate name={store.name} identity={store.slug} logo={logos[store.slug as StoreSlug]}
    treatment={treatments[store.slug as StoreSlug] ?? { accent: '#aaa8a4', composition: 'neutral' }} variant={variant} />
}

// PC is a platform, deliberately separate from the canonical store registry.
export function PCIdentity({ variant = 'platform' }: { variant?: IdentityVariant }) {
  return <IdentityPlate name="PC" identity="pc" treatment={{ accent: '#aaa8a4', composition: 'graphite' }} variant={variant} />
}
