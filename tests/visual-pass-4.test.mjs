import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { loadModule } from './helpers/load-module.mjs'
const { getCampaignCounter } = await loadModule('lib/campaign-timing.ts')

const root = process.cwd()

async function source(relativePath) {
  return readFile(path.join(root, relativePath), 'utf8')
}

test('Xbox campaign fallback and Rockstar Store use original identity panels', async () => {
  const artwork = await source('components/campaign-artwork.tsx')
  const storeLogo = await source('components/store-identity.tsx')

  assert.match(
    artwork,
    /store\.slug === 'microsoft-store'/
  )
  assert.match(
    artwork,
    /data-xbox-campaign-brand-fallback/
  )
  assert.match(
    artwork,
    /<StoreIdentity store=\{store\} variant="campaign" \/>/
  )

  assert.doesNotMatch(storeLogo, /data-rockstar-store-lockup|next\/image/)
})

test('exact datetime countdown covers second, minute, and hour rollovers', () => {
  const boundary = { precision: 'datetime', dateTime: '2026-08-27T13:00:00Z' }

  assert.equal(
    getCampaignCounter(boundary, 'live', 'end', new Date('2026-08-27T12:00:00Z')),
    'Ends in 1h 0m 0s'
  )
  assert.equal(
    getCampaignCounter(boundary, 'live', 'end', new Date('2026-08-27T12:00:01Z')),
    'Ends in 59m 59s'
  )
  assert.equal(
    getCampaignCounter(boundary, 'live', 'end', new Date('2026-08-27T12:59:59Z')),
    'Ends in 1s'
  )
  assert.equal(
    getCampaignCounter(boundary, 'live', 'end', new Date('2026-08-27T13:00:00Z')),
    null
  )
})

test('shared client clock updates once per second without freezing at build time', async () => {
  const clock = await source('lib/use-shared-second-clock.ts')
  const component = await source('components/campaign-timing.tsx')

  assert.match(clock, /useSyncExternalStore/)
  assert.match(clock, /const SECOND_MS = 1_000/)
  assert.equal((clock.match(/setInterval\(/g) || []).length, 1)
  assert.match(clock, /currentTime = Date\.now\(\)/)
  assert.match(clock, /getServerSnapshot[\s\S]*?return 0/)
  assert.match(component, /useSharedSecondClock\(\)/)
  assert.doesNotMatch(component, /new Date\(\)\s*\)/)
})

test('date-only remains calendar-only while source formatting excludes seconds', async () => {
  const dateOnly = { precision: 'date', date: '2026-09-01' }
  const counter = getCampaignCounter(
    dateOnly,
    'live',
    'end',
    new Date(2026, 7, 27, 23, 59, 58)
  )

  assert.equal(counter, '5 days left')
  assert.doesNotMatch(counter, /\d+[hms]\b|:/)
  const sales = await source('lib/date-format.ts')
  assert.match(sales, /minute: '2-digit'/)
  assert.doesNotMatch(sales, /second: '2-digit'/)
})

test('platform cards and Xbox identity remain visible alongside the intro', async () => {
  const platform = await source('components/platform-card.tsx')
  const stores = await source('lib/stores.ts')
  const hero = await source('components/home-intro.tsx')

  assert.doesNotMatch(platform, /Official stores/i)
  assert.match(platform, /<PCIdentity/)
  assert.match(platform, /eight PC game stores/)
  assert.match(stores, /name: 'Xbox Store'/)
  assert.doesNotMatch(`${hero}\n${platform}`, /United States|US market scope/i)
})
