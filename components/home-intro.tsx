import type { Locale } from '@/lib/locale'
import { t } from '@/lib/i18n'

export function HomeIntro({ locale }: { locale: Locale }) {
  return (
    <section className="relative isolate overflow-hidden border-b border-white/10 bg-[linear-gradient(110deg,#151415_35%,#2c1115)]">
      <div
        className="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(124deg,transparent_71%,#99030355_71%,#99030355_71.2%,transparent_71.2%,transparent_78%,#71706e25_78%,#71706e25_78.2%,transparent_78.2%)]"
        aria-hidden="true"
      />
      <div className="mx-auto w-full max-w-7xl px-4 py-5 sm:px-6 sm:py-8 lg:px-8">
        <h1 className="max-w-4xl text-[clamp(2rem,4.3vw,3.5rem)] leading-[1.02] font-black tracking-[-0.055em] text-[#f4f0ec]">
          {t(locale, 'Official stores. Live sales.')}
        </h1>
        <p className="mt-3 max-w-[56ch] text-sm leading-relaxed text-[#ddd4d1] sm:text-base">
          {t(locale, 'Discover official game stores and find out which sales are live or coming next.')}
        </p>
      </div>
    </section>
  )
}

