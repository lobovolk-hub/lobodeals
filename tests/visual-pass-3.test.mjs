import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

const root = process.cwd()

async function source(relativePath) {
  return readFile(path.join(root, relativePath), 'utf8')
}

test('Home introduction has the approved copy and leaves navigation in content sections', async () => {
  const intro = await source('components/home-intro.tsx')
  const home = await source('components/home-page.tsx')

  assert.match(intro, /Official stores. Live sales./)
  assert.match(home, /<HomeIntro locale=\{locale\} \/>/)
  assert.doesNotMatch(intro, /<Link|<button|useEffect|useState/)
  assert.doesNotMatch(home + intro, /United States|US market scope/i)
})

test('platform cards share one hierarchy and remove the redundant label', async () => {
  const platform = await source('components/platform-card.tsx')

  assert.doesNotMatch(platform, /Official stores/i)
  assert.ok(platform.indexOf('<h3') < platform.indexOf('<PlatformIdentity'))
  assert.ok(platform.indexOf('<PlatformIdentity') < platform.indexOf('presentation.description'))
  assert.ok(platform.indexOf('presentation.description') < platform.indexOf('View platform'))
  assert.match(platform, /platformStores\.length/)
  assert.match(platform, /<PCIdentity/)
  assert.match(platform, /eight PC game stores/)
})

test('Xbox Store keeps its canonical entity and former asset provenance', async () => {
  const stores = await source('lib/stores.ts')
  const docs = await source('docs/service-brand-assets.md')

  assert.match(stores, /slug: 'microsoft-store'/)
  assert.match(stores, /name: 'Xbox Store'/)
  assert.match(stores, /platforms: \['pc', 'xbox'\]/)
  assert.match(stores, /officialUrl: 'https:\/\/www\.xbox\.com\/en-US\/games'/)
  assert.match(docs, /canonical Xbox Store throughout the former gaming frontend/)
  await assert.rejects(
    access(path.join(root, 'public/services/microsoft-store/logo.png'))
  )
})

test('fallback artwork turns the existing campaign name into the visual subject', async () => {
  const artwork = await source('components/campaign-artwork.tsx')
  const card = await source('components/campaign-card.tsx')

  assert.match(artwork, /data-campaign-title-art/)
  assert.match(artwork, /\{campaignName\}/)
  assert.match(artwork, /Official sale campaign/)
  assert.match(artwork, /<StoreIdentity store=\{store\} variant="mini"/)
  assert.match(card, /state=\{state\}/)
  assert.doesNotMatch(
    artwork,
    /(?:campaignArtwork|artworkMap|manualArtwork|campaignNameMap)\s*=\s*[{[]/i
  )
})

test('Live energy and exact counters derive seconds without altering source precision', async () => {
  const card = await source('components/campaign-card.tsx')
  const timing = await source('lib/campaign-timing.ts')
  const css = await source('app/globals.css')

  assert.match(card, /live-indicator-dot/)
  assert.match(timing, /format\(`\$\{days\}d \$\{hours\}h \$\{minutes\}m \$\{seconds\}s`\)/)
  assert.match(timing, /SECOND_MS = 1_000/)
  assert.match(css, /@keyframes live-signal/)
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.live-indicator-dot[\s\S]*?animation: none/
  )
})

test('intro uses documented original identities and no campaign mappings', async () => {
  const hero = await source('components/home-intro.tsx')
  const docs = await source('docs/service-brand-assets.md')

  assert.match(docs, /original LoboDeals identity panels/)
  assert.match(docs, /PC is a platform, not a store/)
  assert.doesNotMatch(hero, /https?:\/\//)
  assert.doesNotMatch(hero, /unsplash|pexels|pixabay|imagegen|openai/i)
  assert.doesNotMatch(hero, /campaign.*(?:map|mapping)/i)
})
