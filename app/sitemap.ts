import type { MetadataRoute } from 'next'
import { saleSeriesRoutes, storeCalendarRoutes } from '@/lib/sale-series'
import { storeProfileStaticParams } from '@/lib/stores'

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://lobodeals.com').replace(
  /\/$/,
  ''
)

const routes = [
  '',
  '/sales',
  '/about',
  '/playstation',
  '/pc',
  '/nintendo',
  '/xbox',
  ...storeProfileStaticParams.map(({ slug }) => `/services/${slug}`),
  ...storeCalendarRoutes,
  ...saleSeriesRoutes,
]

const spanish = (route: string) => `/es${route}`

// English first, then Spanish (SEO Phase B); each entry names both languages.
export default function sitemap(): MetadataRoute.Sitemap {
  const entries = (path: (route: string) => string, primary: boolean) =>
    routes.map((route, index) => ({
      url: `${siteUrl}${path(route)}`,
      changeFrequency: route === '/sales' ? 'daily' as const : 'weekly' as const,
      priority: Math.round(((index === 0 ? 1 : route === '/sales' ? 0.9 : 0.8) - (primary ? 0 : 0.1)) * 10) / 10,
      alternates: {
        languages: {
          en: `${siteUrl}${route}`,
          es: `${siteUrl}${spanish(route)}`,
        },
      },
    }))
  return [...entries((route) => route, true), ...entries(spanish, false)]
}