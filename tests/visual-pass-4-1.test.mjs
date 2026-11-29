import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

const root = process.cwd()

async function source(relativePath) {
  return readFile(path.join(root, relativePath), 'utf8')
}

test('character-art decision is documented and no page screenshot was imported', async () => {
  const hero = await source('components/home-intro.tsx')
  const docs = await source('docs/service-brand-assets.md')

  assert.match(docs, /Home character artwork review — 27 August 2026/)
  assert.match(docs, /No character or game background asset was added/)
  assert.match(docs, /did not establish a sufficiently clear reuse basis/)
  assert.match(docs, /no homepage, store-page,[\s\S]*product-page, social/)
  assert.doesNotMatch(hero, /https?:\/\//)
  assert.doesNotMatch(hero, /astro|kratos|gordon|mario|master chief|marcus/i)
})
