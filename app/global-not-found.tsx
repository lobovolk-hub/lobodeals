import { NotFoundView } from '@/components/not-found-view'
import { createNotFoundMetadata, SiteDocument, siteViewport } from '@/components/site-document'

export const metadata = createNotFoundMetadata('en')
export const viewport = siteViewport

// Static answer for every URL that matches no route; Spanish ones use app/es.
export default function GlobalNotFound() {
  return (
    <SiteDocument locale="en">
      <NotFoundView locale="en" />
    </SiteDocument>
  )
}
