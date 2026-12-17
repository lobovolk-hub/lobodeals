
import type { Locale } from '@/lib/locale'
import { t } from '@/lib/i18n'
import { localizedHref } from '@/lib/localized-routes'
import Image from 'next/image'
import Link from 'next/link'
import siteIcon from '@/app/icon.png'
import { SiteNavigation } from '@/components/site-navigation'

export function SiteHeader({ locale = 'en' }: { locale?: Locale }) {
  return (
    <header className="sticky top-0 z-50 border-b border-white/10 border-t-2 border-t-[#990303] bg-[#101010]/95 shadow-[0_10px_30px_rgba(0,0,0,0.16)] backdrop-blur">
      <div className="mx-auto flex min-h-16 w-full max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link
          href={localizedHref("/", locale)}
          aria-label={t(locale, "LoboDeals home")}
          className="group inline-flex min-h-11 shrink-0 items-center gap-2.5 rounded-md"
        >
          <Image
            src={siteIcon}
            alt=""
            width={34}
            height={34}
            priority
            className="h-8.5 w-8.5"
          />
          <span className="text-lg font-bold tracking-[-0.025em] text-white">
            Lobo<span className="text-[#c84b4b]">Deals</span>
          </span>
        </Link>

        <SiteNavigation locale={locale} />
      </div>
    </header>
  )
}

export function SiteFooter({ locale = 'en' }: { locale?: Locale }) {
  return (
    <footer className="border-t border-white/10 bg-[#0d0d0d]">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 py-8 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <div>
          <p className="font-semibold text-zinc-300">LoboDeals</p>
          <p className="mt-1 text-zinc-400">{t(locale, "A LoboVolk brand")}</p>
          <p className="mt-2 max-w-xl text-xs leading-5 text-zinc-500" data-trademark-notice>
            {t(locale, "All trademarks and logos belong to their respective owners. LoboDeals is not affiliated with or endorsed by any store.")}
          </p>
        </div>

        <Link
          href={localizedHref("/about", locale)}
          className="inline-flex min-h-11 w-fit items-center rounded-md font-medium text-zinc-400 transition-colors hover:text-white"
        >
          {t(locale, "About LoboDeals")}
        </Link>
      </div>
    </footer>
  )
}
