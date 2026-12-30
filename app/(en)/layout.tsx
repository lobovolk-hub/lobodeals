import type { ReactNode } from 'react'
import { createSiteMetadata, SiteDocument, siteViewport } from '@/components/site-document'

export const metadata = createSiteMetadata('en')
export const viewport = siteViewport

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <SiteDocument locale="en">{children}</SiteDocument>
}
