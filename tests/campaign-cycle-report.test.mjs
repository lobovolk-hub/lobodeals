import assert from 'node:assert/strict'
import test from 'node:test'
import { reportCycle } from '../tools/campaign-cycle-report.mjs'
import { STORE_SLUGS } from '../supabase/functions/campaign-monitoring/_shared/types.ts'

const cycle = '2026-10-26T16:00:00Z'
function fixture() {
  const snapshot = { capturedAt: '2026-10-26T16:03:00Z', responses: [], pendingRequestIds: [], health: [] }
  const logs = []
  const add = (source, event) => logs.push({ source, timestamp: '2026-10-26T16:00:02.000000', event_message: JSON.stringify(event) })
  STORE_SLUGS.forEach((storeSlug, index) => {
    const id = String(566 + index), invocationId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
    const ctx = { cycleId: cycle, storeSlug, invocationId, mode: 'persist' }
    add('postgres_logs', { event: 'campaign-monitoring.dispatch-enqueued', cycleId: cycle, storeSlug, requestId: id })
    const outcome = { ...ctx, ok: true, persistenceStatus: 'completed', campaignsDetected: 1, campaignsUpserted: 1, campaignsEnded: 0 }
    for (const event of ['store-start', 'store-admitted', 'persistence-start', 'persistence-complete', 'store-complete']) {
      add('function_logs', { ...outcome, event: 'campaign-monitoring.' + event })
    }
    const body = { cycleId: cycle, mode: 'persist', startedAt: '2026-10-26T16:00:01Z',
      finishedAt: '2026-10-26T16:00:03Z', requestedStores: 1, succeeded: 1, failed: 0, outcomes: [outcome] }
    add('function_logs', { ...body, outcomes: undefined, stores: [storeSlug], event: 'campaign-monitoring.complete' })
    snapshot.responses.push({ id, status_code: 200, timed_out: false, created: '2026-10-26T16:00:00.253816+00:00', content: JSON.stringify(body) })
    snapshot.health.push({ store_slug: storeSlug, status: 'healthy', monitor_last_cycle: cycle,
      last_succeeded_at: '2026-10-26T16:01:00Z', monitor_invocation: null, monitor_lease_until: null })
  })
  return { snapshot, logs }
}
const first = f => reportCycle(cycle, f.snapshot, f.logs).rows[0]
function clearExecution(f) {
  f.logs = f.logs.filter(row => { const e = JSON.parse(row.event_message); return row.source !== 'function_logs' ||
    e.storeSlug !== STORE_SLUGS[0] && !e.stores?.includes(STORE_SLUGS[0]) })
  Object.assign(f.snapshot.health[0], { monitor_last_cycle: '2026-10-26T04:00:00Z', last_succeeded_at: '2026-10-26T04:00:08Z' })
}
function editTerminal(f, fields) {
  const body = JSON.parse(f.snapshot.responses[0].content)
  Object.assign(body.outcomes[0], fields)
  if (fields.ok === false) { body.succeeded = 0; body.failed = 1 }
  f.snapshot.responses[0].content = JSON.stringify(body)
  f.logs = f.logs.map(row => { const e = JSON.parse(row.event_message); if (e.storeSlug === STORE_SLUGS[0] &&
    e.event === 'campaign-monitoring.store-complete') Object.assign(e, fields)
    return { ...row, event_message: JSON.stringify(e) } })
}

test('ten correlated stores pass runtime evidence but never certify the commercial/production gate', () => {
  const f = fixture(), before = JSON.stringify(f)
  const r = reportCycle(cycle, f.snapshot, f.logs)
  assert.equal(r.runtimeGate, 'PASS'); assert.equal(r.productionGate, 'NOT_EVALUATED')
  assert.equal(r.rows.length, 10); assert.equal(new Set(r.rows.map(x => x.storeSlug)).size, 10)
  assert.equal(JSON.stringify(f), before)
})
test('BOOT_ERROR plus stale healthy state reproduces the confirmed operational gap', () => {
  const f = fixture(); clearExecution(f)
  Object.assign(f.snapshot.responses[0], { status_code: 503, content: '{"code":"BOOT_ERROR"}' })
  const r = first(f)
  assert.equal(r.status, 'BOOT_ERROR'); assert.equal(r.healthStatus, 'healthy'); assert.equal(r.healthFreshness, 'STALE')
  assert.equal(reportCycle(cycle, f.snapshot, f.logs).rows.filter(x => x.status === 'PASS').length, 9)
})
test('v48 partial coverage can coexist with successful runtime and healthy source', () => {
  const f = fixture()
  editTerminal(f, { coverage: 'partial' })
  Object.assign(f.snapshot.health[0], { consecutive_failures: 0, last_error_code: null })
  const row = first(f)
  assert.equal(row.status, 'PASS')
  assert.equal(row.cycleCoverage, 'partial')
  assert.equal(row.healthStatus, 'healthy')
  assert.equal(row.healthConsecutiveFailures, 0)
})
test('coverage requires agreement across the correlated outcome and terminal', () => {
  const f = fixture()
  editTerminal(f, { coverage: 'authoritative-complete-current-set' })
  assert.equal(first(f).cycleCoverage, 'authoritative-complete-current-set')
  const body = JSON.parse(f.snapshot.responses[0].content)
  body.outcomes[0].coverage = 'partial'
  f.snapshot.responses[0].content = JSON.stringify(body)
  assert.equal(first(f).reason, 'INVALID_OR_CONTRADICTORY_COVERAGE')
  assert.equal(first(f).cycleCoverage, null)
})
test('source failure streak is reported as sampled health, without implying recovery or coverage', () => {
  const f = fixture()
  editTerminal(f, { ok: false })
  assert.equal(first(f).healthConsecutiveFailures, null)
  Object.assign(f.snapshot.health[0], {
    status: 'blocked', consecutive_failures: 101, last_error_code: 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE',
  })
  const row = first(f)
  assert.equal(row.status, 'TERMINAL_FAILURE')
  assert.equal(row.healthConsecutiveFailures, 101)
  assert.equal(row.healthLastErrorCode, 'OFFICIAL_CAMPAIGN_DISCOVERY_UNAVAILABLE')
  assert.equal(row.cycleCoverage, null)
})
test('a generic 503 or 546 cannot be classified as pre-admission BOOT_ERROR', () => {
  for (const status of [503, 546]) { const f = fixture(); f.snapshot.responses[0].status_code = status
    assert.equal(first(f).status, 'HTTP_FAILURE') }
})
test('timeout may follow committed writes and never implies safe retry', () => {
  const f = fixture(); f.snapshot.responses[0].timed_out = true
  assert.equal(first(f).status, 'HTTP_FAILURE'); assert.match(first(f).reason, /NO_RETRY/)
})
test('BOOT_ERROR conflicting with admitted execution is unknown', () => {
  const f = fixture(); Object.assign(f.snapshot.responses[0], { status_code: 503, content: '{"code":"BOOT_ERROR"}' })
  assert.equal(first(f).status, 'UNKNOWN')
})
test('queue still pending and no observed execution is NOT_STARTED, never PASS', () => {
  const f = fixture(); clearExecution(f); f.snapshot.responses.shift(); f.snapshot.pendingRequestIds.push('566')
  assert.equal(first(f).status, 'NOT_STARTED')
})
test('missing response is UNKNOWN both during processing and after the six-hour TTL', () => {
  for (const capturedAt of ['2026-10-26T16:00:05Z', '2026-10-27T00:00:00Z']) {
    const f = fixture(); f.snapshot.capturedAt = capturedAt; f.snapshot.responses.shift()
    assert.equal(first(f).status, 'UNKNOWN')
  }
})
test('HTTP 200 alone and healthy historical state cannot pass', () => {
  const f = fixture(); clearExecution(f); assert.equal(first(f).status, 'UNKNOWN')
})
test('explicit failure after admission is TERMINAL_FAILURE', () => {
  const f = fixture(); editTerminal(f, { ok: false, persistenceStatus: 'not-started' })
  assert.equal(first(f).status, 'TERMINAL_FAILURE')
})
test('uncertain persistence and publication conflicts remain PERSISTENCE_INCOMPLETE', () => {
  for (const persistenceStatus of ['incomplete-or-unknown', 'conflict']) {
    const f = fixture(); editTerminal(f, { ok: false, persistenceStatus })
    assert.equal(first(f).status, 'PERSISTENCE_INCOMPLETE')
  }
})
test('missing persistence log or admission log cannot pass', () => {
  for (const event of ['persistence-complete', 'store-admitted', 'complete']) {
    const f = fixture(); f.logs = f.logs.filter(row => JSON.parse(row.event_message).event !== 'campaign-monitoring.' + event)
    assert.equal(first(f).status, 'UNKNOWN')
  }
})
test('wrong cycle, store, invocation or malformed body prevents correlation', () => {
  for (const change of [b => b.cycleId = '2026-10-26T12:00:00Z', b => b.outcomes[0].storeSlug = 'gog',
    b => b.outcomes[0].invocationId = '00000000-0000-4000-8000-999999999999', b => b.mode = 'probe']) {
    const f = fixture(), body = JSON.parse(f.snapshot.responses[0].content); change(body)
    f.snapshot.responses[0].content = JSON.stringify(body); assert.equal(first(f).status, 'UNKNOWN')
  }
  const f = fixture(); f.snapshot.responses[0].content = 'not-json'; assert.equal(first(f).status, 'UNKNOWN')
})
test('duplicated dispatch, response, terminal or request ownership cannot pass', () => {
  for (const mutate of [f => f.logs.push(f.logs[0]), f => f.snapshot.responses.push(f.snapshot.responses[0]),
    f => f.logs.push(f.logs.find(r => JSON.parse(r.event_message).event === 'campaign-monitoring.store-complete')),
    f => f.logs.push({ source: 'postgres_logs', event_message: JSON.stringify({ event: 'campaign-monitoring.dispatch-enqueued',
      cycleId: cycle, storeSlug: 'gog', requestId: '566' }) })]) {
    const f = fixture(); mutate(f); assert.equal(first(f).status, 'UNKNOWN')
  }
})
test('contradictory terminal and response never pass', () => {
  const f = fixture(); const b = JSON.parse(f.snapshot.responses[0].content); b.outcomes[0].ok = false
  f.snapshot.responses[0].content = JSON.stringify(b); assert.equal(first(f).status, 'UNKNOWN')
})
test('released or superseded health does not erase historical correlated execution evidence', () => {
  const f = fixture(); f.snapshot.health[0].last_succeeded_at = '2026-10-26T20:00:10Z'
  f.snapshot.capturedAt = '2026-10-26T20:03:00Z'
  f.snapshot.health[0].monitor_last_cycle = '2026-10-26T20:00:00Z'
  assert.equal(first(f).status, 'PASS'); assert.equal(first(f).healthFreshness, 'SUPERSEDED')
})
test('health/admission write diagnostics block an otherwise successful runtime gate', () => {
  for (const name of ['health-write-failed', 'admission-release-failed']) {
    const f = fixture(), e = JSON.parse(f.logs[1].event_message); e.event = 'campaign-monitoring.' + name
    f.logs.push({ source: 'function_logs', event_message: JSON.stringify(e) }); assert.equal(first(f).status, 'UNKNOWN')
  }
})
test('future cycles and invalid slots cannot be counted as success', () => {
  const f = fixture(); f.snapshot.capturedAt = '2026-10-26T15:59:00Z'; assert.equal(first(f).status, 'NOT_STARTED')
  assert.throws(() => reportCycle('2026-10-26T16:01:00Z', f.snapshot, f.logs))
  assert.throws(() => reportCycle(cycle, { ...f.snapshot, responses: null }, f.logs))
})
test('request IDs retain bigint precision and output excludes source-controlled payloads', () => {
  const f = fixture(), id = '9223372036854775806'; const e = JSON.parse(f.logs[0].event_message)
  e.requestId = id; f.logs[0].event_message = JSON.stringify(e); f.snapshot.responses[0].id = id
  const b = JSON.parse(f.snapshot.responses[0].content); b.secret = 'must-not-appear'; b.outcomes[0].campaigns = ['must-not-appear']
  f.snapshot.responses[0].content = JSON.stringify(b)
  assert.equal(first(f).requestId, id); assert.equal(first(f).status, 'PASS')
  assert.doesNotMatch(JSON.stringify(reportCycle(cycle, f.snapshot, f.logs)), /must-not-appear/)
})

test('missing transport evidence and invalid persistence counters cannot pass', () => {
  const f = fixture(); delete f.snapshot.responses[0].timed_out
  assert.equal(first(f).status, 'UNKNOWN')
  for (const fields of [{ campaignsUpserted: -1 }, { campaignsDetected: null }, { campaignsEnded: 0.5 }]) {
    const f = fixture(); editTerminal(f, fields); assert.equal(first(f).status, 'UNKNOWN')
  }
})

function editEvent(f, name, mutate) {
  const row = f.logs.find(row => {
    const e = JSON.parse(row.event_message)
    return e.event === 'campaign-monitoring.' + name &&
      (e.storeSlug === STORE_SLUGS[0] || e.stores?.[0] === STORE_SLUGS[0])
  })
  const event = JSON.parse(row.event_message); mutate(event, row)
  row.event_message = JSON.stringify(event)
}
function editBody(f, mutate) {
  const b = JSON.parse(f.snapshot.responses[0].content); mutate(b)
  f.snapshot.responses[0].content = JSON.stringify(b)
}

for (const key of ['campaignsUpserted', 'campaignsEnded']) {
  test(`audit reproduction: contradictory persistence ${key} blocks PASS and names the field`, () => {
    const f = fixture(); editEvent(f, 'persistence-complete', e => { e[key] = 999 })
    assert.equal(first(f).status, 'UNKNOWN'); assert.match(first(f).reason, new RegExp(key))
    assert.equal(reportCycle(cycle, f.snapshot, f.logs).runtimeGate, 'NOT_PASS')
  })
}
test('coherent persisted counts pass without equating detected campaigns to persisted campaigns', () => {
  const f = fixture(); editTerminal(f, { campaignsDetected: 7, campaignsUpserted: 2, campaignsEnded: 3 })
  editEvent(f, 'persistence-complete', e => { e.campaignsUpserted = 2; e.campaignsEnded = 3; delete e.campaignsDetected })
  assert.equal(first(f).status, 'PASS')
})
test('missing or nonnumeric persistence counters remain insufficient evidence', () => {
  for (const key of ['campaignsUpserted', 'campaignsEnded']) for (const value of [undefined, null, '0', -1]) {
    const f = fixture(); editEvent(f, 'persistence-complete', e => { e[key] = value })
    assert.equal(first(f).status, 'UNKNOWN'); assert.match(first(f).reason, new RegExp(key))
  }
})
test('audit reproduction: capture at cycle start cannot contain later completed executions', () => {
  const f = fixture(); f.snapshot.capturedAt = cycle
  assert.equal(first(f).status, 'UNKNOWN'); assert.match(first(f).reason, /TIME_OUTSIDE_CYCLE_CAPTURE/)
  assert.equal(reportCycle(cycle, f.snapshot, f.logs).runtimeGate, 'NOT_PASS')
})
test('every indispensable log timestamp is required, valid and no later than capture', () => {
  for (const name of ['dispatch-enqueued', 'store-start', 'store-admitted', 'persistence-start', 'persistence-complete', 'store-complete', 'complete']) {
    for (const timestamp of [undefined, 'invalid', '2026-02-30T16:00:00Z', '2026-10-26T16:04:00Z']) {
      const f = fixture(); editEvent(f, name, (_e, row) => { row.timestamp = timestamp })
      assert.equal(first(f).status, 'UNKNOWN', `${name}: ${timestamp}`)
      assert.match(first(f).reason, /TIME/)
    }
  }
})
test('response creation and handler interval timestamps are required and bounded by capture', () => {
  for (const key of ['created', 'startedAt', 'finishedAt']) {
    for (const value of [undefined, 'invalid', '2026-10-26T16:04:00Z', '2026-10-26T16:00:01']) {
      const f = fixture()
      if (key === 'created') f.snapshot.responses[0].created = value
      else editBody(f, b => { b[key] = value })
      assert.equal(first(f).status, 'UNKNOWN', `${key}: ${value}`)
      assert.match(first(f).reason, /TIME/)
    }
  }
})
test('missing all execution timestamps cannot pass even with correlated identifiers', () => {
  const f = fixture(); f.logs.forEach(row => { delete row.timestamp })
  editBody(f, b => { delete b.startedAt; delete b.finishedAt })
  assert.equal(first(f).status, 'UNKNOWN')
})
test('handler finish cannot precede handler start', () => {
  const f = fixture(); editBody(f, b => { b.finishedAt = cycle })
  assert.equal(first(f).status, 'UNKNOWN'); assert.equal(first(f).reason, 'REVERSED_RESPONSE_INTERVAL')
})
test('legitimate after-commit and log delivery timing is not mistaken for a reversed execution', () => {
  const f = fixture()
  // pg_net created is a transaction timestamp, not HTTP completion.
  f.snapshot.responses[0].created = cycle
  editEvent(f, 'dispatch-enqueued', (_e, row) => { row.timestamp = '2026-10-26T16:00:00.500000' })
  // Logs may arrive out of order and after the handler finished.
  editEvent(f, 'persistence-complete', (_e, row) => { row.timestamp = '2026-10-26T16:00:05.000000' })
  f.logs.reverse()
  assert.equal(first(f).status, 'PASS')
})
test('UTC offsets and equal capture boundary are valid; submillisecond future evidence is not rounded away', () => {
  const f = fixture(); f.snapshot.capturedAt = '2026-10-26T11:00:03.000500-05:00'
  f.snapshot.health[0].last_succeeded_at = '2026-10-26T16:00:02Z'
  editEvent(f, 'store-complete', (_e, row) => { row.timestamp = '2026-10-26T16:00:03.000500' })
  assert.equal(first(f).status, 'PASS')
  editEvent(f, 'store-complete', (_e, row) => { row.timestamp = '2026-10-26T16:00:03.000501' })
  assert.equal(first(f).status, 'UNKNOWN'); assert.match(first(f).reason, /terminal.timestamp/)
})

test('historical health cannot come from the future, but an active lease deadline may', () => {
  for (const key of ['last_succeeded_at', 'monitor_last_cycle']) {
    const f = fixture(); f.snapshot.health[0][key] = '2026-10-26T20:00:00Z'
    assert.equal(first(f).status, 'UNKNOWN'); assert.match(first(f).reason, new RegExp(key))
  }
  const f = fixture(); f.snapshot.health[0].monitor_lease_until = '2026-10-26T16:10:00Z'
  assert.equal(first(f).status, 'PASS'); assert.equal(first(f).leaseActiveAtCapture, true)
})
