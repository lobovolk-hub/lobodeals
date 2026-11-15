// Local PostgreSQL/WASM integration. No application credentials or network.
// LOBO_QA_PGLITE_MODULE must point to an external, installed PGlite module.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { STORE_SLUGS } from '../supabase/functions/campaign-monitoring/_shared/types.ts'
const { PGlite } = await import(pathToFileURL(process.env.LOBO_QA_PGLITE_MODULE).href)
const db = new PGlite()
await db.exec('create role anon; create role authenticated; create role service_role bypassrls;')
const sql = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8')
for (const name of ['20260826034405_create_sales_backend.sql','20260827040859_campaign_artwork.sql',
  '20261007223743_epic_public_snapshot.sql','20261012185056_sales_operational_visibility.sql']) await db.exec(await sql(name))
const url = edition => `https://www.gog.com/promo/${edition}_weekly_deals`
const key = (store, uid) => `${store}-${createHash('sha256').update(`${store}\0${uid}`).digest('hex').slice(0,24)}`
const tabs = 'https://www.gog.com/en/now_on_sale?countryCode=US&locale=en-US&currencyCode=USD'
const editions = ['20261020','20261105','20261112']
async function seed(store, uid, name = 'Weekly Deals') {
  await db.query(`insert into public.sales_campaigns
    (campaign_key,store_slug,source_uid,name,state,lifecycle_basis,official_url,source_url,first_seen_at,last_confirmed_at,artwork_url)
    values($1,$2,$3,$4,'live','official-source',$3,$5,'2026-10-01','2026-11-01','https://images.gog-statics.com/retained.jpg')`,
  [key(store,uid),store,uid,name,store === 'gog' ? tabs : uid])
}
for (const edition of editions) await seed('gog',url(edition))
await db.query("update public.sales_campaigns set starts_on='2026-11-01',ends_on='2026-12-01' where source_uid=$1",[url(editions[0])])
await db.query("update public.sales_campaigns set ends_at='2026-12-01T17:00:00Z' where source_uid=$1",[url(editions[1])])
for (const store of STORE_SLUGS.filter(s => s !== 'gog')) await seed(store,`https://example.com/${store}/sale`,'Other Sale')
const rows = async () => (await db.query('select * from public.sales_campaigns order by campaign_key')).rows
const original = await rows()
await db.exec(await sql('20261115174916_gog_publication_verification.sql'))
const publicIds = async role => {
  await db.exec(`set role ${role}`)
  try {
    const direct = (await db.query('select campaign_key from public.sales_campaigns order by campaign_key')).rows.map(r => r.campaign_key)
    const snap = (await db.query('select public.read_sales_public_snapshot() value')).rows[0].value
    assert.deepEqual(snap.campaigns.map(c => c.campaign_key), direct)
    return direct
  } finally { await db.exec('reset role') }
}
const reserve = async () => (await db.query("select public.reserve_sales_visibility_scan('gog') value")).rows[0].value
const finalize = async (reservation, checks, campaigns = [], ends = [], store = 'gog') => (await db.query(
  'select public.finalize_gog_publication_scan($1,$2,$3,$4::jsonb,$5::text[],$6::jsonb,$7::timestamptz) value',
  [store,reservation.generation,reservation.base_pointer,JSON.stringify(campaigns),ends,JSON.stringify(checks),'2026-11-15T00:00:00Z'])).rows[0].value
const check = (edition, action = 'suspend', reason = 'us-soft-404') => ({ sourceUid:url(edition),officialUrl:url(edition),
  finalUrl:url(edition),discovery:'tab',action,reason })

const saved = { fetch:globalThis.fetch, Deno:globalThis.Deno }
globalThis.Deno = { env:{ get:k => ({ SUPABASE_URL:'https://monitor.invalid',SUPABASE_SERVICE_ROLE_KEY:'local-test-only' })[k] }, serve:()=>{} }
const { runStore } = await import('../supabase/functions/campaign-monitoring/index.ts')
const missing = country => `<title>GOG.COM</title><app-root ng-server-context="ssr"><page-not-found></page-not-found></app-root>
  <script id="gogcom-store-state">${JSON.stringify({consulConfig:{},pageMetadata:{country,locale:'en-US',currency:'USD'}})}</script>`
const live = '<h1>Weekly Deals</h1><hero></hero>'
async function cycle({listed=[editions[2]],pages={},rootFailure=false,mode='persist',lostResponse=false}={}) {
  const calls=[];let lost=false
  globalThis.fetch=async (input,init={})=>{
    const u=String(input);calls.push({u,method:init.method??'GET'})
    if(u.startsWith('https://www.gog.com/')) {
      if(u===tabs) return Response.json({tabs:listed.map(e=>({title:'Weekly Deals',bigThingy:{url:url(e)}}))})
      if(u==='https://www.gog.com/en/') return new Response(rootFailure?'Unavailable':'<script id="gogcom-store-state">{}</script><promo-banner-section></promo-banner-section>',{status:rootFailure?503:200})
      if(u.endsWith('/frontpage/rss')) return new Response('<rss><channel><title>GOG.com News</title></channel></rss>')
      assert.ok([...editions,'20261119'].some(e=>url(e)===u),'No catalog traversal')
      const spec=pages[u]??{html:live}
      const response=new Response(spec.html??'',{status:spec.status??200})
      Object.defineProperty(response,'url',{value:spec.final??u})
      return response
    }
    assert.ok(u.startsWith('https://monitor.invalid/rest/v1/'),'All HTTP is mocked')
    const body=init.body?JSON.parse(init.body):null
    if(u.endsWith('/rpc/reserve_sales_visibility_scan')) return Response.json(await reserve())
    if(u.endsWith('/rpc/finalize_gog_publication_scan')) {
      const result=await finalize({generation:body.p_generation,base_pointer:body.p_base_pointer},body.p_checks,body.p_campaigns,body.p_end_keys,body.p_store_slug)
      if(lostResponse&&!lost){lost=true;return new Response('',{status:502})}
      return Response.json(result)
    }
    if(u.includes('/sales_campaigns?')&&init.method==='GET') return Response.json((await rows()).filter(r=>r.store_slug==='gog'&&r.state!=='ended'))
    if(u.includes('/sales_source_health')) {
      if(init.method==='GET') return Response.json([{consecutive_failures:0}])
      assert.equal(body.store_slug,'gog')
      await db.query("update public.sales_source_health set status=$1 where store_slug='gog'",[body.status])
      return Response.json(null)
    }
    throw Error('Unexpected persistence request')
  }
  const outcome=await runStore('gog',mode,new Date('2026-11-14T23:00:00Z'))
  return {outcome,calls}
}
try {
  await test('additive migration preserves every existing row and NULL visibility bootstrap',async()=>{
    const migrated=await rows()
    for(const row of migrated){const {gog_publication_eligible,gog_publication_checked_at,gog_publication_evidence,...rest}=row
      assert.deepEqual(rest,original.find(r=>r.campaign_key===row.campaign_key))
      assert.equal(gog_publication_eligible,null);assert.equal(gog_publication_checked_at,null);assert.equal(gog_publication_evidence,null)
    }
    assert.equal((await publicIds('anon')).length,12)
  })
  await test('real adapter → monitor → SQL suspends old Weekly editions, preserves data and filters RPC/RLS',async()=>{
    const {outcome,calls}=await cycle({listed:editions,pages:Object.fromEntries(editions.slice(0,2).map(e=>[url(e),{html:missing('US')}]))})
    assert.equal(outcome.ok,true);assert.equal(outcome.campaignsUpserted,1);assert.equal(outcome.campaignsEnded,0);assert.equal(outcome.campaignsHidden,2)
    assert.equal(calls.filter(c=>c.u===url(editions[0])).length,1)
    for(const row of (await rows()).filter(r=>r.store_slug==='gog'&&r.source_uid!==url(editions[2]))) {
      const previous=original.find(r=>r.campaign_key===row.campaign_key)
      for(const field of ['name','state','source_uid','official_url','starts_on','starts_at','ends_on','ends_at','first_seen_at','last_confirmed_at','updated_at','artwork_url']) assert.deepEqual(row[field],previous[field],field)
      assert.equal(row.gog_publication_eligible,false);assert.equal(row.gog_publication_evidence.reason,'us-soft-404')
    }
    for(const role of ['anon','authenticated']) assert.equal((await publicIds(role)).length,10)
  })
  await test('failed source and probe cannot mutate campaigns or visibility pointer',async()=>{
    const before=await rows();const pointer=(await db.query("select visibility_scan_pointer from public.sales_source_health where store_slug='gog'")).rows
    assert.equal((await cycle({rootFailure:true})).outcome.ok,false)
    assert.deepEqual(await rows(),before)
    const probe=await cycle({mode:'probe'});assert.equal(probe.outcome.ok,true)
    assert.ok(probe.calls.every(c=>c.method==='GET'))
    assert.deepEqual(await rows(),before)
    assert.deepEqual((await db.query("select visibility_scan_pointer from public.sales_source_health where store_slug='gog'")).rows,pointer)
  })
  await test('partial absence, foreign soft-404 and HTTP errors preserve prior eligibility; retry is idempotent',async()=>{
    const {outcome}=await cycle({lostResponse:true,pages:{[url(editions[0])]:{status:404},[url(editions[1])]:{html:missing('PE')}}})
    assert.equal(outcome.ok,true)
    assert.equal((await publicIds('anon')).length,10)
    assert.equal((await rows()).find(r=>r.source_uid===url(editions[0])).gog_publication_evidence.reason,'destination-unverified')
  })
  await test('fresh positive recovery reuses identity and preserves first-seen/artwork',async()=>{
    const {outcome}=await cycle({listed:[editions[0],editions[2]]})
    assert.equal(outcome.ok,true)
    assert.equal((await publicIds('anon')).length,11)
    const row=(await rows()).find(r=>r.source_uid===url(editions[0]))
    assert.equal(row.gog_publication_eligible,true)
    assert.deepEqual(row.first_seen_at,original.find(r=>r.campaign_key===row.campaign_key).first_seen_at)
    assert.equal(row.artwork_url,'https://images.gog-statics.com/retained.jpg')
  })
  await test('new Weekly edition and incompatible redirect are independent; all nine peers are byte-equivalent',async()=>{
    const {outcome}=await cycle({listed:['20261119'],pages:{[url(editions[0])]:{html:live,final:'https://www.gog.com/en/'}}})
    assert.equal(outcome.ok,true)
    assert.equal((await rows()).filter(r=>r.store_slug==='gog').length,4)
    assert.equal((await rows()).find(r=>r.source_uid===url(editions[0])).gog_publication_eligible,false)
    for(const peer of (await rows()).filter(r=>r.store_slug!=='gog')) {
      const {gog_publication_eligible,gog_publication_checked_at,gog_publication_evidence,...rest}=peer
      assert.deepEqual(rest,original.find(r=>r.campaign_key===peer.campaign_key))
      assert.deepEqual([gog_publication_eligible,gog_publication_checked_at,gog_publication_evidence],[null,null,null])
    }
  })
  await test('stale and conflicting generations cannot overwrite newer eligibility',async()=>{
    const a=await reserve(),b=await reserve();assert.equal((await finalize(b,[])).status,'published')
    const before=await rows()
    assert.equal((await finalize(b,[check(editions[2])])).status,'already-published')
    assert.deepEqual(await rows(),before,'Replay cannot change its payload to hide a campaign')
    assert.equal((await finalize(a,[check(editions[2])])).status,'obsolete');assert.deepEqual(await rows(),before)
    const c=await reserve(),d=await reserve();await finalize(c,[])
    assert.equal((await finalize(d,[check(editions[2])])).status,'baseline-conflict')
    assert.deepEqual(await rows(),before)
  })
  await test('invalid evidence rolls back BOTH campaign writes and pointer; GOG RPC rejects other stores',async()=>{
    const r=await reserve(),before=await rows()
    const active=before.find(row=>row.source_uid===url(editions[2]))
    const malformed=[{...check(editions[2]),action:'publish',reason:'verified'},{...check(editions[2])}]
    await assert.rejects(finalize(r,malformed,[{...active,name:'MUST ROLL BACK'}]),/Duplicate/)
    assert.deepEqual(await rows(),before)
    await assert.rejects(finalize(r,[{...check(editions[2]),reason:null}]),/Invalid GOG/)
    await assert.rejects(finalize(r,[check('unknown')]),/Unknown/)
    await assert.rejects(finalize(r,[],[],[],'steam'),/scope/)
    await assert.rejects(finalize(r,[],[{...active,name:'MUST ROLL BACK'}]),/lacks positive/)
    assert.deepEqual(await rows(),before)
    assert.equal((await finalize(r,[])).status,'published','Failed transactions did not consume pointer')
  })
  await test('only service_role can invoke new writer; existing store RPCs and RLS remain effective',async()=>{
    for(const role of ['anon','authenticated']) {
      assert.equal((await db.query("select has_function_privilege($1,'public.finalize_gog_publication_scan(text,text,text,jsonb,text[],jsonb,timestamptz)','execute') allowed",[role])).rows[0].allowed,false)
      await db.exec(`set role ${role}`)
      try {await assert.rejects(db.query('update public.sales_campaigns set gog_publication_eligible=true'),/permission denied/)} finally {await db.exec('reset role')}
    }
    await db.exec('set role service_role')
    try {
      const r=await reserve();assert.equal((await finalize(r,[])).status,'published')
      assert.equal((await db.query('select count(*)::int n from public.sales_campaigns')).rows[0].n,13)
      const ps=(await db.query("select public.reserve_sales_visibility_scan('playstation-store') value")).rows[0].value
      const result=await db.query("select public.finalize_sales_visibility_scan('playstation-store',$1,$2,'[]',array[]::text[],array[]::text[],now()) value",[ps.generation,ps.base_pointer])
      assert.equal(result.rows[0].value.status,'published')
      assert.ok((await db.query('select public.reserve_epic_public_scan() value')).rows[0].value.generation)
    } finally {await db.exec('reset role')}
  })
} finally {globalThis.fetch=saved.fetch;globalThis.Deno=saved.Deno;await db.close()}
