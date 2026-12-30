import assert from 'node:assert/strict'
import test from 'node:test'
import { access, readFile, readdir } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModule } from './helpers/load-module.mjs'

const { StoreIdentity, PCIdentity } = await loadModule('components/store-identity.tsx')
const { PlatformCard } = await loadModule('components/platform-card.tsx')
const { CampaignArtwork } = await loadModule('components/campaign-artwork.tsx')
const { stores, getStoreBySlug } = await loadModule('lib/stores.ts')
const render = (component, props) => renderToStaticMarkup(createElement(component, props))
const names = ['PlayStation Store', 'Nintendo eShop', 'Xbox Store', 'Steam', 'Epic Games Store', 'GOG', 'Ubisoft Store']

const logoFiles = {
  'playstation-store': 'services/playstation-store/logo.png',
  'nintendo-eshop': 'services/nintendo-eshop/logo.png',
  'microsoft-store': 'platforms/xbox/logo.png',
  steam: 'services/steam/logo.png',
  'epic-games-store': 'services/epic-games-store/logo.png',
  gog: 'services/gog/logo.png',
  'ubisoft-store': 'services/ubisoft-store/logo.svg',
}
const logoTones = { 'epic-games-store': 'invert', gog: 'light', 'ubisoft-store': 'light' }

test('seven stores show their official logo, named by its alt text; mini stays text', () => {
  assert.deepEqual(stores.map(store => store.name), names)
  for (const store of stores) {
    assert.equal(Object.hasOwn(store, 'logo'), false)
    for (const variant of ['standard', 'platform', 'campaign', 'mini']) {
      const html = render(StoreIdentity, { store, variant })
      assert.ok(html.includes(`data-identity="${store.slug}"`))
      assert.ok(html.includes(`data-identity-variant="${variant}"`))
      assert.equal((html.match(/aria-hidden="true"/g) || []).length, variant === 'mini' ? 2 : 4)
      if (variant === 'mini') {
        assert.equal(html.replace(/<[^>]*>/g, '').trim(), store.name)
        assert.doesNotMatch(html, /<img/)
      } else {
        assert.equal((html.match(/<img\b/g) || []).length, 1)
        assert.ok(html.includes(`alt="${store.name}"`))
        assert.ok(html.includes(encodeURIComponent('/' + logoFiles[store.slug])) || html.includes('/' + logoFiles[store.slug]))
        assert.ok(html.includes(`data-logo-tone="${logoTones[store.slug] ?? 'native'}"`))
      }
    }
  }
})

test('unknown identity uses its supplied name and the neutral treatment', () => {
  const html = render(StoreIdentity, { store: { slug: 'unknown', name: 'Unknown Store' } })
  assert.match(html, />Unknown Store<\/span>/)
  assert.match(html, /--identity-accent:#aaa8a4/)
  assert.doesNotMatch(html, /Rockstar|verified|logo/i)
})

test('PC is a separate neutral platform in both languages, never Steam', async () => {
  assert.equal(getStoreBySlug('pc'), undefined)
  assert.equal(stores.length, 7)
  assert.match(render(PCIdentity, {}), /data-identity="pc"/)
  for (const locale of ['en', 'es']) {
    const html = render(PlatformCard, { platform: 'pc', locale })
    assert.match(html, /data-identity="pc"/)
    assert.doesNotMatch(html, /Steam|data-identity="steam"/)
    assert.ok(html.includes(`href="${locale === 'es' ? '/es' : ''}/pc"`))
  }
})

test('campaign fallback preserves names and uses original identities in EN and ES', () => {
  for (const locale of ['en', 'es']) for (const store of stores) {
    const html = render(CampaignArtwork, { locale, store, campaignName: 'Official Campaign', compact: false, state: 'live' })
    assert.match(html, /data-artwork-fallback/)
    assert.ok(html.includes(`data-identity="${store.slug}"`))
    assert.match(html, /Official Campaign/)
    // Only the decorative Xbox watermark carries a logo; other fallbacks stay text.
    if (store.slug === 'microsoft-store') assert.match(html, /data-xbox-campaign-brand-fallback[^]*<img/)
    else assert.doesNotMatch(html, /<img/)
  }
})

test('runtime has no retired logo renderer or retired store logos', async () => {
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true })
    return (await Promise.all(entries.map(entry => entry.isDirectory() ? walk(`${dir}/${entry.name}`) : `${dir}/${entry.name}`))).flat()
  }
  for (const file of (await Promise.all(['app', 'components', 'lib'].map(walk))).flat().filter(file => /\.(tsx?|css)$/.test(file))) {
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(source, /\/services\/(?:ea-app|battle-net|rockstar-store)\//, file)
    assert.doesNotMatch(source, /StoreLogo|no verified local logo|Steam, visual reference/, file)
  }
  const layout = await readFile('components/site-document.tsx', 'utf8')
  assert.match(layout, /identityRoboto = Roboto\(/)
  assert.match(layout, /weight: '900'/)
  const css = await readFile('app/globals.css', 'utf8')
  assert.match(css, /font-family: var\(--font-identity\), sans-serif/)
  assert.match(css, /body\s*\{[^}]*font-family: var\(--font-geist-sans\)/)
})

test('active store logos exist and retired store logos are absent', async () => {
  for (const store of stores) await access(`public/${logoFiles[store.slug]}`)
  for (const slug of ['ea-app', 'battle-net', 'rockstar-store']) {
    for (const extension of ['png', 'svg']) await assert.rejects(access(`public/services/${slug}/logo.${extension}`), { code: 'ENOENT' })
  }
})
