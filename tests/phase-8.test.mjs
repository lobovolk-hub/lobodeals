import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModule } from './helpers/load-module.mjs'

import { getStoreCreatorCode } from '../lib/monetization.ts'
import { stores } from '../lib/stores.ts'

const root = process.cwd()

async function source(relativePath) {
  return readFile(path.join(root, relativePath), 'utf8')
}

test('Epic and EA are the only stores with approved creator codes', () => {
  for (const slug of ['epic-games-store', 'ea-app']) {
    assert.deepEqual(getStoreCreatorCode(slug), {
      code: 'LOBOVOLK',
      disclosure:
        'LoboDeals may earn from eligible purchases made with this code.',
    })
  }

  for (const store of stores) {
    if (['epic-games-store', 'ea-app'].includes(store.slug)) continue
    assert.equal(getStoreCreatorCode(store.slug), null, store.slug)
  }
})

test('creator codes are discreetly limited to store profiles', async () => {
  const hero = await source('components/store-profile-hero.tsx')
  const platform = await source('components/single-store-summary.tsx')
  const campaignCard = await source('components/campaign-card.tsx')
  const upcoming = await source('components/upcoming-campaign-list.tsx')
  const sales = await source('components/sales-browser.tsx')
  const home = await source('components/home-page.tsx')
  const pc = await source('components/platform-page.tsx')
  const storeCard = await source('components/store-card.tsx')

  assert.match(hero, /getStoreCreatorCode/)
  assert.match(hero, /data-store-creator-code/)
  assert.match(hero, /Creator code:/)
  assert.match(hero, /creatorCode\.code/)
  assert.match(hero, /t\(locale, 'LoboDeals may earn from eligible purchases made with this code\.'\)/)

  for (const publicSurface of [platform, campaignCard, upcoming, sales, home, pc, storeCard]) {
    assert.doesNotMatch(publicSurface, /LOBOVOLK|getStoreCreatorCode|data-store-creator-code/)
  }
})

for (const [locale, label, disclosure] of [
  ['en', 'Creator code:', 'LoboDeals may earn from eligible purchases made with this code.'],
  ['es', 'Código de creador:', 'LoboDeals puede recibir una comisión por compras elegibles realizadas con este código.'],
]) {
  test(`${locale} profiles render approved codes with unchanged official destinations`, async () => {
    const { StoreProfileHero } = await loadModule('components/store-profile-hero.tsx')
    for (const store of stores) {
      const html = renderToStaticMarkup(createElement(StoreProfileHero, { locale, store }))
      const codeBlocks = [...html.matchAll(/<p\b[^>]*data-store-creator-code[^>]*>([\s\S]*?)<\/p>/g)]
      if (!['epic-games-store', 'ea-app'].includes(store.slug)) {
        assert.equal(codeBlocks.length, 0, store.slug)
        continue
      }
      assert.equal(codeBlocks.length, 1, store.slug)
      assert.equal(codeBlocks[0][1].replace(/<[^>]+>/g, ''), `${label} LOBOVOLK · ${disclosure}`)
      assert.doesNotMatch(codeBlocks[0][0], /<a\b|<button\b|data-lobodeals-outbound/)
      const outbound = [...html.matchAll(/<a\b[^>]*data-lobodeals-outbound="true"[^>]*>/g)]
      assert.equal(outbound.length, 1)
      assert.ok(outbound[0][0].includes(`href="${store.officialUrl}"`))
      if (store.slug === 'ea-app') assert.equal(store.officialUrl, 'https://www.ea.com/games/library/pc-games')
      for (const attribute of ['data-analytics-surface="store_profile"', 'data-outbound-type="store"', `data-store-slug="${store.slug}"`, `data-store-name="${store.name}"`, 'data-link-mode="official"', 'rel="noopener noreferrer"']) {
        assert.ok(outbound[0][0].includes(attribute), attribute)
      }
      assert.ok(html.indexOf('</a>', outbound[0].index) < codeBlocks[0].index)
    }
  })

  test(`${locale} EA Directory card and Sales filter do not display creator codes`, async () => {
    const { StoreCard } = await loadModule('components/store-card.tsx')
    const { SalesBrowser } = await loadModule('components/sales-browser.tsx')
    const store = stores.find((item) => item.slug === 'ea-app')
    const card = renderToStaticMarkup(createElement(StoreCard, { locale, store }))
    assert.ok(card.includes(`href="${locale === 'es' ? '/es' : ''}/services/ea-app"`))
    const sales = renderToStaticMarkup(createElement(SalesBrowser, {
      locale, initialTime: Date.parse('2026-11-29T04:00:00Z'),
      stores, campaigns: [], availability: [], sourceUnavailable: false,
    }))
    assert.ok(sales.includes('<option value="ea-app">EA app</option>'))
    for (const html of [card, sales]) {
      assert.doesNotMatch(html, /LOBOVOLK|data-store-creator-code|Creator code:|Código de creador:/)
    }
  })
}

test('About renders the exact approved commercial disclosure in each language', async () => {
  const { default: About } = await loadModule('components/about-page.tsx')
  const disclosures = {
    en: 'If LoboDeals uses an eligible authorized affiliate link or creator code, that relationship will be disclosed. Commercial relationships do not affect which stores or sales are listed.',
    es: 'Si LoboDeals utiliza un enlace de afiliado autorizado elegible o un código de creador, esa relación será informada. Las relaciones comerciales no afectan qué tiendas u ofertas aparecen en LoboDeals.',
  }
  for (const [locale, disclosure] of Object.entries(disclosures)) {
    const html = renderToStaticMarkup(createElement(About, { locale }))
    const paragraphs = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((match) => match[1])
    assert.equal(paragraphs.filter((text) => text === disclosure).length, 1, locale)
  }
})

test('creator-code monetization preserves the official outbound contract', async () => {
  const hero = await source('components/store-profile-hero.tsx')

  assert.match(hero, /href=\{store\.officialUrl\}/)
  assert.match(hero, /data-lobodeals-outbound="true"/)
  assert.match(hero, /data-analytics-surface="store_profile"/)
  assert.match(hero, /data-outbound-type="store"/)
  assert.match(hero, /data-link-mode="official"/)
  assert.match(hero, /rel="noopener noreferrer"/)
  assert.match(hero, /Visit official store/)
})

test('creator-code monetization stays out of Directory, Sales, and backend models', async () => {
  const storesSource = await source('lib/stores.ts')
  const salesSource = await source('lib/sales.ts')
  const monitor = await source('supabase/functions/campaign-monitoring/index.ts')

  for (const modelSource of [storesSource, salesSource, monitor]) {
    assert.doesNotMatch(
      modelSource,
      /LOBOVOLK|creatorCode|creator_code|affiliateUrl|affiliate_url/
    )
  }
})
