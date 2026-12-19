import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, readdir } from 'node:fs/promises'
import vm from 'node:vm'
import { createElement } from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { loadModule } from './helpers/load-module.mjs'

const enCopy = 'Discover official game stores and find out which sales are live or coming next.'
const esCopy = 'Descubre tiendas oficiales de videojuegos y conoce qué campañas de ofertas están activas o próximas.'
const oldKey = 'Find official digital game stores and see which sale campaigns are live or coming next.'
const seo = await loadModule('lib/seo.ts')
const { dictionaries, t } = await loadModule('lib/i18n.ts')
const { HomeIntro } = await loadModule('components/home-intro.tsx')

// Render the real route and hero in memory. Omit the asynchronous Sales subtree:
// this identity test must neither call the backend nor generate Next type files.
async function renderHomeRoute(file) {
  const source = await readFile(file, 'utf8')
  const code = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  const dependencies = {
    'react/jsx-runtime': jsxRuntime,
    '@/components/home-page': { default: ({ locale }) => createElement(HomeIntro, { locale }) },
    '@/lib/seo': seo,
  }
  vm.runInNewContext(code, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`)
      return dependencies[name]
    },
  }, { filename: file })
  return { html: renderToStaticMarkup(createElement(exports.default)), metadata: exports.metadata }
}

test('English home renders exactly one safely serialized WebSite with only the approved fields', async () => {
  const { html } = await renderHomeRoute('app/page.tsx')
  const scripts = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
  assert.equal(scripts.length, 1)
  assert.deepEqual(JSON.parse(scripts[0][1]), {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'LoboDeals',
    alternateName: 'lobodeals.com',
    url: 'https://lobodeals.com/',
  })
  assert.doesNotMatch(scripts[0][1], /<|SearchAction|Organization|Brand|sameAs/)
})

test('Spanish home renders no English canonical identity declaration', async () => {
  const { html } = await renderHomeRoute('app/es/page.tsx')
  assert.doesNotMatch(html, /application\/ld\+json|schema\.org|WebSite/)
  assert.ok(html.includes(esCopy))
})

test('structured identity is owned only by the English root; sale events only by sale pages', async () => {
  const declarations = []
  const identity = []
  for (const directory of ['app', 'components', 'lib']) {
    for (const file of await readdir(directory, { recursive: true })) {
      if (!/\.[jt]sx?$/.test(file)) continue
      const path = `${directory}/${file}`.replaceAll('\\', '/')
      const source = await readFile(path, 'utf8')
      if (/application\/ld\+json|schema\.org|@context/.test(source)) declarations.push(path)
      if (/'@type': 'WebSite'/.test(source)) identity.push(path)
    }
  }
  assert.deepEqual(identity, ['app/page.tsx'])
  assert.deepEqual(declarations.sort(), ['app/page.tsx', 'components/sale-calendar-page.tsx', 'components/sale-series-page.tsx', 'lib/structured-data.ts'])
})

for (const [locale, copy, otherCopy] of [['en', enCopy, esCopy], ['es', esCopy, enCopy]]) {
  test(`${locale} hero renders the exact approved description once with the Sales-first H1`, () => {
    assert.equal(t(locale, enCopy), copy)
    assert.equal(Object.values(dictionaries[locale]).filter(value => value === copy).length, 1)
    assert.equal(Object.hasOwn(dictionaries[locale], oldKey), false)
    const html = renderToStaticMarkup(createElement(HomeIntro, { locale }))
    assert.equal(html.split(copy).length - 1, 1)
    assert.ok(!html.includes(otherCopy))
    assert.ok(!html.includes(oldKey))
    assert.ok(!html.includes('Encuentra tiendas digitales oficiales de videojuegos y descubre qué campañas de ofertas están activas o próximas.'))
    assert.ok(html.includes(t(locale, 'Official stores. Live sales.')))
    assert.equal((html.match(/<h1\b/g) || []).length, 1)
  })
}

test('home route metadata indexes both languages with their own canonical and hreflang pair', async () => {
  for (const [file, english] of [['app/page.tsx', true], ['app/es/page.tsx', false]]) {
    const { metadata } = await renderHomeRoute(file)
    assert.deepEqual(metadata.robots, { index: true, follow: true })
    assert.equal(metadata.alternates.canonical, english ? '/' : '/es')
    assert.deepEqual(metadata.alternates.languages, { en: '/', es: '/es', 'x-default': '/' })
    if (english) {
      assert.equal(new URL(metadata.alternates.canonical, 'https://lobodeals.com').href, 'https://lobodeals.com/')
      assert.equal(metadata.title.absolute, 'LoboDeals — Official Game Stores & Sales')
    }
  }
})
