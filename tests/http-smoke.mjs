import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import path from 'node:path'

const root = process.cwd()
const host = '127.0.0.1'
const readinessTimeout = 20_000

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function reserveAvailablePort() {
  const listener = createServer()

  await new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, host, resolve)
  })

  const address = listener.address()
  assert.ok(address && typeof address === 'object')

  await new Promise((resolve, reject) => {
    listener.close((error) => (error ? reject(error) : resolve()))
  })

  return address.port
}

async function fetchRoute(baseUrl, route, headers = {}) {
  const response = await fetch(baseUrl + route, {
    redirect: 'manual',
    headers: { accept: 'text/html', ...headers },
    signal: AbortSignal.timeout(15_000),
  })
  const body = await response.text()

  return { response, body }
}

function readCanonical(html) {
  const link = html.match(/<link\s+[^>]*rel=["']canonical["'][^>]*>/i)?.[0]
  const href = link?.match(/href=["']([^"']+)["']/i)?.[1]

  assert.ok(href, 'Expected a canonical link in rendered HTML')
  return href
}

// Each page links its English/Spanish pair and an English x-default.
function assertHreflang(html, englishRoute) {
  const links = html.match(/<link\s+[^>]*rel=["']alternate["'][^>]*>/gi) ?? []
  const spanishRoute = englishRoute === '/' ? '/es' : `/es${englishRoute}`
  for (const [language, expected] of [['en', englishRoute], ['es', spanishRoute], ['x-default', englishRoute]]) {
    const link = links.find((tag) => new RegExp(`hreflang=["']${language}["']`, 'i').test(tag))
    const href = link?.match(/href=["']([^"']+)["']/i)?.[1]
    assert.ok(href, `${englishRoute} hreflang ${language}`)
    assert.equal(new URL(href).pathname, expected, `${englishRoute} hreflang ${language}`)
  }
}

function readMetaContent(html, attribute, value) {
  const tags = html.match(/<meta\s+[^>]*>/gi) ?? []

  for (const tag of tags) {
    const key = tag.match(
      new RegExp(`${attribute}=["']([^"']+)["']`, 'i')
    )?.[1]

    if (key !== value) continue

    const content = tag.match(/content=["']([^"']*)["']/i)?.[1]
    assert.notEqual(content, undefined, `Expected content for ${value}`)
    return content
  }

  assert.fail(`Expected metadata field ${value}`)
}

async function stopServer(server, exitPromise) {
  if (server.exitCode !== null || server.signalCode !== null) return

  server.kill('SIGTERM')
  await Promise.race([exitPromise, delay(3_000)])

  if (server.exitCode === null && server.signalCode === null) {
    server.kill('SIGKILL')
    await exitPromise
  }
}

const port = await reserveAvailablePort()
const baseUrl = `http://${host}:${port}`
const nextCli = path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next')
const server = spawn(
  process.execPath,
  [nextCli, 'start', '--hostname', host, '--port', String(port)],
  {
    cwd: root,
    env: { ...process.env, NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }
)
let stdout = ''
let stderr = ''

server.stdout.setEncoding('utf8')
server.stderr.setEncoding('utf8')
server.stdout.on('data', (chunk) => {
  stdout += chunk
})
server.stderr.on('data', (chunk) => {
  stderr += chunk
})

const exitPromise = new Promise((resolve) => {
  server.once('exit', (code, signal) => resolve({ code, signal }))
})

let noFallbackError = false

try {
  const deadline = Date.now() + readinessTimeout

  while (true) {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(`next start exited before readiness\n${stdout}\n${stderr}`)
    }

    try {
      const { response } = await fetchRoute(baseUrl, '/')

      if (response.status === 200) break
    } catch {
      // The server is still starting.
    }

    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for next start\n${stdout}\n${stderr}`)
    }

    await delay(100)
  }

  const currentRoutes = [
    '/',
    '/playstation',
    '/pc',
    '/nintendo',
    '/xbox',
    '/sales',
    '/about',
    '/services/steam',
    '/services/epic-games-store',
    '/services/gog',
    '/services/ubisoft-store',
    '/sales/steam',
    '/sales/xbox',
    '/sales/steam/winter-sale',
    '/sales/epic/mega-sale',
  ]

  for (const route of currentRoutes) {
    const { response, body } = await fetchRoute(baseUrl, route)
    assert.equal(response.status, 200, route)
    assert.match(body, /<html[^>]*lang="en"/, route)
    assert.equal(readMetaContent(body, 'name', 'robots'), 'index, follow', route)
    assertHreflang(body, route)
  }

  // Every page is served from the cache: rebuilt after 30 minutes, never shown past an hour.
  for (const route of [...currentRoutes, '/es', '/es/sales', '/es/sales/steam', '/es/sales/steam/winter-sale', '/es/services/gog']) {
    const { response } = await fetchRoute(baseUrl, route, { 'user-agent': 'facebookexternalhit/1.1' })
    assert.equal(response.status, 200, route)
    assert.equal(response.headers.get('x-nextjs-cache'), 'HIT', `${route} cache`)
    if (route !== '/about') assert.equal(response.headers.get('cache-control'), 's-maxage=1800, stale-while-revalidate=1800', route)
  }

  const redirects = new Map([
    ['/deals', '/sales'],
    ['/services/playstation-store', '/playstation'],
    ['/services/nintendo-eshop', '/nintendo'],
    ['/services/microsoft-store', '/xbox'],
    ['/services/ea-app', '/pc'],
    ['/services/battle-net', '/pc'],
    ['/services/rockstar-store', '/pc'],
    ['/es/services/ea-app', '/es/pc'],
    ['/es/services/battle-net', '/es/pc'],
    ['/es/services/rockstar-store', '/es/pc'],
  ])

  for (const [source, destination] of redirects) {
    const redirect = await fetchRoute(baseUrl, source)
    assert.equal(redirect.response.status, 301, source)
    assert.equal(redirect.response.headers.get('location'), destination, source)
  }

  const retiredRoutes = [
    '/catalog',
    '/login',
    '/profile',
    '/tracked',
    '/auth/callback',
    '/us/playstation/test',
    '/us/playstation/saros',
    '/services/unknown-store',
    '/services/microsoft-xbox-store',
    '/sales/not-a-store',
    '/sales/steam/black-friday',
    '/sales/steam/winter-sale/extra',
  ]

  for (const route of retiredRoutes) {
    const { response, body } = await fetchRoute(baseUrl, route)
    assert.equal(response.status, 404, route)
    assert.match(body, /<html[^>]*lang="en"/, route)
    assert.match(body, /<meta name="robots" content="noindex/, route)
    assert.doesNotMatch(body, /content="index, follow"/, route)
  }

  // Official store logos are static files, never caught by the profile 404 guard.
  for (const logo of ['/services/steam/logo.png', '/services/gog/logo.png', '/services/ubisoft-store/logo.svg', '/platforms/xbox/logo.png']) {
    const { response } = await fetchRoute(baseUrl, logo)
    assert.equal(response.status, 200, logo)
    assert.match(response.headers.get('content-type'), /^image\//, logo)
  }

  const canonicalRoutes = new Map([
    ['/', 'https://lobodeals.com'],
    ['/playstation', 'https://lobodeals.com/playstation'],
    ['/pc', 'https://lobodeals.com/pc'],
    ['/nintendo', 'https://lobodeals.com/nintendo'],
    ['/xbox', 'https://lobodeals.com/xbox'],
    ['/sales', 'https://lobodeals.com/sales'],
    ['/about', 'https://lobodeals.com/about'],
    ['/services/steam', 'https://lobodeals.com/services/steam'],
    [
      '/services/epic-games-store',
      'https://lobodeals.com/services/epic-games-store',
    ],
    ['/services/gog', 'https://lobodeals.com/services/gog'],
    [
      '/services/ubisoft-store',
      'https://lobodeals.com/services/ubisoft-store',
    ],
    ['/sales/steam', 'https://lobodeals.com/sales/steam'],
    ['/sales/xbox', 'https://lobodeals.com/sales/xbox'],
    ['/sales/steam/winter-sale', 'https://lobodeals.com/sales/steam/winter-sale'],
    ['/sales/epic/mega-sale', 'https://lobodeals.com/sales/epic/mega-sale'],
  ])

  for (const [route, expectedCanonical] of canonicalRoutes) {
    const { body } = await fetchRoute(baseUrl, route)
    assert.equal(
      new URL(readCanonical(body)).href,
      new URL(expectedCanonical).href,
      route
    )
  }

  const socialTitles = new Map([
    ['/', 'LoboDeals — Official Game Stores & Sales'],
    ['/playstation', 'PlayStation Store Sales — Live & Upcoming'],
    ['/pc', 'Official PC Game Stores & Sales'],
    ['/nintendo', 'Nintendo eShop Sales — Live & Upcoming'],
    ['/xbox', 'Xbox Store Sales — Live & Upcoming'],
    ['/sales', 'Official Game Sales — Live & Upcoming'],
    ['/about', 'About Official Stores & Sales'],
    ['/services/steam', 'Steam Sales — Live & Upcoming'],
    ['/services/epic-games-store', 'Epic Games Store Sales — Live & Upcoming'],
    ['/services/gog', 'GOG Sales — Live & Upcoming'],
    ['/services/ubisoft-store', 'Ubisoft Store Sales — Live & Upcoming'],
    ['/sales/steam', 'Next Steam Sale {year}: Dates & Sale Calendar'],
    ['/sales/xbox', 'Next Xbox Store Sale {year}: Dates & Sale Calendar'],
  ])

  for (const [route, titleTemplate] of socialTitles) {
    const { body } = await fetchRoute(baseUrl, route)
    const expectedCanonical = canonicalRoutes.get(route)

    assert.ok(expectedCanonical, route)
    const documentTitle = body.match(/<title>([^<]+)<\/title>/)?.[1]?.replaceAll('&amp;', '&')
    // Calendar titles carry the year of the next sale: this year or the next one.
    const year = documentTitle?.match(/ (20\d\d): /)?.[1] ?? ''
    if (titleTemplate.includes('{year}')) {
      const thisYear = Number(new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric' }))
      assert.ok([thisYear, thisYear + 1].includes(Number(year)), `${route} title year`)
    }
    const expectedTitle = titleTemplate.replace('{year}', year)
    assert.equal(documentTitle, route === '/' ? expectedTitle : `${expectedTitle} | LoboDeals`, `${route} title template`)

    assert.equal(
      readMetaContent(body, 'property', 'og:title').replaceAll('&amp;', '&'),
      expectedTitle,
      `${route} og:title`
    )

    assert.equal(
      readMetaContent(body, 'name', 'twitter:title').replaceAll('&amp;', '&'),
      expectedTitle,
      `${route} twitter:title`
    )

    assert.equal(
      new URL(readMetaContent(body, 'property', 'og:url')).href,
      new URL(expectedCanonical).href,
      `${route} og:url`
    )

    assert.equal(
      new URL(
        readMetaContent(body, 'property', 'og:image'),
        'https://lobodeals.com'
      ).pathname,
      '/og/lobodeals-og-v3.png',
      `${route} og:image`
    )

    assert.equal(
      new URL(
        readMetaContent(body, 'name', 'twitter:image'),
        'https://lobodeals.com'
      ).pathname,
      '/og/lobodeals-og-v3.png',
      `${route} twitter:image`
    )
  }

  const spanishRoutes = currentRoutes.map((route) => `/es${route === '/' ? '' : route}`)
  for (const route of spanishRoutes) {
    const { response, body } = await fetchRoute(baseUrl, route, { cookie: 'lobodeals_language=en', 'accept-language': 'en-US' })
    assert.equal(response.status, 200, route)
    assert.match(response.headers.get('set-cookie'), /lobodeals_language=es/, route)
    assert.match(body, /<html[^>]*lang="es"/, route)
    assert.equal(readMetaContent(body, 'name', 'robots'), 'index, follow', route)
    assert.equal(new URL(readCanonical(body)).pathname, route, route)
    assertHreflang(body, route.slice(3) || '/')
    assert.equal(new URL(readMetaContent(body, 'property', 'og:url')).pathname, route)
    assert.equal(new URL(readMetaContent(body, 'property', 'og:image')).pathname, '/og/lobodeals-og-v3.png', route)
    assert.equal(new URL(readMetaContent(body, 'name', 'twitter:image')).pathname, '/og/lobodeals-og-v3.png', route)
    // Approved Spanish copy must render without unresolved markers.
    assert.doesNotMatch(body, /PENDIENTE|APPROVED STRING REQUIRED/, route)
  }

  const invalidSpanishRoutes = ['/es/services/playstation-store', '/es/services/nintendo-eshop', '/es/services/microsoft-store', '/es/services/not-a-store', '/es/catalog', '/es/not-found.html', '/es/es/sales', '/en/sales', '/es/sales/ea']
  for (const route of invalidSpanishRoutes) {
    const { response, body } = await fetchRoute(baseUrl, route, { cookie: 'lobodeals_language=es', 'accept-language': 'es' })
    assert.equal(response.status, 404, route)
    assert.equal(response.headers.get('location'), null, route)
    assert.match(body, /<meta name="robots" content="noindex/, route)
    assert.match(body, route.startsWith('/es/') ? /<html[^>]*lang="es"/ : /<html[^>]*lang="en"/, route)
  }

  for (const [headers, status, destination] of [
    [{ 'accept-language': 'es-PE,en;q=0.8' }, 307, '/es'],
    [{ 'accept-language': 'es-MX' }, 307, '/es'],
    [{ 'accept-language': 'en-US' }, 200, null],
    [{ 'accept-language': 'fr' }, 200, null],
    [{ 'accept-language': 'es;q=0,en;q=1' }, 200, null],
    [{ 'accept-language': 'es', cookie: 'lobodeals_language=en' }, 200, null],
    [{ 'accept-language': 'en', cookie: 'lobodeals_language=es' }, 307, '/es'],
    [{ 'accept-language': 'es', 'user-agent': 'Twitterbot' }, 200, null],
    [{ 'accept-language': 'es', purpose: 'prefetch' }, 200, null],
  ]) {
    const { response } = await fetchRoute(baseUrl, '/', headers)
    assert.equal(response.status, status, JSON.stringify(headers))
    assert.equal(response.headers.get('location') ? new URL(response.headers.get('location'), baseUrl).pathname : null, destination)
    if (destination) {
      const next = await fetchRoute(baseUrl, destination, { cookie: 'lobodeals_language=es', 'accept-language': 'en' })
      assert.equal(next.response.status, 200)
      assert.equal(next.response.headers.get('location'), null)
    }
  }
  // Explicit URLs, including history entries, win in both directions.
  let preference = 'en'
  for (const route of ['/es/sales', '/sales', '/es/sales', '/sales', '/es/services/gog', '/services/gog']) {
    const locale = route.startsWith('/es/') ? 'es' : 'en'
    const { response, body } = await fetchRoute(baseUrl, route, { cookie: 'lobodeals_language=' + preference, 'accept-language': 'es-PE' })
    assert.equal(response.status, 200, route)
    assert.equal(response.headers.get('location'), null, route)
    assert.ok(response.headers.get('set-cookie').includes('lobodeals_language=' + locale), route)
    assert.ok(body.includes('lang="' + locale + '"'), route)
    preference = locale
  }
  const sitemap = await fetchRoute(baseUrl, '/sitemap.xml', { 'accept-language': 'es' })
  assert.equal(sitemap.response.status, 200)
  assert.equal((sitemap.body.match(/<loc>/g) || []).length, 84)
  assert.match(sitemap.body, /<loc>https:\/\/lobodeals\.com\/es\/sales\/steam<\/loc>/)
  assert.match(sitemap.body, /hreflang="es"/)
  const robots = await fetchRoute(baseUrl, '/robots.txt', { 'accept-language': 'es' })
  assert.equal(robots.response.status, 200)
  assert.doesNotMatch(robots.body, /Disallow:\s*\/es/i)

  await delay(200)
  noFallbackError = /NoFallbackError/.test(stderr)
} finally {
  await stopServer(server, exitPromise)
}

assert.equal(
  noFallbackError,
  false,
  'next start must not emit NoFallbackError for an unknown store'
)

console.log(
  'HTTP smoke passed: 15 EN + 15 ES routes, 10 exact redirects, 4 store logos, 21 real 404s, 15 EN canonicals, ES indexed with own canonical and hreflang, V3 OG/Twitter, 9 root negotiation scenarios + 6 explicit/history requests, sitemap/robots, and no NoFallbackError. Approved Spanish copy has no pending markers.'
)
