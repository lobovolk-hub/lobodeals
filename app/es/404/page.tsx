import { NotFoundView } from '@/components/not-found-view'
import { createNotFoundMetadata } from '@/components/site-document'

export const metadata = createNotFoundMetadata('es')

// proxy.ts answers every unknown Spanish URL with this prerendered page and
// status 404. Calling notFound() here would prerender an empty error shell.
export default function MissingSpanishPage() {
  return <NotFoundView locale="es" />
}
