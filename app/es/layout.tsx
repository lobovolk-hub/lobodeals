import type { ReactNode } from 'react'
import { createSiteMetadata, SiteDocument, siteViewport } from '@/components/site-document'

export const metadata = createSiteMetadata('es')
export const viewport = siteViewport

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <SiteDocument locale="es">{children}</SiteDocument>
}
