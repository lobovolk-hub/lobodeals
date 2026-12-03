// Offline diagnostic only. No credentials, network, database writes or retries.
import { readFile, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { STORE_SLUGS } from '../supabase/functions/campaign-monitoring/_shared/types.ts'

const FOUR_HOURS = 4 * 60 * 60 * 1000
const prefix = 'campaign-monitoring.'
const instant = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? Date.parse(value) : NaN
const sameCycle = (value, cycle) => Number.isFinite(instant(value)) && instant(value) === cycle
const requestId = value => typeof value === 'string' && /^\d+$/.test(value) ? value : null
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : null } catch { return null } }
const iso = value => Number.isFinite(instant(value)) ? new Date(instant(value)).toISOString() : null
// ClickHouse exports timestamp in UTC without a suffix. Other inputs require one.
// Preserve up to nanoseconds: Date.parse alone truncates PostgreSQL microseconds.
const preciseInstant = (value, log = false) => {
  if (typeof value !== 'string') return null
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)?$/.exec(value)
  if (!m || !m[3] && !log) return null
  const wall = Date.parse(m[1] + 'Z')
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 19) !== m[1]) return null
  const base = Date.parse(m[1] + (m[3] ?? 'Z'))
  return Number.isFinite(base) ? BigInt(base) * 1000000n + BigInt((m[2] ?? '').padEnd(9, '0')) : null
}

// Input is the explicit projection documented in P1-RUNTIME-RELIABILITY.md.
// Missing/truncated logs never imply a successful run. Health is not a terminal.
export function reportCycle(cycleId, snapshot, logRows) {
  const cycle = instant(cycleId)
  const captured = instant(snapshot?.capturedAt)
  if (!Number.isFinite(cycle) || cycle % FOUR_HOURS !== 0 || !Number.isFinite(captured)) {
    throw new Error('Expected an exact four-hour UTC cycle and capturedAt with timezone')
  }
  if (![snapshot.health, snapshot.responses, snapshot.pendingRequestIds, logRows].every(Array.isArray)) {
    throw new Error('Expected health, responses, pendingRequestIds and log rows arrays')
  }
  const events = logRows.filter(row => ['postgres_logs', 'function_logs'].includes(row.source))
    .map(row => ({ ...parse(row.event_message), source: row.source, logTimestamp: row.timestamp }))
    .filter(e => sameCycle(e.cycleId, cycle))
  const dispatches = events.filter(e => e.source === 'postgres_logs' && e.event === prefix + 'dispatch-enqueued')
  const storeEvents = events.filter(e => e.source === 'function_logs' && e.mode === 'persist')
  const rows = STORE_SLUGS.map(storeSlug => {
    const ds = dispatches.filter(e => e.storeSlug === storeSlug)
    const id = ds.length === 1 ? requestId(ds[0].requestId) : null
    const responses = snapshot.responses.filter(r => id && requestId(r.id) === id)
    const pending = id !== null && snapshot.pendingRequestIds.includes(id)
    const es = storeEvents.filter(e => e.storeSlug === storeSlug)
    const terminals = es.filter(e => e.event === prefix + 'store-complete')
    const admitted = es.filter(e => e.event === prefix + 'store-admitted')
    const persistence = es.filter(e => e.event === prefix + 'persistence-complete')
    const hs = snapshot.health.filter(h => h.store_slug === storeSlug)
    const h = hs.length === 1 ? hs[0] : null
    const lastSuccess = instant(h?.last_succeeded_at)
    const lastClaim = instant(h?.monitor_last_cycle)
    const result = {
      storeSlug, requestId: id, dispatchCount: ds.length,
      httpStatus: responses.length === 1 ? responses[0].status_code : null,
      pending, admissionEvents: admitted.length, terminalEvents: terminals.length,
      persistenceEvents: persistence.length,
      lastSucceededAt: iso(h?.last_succeeded_at), lastClaimCycle: iso(h?.monitor_last_cycle),
      healthStatus: ['healthy', 'error', 'blocked'].includes(h?.status) ? h.status : 'unknown',
      healthConsecutiveFailures: Number.isSafeInteger(h?.consecutive_failures) && h.consecutive_failures >= 0
        ? h.consecutive_failures : null,
      healthLastErrorCode: /^[A-Z0-9_]{1,100}$/.test(h?.last_error_code ?? '') ? h.last_error_code : null,
      healthFreshness: !Number.isFinite(lastSuccess) ? 'UNKNOWN' : lastSuccess < cycle ? 'STALE'
        : lastSuccess >= cycle + FOUR_HOURS ? 'SUPERSEDED' : 'RECENT_NOT_PROOF',
      claimForCycleObserved: lastClaim === cycle,
      leaseActiveAtCapture: instant(h?.monitor_lease_until) > captured,
    }
    const finish = (status, reason, cycleCoverage = null) => ({ ...result, status, reason, cycleCoverage })
    if (captured < cycle) return finish('NOT_STARTED', 'FUTURE_CYCLE')
    if (ds.length !== 1 || !id || dispatches.filter(d => d.requestId === id).length !== 1) {
      return finish('UNKNOWN', 'MISSING_OR_AMBIGUOUS_DISPATCH')
    }
    if (responses.length > 1 || pending && responses.length) return finish('UNKNOWN', 'CONFLICTING_RESPONSE_EVIDENCE')
    if (!responses.length) {
      if (pending && !es.length && lastClaim !== cycle) return finish('NOT_STARTED', 'QUEUED_AT_CAPTURE')
      return finish('UNKNOWN', pending ? 'PENDING_WITH_EXECUTION_EVIDENCE' : 'RESPONSE_PENDING_MISSING_OR_EXPIRED')
    }
    const response = responses[0]
    const body = parse(response.content)
    if (response.status_code === 503 && body?.code === 'BOOT_ERROR') {
      if (es.length || lastClaim === cycle) return finish('UNKNOWN', 'BOOT_ERROR_WITH_EXECUTION_EVIDENCE')
      return finish('BOOT_ERROR', 'EXPLICIT_PLATFORM_RESPONSE_NO_EXECUTION_OBSERVED')
    }
    if (response.timed_out === true || response.status_code !== 200) return finish('HTTP_FAILURE', 'HTTP_OR_TRANSPORT_FAILURE_NO_RETRY_INFERENCE')
    if (response.timed_out !== false) return finish('UNKNOWN', 'MISSING_TRANSPORT_EVIDENCE')
    const outcome = body?.outcomes?.length === 1 ? body.outcomes[0] : null
    if (!sameCycle(body?.cycleId, cycle) || body?.mode !== 'persist' || body?.requestedStores !== 1 ||
        !outcome || outcome.storeSlug !== storeSlug || !sameCycle(outcome.cycleId, cycle) || !uuid(outcome.invocationId)) {
      return finish('UNKNOWN', 'INVALID_OR_UNCORRELATED_200_BODY')
    }
    const matching = e => e.invocationId === outcome.invocationId
    if (terminals.length !== 1 || !matching(terminals[0]) ||
        es.some(e => e.invocationId !== outcome.invocationId)) return finish('UNKNOWN', 'MISSING_OR_AMBIGUOUS_TERMINAL')
    const terminal = terminals[0]
    if (terminal.ok !== outcome.ok || terminal.persistenceStatus !== outcome.persistenceStatus ||
        terminal.campaignsEnded !== outcome.campaignsEnded) return finish('UNKNOWN', 'CONTRADICTORY_TERMINAL')
    const coverage = outcome.coverage ?? null
    if ((terminal.coverage ?? null) !== coverage ||
        ![null, 'partial', 'authoritative-complete-current-set'].includes(coverage)) {
      return finish('UNKNOWN', 'INVALID_OR_CONTRADICTORY_COVERAGE')
    }
    if (outcome.persistenceStatus === 'incomplete-or-unknown' || outcome.persistenceStatus === 'conflict') {
      return finish('PERSISTENCE_INCOMPLETE', 'EXPLICIT_UNCERTAIN_OR_CONFLICTED_PERSISTENCE')
    }
    if (outcome.ok === false) return finish('TERMINAL_FAILURE', 'EXPLICIT_STORE_FAILURE')
    if (outcome.ok !== true || outcome.persistenceStatus !== 'completed' || body.succeeded !== 1 || body.failed !== 0) {
      return finish('UNKNOWN', 'INVALID_SUCCESS_CONTRACT')
    }
    if (['campaignsDetected', 'campaignsUpserted', 'campaignsEnded'].some(key =>
      !Number.isSafeInteger(outcome[key]) || outcome[key] < 0 || terminal[key] !== outcome[key])) {
      return finish('UNKNOWN', 'INVALID_OR_CONTRADICTORY_COUNTS')
    }
    const completes = storeEvents.filter(e => e.event === prefix + 'complete' &&
      e.stores?.length === 1 && e.stores[0] === storeSlug)
    if (admitted.length !== 1 || !matching(admitted[0]) || persistence.length !== 1 ||
        !matching(persistence[0]) || persistence[0].persistenceStatus !== 'completed' ||
        completes.length !== 1 || completes[0].requestedStores !== 1 || completes[0].succeeded !== 1 || completes[0].failed !== 0) {
      return finish('UNKNOWN', 'INCOMPLETE_SUCCESS_EVIDENCE')
    }
    if (es.some(e => ['health-write-failed', 'admission-release-failed'].includes(e.event?.slice(prefix.length)))) {
      return finish('UNKNOWN', 'POST_PROCESSING_DIAGNOSTIC_REQUIRES_REVIEW')
    }
    const mismatches = ['campaignsUpserted', 'campaignsEnded'].filter(key =>
      persistence[0][key] !== outcome[key])
    if (mismatches.length) return finish('UNKNOWN', 'PERSISTENCE_COUNTER_MISMATCH:' + mismatches.join(','))
    const starts = es.filter(e => e.event === prefix + 'store-start')
    if (starts.length !== 1 || !matching(starts[0])) return finish('UNKNOWN', 'MISSING_OR_AMBIGUOUS_START')
    const times = {
      'dispatch.timestamp': preciseInstant(ds[0].logTimestamp, true),
      'response.created': preciseInstant(response.created),
      'response.startedAt': preciseInstant(body.startedAt),
      'response.finishedAt': preciseInstant(body.finishedAt),
      'start.timestamp': preciseInstant(starts[0].logTimestamp, true),
      'admission.timestamp': preciseInstant(admitted[0].logTimestamp, true),
      'persistence.timestamp': preciseInstant(persistence[0].logTimestamp, true),
      'terminal.timestamp': preciseInstant(terminal.logTimestamp, true),
      'complete.timestamp': preciseInstant(completes[0].logTimestamp, true),
      ...Object.fromEntries(es.map((e, index) => [`executionLog[${index}].timestamp`, preciseInstant(e.logTimestamp, true)])),
    }
    const missing = Object.keys(times).filter(key => times[key] === null)
    if (missing.length) return finish('UNKNOWN', 'MISSING_OR_INVALID_TIME:' + missing.join(','))
    const captureTime = preciseInstant(snapshot.capturedAt), cycleTime = preciseInstant(cycleId)
    if (captureTime === null || cycleTime === null) return finish('UNKNOWN', 'INVALID_CAPTURE_OR_CYCLE_TIME')
    // These are evidence bounds, not a cross-service ordering or latency assertion.
    const outside = Object.keys(times).filter(key => times[key] < cycleTime || times[key] > captureTime)
    if (outside.length) return finish('UNKNOWN', 'TIME_OUTSIDE_CYCLE_CAPTURE:' + outside.join(','))
    if (times['response.startedAt'] > times['response.finishedAt']) {
      return finish('UNKNOWN', 'REVERSED_RESPONSE_INTERVAL')
    }
    // Historical health may predate this cycle; a lease is a future deadline.
    // Neither licenses a historical success/claim dated after its own snapshot.
    for (const key of ['last_succeeded_at', 'monitor_last_cycle']) {
      const time = preciseInstant(h?.[key])
      if (time !== null && time > captureTime) return finish('UNKNOWN', 'HEALTH_TIME_AFTER_CAPTURE:' + key)
    }
    return finish('PASS', 'HTTP_TERMINAL_ADMISSION_AND_PERSISTENCE_CORRELATED', coverage)
  })
  const runtimeGate = dispatches.length === STORE_SLUGS.length && rows.every(r => r.status === 'PASS') ? 'PASS' : 'NOT_PASS'
  return { cycleId: new Date(cycle).toISOString(), capturedAt: snapshot.capturedAt,
    runtimeGate, productionGate: 'NOT_EVALUATED',
    commercialReview: 'REQUIRED_SEPARATELY_INCLUDING_END_EVIDENCE_AND_DUPLICATES', rows }
}

async function readJson(path) {
  if ((await stat(path)).size > 20 * 1024 * 1024) throw new Error('Evidence file exceeds 20 MiB')
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 5) throw new Error('Usage: node tools/campaign-cycle-report.mjs CYCLE snapshot.json logs.json')
    const report = reportCycle(process.argv[2], await readJson(process.argv[3]), await readJson(process.argv[4]))
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = report.runtimeGate === 'PASS' ? 0 : 2
  } catch {
    // Do not echo arbitrary evidence, paths or JSON parser fragments to logs.
    console.error('Invalid evidence or arguments. See P1-RUNTIME-RELIABILITY.md.')
    process.exitCode = 1
  }
}
