import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModule } from './helpers/load-module.mjs'
import { STORE_SLUGS } from '../supabase/functions/campaign-monitoring/_shared/types.ts'

const row = (slug, flag, id = slug) => ({ campaign_key: `${id}-fixture`, store_slug: slug,
  source_uid: `https://example.com/${id}/sale`, source_url: `https://example.com/${slug}/sales`,
  official_url: `https://example.com/${id}/sale`, name: 'Official Sale', market: 'US', state: 'live',
  lifecycle_basis: 'official-source', starts_on: null, starts_at: null, ends_on: null, ends_at: null,
  artwork_url: null, epic_public_scan_generation: null, gog_publication_eligible: flag })
async function feed(campaigns) {
  const saved = {fetch: globalThis.fetch, url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY}
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://gog-snapshot.invalid'
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'public-fixture'
  globalThis.fetch = async input => {
    const url = String(input)
    if(url === 'https://gog-snapshot.invalid/rest/v1/rpc/read_sales_public_snapshot') return Response.json({ epic_public_scan_generation: null, campaigns })
    assert.equal(url, 'https://gog-snapshot.invalid/functions/v1/campaign-monitoring')
    return Response.json([]) // Fixture only, never an operational Edge invocation.
  }
  try {return await (await loadModule('lib/sales-source.ts')).loadSalesFeed()}
  finally {
    globalThis.fetch=saved.fetch
    if(saved.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL=saved.url
    if(saved.key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=saved.key
  }
}
test('public loader excludes suspended GOG before grouping/counts and preserves all published peers',async()=>{
  const retired=['ea-app','battle-net','rockstar-store']
  const others=STORE_SLUGS.filter(s=>s!=='gog'&&!retired.includes(s)).map(s=>row(s,null))
  const result=await feed([...others,...retired.map(s=>row(s,null)),row('gog',false,'hidden'),row('gog',true,'recovered')])
  assert.equal(result.sourceUnavailable,false)
  assert.deepEqual(result.campaigns.map(c=>c.id),[...others.map(c=>c.campaign_key),'recovered-fixture'])
  const {groupPublicCampaigns}=await loadModule('lib/public-sales-runtime.ts')
  const grouped=groupPublicCampaigns(result.campaigns,STORE_SLUGS.map(slug=>({slug,name:slug})),new Date('2026-11-14T12:00:00Z'))
  assert.equal(grouped.live.length,7)
  assert.equal(JSON.stringify(result.campaigns).includes('gog_publication'),false,'No internal evidence in public campaign props')
})
test('existing NULL/missing metadata preserves bootstrap; false does not become a fake expired campaign',async()=>{
  const result=await feed([row('gog',null,'bootstrap'),row('gog',undefined,'compatible'),row('gog',false,'hidden')])
  assert.deepEqual(result.campaigns.map(c=>c.id),['bootstrap-fixture','compatible-fixture'])
  assert.ok(result.campaigns.every(c=>c.lifecycle.status==='live'))
})
test('malformed GOG eligibility fails the source read explicitly',async()=>{
  const result=await feed([row('gog','false')])
  assert.equal(result.sourceUnavailable,true)
  assert.deepEqual(result.campaigns,[])
})
