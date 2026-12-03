import Link from 'next/link'
import { t } from '@/lib/i18n'
import type { Locale } from '@/lib/locale'
import { localizedHref } from '@/lib/localized-routes'
import { getStorePublicHref, getStoresByPlatform, storeProfileStaticParams } from '@/lib/stores'

const pcProfiles = getStoresByPlatform('pc').filter((store) =>
  storeProfileStaticParams.some(({ slug }) => slug === store.slug)
)

export function PcStoreProfiles({ locale }: { locale: Locale }) {
  return (
    <section
      aria-labelledby="pc-store-profiles-heading"
      className="mx-auto mt-4 w-full max-w-7xl border-t border-white/10 py-4 sm:mt-6 sm:py-5"
      data-pc-store-profiles
    >
      <div className="mx-auto w-[calc(100%-2rem)] max-w-7xl sm:w-[calc(100%-3rem)] lg:w-[calc(100%-4rem)]">
        <h2 id="pc-store-profiles-heading" className="text-sm font-semibold text-white">
          {t(locale, 'PC store profiles')}
        </h2>
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
          {pcProfiles.map((store) => (
            <li key={store.slug}>
              <Link
                href={localizedHref(getStorePublicHref(store), locale)}
                className="inline-flex min-h-11 items-center text-sm text-[#d5d2cd] underline decoration-white/30 underline-offset-4 hover:text-white focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f87171]"
              >
                {store.name}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
