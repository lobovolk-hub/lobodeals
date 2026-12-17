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

export default function sitemap(): MetadataRoute.Sitemap {
  return routes.map((route, index) => ({
    url: `${siteUrl}${route}`,
    changeFrequency: route === '/sales' ? 'daily' : 'weekly',
    priority: index === 0 ? 1 : route === '/sales' ? 0.9 : 0.8,
  }))
}