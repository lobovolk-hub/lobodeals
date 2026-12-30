import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { access, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { loadModule } from './helpers/load-module.mjs'

const root = process.cwd()

const approvedSlugs = [
  'playstation-store',
  'nintendo-eshop',
  'microsoft-store',
  'steam',
  'epic-games-store',
  'gog',
  'ubisoft-store',
]

const independentProfileSlugs = approvedSlugs.filter(
  (slug) =>
    !['playstation-store', 'nintendo-eshop', 'microsoft-store'].includes(slug)
)

const excludedStoreNames = [
  'Fanatical',
  'Green Man Gaming',
  'Gamesplanet',
  'Humble Store',
  'GamersGate',
  'GameBillet',
  'IsThereAnyDeal',
  'Deku Deals',
  'PSPrices',
  'PS Deals',
  'PlatPrices',
  'NT Deals',
  'NTPrices',
  'XB Deals',
  'XBXPrices',
]

async function exists(relativePath) {
  try {
    await access(path.join(root, relativePath))
    return true
  } catch {
    return false
  }
}

async function collectSourceFiles(relativeDirectory) {
  const absoluteDirectory = path.join(root, relativeDirectory)

  if (!(await exists(relativeDirectory))) return []

  const entries = await readdir(absoluteDirectory, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name)

    if (entry.isDirectory()) {
      files.push(...(await collectSourceFiles(relativePath)))
    } else if (/\.(?:js|jsx|mjs|ts|tsx)$/.test(entry.name)) {
      files.push(relativePath)
    }
  }

  return files
}

function transpileTypeScript(source, fileName) {
  const result = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
    fileName,
    reportDiagnostics: true,
  })
  const errors = (result.diagnostics || []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error
  )

  assert.deepEqual(errors, [])
  return result.outputText
}

function toModuleUrl(source) {
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
}

async function sourceModuleUrl(relativePath) {
  const source = await readFile(path.join(root, relativePath), 'utf8')
  return toModuleUrl(transpileTypeScript(source, relativePath))
}

const storesModuleUrlPromise = sourceModuleUrl('lib/stores.ts')

async function loadStores() {
  return import(await storesModuleUrlPromise)
}

test('package exposes only the simple frontend workflow and used dependencies', async () => {
  const packageJson = JSON.parse(
    await readFile(path.join(root, 'package.json'), 'utf8')
  )
  const dependencyNames = Object.keys({
    ...packageJson.dependencies,
    ...packageJson.devDependencies,
  })

  assert.deepEqual(Object.keys(packageJson.scripts).sort(), [
    'build',
    'dev',
    'lint',
    'start',
    'test',
    'test:http',
  ])
  assert.equal(dependencyNames.some((name) => name.startsWith('@supabase/')), false)
  assert.equal(dependencyNames.includes('playwright'), false)
  assert.equal(dependencyNames.includes('next'), true)
  assert.equal(dependencyNames.includes('react'), true)
  assert.equal(dependencyNames.includes('react-dom'), true)
})

test('registry contains exactly the seven canonical stores with unique slugs', async () => {
  const { stores } = await loadStores()
  const slugs = stores.map((store) => store.slug)

  assert.equal(stores.length, 7)
  assert.equal(new Set(slugs).size, 7)
  assert.deepEqual(slugs, approvedSlugs)

  const canonicalStoreIdentities = stores.map((store) =>
    `${store.slug} ${store.name}`.toLocaleLowerCase('en-US')
  )

  for (const excludedName of excludedStoreNames) {
    assert.equal(
      canonicalStoreIdentities.some((identity) =>
        identity.includes(excludedName.toLocaleLowerCase('en-US'))
      ),
      false,
      excludedName + ' must not be a canonical store'
    )
  }

  for (const store of stores) {
    assert.ok(store.name)
    assert.ok(store.description)
    assert.ok(store.digitalScope)
    assert.match(store.marketScope, /United States/)
    assert.ok(store.platforms.length > 0)
    assert.equal(new Set(store.platforms).size, store.platforms.length)

    const officialUrl = new URL(store.officialUrl)
    assert.equal(officialUrl.protocol, 'https:')
    assert.ok(officialUrl.hostname)
  }
})

test('Xbox Store is one canonical store across PC and Xbox and retired stores are absent', async () => {
  const { getStoreBySlug, getStoresByPlatform, stores } = await loadStores()
  const xboxStore = getStoreBySlug('microsoft-store')

  assert.equal(xboxStore.name, 'Xbox Store')
  assert.deepEqual(xboxStore.platforms, ['pc', 'xbox'])
  assert.equal(
    xboxStore.officialUrl,
    'https://www.xbox.com/en-US/games'
  )
  assert.equal(
    stores.filter((store) => /Xbox/.test(store.name)).length,
    1
  )
  assert.equal(getStoresByPlatform('xbox').length, 1)
  assert.equal(getStoresByPlatform('pc').length, 5)
  assert.equal(getStoresByPlatform('playstation').length, 1)
  assert.equal(getStoresByPlatform('nintendo').length, 1)

  for (const slug of ['ea-app', 'battle-net', 'rockstar-store']) {
    assert.equal(getStoreBySlug(slug), undefined, slug)
  }
})

test('own-brand assets remain available', async () => {

  for (const protectedPath of [
    'public/og/lobodeals-og-v3.png',
    'app/favicon.ico',
    'app/icon.png',
    'app/apple-icon.png',
  ]) {
    assert.equal(await exists(protectedPath), true, protectedPath + ' should exist')
  }

  assert.equal(await exists('public/logo.png'), false)

  const socialCard = await readFile(
    path.join(root, 'public/og/lobodeals-og-v3.png')
  )
  assert.equal(socialCard.readUInt32BE(16), 1200)
  assert.equal(socialCard.readUInt32BE(20), 630)
})

test('public route implementations match the approved surface', async () => {
  const appSources = await collectSourceFiles('app')
  const routeEntries = appSources
    .filter((file) => /(?:^|[\\/])(?:page|route)\.tsx?$/.test(file))
    .map((file) => file.split(path.sep).join('/'))
    .sort()

  assert.deepEqual(routeEntries, [
    'app/(en)/about/page.tsx',
    'app/(en)/nintendo/page.tsx',
    'app/(en)/page.tsx',
    'app/(en)/pc/page.tsx',
    'app/(en)/playstation/page.tsx',
    'app/(en)/sales/[store]/[series]/page.tsx',
    'app/(en)/sales/[store]/page.tsx',
    'app/(en)/sales/page.tsx',
    'app/(en)/services/[slug]/page.tsx',
    'app/(en)/xbox/page.tsx',
    'app/es/404/page.tsx',
    'app/es/about/page.tsx',
    'app/es/nintendo/page.tsx',
    'app/es/page.tsx',
    'app/es/pc/page.tsx',
    'app/es/playstation/page.tsx',
    'app/es/sales/[store]/[series]/page.tsx',
    'app/es/sales/[store]/page.tsx',
    'app/es/sales/page.tsx',
    'app/es/services/[slug]/page.tsx',
    'app/es/xbox/page.tsx',
  ])
  assert.equal(await exists('app/(en)/services/page.tsx'), false)

  for (const retiredPath of [
    'app/auth',
    'app/catalog',
    'app/deals',
    'app/login',
    'app/profile',
    'app/tracked',
    'app/us',
    'scripts',
    'config',
    'data',
  ]) {
    assert.equal(await exists(retiredPath), false, retiredPath + ' should be absent')
  }
})

test('only the approved exact 301 redirects are configured', async () => {
  const require = createRequire(import.meta.url)
  const loadConfig = require('next/dist/server/config').default
  const { PHASE_PRODUCTION_SERVER } = require('next/constants')
  const config = await loadConfig(PHASE_PRODUCTION_SERVER, root, {
    silent: true,
  })
  const redirects = await config.redirects()

  assert.deepEqual(redirects, [
    {
      source: '/deals',
      destination: '/sales',
      statusCode: 301,
    },
    {
      source: '/services/playstation-store',
      destination: '/playstation',
      statusCode: 301,
    },
    {
      source: '/services/nintendo-eshop',
      destination: '/nintendo',
      statusCode: 301,
    },
    {
      source: '/services/microsoft-store',
      destination: '/xbox',
      statusCode: 301,
    },
    ...['ea-app', 'battle-net', 'rockstar-store'].flatMap((slug) => [
      { source: '/services/' + slug, destination: '/pc', statusCode: 301 },
      { source: '/es/services/' + slug, destination: '/es/pc', statusCode: 301 },
    ]),
  ])

  for (const redirect of redirects) {
    assert.equal('permanent' in redirect, false)
  }
})

test('sitemap contains only current canonical routes', async () => {
  const { default: sitemap } = await loadModule('app/sitemap.ts')
  const paths = sitemap().map((entry) => new URL(entry.url).pathname)
  const englishPaths = [
    '/',
    '/sales',
    '/about',
    '/playstation',
    '/pc',
    '/nintendo',
    '/xbox',
    ...independentProfileSlugs.map((slug) => '/services/' + slug),
    ...['playstation', 'nintendo', 'xbox', 'steam', 'epic', 'gog', 'ubisoft'].map((slug) => '/sales/' + slug),
    ...[
      'steam/winter-sale', 'steam/summer-sale', 'steam/spring-sale', 'steam/autumn-sale', 'steam/next-fest', 'steam/scream',
      'epic/mega-sale', 'epic/holiday-sale', 'epic/black-friday-sale', 'epic/halloween-sale',
      'playstation/days-of-play', 'playstation/black-friday', 'playstation/end-of-year-deals',
      'playstation/holiday-sale', 'playstation/halloween-sale', 'nintendo/customer-appreciation-sale', 'xbox/countdown-sale', 'xbox/gamescom-sale',
      'xbox/black-friday-sale', 'xbox/game-awards-sale',
      'gog/winter-sale', 'gog/summer-sale', 'gog/black-friday',
      'ubisoft/winter-sale',
    ].map((slug) => '/sales/' + slug),
  ]
  const expectedPaths = [...englishPaths, ...englishPaths.map((route) => (route === '/' ? '/es' : '/es' + route))]

  assert.deepEqual(paths, expectedPaths)
  assert.equal(new Set(paths).size, expectedPaths.length)
})

test('robots allows the public site without masking retired routes', async () => {
  const source = await readFile(path.join(root, 'app/robots.ts'), 'utf8')
  const robotsModule = await import(
    toModuleUrl(transpileTypeScript(source, 'app/robots.ts'))
  )
  const robots = robotsModule.default()

  assert.equal(robots.rules.userAgent, '*')
  assert.equal(robots.rules.allow, '/')
  assert.equal('disallow' in robots.rules, false)
  assert.match(robots.sitemap, /\/sitemap\.xml$/)
})

test('four independent store profiles are static, reject unknown slugs, and contain campaign sections', async () => {
  const { storeProfileStaticParams } = await loadStores()
  const routeSource = await readFile(
    path.join(root, 'components/store-profile-page.tsx'),
    'utf8'
  )
  const heroSource = await readFile(
    path.join(root, 'components/store-profile-hero.tsx'),
    'utf8'
  )

  assert.deepEqual(
    storeProfileStaticParams.map(({ slug }) => slug),
    independentProfileSlugs
  )
  assert.doesNotMatch(routeSource, /export const dynamicParams = false/)
  assert.match(routeSource, /return storeProfileStaticParams/)
  assert.match(routeSource, /if \(!store \|\| !storeProfileStaticParams\.some\([\s\S]*?entry\.slug === slug\)\) notFound\(\)/)
  assert.match(routeSource, /<StoreProfileHero locale=\{locale\} store=\{store\}/)
  assert.match(heroSource, /<StoreIdentity store=\{store\}/)
  assert.match(heroSource, /Visit official store/)
  assert.match(routeSource, /<CampaignSections/)
})

test('Header and Explore by Platform use PC-first platform order', async () => {
  const home = await readFile(path.join(root, 'components/home-page.tsx'), 'utf8')
  const navigation = await readFile(
    path.join(root, 'components/site-navigation.tsx'),
    'utf8'
  )
  assert.match(
    navigation,
    /const navigation = \[\s*\{ href: '\/pc', label: 'PC' \},\s*\{ href: '\/playstation', label: 'PlayStation' \},\s*\{ href: '\/nintendo', label: 'Nintendo' \},\s*\{ href: '\/xbox', label: 'Xbox' \},\s*\{ href: '\/sales', label: 'Sales' \},\s*\]/
  )
  assert.match(
    home,
    /const platforms = \[\s*'pc',\s*'playstation',\s*'nintendo',\s*'xbox',\s*\]/
  )
})
test('home, platform, Sales, and shell protect the approved structure', async () => {
  const home = await readFile(path.join(root, 'components/home-page.tsx'), 'utf8')
  const platform = await readFile(
    path.join(root, 'components/platform-page.tsx'),
    'utf8'
  )
  const sales = await readFile(path.join(root, 'components/sales-page.tsx'), 'utf8')
  const browser = await readFile(
    path.join(root, 'components/sales-browser.tsx'),
    'utf8'
  )
  const sections = await readFile(
    path.join(root, 'components/campaign-sections.tsx'),
    'utf8'
  )
  const shell = await readFile(
    path.join(root, 'components/site-shell.tsx'),
    'utf8'
  )
  const navigation = await readFile(
    path.join(root, 'components/site-navigation.tsx'),
    'utf8'
  )

  assert.match(home, /betweenSections=\{platformsSection\}/)
  assert.ok(sections.indexOf('Live now') < sections.indexOf('{betweenSections}'))
  assert.ok(sections.indexOf('{betweenSections}') < sections.indexOf('Announced official campaigns'))
  assert.doesNotMatch(home, /HomeIntro/)
  assert.ok(platform.indexOf('Official Stores') < platform.indexOf('<CampaignSections'))
  assert.match(platform, /<SingleStoreSummary[\s\S]*?platform=\{platform\}[\s\S]*?name=\{name\}[\s\S]*?store=\{singleStore\}[\s\S]*?\/>/)
  assert.match(sales, /<SalesBrowser/)
  assert.match(browser, /<header[\s\S]*data-sales-header[\s\S]*<select/)
  assert.match(browser, /<span className="sr-only">\{t\(locale, "Filter by store"\)\}<\/span>/)
  assert.match(browser, /All official stores/)
  assert.ok(
    sections.indexOf('Live now') < sections.indexOf('Announced official campaigns')
  )
  assert.match(sections, /Sales updates are temporarily unavailable\./)
  assert.match(sections, /groups\.live\.map/)
  assert.match(sections, /campaigns=\{groups\.upcoming\}/)
  assert.doesNotMatch(sections, /dataUnavailable\s*\?\s*null\s*:/)
  assert.match(shell, /sticky top-0/)
  assert.match(shell, /<SiteNavigation locale=\{locale\} \/>/)
  assert.match(shell, /href=\{localizedHref\("\/", locale\)\}/)
  assert.match(shell, /href=\{localizedHref\("\/about", locale\)\}/)
  assert.match(shell, /A LoboVolk brand/)

  for (const destination of [
    '/playstation',
    '/pc',
    '/nintendo',
    '/xbox',
    '/sales',
  ]) {
    assert.match(navigation, new RegExp(`href: '${destination}'`))
  }

  assert.doesNotMatch(navigation, /href: '\/'/)
  assert.doesNotMatch(navigation, /href: '\/about'/)
  assert.match(navigation, /usePathname/)
  assert.match(
    navigation,
    /isCurrentRoute\(pathname, item\.href\)/
  )
  assert.match(navigation, /aria-current=\{active \? 'page' : undefined\}/)
  assert.match(navigation, /aria-expanded=\{menuOpen\}/)
  assert.match(navigation, /Mobile primary navigation/)
})

test('visual pass keeps Home public-facing and makes cards fully navigable', async () => {
  const home = await readFile(path.join(root, 'components/home-page.tsx'), 'utf8')
  const platformCard = await readFile(
    path.join(root, 'components/platform-card.tsx'),
    'utf8'
  )
  const campaignCard = await readFile(
    path.join(root, 'components/campaign-card.tsx'),
    'utf8'
  )
  const sections = await readFile(
    path.join(root, 'components/campaign-sections.tsx'),
    'utf8'
  )

  assert.doesNotMatch(home, /United States|US market scope/i)
  assert.match(home, /<CampaignSections[\s\S]*?homePreview/)
  assert.match(sections, /<UpcomingCampaignList/)
  assert.doesNotMatch(sections, /UpcomingRail|snap-mandatory/)
  assert.match(sections, /View all upcoming sales/)
  assert.match(sections, /#sales-upcoming-heading/)

  assert.equal((campaignCard.match(/<a\b/g) || []).length, 1)
  assert.ok(campaignCard.indexOf('<a\n') < campaignCard.indexOf('<StoreIdentity'))
  assert.ok(
    campaignCard.indexOf('</a>') > campaignCard.indexOf('View official sale')
  )
  assert.match(campaignCard, /target="_blank"/)
  assert.match(campaignCard, /rel="noopener noreferrer"/)
  assert.match(campaignCard, /focus-visible:outline/)

  assert.equal((platformCard.match(/<Link\b/g) || []).length, 1)
  assert.match(platformCard, /aria-label=\{t\(locale, "Explore/)
  assert.match(platformCard, /cursor-pointer/)
  assert.match(platformCard, /focus-visible:outline/)
})

test('active runtime has no legacy data, auth, catalog, or pricing consumers', async () => {
  const runtimeFiles = (
    await Promise.all(
      ['app', 'components', 'lib'].map((directory) =>
        collectSourceFiles(directory)
      )
    )
  ).flat()
  const retiredPatterns = [
    /@supabase\//i,
    /catalog_public_cache/i,
    /psdeals/i,
    /metacritic/i,
    /auth\/callback/i,
    /create(?:Browser|Server)SupabaseClient/i,
    /["']\/(?:login|profile|tracked|catalog)(?:["'/?]|$)/i,
  ]

  for (const file of runtimeFiles) {
    const source = await readFile(path.join(root, file), 'utf8')

    for (const pattern of retiredPatterns) {
      assert.doesNotMatch(source, pattern, file + ' contains ' + pattern)
    }
  }
})

test('Sales source boundary reads only the new public feed and has no manual registry', async () => {
  const source = await readFile(path.join(root, 'lib/sales-source.ts'), 'utf8')

  assert.match(source, /EMPTY_CAMPAIGN_FEED/)
  assert.match(source, /\/rest\/v1\/rpc\/read_sales_public_snapshot/)
  assert.match(source, /isEpicSnapshotMember/)
  assert.doesNotMatch(source, /\/rest\/v1\/sales_source_health/)
  assert.match(source, /NEXT_PUBLIC_SUPABASE_URL/)
  assert.match(source, /NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/)
  assert.match(source, /validateOfficialCampaigns/)
  assert.match(source, /functions\/v1\/campaign-monitoring/)
  assert.match(source, /sourceUnavailable/)
  assert.doesNotMatch(source, /@supabase\//i)
  assert.doesNotMatch(source, /campaigns?\s*=\s*\[\s*\{/i)
  assert.doesNotMatch(source, /curated|manual.*event|autumn/i)
})

test('repository guidance reflects closed authority and the completed legacy transition', async () => {
  const agents = await readFile(path.join(root, 'AGENTS.md'), 'utf8')
  const readme = await readFile(path.join(root, 'README.md'), 'utf8')
  const assetDoc = await readFile(
    path.join(root, 'docs/service-brand-assets.md'),
    'utf8'
  )

  assert.match(agents, /APPROVED Final Consolidation — 3 September 2026/)
  assert.match(agents, /P1–P11 are CLOSED/)
  assert.doesNotMatch(agents, /temporary protected exception/)
  assert.doesNotMatch(readme, /tracked \`sql\/\` directory/)
  assert.doesNotMatch(readme, /purely static|minimal, static/i)
  assert.match(readme, /campaign-monitoring/)

  for (const name of (await loadStores()).stores.map((store) => store.name)) {
    assert.match(assetDoc, new RegExp(name.replace(/[.*+?^$()|[\]\\]/g, '\\$&')))
  }
  assert.equal((assetDoc.match(/\| HISTORICAL — INACTIVE \|/g) || []).length, 10)
})
