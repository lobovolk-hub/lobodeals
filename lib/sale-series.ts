import type { Locale } from './locale'
import { getStoreBySlug, stores, type Store, type StoreSlug } from './stores'

// Store sale calendars and recurring-sale pages (Johan, 17 Dec 2026).
// Kept free of heavy imports: the proxy reads these routes.

export const storeCalendarSlugs = {
  'playstation-store': 'playstation',
  'nintendo-eshop': 'nintendo',
  'microsoft-store': 'xbox',
  steam: 'steam',
  'epic-games-store': 'epic',
  gog: 'gog',
  'ubisoft-store': 'ubisoft',
} as const satisfies Record<StoreSlug, string>

export type StoreCalendarSlug = (typeof storeCalendarSlugs)[StoreSlug]

export type SaleSeries = Readonly<{
  slug: string
  storeSlug: StoreSlug
  name: string
  match: RegExp
  about: Readonly<Record<Locale, string>>
}>

export const saleSeries: readonly SaleSeries[] = [
  {
    slug: 'winter-sale', storeSlug: 'steam', name: 'Steam Winter Sale', match: /^steam winter sale$/i,
    about: {
      en: 'Valve’s end-of-year seasonal sale on Steam, one of the largest PC game sales of the year.',
      es: 'La rebaja de temporada de fin de año de Valve en Steam, una de las mayores campañas de juegos de PC del año.',
    },
  },
  {
    slug: 'summer-sale', storeSlug: 'steam', name: 'Steam Summer Sale', match: /^steam summer sale$/i,
    about: {
      en: 'Valve’s seasonal summer sale on Steam, a store-wide event across thousands of PC games.',
      es: 'La rebaja de verano de Valve en Steam, un evento de toda la tienda con miles de juegos de PC.',
    },
  },
  {
    slug: 'spring-sale', storeSlug: 'steam', name: 'Steam Spring Sale', match: /^steam spring sale$/i,
    about: {
      en: 'Valve’s seasonal spring sale on Steam.',
      es: 'La rebaja de primavera de Valve en Steam.',
    },
  },
  {
    slug: 'autumn-sale', storeSlug: 'steam', name: 'Steam Autumn Sale', match: /^steam autumn sale$/i,
    about: {
      en: 'Valve’s seasonal autumn sale on Steam.',
      es: 'La rebaja de otoño de Valve en Steam.',
    },
  },
  {
    slug: 'next-fest', storeSlug: 'steam', name: 'Steam Next Fest', match: /\bnext fest\b/i,
    about: {
      en: 'Steam’s recurring festival of upcoming games and demos, announced by Valve.',
      es: 'El festival recurrente de Steam con juegos por salir y demos, anunciado por Valve.',
    },
  },
  {
    slug: 'scream', storeSlug: 'steam', name: 'Steam Scream', match: /^steam scream\b/i,
    about: {
      en: 'Steam’s Halloween fest of horror and spooky games.',
      es: 'El festival de Halloween de Steam con juegos de terror.',
    },
  },
  {
    slug: 'mega-sale', storeSlug: 'epic-games-store', name: 'Epic Games Mega Sale', match: /\bmega sale\b/i,
    about: {
      en: 'Epic Games Store’s yearly Mega Sale campaign.',
      es: 'La campaña anual Mega Sale de Epic Games Store.',
    },
  },
  {
    slug: 'holiday-sale', storeSlug: 'epic-games-store', name: 'Epic Games Holiday Sale', match: /\bholiday sale\b/i,
    about: {
      en: 'Epic Games Store’s end-of-year Holiday Sale.',
      es: 'La campaña de fin de año Holiday Sale de Epic Games Store.',
    },
  },
  {
    slug: 'black-friday-sale', storeSlug: 'epic-games-store', name: 'Epic Games Black Friday Sale', match: /\bblack friday\b/i,
    about: {
      en: 'Epic Games Store’s Black Friday sale campaign.',
      es: 'La campaña de Black Friday de Epic Games Store.',
    },
  },
  {
    slug: 'halloween-sale', storeSlug: 'epic-games-store', name: 'Epic Games Halloween Sale', match: /\bhalloween\b/i,
    about: {
      en: 'Epic Games Store’s Halloween sale campaign.',
      es: 'La campaña de Halloween de Epic Games Store.',
    },
  },
  {
    slug: 'days-of-play', storeSlug: 'playstation-store', name: 'PlayStation Days of Play', match: /\bdays of play\b/i,
    about: {
      en: 'Sony’s yearly Days of Play campaign on PlayStation Store.',
      es: 'La campaña anual Days of Play de Sony en PlayStation Store.',
    },
  },
  {
    slug: 'black-friday', storeSlug: 'playstation-store', name: 'PlayStation Store Black Friday', match: /^black friday\b/i,
    about: {
      en: 'PlayStation Store’s Black Friday sale campaign.',
      es: 'La campaña de Black Friday de PlayStation Store.',
    },
  },
  {
    slug: 'end-of-year-deals', storeSlug: 'playstation-store', name: 'PlayStation Store End of Year Deals', match: /\bend of year\b/i,
    about: {
      en: 'PlayStation Store’s end-of-year sale campaign.',
      es: 'La campaña de fin de año de PlayStation Store.',
    },
  },
  {
    slug: 'holiday-sale', storeSlug: 'playstation-store', name: 'PlayStation Store Holiday Sale', match: /^holiday sale\b/i,
    about: {
      en: 'PlayStation Store’s holiday season sale campaign.',
      es: 'La campaña de ofertas navideñas de PlayStation Store.',
    },
  },
  {
    slug: 'halloween-sale', storeSlug: 'playstation-store', name: 'PlayStation Store Halloween Sale', match: /^halloween\b/i,
    about: {
      en: 'PlayStation Store’s Halloween sale campaign.',
      es: 'La campaña de Halloween de PlayStation Store.',
    },
  },
  {
    slug: 'customer-appreciation-sale', storeSlug: 'nintendo-eshop', name: 'Nintendo eShop Customer Appreciation Sale', match: /\bcustomer appreciation\b/i,
    about: {
      en: 'Nintendo’s Customer Appreciation Sale on the Nintendo eShop.',
      es: 'La Customer Appreciation Sale de Nintendo en la Nintendo eShop.',
    },
  },
  {
    slug: 'countdown-sale', storeSlug: 'microsoft-store', name: 'Xbox Countdown Sale', match: /\bcountdown sale\b/i,
    about: {
      en: 'Xbox Store’s end-of-year Countdown Sale for Xbox and PC.',
      es: 'La Countdown Sale de fin de año de Xbox Store, para Xbox y PC.',
    },
  },
  {
    slug: 'gamescom-sale', storeSlug: 'microsoft-store', name: 'Xbox gamescom Sale', match: /\bgamescom\b/i,
    about: {
      en: 'Xbox Store’s sale around gamescom, for Xbox and PC.',
      es: 'La campaña de Xbox Store en torno a gamescom, para Xbox y PC.',
    },
  },
  {
    slug: 'black-friday-sale', storeSlug: 'microsoft-store', name: 'Xbox Black Friday Sale', match: /\bblack friday\b/i,
    about: {
      en: 'Xbox Store’s Black Friday sale campaign for Xbox and PC.',
      es: 'La campaña de Black Friday de Xbox Store para Xbox y PC.',
    },
  },
  {
    slug: 'game-awards-sale', storeSlug: 'microsoft-store', name: 'Xbox The Game Awards Sale', match: /\bgame awards\b/i,
    about: {
      en: 'Xbox Store’s sale around The Game Awards.',
      es: 'La campaña de Xbox Store en torno a The Game Awards.',
    },
  },
  {
    slug: 'winter-sale', storeSlug: 'gog', name: 'GOG Winter Sale', match: /^winter sale\b/i,
    about: {
      en: 'GOG’s end-of-year Winter Sale of DRM-free PC games.',
      es: 'La rebaja de invierno de GOG con juegos de PC sin DRM.',
    },
  },
  {
    slug: 'summer-sale', storeSlug: 'gog', name: 'GOG Summer Sale', match: /^summer sale\b/i,
    about: {
      en: 'GOG’s Summer Sale of DRM-free PC games.',
      es: 'La rebaja de verano de GOG con juegos de PC sin DRM.',
    },
  },
  {
    slug: 'black-friday', storeSlug: 'gog', name: 'GOG Black Friday', match: /^black friday\b/i,
    about: {
      en: 'GOG’s Black Friday sale campaign.',
      es: 'La campaña de Black Friday de GOG.',
    },
  },
  {
    slug: 'winter-sale', storeSlug: 'ubisoft-store', name: 'Ubisoft Store Winter Sale', match: /^winter sale\b/i,
    about: {
      en: 'Ubisoft Store’s end-of-year Winter Sale.',
      es: 'La rebaja de invierno de fin de año de Ubisoft Store.',
    },
  },
]

export function storeCalendarPath(storeSlug: StoreSlug): string {
  return `/sales/${storeCalendarSlugs[storeSlug]}`
}

export function saleSeriesPath(series: SaleSeries): string {
  return `${storeCalendarPath(series.storeSlug)}/${series.slug}`
}

export const storeCalendarRoutes = stores.map((store) => storeCalendarPath(store.slug as StoreSlug))
export const saleSeriesRoutes = saleSeries.map(saleSeriesPath)

export function getStoreByCalendarSlug(slug: string): Store | undefined {
  const entry = Object.entries(storeCalendarSlugs).find(([, value]) => value === slug)
  return entry ? getStoreBySlug(entry[0]) : undefined
}

export function getSaleSeries(calendarSlug: string, seriesSlug: string): SaleSeries | undefined {
  const store = getStoreByCalendarSlug(calendarSlug)
  return store ? saleSeries.find((series) => series.storeSlug === store.slug && series.slug === seriesSlug) : undefined
}

export function getSeriesForStore(storeSlug: string): readonly SaleSeries[] {
  return saleSeries.filter((series) => series.storeSlug === storeSlug)
}

export function matchSaleSeries(storeSlug: string, name: string): SaleSeries | undefined {
  return saleSeries.find((series) => series.storeSlug === storeSlug && series.match.test(name.trim()))
}
