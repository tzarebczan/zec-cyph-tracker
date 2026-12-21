import { NextResponse } from "next/server"
import { putMirror } from "@/lib/kv-mirror"
import { getCloudflareContext } from "@opennextjs/cloudflare"
import type {
  ShieldingBlockBucket,
  ShieldingBucket,
  ShieldingDetailsResponse,
  ShieldingSummaryResponse,
  ShieldingFlowTotals,
  ShieldingTransfer,
  ShieldingTransferOutput,
} from "@/components/api-types"
import {
  IRONWOOD_ACTIVATION_HEIGHT,
  IRONWOOD_ACTIVATION_TIME,
} from "@/lib/ironwood-live"
import { ZECBLOCK_API, v1Data, v1FlowList } from "@/lib/zecblock"

const CIPHERSCAN = ZECBLOCK_API
const KRAKEN_ZEC_TICKER =
  "https://api.kraken.com/0/public/Ticker?pair=ZECUSD"
const NU62_ACTIVATION_BLOCK = 3_364_600
const NU62_ACTIVATION_TIME = "2026-06-03T04:03:08Z"

const FLOW_PERIOD = "90d"
const RECENT_FLOW_LIMIT = 100
const RECENT_DETAIL_LIMIT = 40
const KV_KEY_PREFIX = "zec.shielding-details.v6"
const KV_STALE_KEY_PREFIX = "zec.shielding-details.stale.v6"
const PRICE_KV_KEY = "zec.live-price.kraken.v1"
const PRICE_KV_STALE_KEY = "zec.live-price.kraken.stale.v1"
const KV_TTL_SECONDS = 60
const PRICE_KV_TTL_SECONDS = 60
const RESPONSE_HEADERS = {
  "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=30",
}
const WARMING_RESPONSE_HEADERS = {
  "Cache-Control": "public, max-age=0, s-maxage=30, stale-while-revalidate=30",
}
const FORCE_REFRESH_HEADERS = {
  "Cache-Control": "no-store",
}

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (compatible; cyphzec-shielding-monitor/1.0; +https://cyphzec.com)",
  Accept: "application/json",
}

type PoolMode = "ironwood" | "orchard" | "all"

interface KVLike {
  get: (k: string) => Promise<string | null>
  put: (
    k: string,
    v: string,
    o?: { expirationTtl?: number }
  ) => Promise<void>
}

interface RuntimeBindings {
  kv: KVLike | null
  waitUntil: ((promise: Promise<unknown>) => void) | null
}

interface KrakenTickerResponse {
  error?: string[]
  result?: Record<string, { c?: string[] }>
}

interface CipherscanFlowPoint {
  date?: string
  shield?: number
  deshield?: number
  shieldTx?: number
  deshieldTx?: number
  net?: number
}

interface CipherscanFlowsResponse {
  success?: boolean
  period?: string
  pool?: string
  granularity?: "hourly" | "daily"
  points?: CipherscanFlowPoint[]
}

interface CipherscanFlow {
  id?: number
  txid?: string
  blockHeight?: number
  blockTime?: number
  flowType?: string
  amountZec?: number
  pool?: string
  addresses?: string[]
}

interface CipherscanListResponse {
  success?: boolean
  flows?: CipherscanFlow[]
  pagination?: {
    total?: number
    totalPages?: number
    limit?: number
    hasNext?: boolean
    nextCursor?: string
  }
}

interface PrivacyStatsResponse {
  totals?: {
    blocks?: number
  }
  lastUpdated?: string
  lastBlockScanned?: number
}

class UpstreamError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function parsePool(request: Request): PoolMode {
  const pool = new URL(request.url).searchParams.get("pool")
  if (pool === "all" || pool === "orchard") return pool
  return "ironwood"
}

function activationForPool(pool: PoolMode) {
  return pool === "ironwood"
    ? {
        label: "NU6.3",
        block: IRONWOOD_ACTIVATION_HEIGHT,
        time: IRONWOOD_ACTIVATION_TIME,
      }
    : {
        label: "NU6.2",
        block: NU62_ACTIVATION_BLOCK,
        time: NU62_ACTIVATION_TIME,
      }
}

function shouldForceRefresh(request: Request): boolean {
  const params = new URL(request.url).searchParams
  return (
    params.has("refresh") ||
    params.has("fresh") ||
    params.has("bust")
  )
}

/** `?summary` returns activation, network and totals only. The full payload
 *  is ~500KB of series and transfer rows; the dashboard banner needs four
 *  numbers from it, on every home page load. Same cache, same snapshot. */
function wantsSummary(request: Request): boolean {
  return new URL(request.url).searchParams.has("summary")
}

function toSummary(payload: ShieldingDetailsResponse): ShieldingSummaryResponse {
  return {
    activation: payload.activation,
    network: payload.network,
    totals: payload.totals,
    fetchedAt: payload.fetchedAt,
    stale: payload.stale,
  }
}

function kvKey(pool: PoolMode) {
  return `${KV_KEY_PREFIX}.${pool}`
}

function staleKvKey(pool: PoolMode) {
  return `${KV_STALE_KEY_PREFIX}.${pool}`
}

/** The `?summary` projection, stored beside the full snapshot.
 *
 *  The full `all` payload is ~510 KB. The dashboard banner and the Ironwood
 *  banner poll the summary every 60 s from every open tab, and the home page
 *  now renders it server-side, so without this every one of those reads
 *  pulled and parsed half a megabyte to return one kilobyte — and inside the
 *  page render it was the one source that regularly missed the bootstrap
 *  budget. One extra KV write per refresh (about one a minute) buys a 1 KB
 *  read for every summary request. */
function summaryKvKey(pool: PoolMode) {
  return `${KV_KEY_PREFIX}.summary.${pool}`
}

function isShieldingSummaryResponse(
  payload: ShieldingSummaryResponse | null
): payload is ShieldingSummaryResponse {
  return payload?.totals?.sinceActivation != null && payload?.activation != null
}

function parseCachedSummary(cached: string | null): ShieldingSummaryResponse | null {
  if (!cached) return null
  try {
    const parsed = JSON.parse(cached) as ShieldingSummaryResponse
    return isShieldingSummaryResponse(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function getRuntimeBindings(): Promise<RuntimeBindings> {
  try {
    const cf = await getCloudflareContext({ async: true })
    return {
      kv:
        (cf?.env as { SUPPLY_CACHE?: KVLike } | undefined)?.SUPPLY_CACHE ?? null,
      waitUntil:
        typeof cf?.ctx?.waitUntil === "function"
          ? cf.ctx.waitUntil.bind(cf.ctx)
          : null,
    }
  } catch {
    return { kv: null, waitUntil: null }
  }
}

async function fetchBody(url: URL | string): Promise<unknown> {
  const res = await fetch(url, {
    headers: HEADERS,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    throw new UpstreamError(res.status, `ZecBlock ${res.status} for ${String(url)}`)
  }
  return res.json()
}

async function fetchJson<T>(url: URL | string): Promise<T> {
  return v1Data<T>(await fetchBody(url))
}

function flowUrl(pool: PoolMode, granularity: "hourly" | "daily"): URL {
  const url = new URL(`${CIPHERSCAN}/shielded-pools/flows`)
  url.searchParams.set("period", FLOW_PERIOD)
  url.searchParams.set("granularity", granularity)
  if (pool !== "all") url.searchParams.set("pool", pool)
  return url
}

function recentFlowsUrl(pool: PoolMode): URL {
  const url = new URL(`${CIPHERSCAN}/transactions/shielded`)
  url.searchParams.set("flow_type", "all")
  url.searchParams.set("limit", String(RECENT_FLOW_LIMIT))
  if (pool !== "all") url.searchParams.set("pool", pool)
  return url
}

function privacyStatsUrl(): URL {
  return new URL(`${CIPHERSCAN}/privacy/stats`)
}

async function fetchFlowSeries(
  pool: PoolMode,
  granularity: "hourly" | "daily"
): Promise<CipherscanFlowPoint[]> {
  const json = await fetchJson<CipherscanFlowsResponse>(flowUrl(pool, granularity))
  return Array.isArray(json.points) ? json.points : []
}

async function fetchRecentFlows(pool: PoolMode): Promise<CipherscanListResponse> {
  return v1FlowList<CipherscanFlow>(await fetchBody(recentFlowsUrl(pool)))
}

async function fetchPrivacyStats(): Promise<PrivacyStatsResponse | null> {
  try {
    return await fetchJson<PrivacyStatsResponse>(privacyStatsUrl())
  } catch {
    return null
  }
}

function parsePositiveNumber(value: string | null): number | null {
  if (!value) return null
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

function extractKrakenPrice(json: KrakenTickerResponse): number | null {
  if (json.error?.length) return null
  const firstPair = Object.values(json.result ?? {})[0]
  const price = firstPair?.c?.[0] ? Number(firstPair.c[0]) : null
  return price != null && Number.isFinite(price) && price > 0 ? price : null
}

async function refreshLiveZecPrice(kv: KVLike | null): Promise<number | null> {
  try {
    const res = await fetch(KRAKEN_ZEC_TICKER, {
      headers: HEADERS,
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    })
    if (res.ok) {
      const price = extractKrakenPrice((await res.json()) as KrakenTickerResponse)
      if (price != null) {
        if (kv) {
          try {
            await Promise.all([
              kv.put(PRICE_KV_KEY, String(price), {
                expirationTtl: PRICE_KV_TTL_SECONDS,
              }),
              putMirror(kv, PRICE_KV_STALE_KEY, String(price)),
            ])
          } catch {}
        }
        return price
      }
    }
  } catch {
    /* fall through to stale price */
  }

  if (kv) {
    try {
      return parsePositiveNumber(await kv.get(PRICE_KV_STALE_KEY))
    } catch {
      return null
    }
  }
  return null
}

async function fetchLiveZecPrice(
  kv: KVLike | null,
  waitUntil: ((promise: Promise<unknown>) => void) | null,
  forceRefresh = false
): Promise<number | null> {
  if (kv) {
    try {
      const cached = !forceRefresh
        ? parsePositiveNumber(await kv.get(PRICE_KV_KEY))
        : null
      if (cached != null) return cached
      const stale = !forceRefresh
        ? parsePositiveNumber(await kv.get(PRICE_KV_STALE_KEY))
        : null
      if (stale != null) {
        waitUntil?.(refreshLiveZecPrice(kv).catch(() => null))
        return stale
      }
    } catch {
      /* fall through */
    }
  }

  return refreshLiveZecPrice(kv)
}

function isoHour(ms: number): string {
  return new Date(ms).toISOString().slice(0, 13) + ":00:00Z"
}

function emptyTotals(): ShieldingFlowTotals {
  return {
    inZec: 0,
    outZec: 0,
    netZec: 0,
    inUsd: 0,
    outUsd: 0,
    netUsd: 0,
    inTx: 0,
    outTx: 0,
  }
}

function addTotals(
  totals: ShieldingFlowTotals,
  values: Pick<ShieldingFlowTotals, "inZec" | "outZec" | "inTx" | "outTx">,
  priceUsd: number | null
) {
  totals.inZec += values.inZec
  totals.outZec += values.outZec
  totals.inTx += values.inTx
  totals.outTx += values.outTx
  totals.netZec = totals.inZec - totals.outZec
  totals.inUsd = priceUsd != null ? totals.inZec * priceUsd : 0
  totals.outUsd = priceUsd != null ? totals.outZec * priceUsd : 0
  totals.netUsd = totals.inUsd - totals.outUsd
}

function round(n: number, places = 8): number {
  if (!Number.isFinite(n)) return 0
  const f = 10 ** places
  return Math.round(n * f) / f
}

function roundTotals(t: ShieldingFlowTotals): ShieldingFlowTotals {
  return {
    inZec: round(t.inZec),
    outZec: round(t.outZec),
    netZec: round(t.netZec),
    inUsd: round(t.inUsd, 2),
    outUsd: round(t.outUsd, 2),
    netUsd: round(t.netUsd, 2),
    inTx: t.inTx,
    outTx: t.outTx,
  }
}

function flowPointToBucket(
  point: CipherscanFlowPoint,
  granularity: "hourly" | "daily",
  priceUsd: number | null
): ShieldingBucket | null {
  const key = point.date
  if (!key) return null
  const inZec = typeof point.shield === "number" ? point.shield : 0
  const outZec = typeof point.deshield === "number" ? point.deshield : 0
  const inTx = typeof point.shieldTx === "number" ? point.shieldTx : 0
  const outTx = typeof point.deshieldTx === "number" ? point.deshieldTx : 0
  const normalizedKey =
    granularity === "hourly"
      ? new Date(Date.parse(key)).toISOString()
      : key.slice(0, 10)
  const totals = emptyTotals()
  addTotals(totals, { inZec, outZec, inTx, outTx }, priceUsd)
  return {
    key: normalizedKey,
    label: normalizedKey,
    ...roundTotals(totals),
  }
}

function filterBucketsSinceActivation(
  buckets: ShieldingBucket[],
  activationTime: string
) {
  const activationHourMs = Date.parse(isoHour(Date.parse(activationTime)))
  return buckets.filter((bucket) => Date.parse(bucket.key) >= activationHourMs)
}

function totalsForBuckets(
  buckets: ShieldingBucket[],
  cutoffMs: number | null,
  priceUsd: number | null
): ShieldingFlowTotals {
  const totals = emptyTotals()
  for (const bucket of buckets) {
    if (cutoffMs != null) {
      const ms = Date.parse(bucket.key)
      if (!Number.isFinite(ms) || ms < cutoffMs) continue
    }
    addTotals(totals, bucket, priceUsd)
  }
  return roundTotals(totals)
}

function normalizeRecentFlow(
  flow: CipherscanFlow,
  priceUsd: number | null
): ShieldingTransfer | null {
  if (!flow.txid || typeof flow.blockHeight !== "number") return null
  if (flow.flowType !== "shield" && flow.flowType !== "deshield") return null
  const amountZec =
    typeof flow.amountZec === "number" && Number.isFinite(flow.amountZec)
      ? flow.amountZec
      : 0
  if (amountZec <= 0) return null
  const blockTime =
    typeof flow.blockTime === "number" && Number.isFinite(flow.blockTime)
      ? flow.blockTime * 1000
      : null
  if (blockTime == null) return null
  const addresses = Array.isArray(flow.addresses) ? flow.addresses : []
  const recipients: ShieldingTransferOutput[] =
    flow.flowType === "deshield"
      ? addresses.map((address) => ({
          recipient: address,
          valueZec: addresses.length === 1 ? round(amountZec) : 0,
          valueUsd:
            addresses.length === 1 && priceUsd != null
              ? round(amountZec * priceUsd, 2)
              : null,
        }))
      : []
  return {
    direction: flow.flowType === "shield" ? "in" : "out",
    hash: flow.txid,
    block: flow.blockHeight,
    time: new Date(blockTime).toISOString(),
    amountZec: round(amountZec),
    amountUsd: priceUsd != null ? round(amountZec * priceUsd, 2) : null,
    inputCount: null,
    outputCount: null,
    recipients,
    explorerUrl: `https://zecblock.com/tx/${flow.txid}`,
  }
}

function buildBlocks(transfers: ShieldingTransfer[]): ShieldingBlockBucket[] {
  const map = new Map<number, ShieldingFlowTotals>()
  const times = new Map<number, string>()
  for (const tx of transfers) {
    const totals = map.get(tx.block) ?? emptyTotals()
    addTotals(
      totals,
      {
        inZec: tx.direction === "in" ? tx.amountZec : 0,
        outZec: tx.direction === "out" ? tx.amountZec : 0,
        inTx: tx.direction === "in" ? 1 : 0,
        outTx: tx.direction === "out" ? 1 : 0,
      },
      null
    )
    map.set(tx.block, totals)
    const prev = times.get(tx.block)
    if (!prev || tx.time > prev) times.set(tx.block, tx.time)
  }
  return [...map.entries()].map(([block, totals]) => ({
    block,
    time: times.get(block) ?? null,
    ...roundTotals(totals),
  }))
}

async function buildPayload(
  pool: PoolMode,
  livePriceUsd: number | null = null
): Promise<ShieldingDetailsResponse> {
  const activation = activationForPool(pool)
  const [hourlyPoints, dailyPoints, recent, privacy] = await Promise.all([
    fetchFlowSeries(pool, "hourly"),
    fetchFlowSeries(pool, "daily"),
    fetchRecentFlows(pool).catch(
      () => ({ success: false, flows: [], pagination: {} }) as CipherscanListResponse
    ),
    fetchPrivacyStats(),
  ])

  const hourly = hourlyPoints
    .map((point) => flowPointToBucket(point, "hourly", livePriceUsd))
    .filter((bucket): bucket is ShieldingBucket => bucket != null)
    .sort((a, b) => a.key.localeCompare(b.key))
  const daily = dailyPoints
    .map((point) => flowPointToBucket(point, "daily", livePriceUsd))
    .filter((bucket): bucket is ShieldingBucket => bucket != null)
    .sort((a, b) => a.key.localeCompare(b.key))
  if (hourly.length === 0 && daily.length === 0) {
    throw new Error("CipherScan pools/flows returned no usable flow points")
  }
  const sinceActivationHourly = filterBucketsSinceActivation(
    hourly,
    activation.time
  )

  const nowMs = Date.now()
  const hourMs = 60 * 60 * 1000
  const dayMs = 24 * hourMs
  const recentTransfers = (recent.flows ?? [])
    .map((flow) => normalizeRecentFlow(flow, livePriceUsd))
    .filter((tx): tx is ShieldingTransfer => tx != null)
    .sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0))
  const recentOut = recentTransfers
    .filter((tx) => tx.direction === "out")
    .slice(0, RECENT_DETAIL_LIMIT)
  const recentIn = recentTransfers
    .filter((tx) => tx.direction === "in")
    .slice(0, RECENT_DETAIL_LIMIT)
  const blocks = buildBlocks(recentTransfers)
  const hourlyUrl = flowUrl(pool, "hourly")
  const dailyUrl = flowUrl(pool, "daily")
  const listUrl = recentFlowsUrl(pool)

  return {
    activation: {
      ...activation,
      outQuery: hourlyUrl.toString(),
      inQuery: dailyUrl.toString(),
    },
    network: {
      blockHeight:
        privacy?.lastBlockScanned ??
        privacy?.totals?.blocks ??
        recentTransfers[0]?.block ??
        null,
      bestBlockTime: recentTransfers[0]?.time ?? privacy?.lastUpdated ?? null,
      priceUsd: livePriceUsd,
      hashrate24h: null,
    },
    totals: {
      sinceActivation: totalsForBuckets(sinceActivationHourly, null, livePriceUsd),
      lastHour: totalsForBuckets(hourly, nowMs - hourMs, livePriceUsd),
      last24h: totalsForBuckets(hourly, nowMs - dayMs, livePriceUsd),
      last7d: totalsForBuckets(hourly, nowMs - 7 * dayMs, livePriceUsd),
    },
    series: {
      hourly,
      daily,
    },
    blocks: {
      latest: [...blocks].sort((a, b) => b.block - a.block).slice(0, 60),
      topOut: [...blocks].sort((a, b) => b.outZec - a.outZec).slice(0, 25),
      topNet: [...blocks]
        .sort((a, b) => Math.abs(b.netZec) - Math.abs(a.netZec))
        .slice(0, 25),
    },
    recentOut,
    recentIn,
    counts: {
      outFetched: recentOut.length,
      outTotalRows: recent.pagination?.total ?? null,
      inFetched: recentIn.length,
      inTotalRows: recent.pagination?.total ?? null,
      maxRows: RECENT_FLOW_LIMIT,
      truncated: false,
      rateLimited: false,
      errors: recent.success === false ? ["CipherScan recent flow list unavailable"] : [],
      recipientDetails: 0,
    },
    source: {
      stats: privacyStatsUrl().toString(),
      out: hourlyUrl.toString(),
      in: dailyUrl.toString(),
      details: listUrl.toString(),
    },
    notes: [
      pool === "all"
        ? "Pool mode is all pools; CipherScan receives no pool parameter."
        : `Pool mode is ${pool}; CipherScan receives pool=${pool}.`,
      "IN is CipherScan shield flow; OUT is CipherScan deshield flow.",
      "Hourly and daily aggregate charts use CipherScan pools/flows; recent transaction rows use CipherScan shielded/list.",
    ],
    fetchedAt: Date.now(),
  }
}

function isShieldingDetailsResponse(
  payload: ShieldingDetailsResponse | null
): payload is ShieldingDetailsResponse {
  return payload?.totals?.sinceActivation != null
}

function parseCachedPayload(cached: string | null): ShieldingDetailsResponse | null {
  if (!cached) return null
  try {
    const parsed = JSON.parse(cached) as ShieldingDetailsResponse
    return isShieldingDetailsResponse(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function writeSnapshot(
  kv: KVLike,
  pool: PoolMode,
  payload: ShieldingDetailsResponse
) {
  const json = JSON.stringify(payload)
  await Promise.all([
    kv.put(kvKey(pool), json, { expirationTtl: KV_TTL_SECONDS }),
    kv.put(summaryKvKey(pool), JSON.stringify(toSummary(payload)), {
      expirationTtl: KV_TTL_SECONDS,
    }),
    putMirror(kv, staleKvKey(pool), json),
  ])
}

async function refreshSnapshot(pool: PoolMode, kv: KVLike | null) {
  if (!kv) return
  const priceUsd = await refreshLiveZecPrice(kv)
  const payload = await buildPayload(pool, priceUsd)
  await writeSnapshot(kv, pool, payload)
}

export async function GET(request: Request) {
  const pool = parsePool(request)
  const forceRefresh = shouldForceRefresh(request)
  const summary = wantsSummary(request)
  const headers = forceRefresh ? FORCE_REFRESH_HEADERS : RESPONSE_HEADERS
  const { kv, waitUntil } = await getRuntimeBindings()
  const respond = (payload: ShieldingDetailsResponse, h: Record<string, string>) =>
    NextResponse.json(summary ? toSummary(payload) : payload, { headers: h })

  // Hot path: serve the cached snapshot with its embedded price. No live price
  // read and no repricing — USD values are at most ~60s stale, which is fine for
  // a 60s-TTL cache. Price is refreshed by the background snapshot rebuild.
  if (kv && !forceRefresh) {
    try {
      if (summary) {
        const cachedSummary = parseCachedSummary(await kv.get(summaryKvKey(pool)))
        if (cachedSummary) return NextResponse.json(cachedSummary, { headers })
      }
      const parsed = parseCachedPayload(await kv.get(kvKey(pool)))
      if (parsed) return respond(parsed, headers)
      const stale = parseCachedPayload(await kv.get(staleKvKey(pool)))
      if (stale) {
        waitUntil?.(refreshSnapshot(pool, kv).catch(() => null))
        return respond({ ...stale, stale: true }, WARMING_RESPONSE_HEADERS)
      }
    } catch {
      /* fall through */
    }
  }

  // Cold miss or explicit refresh: build inline with a live price.
  const livePriceUsd = await fetchLiveZecPrice(kv, waitUntil, forceRefresh)
  try {
    const payload = await buildPayload(pool, livePriceUsd)
    if (kv) {
      try {
        await writeSnapshot(kv, pool, payload)
      } catch {}
    }
    return respond(payload, headers)
  } catch {
    if (kv) {
      try {
        const stale = parseCachedPayload(await kv.get(staleKvKey(pool)))
        if (stale) return respond({ ...stale, stale: true }, headers)
      } catch {
        /* fall through */
      }
    }
  }

  return NextResponse.json(
    { error: "ZEC shielding-details upstream unavailable" },
    { status: 502 }
  )
}
