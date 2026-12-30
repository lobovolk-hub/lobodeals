import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

const root = process.cwd()

async function source(relativePath) {
  return readFile(path.join(root, relativePath), 'utf8')
}

async function collectSourceFiles(relativeDirectory) {
  const directory = path.join(root, relativeDirectory)
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name)

    if (entry.isDirectory()) {
      files.push(...(await collectSourceFiles(relativePath)))
      continue
    }

    if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name)) {
      files.push(relativePath)
    }
  }

  return files
}

test('public product surfaces do not expose the internal market', async () => {
  const files = [
    ...(await collectSourceFiles('app')),
    ...(await collectSourceFiles('components')),
  ]

  const publicSource = (
    await Promise.all(files.map((file) => source(file)))
  ).join('\n')

  assert.doesNotMatch(
    publicSource,
    /\b(?:United States|USA|US market|U\.S\. market|tracked market)\b/i
  )

  const layout = await source('components/site-document.tsx')

  assert.doesNotMatch(layout, /locale:\s*'en_US'/)
})

test('client-facing Sales data uses explicit public projections', async () => {
  const salesModel = await source('lib/sales.ts')
  const publicRuntime = await source('lib/public-sales-runtime.ts')
  const sections = await source('components/campaign-sections.tsx')
  const browser = await source('components/sales-browser.tsx')
  const home = await source('components/home-page.tsx')
  const platform = await source('components/platform-page.tsx')
  const profile = await source('components/store-profile-page.tsx')
  const salesPage = await source('components/sales-page.tsx')

  assert.ok(
    salesModel.includes(
      "export type PublicOfficialCampaign = Omit<OfficialCampaign, 'market'>"
    )
  )
  assert.ok(
    salesModel.includes('export function projectPublicCampaigns')
  )
  assert.ok(
    salesModel.includes('export function projectCampaignStores')
  )
  assert.ok(
    salesModel.includes('export function groupPublicCampaigns')
  )

  assert.ok(
    publicRuntime.includes(
      'export function groupPublicCampaigns'
    )
  )
  assert.ok(
    publicRuntime.includes(
      'export function getNextExactBoundary'
    )
  )
  assert.ok(
    publicRuntime.includes(
      "export { formatBoundary as formatCompactCampaignBoundary }"
    )
  )
  assert.equal(
    publicRuntime.includes("from './stores'"),
    false
  )
  assert.equal(
    publicRuntime.includes('getStoreBySlug'),
    false
  )
  assert.equal(
    publicRuntime.includes('marketScope'),
    false
  )
  assert.equal(
    publicRuntime.includes('digitalScope'),
    false
  )

  assert.ok(
    sections.includes(
      'campaigns: readonly PublicOfficialCampaign[]'
    )
  )
  assert.ok(
    sections.includes('stores: readonly CampaignStore[]')
  )
  assert.ok(
    sections.includes(
      "from '@/lib/public-sales-runtime'"
    )
  )
  assert.ok(
    sections.includes('groupPublicCampaigns(')
  )
  assert.ok(
    sections.includes('    campaigns,')
  )
  assert.ok(
    sections.includes('    stores,')
  )

  assert.ok(
    home.includes(
      'projectPublicCampaigns(salesFeed.campaigns)'
    )
  )
  assert.ok(
    home.includes('projectCampaignStores(stores)')
  )

  assert.ok(
    platform.includes('projectPublicCampaigns(campaigns)')
  )
  assert.ok(
    platform.includes(
      'projectCampaignStores(platformStores)'
    )
  )

  assert.ok(
    profile.includes('projectPublicCampaigns(campaigns)')
  )
  assert.ok(
    profile.includes('projectCampaignStores([store])')
  )

  assert.ok(
    salesPage.includes(
      'projectPublicCampaigns(salesFeed.campaigns)'
    )
  )
  assert.ok(
    salesPage.includes('projectCampaignStores(stores)')
  )

  assert.equal(
    browser.includes("from '@/lib/stores'"),
    false
  )
  assert.ok(
    browser.includes(
      'campaigns: readonly PublicOfficialCampaign[]'
    )
  )
  assert.ok(
    browser.includes('stores: readonly CampaignStore[]')
  )
  assert.ok(
    browser.includes('stores={stores}')
  )
})

test('About explains the approved product boundary', async () => {
  const about = await source('components/about-page.tsx')

  assert.match(about, /Directory \+ Sales/)
  assert.match(about, /does not sell games/)
  assert.match(about, /does not track individual game prices/)
  assert.match(about, /compare prices/)
  assert.match(about, /guarantee the lowest price/)
  assert.match(about, /official store\s+sources/)
  assert.match(about, /monitoring every individual discount/)
  assert.match(about, /does not invent a time/)
  assert.match(about, /authorized affiliate link/)
  assert.match(
    about,
    /do not\s+affect which stores or sales are listed/
  )
  assert.match(about, /A LoboVolk brand/)
})

test('existing GTM integration remains conditional', async () => {
  const layout = await source('components/site-document.tsx')

  assert.match(layout, /NEXT_PUBLIC_GTM_ID/)
  assert.match(layout, /\^GTM-\[A-Z0-9\]\+\$/)
  assert.match(layout, /googletagmanager\.com\/gtm\.js/)
  assert.match(layout, /googletagmanager\.com\/ns\.html/)
  assert.match(layout, /dataLayer/)
})

test('one global client listener owns outbound analytics', async () => {
  const layout = await source('components/site-document.tsx')
  const analytics = await source(
    'components/outbound-analytics.tsx'
  )

  assert.match(layout, /<OutboundAnalytics \/>/)
  assert.match(analytics, /'use client'/)
  assert.match(analytics, /document\.addEventListener\('click'/)
  assert.match(analytics, /lobodeals_outbound_click/)
  assert.match(analytics, /window\.dataLayer/)
  assert.match(analytics, /outbound_type/)
  assert.match(analytics, /store_slug/)
  assert.match(analytics, /store_name/)
  assert.match(analytics, /sale_campaign_id/)
  assert.match(analytics, /sale_campaign_name/)
  assert.match(analytics, /link_mode/)

  assert.doesNotMatch(
    analytics,
    /email|user_id|userId|ip_address|latitude|longitude/i
  )

  assert.doesNotMatch(analytics, /\bcampaign_id\b/)
  assert.doesNotMatch(analytics, /\bcampaign_name\b/)
  assert.doesNotMatch(analytics, /dataset\.campaignId/)
  assert.doesNotMatch(analytics, /dataset\.campaignName/)
})

test('outbound payload explicitly includes campaign context or null', async () => {
  const analytics = await source('components/outbound-analytics.tsx')
  // Static source contract only; GTM sale-to-store behavior needs runtime verification.
  const pushes = [...analytics.matchAll(/window\.dataLayer\.push\(\{([\s\S]*?)\}\)/g)]

  assert.equal(pushes.length, 1)
  const payload = pushes[0][1]

  assert.match(payload, /event: 'lobodeals_outbound_click'/)
  assert.match(payload, /^\s*surface,/m)
  assert.match(payload, /outbound_type: outboundType/)
  assert.match(payload, /store_slug: storeSlug/)
  assert.match(payload, /store_name: storeName/)
  assert.match(payload, /link_mode: link\.dataset\.linkMode \|\| 'official'/)
  assert.match(payload, /^\s*sale_campaign_id: saleCampaignId,/m)
  assert.match(payload, /^\s*sale_campaign_name: saleCampaignName,/m)
  assert.doesNotMatch(payload, /\.\.\./)

  assert.match(
    analytics,
    /const saleCampaignId\s*=\s*outboundType === 'sale' \? link\.dataset\.saleCampaignId \|\| null : null/
  )
  assert.match(
    analytics,
    /const saleCampaignName\s*=\s*outboundType === 'sale' \? link\.dataset\.saleCampaignName \|\| null : null/
  )
})

test('sale outbound requires both campaign fields before dispatch', async () => {
  const analytics = await source('components/outbound-analytics.tsx')
  const guard = analytics.match(
    /if \(outboundType === 'sale' && \(!saleCampaignId \|\| !saleCampaignName\)\) return/
  )

  assert.ok(guard)
  assert.ok(guard.index < analytics.indexOf('window.dataLayer.push('))
})

test('campaign links preserve anchors and expose analytics metadata', async () => {
  const home = await source('components/home-page.tsx')
  const platform = await source('components/platform-page.tsx')
  const sales = await source('components/sales-browser.tsx')
  const profile = await source('components/store-profile-page.tsx')
  const card = await source('components/campaign-card.tsx')
  const list = await source(
    'components/upcoming-campaign-list.tsx'
  )

  assert.match(home, /analyticsSurface="home"/)
  assert.match(platform, /analyticsSurface="platform"/)
  assert.match(sales, /analyticsSurface="sales"/)
  assert.match(profile, /analyticsSurface="store_profile"/)

  assert.equal((card.match(/<a\b/g) || []).length, 1)
  assert.match(card, /data-lobodeals-outbound="true"/)
  assert.match(card, /data-analytics-surface=\{analyticsSurface\}/)
  assert.match(card, /data-outbound-type="sale"/)
  assert.match(card, /data-store-slug=\{store\.slug\}/)
  assert.match(card, /data-sale-campaign-id=\{campaign\.id\}/)
  assert.match(card, /data-sale-campaign-name=\{campaign\.name\}/)
  assert.match(card, /href=\{campaign\.officialUrl\}/)

  assert.equal((list.match(/<a\b/g) || []).length, 1)
  assert.match(list, /data-lobodeals-outbound="true"/)
  assert.match(list, /data-analytics-surface=\{analyticsSurface\}/)
  assert.match(list, /data-outbound-type="sale"/)
  assert.match(list, /data-sale-campaign-id=\{campaign\.id\}/)
  assert.match(list, /data-sale-campaign-name=\{campaign\.name\}/)
  assert.match(list, /href=\{campaign\.officialUrl\}/)
})

test('store CTAs preserve official destinations and analytics surfaces', async () => {
  const platform = await source(
    'components/single-store-summary.tsx'
  )
  const profile = await source(
    'components/store-profile-hero.tsx'
  )

  assert.equal((platform.match(/<a\b/g) || []).length, 1)
  assert.match(platform, /data-analytics-surface="platform"/)
  assert.match(platform, /data-outbound-type="store"/)
  assert.match(platform, /data-store-slug=\{store\.slug\}/)
  assert.match(platform, /href=\{store\.officialUrl\}/)

  assert.equal((profile.match(/<a\b/g) || []).length, 1)
  assert.match(profile, /data-analytics-surface="store_profile"/)
  assert.match(profile, /data-outbound-type="store"/)
  assert.match(profile, /data-store-slug=\{store\.slug\}/)
  assert.match(profile, /href=\{store\.officialUrl\}/)
})

test('internal USA-first backend contract remains intact', async () => {
  const sales = await source('lib/sales.ts')
  const stores = await source('lib/stores.ts')
  const persistence = await source(
    'supabase/functions/campaign-monitoring/_shared/persistence.ts'
  )

  assert.match(sales, /market: 'US'/)
  assert.match(stores, /United States/)
  assert.match(persistence, /market: 'US'/)
})
