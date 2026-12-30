import { NextResponse, type NextRequest } from 'next/server'
import { localeFromPath } from './lib/locale'
import { englishPath, isPublicPath } from './lib/localized-routes'
import { LANGUAGE_COOKIE, LANGUAGE_MAX_AGE, resolveLanguage, shouldNegotiate } from './lib/language-preference'

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname
  const spanish = localeFromPath(pathname) === 'es'
  // The rewrite target itself must pass, or a host that re-enters the proxy would loop.
  if (pathname === '/es/404') return NextResponse.next({ status: 404 })
  // Unknown Spanish URLs and invalid profiles or calendars share one static 404 per language.
  // This is an internal rewrite, never a public redirect or alias. No static file lives under /es.
  if (!isPublicPath(pathname) && (spanish || /^\/(?:services\/[^/]+|sales\/.+)$/.test(englishPath(pathname)))) {
    const notFound = request.nextUrl.clone()
    notFound.pathname = spanish ? '/es/404' : '/404'
    notFound.search = ''
    return NextResponse.rewrite(notFound, { status: 404 })
  }
  const decision = isPublicPath(pathname) && shouldNegotiate(request.method, request.headers, request.nextUrl.search)
    ? resolveLanguage(pathname, request.cookies.get(LANGUAGE_COOKIE)?.value, request.headers.get('accept-language'))
    : null
  const destination = request.nextUrl.clone()
  if (decision) destination.pathname = decision.pathname
  const response = decision && destination.pathname !== pathname
    ? NextResponse.redirect(destination, 307)
    : NextResponse.next()
  if (decision) {
    response.cookies.set(LANGUAGE_COOKIE, decision.locale, {
      path: '/', maxAge: LANGUAGE_MAX_AGE, sameSite: 'lax', secure: request.nextUrl.protocol === 'https:',
    })
    response.headers.set('Cache-Control', 'private, no-store')
  }
  return response
}

export const config = {
  matcher: [{
    source: '/((?!api(?:/|$)|_next(?:/|$)|sitemap\\.xml$|robots\\.txt$|favicon\\.ico$|icon\\.png$|apple-icon\\.png$|og(?:/|$)|platforms(?:/|$)).*)',
    // Facebook's link-preview crawler asks for the home page every few minutes and is never
    // redirected or given a cookie, so it goes straight to the cached page.
    missing: [{ type: 'header', key: 'user-agent', value: '.*facebookexternalhit.*' }],
  }],
}
