import { PlatformPage } from '@/components/platform-page'
import { createPageMetadata } from '@/lib/seo'

export const metadata = createPageMetadata({
  locale: 'es',
  title: 'Ofertas de Nintendo eShop — activas y próximas',
  description: 'Official Nintendo eShop sales, live and announced.',
  canonical: '/nintendo',
})

export default function NintendoPage() {
  return <PlatformPage locale="es" platform="nintendo" name="Nintendo" />
}
