import { adapters } from './adapters/index.ts'
import {
  AdapterError,
  SOURCE_URLS,
  STORE_SLUGS,
  type DetectedCampaign,
  type AdapterDiagnostic,
  type AdapterResult,
  type KnownCampaign,
  type SourceCoverage,
  type StoreSlug,
} from './_shared/types.ts'
import {
  campaignKeysToEnd,
  type ActiveCampaignIdentity,
} from './_shared/reconcile.ts'
import { verifyMonitorToken } from './_shared/auth.ts'
import { ABSENCE_CONTRACTS, verifiedAbsentSourceUids, parseVisibilityPublication } from './_shared/operational-visibility.ts'
import {
  toPublicAvailability,
  type HealthStatus,
} from './_shared/availability.ts'
import { isSafeArtworkUrl } from './_shared/artwork.ts'
import {
  artworkPatch,
  campaignBaseRow,
  type ArtworkPatch,
} from './_shared/persistence.ts'
import {
  knownCampaignFromRow,
  parseEpicReservation,
  prepareEpicPublication,
  parseEpicPublicationStatus,
  type KnownCampaignRow,
  type EpicPublicationStatus,
} from './_shared/epic-snapshot-persistence.ts'

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' }
const ADAPTER_VERSION = '19'

type MonitorRequest = Readonly<{
  mode?: 'probe' | 'persist'
  stores?: readonly string[]
  simulateFailure?: string
  cycleId?: string
}>

type StoreOutcome = Readonly<{
  storeSlug: StoreSlug
  ok: boolean
  blocked: boolean
  campaignsDetected: number
  campaignsUpserted: number
  campaignsEnded: number
  persistenceStatus?: 'not-requested' | 'not-started' | 'incomplete-or-unknown' | 'completed' | 'conflict'
  coverage?: SourceCoverage
  sourceUrls?: readonly string[]
  diagnostics?: readonly AdapterDiagnostic[]
  absenceChecks?: AdapterResult['absenceChecks']
  gogPublication?: AdapterResult['gogPublication']
  campaigns: readonly Readonly<{
    sourceUid: string
    name: string
    state: DetectedCampaign['state']
    lifecycleBasis: DetectedCampaign['lifecycleBasis']
    starts?: DetectedCampaign['starts']
    ends?: DetectedCampaign['ends']
    officialUrl: string
    artworkUrl?: string
  }>[]
  errorCode?: string
  errorMessage?: string
  snapshotPublication?: EpicPublicationStatus
  visibilityPublication?: EpicPublicationStatus
  campaignsHidden?: number
  campaignsOperationallyClosed?: number
}>

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

function adminKey(): string | null {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<
      string,
      unknown
    >
    const preferred = keys.default
    if (typeof preferred === 'string' && preferred) return preferred
    const available = Object.values(keys).find(
      (value): value is string => typeof value === 'string' && Boolean(value)
    )
    if (available) return available
  } catch {
    // Fall through to the platform legacy key when modern keys are unavailable.
  }

  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? null
}

async function isAuthorized(request: Request): Promise<boolean> {
  const suppliedToken = request.headers.get('x-campaign-monitor-token')
  if (!suppliedToken) return false

  const configuredVerifier = Deno.env.get('CAMPAIGN_MONITOR_TOKEN')
  const expectedVerifier = configuredVerifier ?? (await monitorTokenVerifier())
  return verifyMonitorToken(suppliedToken, expectedVerifier)
}

function parseRequest(body: MonitorRequest): {
  mode: 'probe' | 'persist'
  stores: readonly StoreSlug[]
  simulateFailure?: StoreSlug
  cycleId?: string
} {
  const mode = body.mode ?? 'probe'
  if (mode !== 'probe' && mode !== 'persist') {
    throw new AdapterError('INVALID_REQUEST', 'mode must be probe or persist')
  }

  const requested = body.stores ?? STORE_SLUGS
  if (!Array.isArray(requested) || requested.length === 0) {
    throw new AdapterError('INVALID_REQUEST', 'stores must be a non-empty array')
  }

  const stores = requested.map((slug) => {
    if (!STORE_SLUGS.includes(slug as StoreSlug)) {
      throw new AdapterError('INVALID_REQUEST', `Unknown store slug: ${slug}`)
    }
    return slug as StoreSlug
  })
  if (new Set(stores).size !== stores.length) {
    throw new AdapterError('INVALID_REQUEST', 'stores must not contain duplicates')
  }

  let simulateFailure: StoreSlug | undefined
  if (body.simulateFailure !== undefined) {
    if (mode !== 'probe') {
      throw new AdapterError(
        'INVALID_REQUEST',
        'simulateFailure is permitted only in probe mode'
      )
    }
    if (!STORE_SLUGS.includes(body.simulateFailure as StoreSlug)) {
      throw new AdapterError('INVALID_REQUEST', 'simulateFailure is not canonical')
    }
    simulateFailure = body.simulateFailure as StoreSlug
  }

  const cycleId = body.cycleId
  if (cycleId !== undefined && (typeof cycleId !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T(?:00|04|08|12|16|20):00:00Z$/.test(cycleId) ||
      !Number.isFinite(Date.parse(cycleId)) || new Date(cycleId).toISOString() !== cycleId.replace('Z', '.000Z') ||
      mode !== 'persist' || stores.length !== 1)) {
    throw new AdapterError('INVALID_REQUEST', 'Scheduled cycles require one store and an exact four-hour UTC slot')
  }
  return { mode, stores, simulateFailure, cycleId }
}

function assertCampaign(campaign: DetectedCampaign, expectedStore: StoreSlug): void {
  if (campaign.storeSlug !== expectedStore) {
    throw new AdapterError('INVALID_ADAPTER_OUTPUT', 'Adapter returned another store')
  }
  if (!campaign.sourceUid || !campaign.name.trim()) {
    throw new AdapterError('INVALID_ADAPTER_OUTPUT', 'Campaign identity is incomplete')
  }
  for (const url of [campaign.officialUrl, campaign.sourceUrl]) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new AdapterError('INVALID_ADAPTER_OUTPUT', 'Campaign URL is not safe HTTPS')
    }
  }
  if (
    campaign.artworkUrl !== undefined &&
    !isSafeArtworkUrl(campaign.artworkUrl)
  ) {
    throw new AdapterError(
      'INVALID_ADAPTER_OUTPUT',
      'Campaign artwork URL is not safe official HTTPS metadata'
    )
  }
  if (campaign.lifecycleBasis === 'exact-time') {
    if (
      campaign.starts?.precision !== 'datetime' ||
      campaign.ends?.precision !== 'datetime' ||
      Date.parse(campaign.ends.value) <= Date.parse(campaign.starts.value)
    ) {
      throw new AdapterError(
        'INVALID_ADAPTER_OUTPUT',
        'Exact-time lifecycle lacks ordered exact instants'
      )
    }
  }
}

async function campaignKey(campaign: DetectedCampaign): Promise<string> {
  const bytes = new TextEncoder().encode(
    `${campaign.storeSlug}\u0000${campaign.sourceUid}`
  )
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hash = [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 24)
  return `${campaign.storeSlug}-${hash}`
}

function restHeaders(key: string): HeadersInit {
  const headers: Record<string, string> = {
    apikey: key,
    'Content-Type': 'application/json',
  }
  if (!key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${key}`
  return headers
}

const TRANSIENT_BACKEND_STATUSES =
  new Set([502, 503, 504])

const BACKEND_RETRY_DELAYS_MS =
  [250, 750] as const

function wait(
  milliseconds: number
): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

async function restRequest(
  path: string,
  init: RequestInit,
  retryUncertainCommit = false
): Promise<Response> {
  const baseUrl = Deno.env.get('SUPABASE_URL')
  const key = adminKey()

  if (!baseUrl || !key) {
    throw new AdapterError(
      'BACKEND_CONFIGURATION',
      'Supabase runtime is unavailable'
    )
  }

  const method =
    (init.method ?? 'GET').toUpperCase()

  for (
    let attempt = 0;
    attempt <= BACKEND_RETRY_DELAYS_MS.length;
    attempt += 1
  ) {
    const response = await fetch(
      `${baseUrl}/rest/v1/${path}`,
      {
        ...init,
        headers: {
          ...restHeaders(key),
          ...init.headers,
        },
      }
    ).catch((error: unknown) => {
      // Only the generation-idempotent finalize operation opts into this retry.
      if (retryUncertainCommit && attempt < BACKEND_RETRY_DELAYS_MS.length) return null
      throw error
    })

    if (response === null) {
      await wait(BACKEND_RETRY_DELAYS_MS[attempt])
      continue
    }

    if (response.ok) {
      return response
    }

    const canRetry =
      TRANSIENT_BACKEND_STATUSES.has(
        response.status
      ) &&
      attempt <
        BACKEND_RETRY_DELAYS_MS.length

    if (canRetry) {
      await wait(
        BACKEND_RETRY_DELAYS_MS[attempt]
      )

      continue
    }

    const code =
      method === 'GET'
        ? 'BACKEND_READ_FAILED'
        : 'BACKEND_WRITE_FAILED'

    throw new AdapterError(
      code,
      `Sales backend ${method} returned HTTP ${response.status}`
    )
  }

  throw new AdapterError(
    'BACKEND_CONFIGURATION',
    'Sales backend retry loop exited unexpectedly'
  )
}

async function monitorTokenVerifier(): Promise<string> {
  const response = await restRequest('rpc/campaign_monitor_token_verifier', {
    method: 'POST',
    body: '{}',
  })
  const verifier = (await response.json()) as unknown

  if (typeof verifier !== 'string' || !/^[a-f0-9]{64}$/.test(verifier)) {
    throw new AdapterError(
      'BACKEND_CONFIGURATION',
      'Campaign monitor token verifier is unavailable'
    )
  }

  return verifier
}

async function upsertCampaigns(
  campaigns: readonly DetectedCampaign[],
  confirmedAt: string,
  previous: readonly KnownCampaign[]
): Promise<number> {
  if (campaigns.length === 0) return 0
  const keyedCampaigns = await Promise.all(
    campaigns.map(async (entry) => ({
      entry,
      key: await campaignKey(entry),
    }))
  )
  const rows = keyedCampaigns.map(({ entry, key }) =>
    campaignBaseRow(entry, key, confirmedAt, previous.find((known) =>
      known.campaignKey === key && known.sourceUid === entry.sourceUid
    ))
  )

  await restRequest('sales_campaigns?on_conflict=campaign_key', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(rows),
  })

  const artworkUpdates = keyedCampaigns
    .map(({ entry, key }) => artworkPatch(entry, key))
    .filter((update): update is ArtworkPatch => update !== null)
  const artworkResults = await Promise.allSettled(
    artworkUpdates.map((update) =>
      restRequest(
        `sales_campaigns?campaign_key=eq.${encodeURIComponent(
          update.campaignKey
        )}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ artwork_url: update.artworkUrl }),
        }
      )
    )
  )
  artworkResults.forEach((result, index) => {
    if (result.status === 'rejected') {
      console.error(
        JSON.stringify({
          event: 'campaign-monitoring.artwork-write-failed',
          campaignKey: artworkUpdates[index].campaignKey,
        })
      )
    }
  })
  return rows.length
}

async function activeCampaigns(
  storeSlug: StoreSlug
): Promise<readonly (ActiveCampaignIdentity & KnownCampaign)[]> {
  const response = await restRequest(
    `sales_campaigns?select=campaign_key,source_uid,name,state,official_url,source_url,starts_on,starts_at,ends_on,ends_at&store_slug=eq.${encodeURIComponent(storeSlug)}&state=in.(live,upcoming)`,
    { method: 'GET' }
  )
  const rows = (await response.json()) as readonly KnownCampaignRow[]
  return rows.map(knownCampaignFromRow)
}

async function endCampaigns(
  campaignKeys: readonly string[],
  confirmedAt: string
): Promise<number> {
  const results = await Promise.allSettled(
    campaignKeys.map((key) =>
      restRequest(`sales_campaigns?campaign_key=eq.${key}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ state: 'ended', updated_at: confirmedAt }),
      })
    )
  )
  const failed = results.find(result => result.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
  return campaignKeys.length
}

async function priorFailureCount(storeSlug: StoreSlug): Promise<number> {
  const response = await restRequest(
    `sales_source_health?select=consecutive_failures&store_slug=eq.${encodeURIComponent(storeSlug)}`,
    { method: 'GET' }
  )
  const rows = (await response.json()) as readonly { consecutive_failures?: number }[]
  return rows[0]?.consecutive_failures ?? 0
}

async function updateHealth(
  row: Record<string, unknown>
): Promise<void> {
  await restRequest('sales_source_health?on_conflict=store_slug', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(row),
  })
}

async function publicAvailability() {
  const response = await restRequest(
    'sales_source_health?select=store_slug,status',
    { method: 'GET' }
  )
  const rows = (await response.json()) as readonly {
    store_slug: StoreSlug
    status: HealthStatus
  }[]
  return toPublicAvailability(STORE_SLUGS, rows)
}

function safeError(error: unknown): {
  code: string
  message: string
  blocked: boolean
} {
  if (error instanceof AdapterError) {
    return {
      code: error.code.slice(0, 100),
      message: error.message.slice(0, 500),
      blocked: error.blocked,
    }
  }
  return {
    code: 'ADAPTER_FAILED',
    message: (error instanceof Error ? error.message : 'Adapter failed').slice(
      0,
      500
    ),
    blocked: false,
  }
}

export async function runStore(
  storeSlug: StoreSlug,
  mode: 'probe' | 'persist',
  now: Date,
  simulateFailure?: StoreSlug,
  observe?: (event: string, fields?: Record<string, unknown>) => void
): Promise<StoreOutcome> {
  const startedAt = new Date().toISOString()
  let persistenceStatus: StoreOutcome['persistenceStatus'] = mode === 'persist' ? 'not-started' : 'not-requested'

  try {
    if (simulateFailure === storeSlug) {
      throw new AdapterError('SIMULATED_FAILURE', 'Controlled isolation probe')
    }
    const reservation = storeSlug === 'epic-games-store' && mode === 'persist'
      ? parseEpicReservation(await (await restRequest('rpc/reserve_epic_public_scan', {
          method: 'POST', body: '{}',
        })).json())
      : null
    const visibilityReservation = (storeSlug === 'gog' || ABSENCE_CONTRACTS[storeSlug].length > 0) && mode === 'persist'
      ? parseEpicReservation(await (await restRequest('rpc/reserve_sales_visibility_scan', {
          method: 'POST', body: JSON.stringify({ p_store_slug: storeSlug }),
        })).json())
      : null
    const activeBeforeRun = reservation?.known ?? visibilityReservation?.known ?? await activeCampaigns(storeSlug)
    const result = await adapters[storeSlug]({
      now,
      fetch,
      knownCampaigns: activeBeforeRun,
    })
    if (result.storeSlug !== storeSlug) {
      throw new AdapterError('INVALID_ADAPTER_OUTPUT', 'Adapter identity mismatch')
    }
    if (
      result.coverage !== 'partial' &&
      result.coverage !== 'authoritative-complete-current-set'
    ) {
      throw new AdapterError('INVALID_ADAPTER_OUTPUT', 'Coverage declaration is invalid')
    }
    if (result.sourceUrls.length === 0 || !result.sourceUrls.includes(result.sourceUrl)) {
      throw new AdapterError(
        'INVALID_ADAPTER_OUTPUT',
        'Primary source must be included in source URLs'
      )
    }
    for (const sourceUrl of result.sourceUrls) {
      const parsed = new URL(sourceUrl)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
        throw new AdapterError('INVALID_ADAPTER_OUTPUT', 'Source URL is not safe HTTPS')
      }
    }
    const sourceUids = new Set<string>()
    for (const entry of result.campaigns) {
      assertCampaign(entry, storeSlug)
      if (sourceUids.has(entry.sourceUid)) {
        throw new AdapterError('INVALID_ADAPTER_OUTPUT', 'Duplicate campaign source UID')
      }
      sourceUids.add(entry.sourceUid)
    }
    const knownSourceUids = new Set(
      activeBeforeRun.map(({ source_uid }) => source_uid)
    )
    if (
      result.explicitlyEndedSourceUids.some(
        (sourceUid) => !knownSourceUids.has(sourceUid)
      )
    ) {
      throw new AdapterError(
        'INVALID_ADAPTER_OUTPUT',
        'Explicitly ended campaign was not previously known'
      )
    }

    const absentSourceUids = verifiedAbsentSourceUids(result, activeBeforeRun)
    const finishedAt = new Date().toISOString()
    let campaignsUpserted = 0
    let campaignsEnded = 0
    let snapshotPublication: EpicPublicationStatus | undefined
    let visibilityPublication: ReturnType<typeof parseVisibilityPublication> | undefined
    if (mode === 'persist') {
      persistenceStatus = 'incomplete-or-unknown'
      observe?.('persistence-start')
      const endKeys = campaignKeysToEnd({
          sourceSucceeded: true,
          coverage: result.coverage,
          activeCampaigns: activeBeforeRun,
          detectedCampaigns: result.campaigns,
          explicitlyEndedSourceUids: result.explicitlyEndedSourceUids,
          now,
        })
      if (reservation) {
        const keyed = await Promise.all(result.campaigns.map(async (entry) =>
          ({ entry, key: await campaignKey(entry) })))
        const prepared = prepareEpicPublication(keyed, reservation.generation, finishedAt, activeBeforeRun)
        snapshotPublication = parseEpicPublicationStatus(await (await restRequest('rpc/finalize_epic_public_scan', {
          method: 'POST',
          body: JSON.stringify({
            p_generation: reservation.generation,
            p_base_pointer: reservation.basePointer,
            p_campaigns: prepared.campaigns,
            p_end_keys: endKeys,
            p_confirmed_at: finishedAt,
          }),
        }, true)).json())
        if (snapshotPublication === 'published' || snapshotPublication === 'already-published') {
          // An idempotent retry reports no additional writes.
          if (snapshotPublication === 'published') {
            campaignsUpserted = prepared.campaigns.length
            campaignsEnded = endKeys.length
          }
          if (prepared.artwork.length > 0) {
            await restRequest('rpc/apply_epic_scan_artwork', {
              method: 'POST', body: JSON.stringify({
                p_generation: reservation.generation, p_patches: prepared.artwork,
              }),
            }).catch(() => console.error(JSON.stringify({
              event: 'campaign-monitoring.artwork-write-failed', storeSlug,
            })))
          }
        }
      } else if (visibilityReservation) {
        const prepared = await Promise.all(result.campaigns.map(async entry => {
          const key = await campaignKey(entry)
          return { ...campaignBaseRow(entry, key, finishedAt, activeBeforeRun.find(c => c.campaignKey === key)),
            ...(entry.artworkUrl ? { artwork_url: entry.artworkUrl } : {}) }
        }))
        visibilityPublication = parseVisibilityPublication(await (await restRequest(storeSlug === 'gog' ? 'rpc/finalize_gog_publication_scan' : 'rpc/finalize_sales_visibility_scan', {
          method: 'POST', body: JSON.stringify({ p_store_slug: storeSlug,
            p_generation: visibilityReservation.generation, p_base_pointer: visibilityReservation.basePointer,
            p_campaigns: prepared, p_end_keys: endKeys,
            ...(storeSlug === 'gog' ? { p_checks: result.gogPublication ?? [] } : { p_absent_source_uids: absentSourceUids }),
            p_confirmed_at: finishedAt,
          }),
        }, true)).json())
        campaignsUpserted = visibilityPublication.upserted
        campaignsEnded = visibilityPublication.ended
      } else {
        campaignsUpserted = await upsertCampaigns(result.campaigns, finishedAt, activeBeforeRun)
        campaignsEnded = await endCampaigns(endKeys, finishedAt)
      }
    }
    const snapshotConflict = [snapshotPublication, visibilityPublication?.status]
      .some(status => status === 'obsolete' || status === 'baseline-conflict')
    if (mode === 'persist') persistenceStatus = snapshotConflict ? 'conflict' : 'completed'
    if (mode === 'persist') observe?.('persistence-complete', { persistenceStatus,
      campaignsUpserted, campaignsEnded })
    if (mode === 'persist' && !snapshotConflict) {
      const healthWrite = updateHealth({
        store_slug: storeSlug,
        source_url: result.sourceUrl,
        adapter_version: storeSlug === 'gog' ? '20' : ADAPTER_VERSION,
        status: 'healthy',
        last_started_at: startedAt,
        last_finished_at: finishedAt,
        last_succeeded_at: finishedAt,
        campaigns_detected: result.campaigns.length,
        campaigns_upserted: campaignsUpserted,
        consecutive_failures: 0,
        last_error_code: null,
        last_error_message: null,
        updated_at: finishedAt,
      })
      if (reservation || visibilityReservation) {
        // Diagnostic failure cannot turn a committed snapshot into a failed scan.
        await healthWrite.catch(() => {
          observe?.('health-write-failed')
          console.error(JSON.stringify({ event: 'campaign-monitoring.health-write-failed', storeSlug }))
        })
      } else {
        await healthWrite
      }
    }

    return {
      storeSlug,
      ok: !snapshotConflict,
      blocked: false,
      campaignsDetected: result.campaigns.length,
      campaignsUpserted,
      campaignsEnded,
      persistenceStatus,
      ...(snapshotPublication ? { snapshotPublication } : {}),
      ...(visibilityPublication ? { visibilityPublication: visibilityPublication.status,
        campaignsHidden: visibilityPublication.hidden, campaignsOperationallyClosed: visibilityPublication.operationallyClosed } : {}),
      ...(snapshotConflict ? { errorCode: visibilityPublication ? 'SALES_VISIBILITY_CONFLICT' : 'EPIC_SNAPSHOT_CONFLICT',
        errorMessage: 'Snapshot was not published; a new scan requires a new reservation and source fetch' } : {}),
      coverage: result.coverage,
      sourceUrls: result.sourceUrls,
      ...(result.diagnostics?.length ? { diagnostics: result.diagnostics } : {}),
      ...(result.absenceChecks ? { absenceChecks: result.absenceChecks } : {}),
      ...(storeSlug === 'gog' ? { gogPublication: result.gogPublication } : {}),
      campaigns: result.campaigns.map((entry) => ({
        sourceUid: entry.sourceUid,
        name: entry.name,
        state: entry.state,
        lifecycleBasis: entry.lifecycleBasis,
        starts: entry.starts,
        ends: entry.ends,
        officialUrl: entry.officialUrl,
        artworkUrl: entry.artworkUrl,
      })),
    }
  } catch (error) {
    const failure = safeError(error)
    if (mode === 'persist') {
      try {
        const finishedAt = new Date().toISOString()
        const failures = (await priorFailureCount(storeSlug)) + 1
        await updateHealth({
          store_slug: storeSlug,
          source_url: SOURCE_URLS[storeSlug],
          adapter_version: storeSlug === 'gog' ? '20' : ADAPTER_VERSION,
          status: failure.blocked ? 'blocked' : 'error',
          last_started_at: startedAt,
          last_finished_at: finishedAt,
          campaigns_detected: 0,
          campaigns_upserted: 0,
          consecutive_failures: failures,
          last_error_code: failure.code,
          last_error_message: failure.message,
          updated_at: finishedAt,
        })
      } catch {
        console.error(
          JSON.stringify({
            event: 'campaign-monitoring.health-write-failed',
            storeSlug,
          })
        )
      }
    }
    return {
      storeSlug,
      ok: false,
      blocked: failure.blocked,
      campaignsDetected: 0,
      campaignsUpserted: 0,
      campaignsEnded: 0,
      persistenceStatus,
      campaigns: [],
      errorCode: failure.code,
      errorMessage: failure.message,
    }
  }
}

// Admission lives at the HTTP boundary; all persist callers use it, including
// legacy manual multi-store calls. A killed worker leaves a bounded lease.
async function runAdmittedStore(storeSlug: StoreSlug, parsed: ReturnType<typeof parseRequest>, now: Date) {
  const invocationId = crypto.randomUUID()
  const context = { cycleId: parsed.cycleId ?? null, invocationId, storeSlug, mode: parsed.mode }
  const log = (event: string, fields: Record<string, unknown> = {}) =>
    console.log(JSON.stringify({ event: `campaign-monitoring.${event}`, ...context, ...fields }))
  log('store-start')
  let acquired = false
  let healthWriteFailed = false
  let outcome: StoreOutcome | undefined
  try {
    if (parsed.mode === 'persist') {
      const admission = await (await restRequest('rpc/claim_campaign_monitor_store', {
        method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({ p_store_slug: storeSlug, p_invocation: invocationId,
          p_cycle: parsed.cycleId ?? null }),
      })).json()
      if (admission !== 'acquired') {
        const code = ['busy', 'duplicate-cycle', 'stale-cycle'].includes(admission)
          ? `MONITOR_${String(admission).replaceAll('-', '_').toUpperCase()}` : 'MONITOR_ADMISSION_INVALID'
        throw new AdapterError(code, 'Store execution was not admitted')
      }
      acquired = true
    }
    log('store-admitted')
    outcome = await runStore(storeSlug, parsed.mode, now, parsed.simulateFailure, (event, fields) => {
      if (event === 'health-write-failed') healthWriteFailed = true
      log(event, fields)
    })
  } catch (error) {
    const failure = safeError(error)
    outcome = { storeSlug, ok: false, blocked: false, campaignsDetected: 0, campaignsUpserted: 0,
      campaignsEnded: 0, campaigns: [], persistenceStatus: 'not-started', errorCode: failure.code }
  } finally {
    // An uncertain commit must retain admission until the lease expires. Do not
    // let a new manual invocation race writes whose response was lost.
    if (acquired && outcome?.ok && !healthWriteFailed && outcome.persistenceStatus !== 'incomplete-or-unknown') {
      try {
        const released = await (await restRequest('rpc/release_campaign_monitor_store', {
          method: 'POST', signal: AbortSignal.timeout(5000), body: JSON.stringify({ p_store_slug: storeSlug, p_invocation: invocationId }),
        })).json()
        if (released !== true) log('admission-release-failed')
      } catch { log('admission-release-failed') }
    }
  }
  // Allowlisted metadata only: never log request headers, tokens, source bodies,
  // arbitrary exception text or URLs containing source-controlled query strings.
  const code = (value: string) => value.replace(/[^A-Z0-9_]/g, '_').slice(0, 100)
  log('store-complete', { ok: outcome.ok, blocked: outcome.blocked,
    persistenceStatus: outcome.persistenceStatus, coverage: outcome.coverage ?? null,
    campaignsDetected: outcome.campaignsDetected, campaignsUpserted: outcome.campaignsUpserted,
    campaignsEnded: outcome.campaignsEnded, errorCode: outcome.errorCode ? code(outcome.errorCode) : null,
    diagnosticCount: outcome.diagnostics?.length ?? 0,
    diagnosticCodes: [...new Set((outcome.diagnostics ?? []).map(d => code(d.code)))],
    elapsedMs: Date.now() - now.getTime() })
  return { ...outcome, invocationId, cycleId: parsed.cycleId ?? null }
}

export async function handleMonitorRequest(request: Request): Promise<Response> {
  if (request.method === 'GET') {
    try {
      return jsonResponse(await publicAvailability())
    } catch {
      return jsonResponse({ error: 'Sales availability is temporarily unavailable' }, 503)
    }
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }
  try {
    if (!(await isAuthorized(request))) {
      return jsonResponse({ error: 'Unauthorized' }, 401)
    }
  } catch {
    return jsonResponse({ error: 'Monitor authentication is unavailable' }, 503)
  }

  try {
    const body: unknown = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new AdapterError('INVALID_REQUEST', 'Expected a JSON object')
    }
    const parsed = parseRequest(body as MonitorRequest)
    const now = new Date()
    const outcomes = await Promise.all(
      parsed.stores.map((storeSlug) =>
        runAdmittedStore(storeSlug, parsed, now)
      )
    )
    const response = {
      cycleId: parsed.cycleId ?? null,
      mode: parsed.mode,
      startedAt: now.toISOString(),
      finishedAt: new Date().toISOString(),
      requestedStores: parsed.stores.length,
      succeeded: outcomes.filter((outcome) => outcome.ok).length,
      failed: outcomes.filter((outcome) => !outcome.ok).length,
      outcomes,
    }
    console.log(
      JSON.stringify({
        event: 'campaign-monitoring.complete',
        cycleId: response.cycleId,
        stores: parsed.stores,
        mode: response.mode,
        requestedStores: response.requestedStores,
        succeeded: response.succeeded,
        failed: response.failed,
      })
    )
    return jsonResponse(response)
  } catch (error) {
    const failure = safeError(error)
    return jsonResponse(
      { error: failure.code, message: failure.message },
      failure.code === 'INVALID_REQUEST' ? 400 : 500
    )
  }
}

Deno.serve(handleMonitorRequest)
