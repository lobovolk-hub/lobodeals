import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModule } from './helpers/load-module.mjs'

const { PcStoreProfiles } = await loadModule('components/pc-store-profiles.tsx')
const destinations = [
  ['steam', 'Steam'], ['epic-games-store', 'Epic Games Store'], ['gog', 'GOG'],
  ['ea-app', 'EA app'], ['ubisoft-store', 'Ubisoft Store'], ['battle-net', 'Battle.net'],
  ['rockstar-store', 'Rockstar Store'],
]

test('the PC profile directory renders seven localized internal links without outbound analytics', () => {
  for (const [locale, prefix, heading] of [['en', '', 'PC store profiles'], ['es', '/es', 'Perfiles de tiendas de PC']]) {
    const html = renderToStaticMarkup(createElement(PcStoreProfiles, { locale }))
    assert.ok(html.includes(heading))
    const links = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
    assert.deepEqual(links.map(([, url, name]) => [url, name]),
      destinations.map(([slug, name]) => [prefix + '/services/' + slug, name]))
    assert.doesNotMatch(html, /data-lobodeals-outbound|data-analytics-surface|utm_/i)
    assert.match(html, /focus-visible:outline/)
  }
})
