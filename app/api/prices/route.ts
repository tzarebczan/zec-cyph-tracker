import { getCryptoSpot } from "@/lib/crypto-spot"
import { NextResponse } from "next/server"
import { getCloudflareContext } from "@opennextjs/cloudflare"
import { MIRROR_MIN_INTERVAL_MS, putMirror } from "@/lib/kv-mirror"

// ZEC  — Kraken public OHLC, no key, up to 720 daily candles
//        Yahoo Finance ZEC-USD is the first fallback when Kraken rate-limits.
// CYPH — Yahoo Finance v8 chart API, no key, NASDAQ stock (Cypherpunk Technologies Inc)
//         CYPH started holding ZEC on Nov 12 2025 — that's the earliest meaningful date.
const KRAKEN_BASE = "https://api.kraken.com/0/public"
const YAHOO_BASE = "https://query1.finance.yahoo.com/v8/finance/chart"
const CYPH_TICKER = "CYPH"
// Nov 12 2025 00:00 UTC in seconds — the "all time" start for this tracker
// (the day CYPH first started holding ZEC).
const CYPH_ZEC_START_UNIX = 1762905600
const PRICE_KV_PREFIX = "prices.v4"
const PRICE_KV_STALE_PREFIX = "prices.stale.v4"
const PRICE_KV_TTL_SECONDS = 60
const PRICE_RESPONSE_HEADERS = {
  "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=120",
}

/** Body this isolate just built. The KV key expires on the same 60s clock,
 *  and rewriting it on every miss was one write per period per isolate. */
const priceMemory = new Map<string, { at: number; payload: PricesResponse }>()

function rememberedPrices(period: string): PricesResponse | null {
  const hit = priceMemory.get(period)
  if (!hit) return null
  if (Date.now() - hit.at >= PRICE_KV_TTL_SECONDS * 1000) return null
  return hit.payload
}

interface KVLike {
  get: (k: string) => Promise<string | null>
  put: (
    k: string,
    v: string,
    o?: { expirationTtl?: number }
  ) => Promise<void>
}

async function getKV(): Promise<KVLike | null> {
  try {
    const ctx = await getCloudflareContext({ async: true })
    return (
      (ctx?.env as { SUPPLY_CACHE?: KVLike } | undefined)?.SUPPLY_CACHE ?? null
    )
  } catch {
    return null
  }
}

function priceCacheKey(period: string) {
  return `${PRICE_KV_PREFIX}.${period}`
}

function stalePriceCacheKey(period: string) {
  return `${PRICE_KV_STALE_PREFIX}.${period}`
}

async function readCachedPrices(
  kv: KVLike | null,
  period: string,
  stale = false
): Promise<PricesResponse | null> {
  if (!kv) return null
  try {
    const raw = await kv.get(
      stale ? stalePriceCacheKey(period) : priceCacheKey(period)
    )
    if (!raw) return null
    const parsed = JSON.parse(raw) as PricesResponse
    if (!Array.isArray(parsed.history) || parsed.history.length === 0) {
      return null
    }
    return stale ? { ...parsed, stale: true } : parsed
  } catch {
    return null
  }
}

async function writeCachedPrices(
  kv: KVLike | null,
  period: string,
  payload: PricesResponse
) {
  if (!kv) return
  const json = JSON.stringify(payload)
  await Promise.all([
    // The 60s TTL is the freshness. This isolate keeps the body for that
    // minute, so a cold isolate is the only reader of the KV copy.
    putMirror(kv, priceCacheKey(period), json, {
      expirationTtl: PRICE_KV_TTL_SECONDS,
      minIntervalMs: MIRROR_MIN_INTERVAL_MS,
    }),
    putMirror(kv, stalePriceCacheKey(period), json),
  ]).catch(() => {})
}

/** Format a unix-ms timestamp to "Mon DD" or "Mon DD 'YY" for multi-year spans */
function fmtDate(ts: number, includeYear = false) {
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }
  if (includeYear) opts.year = "2-digit"
  return new Date(ts).toLocaleDateString("en-US", opts)
}

// Kraken has an independent fallback. Give it one bounded attempt, including
// the response body, then switch providers. Yahoo also supplies CYPH directly.
async function priceJson(url: string, revalidate: number) {
  const cache = /[?&](?:since|period1|period2)=/.test(url)
    ? { cache: "no-store" as const }
    : { next: { revalidate } }
  const kraken = url.startsWith(KRAKEN_BASE)
  // Yahoo is the sole CYPH history provider. Allow one short retry for a
  // transient connection/server failure there; a 429 goes straight to cache.
  const attempts = url.startsWith(`${YAHOO_BASE}/${CYPH_TICKER}?`) ? 2 : 1
  for (let attempt = 1; ; attempt++) {
    let res: Response
    try {
      res = await fetch(url, {
        ...cache,
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(kraken ? 1500 : 3000),
      })
      if (res.ok) return await res.json()
    } catch (err) {
      if (attempt >= attempts) throw err
      await new Promise(resolve => setTimeout(resolve, 200))
      continue
    }
    if (res.status < 500 || attempt >= attempts) {
      throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`)
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

type Candle = { ts: number; price: number }
type CryptoSymbol = "BTC" | "ZEC"

async function cryptoCandles(symbol: CryptoSymbol, since: number, intraday: boolean): Promise<Candle[]> {
  const pair = symbol === "BTC" ? "XXBTZUSD" : "XZECZUSD"
  try {
    // Daily responses contain up to 720 candles. A stable URL lets the
    // 7D, 90D and ALL views reuse one upstream result for each asset.
    const query = intraday ? `interval=60&since=${since}` : "interval=1440"
    const json = await priceJson(`${KRAKEN_BASE}/OHLC?pair=${pair}&${query}`, intraday ? 60 : 600)
    if (json?.error?.length) throw new Error(String(json.error[0]))
    const rows = json?.result?.[pair]
    if (!Array.isArray(rows)) throw new Error("Missing Kraken candles")
    const points: Candle[] = []
    for (const row of rows) {
      const ts = Number(row?.[0]) * 1000
      const price = Number(row?.[4])
      if (Number.isFinite(ts) && ts >= since * 1000 && Number.isFinite(price) && price > 0) {
        points.push({ ts, price })
      }
    }
    points.sort((a, b) => a.ts - b.ts)
    if (!points.length || (intraday && !hasIntradayCoverage(points))) {
      throw new Error("Insufficient Kraken candles")
    }
    return points
  } catch (err) {
    console.warn(`[prices] Kraken ${symbol} ${intraday ? "intraday" : "daily"} failed, trying Yahoo:`, err)
  }

  const query = intraday
    ? "interval=15m&range=5d&includePrePost=true"
    : `interval=1d&period1=${since}&period2=${Math.floor(Date.now() / 1000)}&events=history`
  const json = await priceJson(`${YAHOO_BASE}/${symbol}-USD?${query}`, intraday ? 60 : 600)
  const result = json?.chart?.result?.[0]
  const closes = result?.indicators?.adjclose?.[0]?.adjclose ?? result?.indicators?.quote?.[0]?.close
  const points: Candle[] = []
  for (const [i, time] of (result?.timestamp ?? []).entries()) {
    const price = closes?.[i]
    if (Number.isFinite(time) && Number.isFinite(price) && price > 0) points.push({ ts: time * 1000, price })
  }
  points.sort((a, b) => a.ts - b.ts)
  if (!points.length || (intraday && !hasIntradayCoverage(points))) {
    throw new Error(`Insufficient Yahoo ${symbol} candles`)
  }
  return points
}

async function cryptoDaily(symbol: CryptoSymbol, since: number) {
  const points = await cryptoCandles(symbol, since, false)
  return new Map(points.map(point => [new Date(point.ts).toISOString().slice(0, 10), point]))
}

function hasIntradayCoverage(
  points: { ts: number; price: number }[],
  now = Date.now()
): boolean {
  if (points.length < 18) return false
  const first = points[0]?.ts ?? Infinity
  const last = points[points.length - 1]?.ts ?? 0
  return first <= now - 20 * 3600_000 && last >= now - 2 * 3600_000
}

/**
 * Yahoo Finance v8 chart for CYPH at 1-min granularity. CYPH can be
 * thinly traded; hourly sampling makes the dashboard sparkline look
 * flat/stale, so keep the raw minute ticks and let mergeIntraday carry
 * crypto prices forward between their candles.
 */
async function fetchCyphYahooIntraday(): Promise<{ ts: number; price: number }[]> {
  const url = `${YAHOO_BASE}/${CYPH_TICKER}?interval=1m&range=1d&includePrePost=true`
  const json = await priceJson(url, 60)
  const result = json?.chart?.result?.[0]
  if (!result) throw new Error("Yahoo intraday: empty result")
  const timestamps: number[] = result.timestamp ?? []
  // For intraday, indicators.quote[0].close holds per-candle close. We
  // prefer close over adjclose because at intraday granularity the two
  // are identical for non-dividend-adjusted ticks, and `adjclose` is
  // often null on partial candles.
  const closes: (number | null)[] =
    result.indicators?.quote?.[0]?.close ?? []
  const out: { ts: number; price: number }[] = []
  for (let i = 0; i < timestamps.length; i++) {
    const price = closes[i]
    if (price == null || !Number.isFinite(price)) continue
    out.push({ ts: timestamps[i] * 1000, price })
  }
  out.sort((a, b) => a.ts - b.ts)
  return out
}

/**
 * Yahoo Finance v8 chart for CYPH (NASDAQ stock).
 * Returns daily OHLC for any range up to ~2 years with no API key.
 * We pick adjusted close for accuracy.
 */
async function fetchCyphYahoo(period1: number, period2: number): Promise<Map<string, { ts: number; price: number }>> {
  const url = `${YAHOO_BASE}/${CYPH_TICKER}?interval=1d&period1=${period1}&period2=${period2}&events=history`
  const json = await priceJson(url, 1800)
  const result = json?.chart?.result?.[0]
  if (!result) throw new Error("Yahoo Finance: empty result")
  const timestamps: number[] = result.timestamp ?? []
  const closes: (number | null)[] = result.indicators?.adjclose?.[0]?.adjclose
    ?? result.indicators?.quote?.[0]?.close
    ?? []
  const map = new Map<string, { ts: number; price: number }>()
  for (let i = 0; i < timestamps.length; i++) {
    const price = closes[i]
    if (price == null || isNaN(price)) continue
    const ts = timestamps[i] * 1000
    map.set(new Date(ts).toISOString().slice(0, 10), { ts, price })
  }
  return map
}

// Map period param → days back from today (null = "all" from Nov 12 2025).
// `null` is the sentinel for "all" so we can't use `?? 7` to default — that
// collapses null to 7 and silently turns "All" into a 7-day chart.
// "1" is a sentinel for the intraday-chart path — the chart uses 15-min
// CYPH candles + hourly ZEC candles for the last ~24 hours instead of
// daily closes. The number 1 is meaningless for daily lookups; the
// branch in GET() reads the period string directly and never indexes
// PERIOD_DAYS with "1".
const PERIOD_DAYS: Record<string, number | null> = {
  "1": 1,
  "7": 7,
  "14": 14,
  "30": 30,
  "90": 90,
  "180": 180,
  "270": 270,
  "all": null,
}

// Stats are always computed over a 90-day window so the 7/30/90d performance
// badges work regardless of which chart period the user has selected. We
// fetch a small buffer beyond that so the 90D chip resolves even when the
// requested period only just covers 90 calendar days — without the buffer,
// the oldest available candle on a 90D request can be a few days short of
// 90 (markets are closed weekends + holidays) and the lookup returns null.
const STATS_LOOKBACK_DAYS = 90
const STATS_FETCH_BUFFER_DAYS = 14

interface HistoryPoint {
  timestamp: number
  date: string
  cyph: number | null
  btc: number | null
  zec: number
  ratio: number | null
  zecBtcRatio: number | null
}

interface RatioStats {
  avg24h: number | null
  avg7d: number | null
  avg30d: number | null
  avg3m: number | null
  vsAvg24h: number | null
  vsAvg7d: number | null
  vsAvg30d: number | null
  vsAvg3m: number | null
  change24h: number | null
  change7d: number | null
  change30d: number | null
  change90d: number | null
}

interface PriceStats {
  cyph: {
    change24h: number | null
    change7d: number | null
    change30d: number | null
    change90d: number | null
  }
  zec: {
    change24h: number | null
    change7d: number | null
    change30d: number | null
    change90d: number | null
  }
  ratio: RatioStats
  zecBtcRatio: RatioStats
}

function computeStats(
  fullHistory: HistoryPoint[],
  liveCyph: number | null,
  liveZec: number | null,
  liveBtc: number | null
): PriceStats {
  // Reference "current" prices: prefer live ticks; fall back to last close.
  const refCyph = liveCyph ?? latestHistoryValue(fullHistory, "cyph")
  const refZec = liveZec ?? latestHistoryValue(fullHistory, "zec")
  const refBtc = liveBtc ?? latestHistoryValue(fullHistory, "btc")
  const refRatio =
    refCyph != null && refZec != null && refZec > 0 ? refCyph / refZec : null
  const refZecBtcRatio =
    refZec != null && refBtc != null && refBtc > 0 ? refZec / refBtc : null

  /** Price from approximately N *calendar* days ago. CYPH only has ~64
   *  trading-day candles in a 90-day calendar window, so indexing by
   *  position would mis-align — we walk by timestamp instead and pick the
   *  most recent candle on or before the cutoff. */
  function priceNDaysAgo(daysBack: number, key: "cyph" | "zec" | "btc"): number | null {
    const cutoffMs = Date.now() - daysBack * 86400_000
    let result: number | null = null
    for (const h of fullHistory) {
      if (h.timestamp > cutoffMs) break
      if (h[key] != null) result = h[key] ?? null
    }
    return result
  }

  function pctChange(from: number | null, to: number | null): number | null {
    if (from == null || to == null || from === 0) return null
    return ((to - from) / from) * 100
  }

  const cyph = {
    change24h: pctChange(priceNDaysAgo(1, "cyph"), refCyph),
    change7d: pctChange(priceNDaysAgo(7, "cyph"), refCyph),
    change30d: pctChange(priceNDaysAgo(30, "cyph"), refCyph),
    change90d: pctChange(priceNDaysAgo(90, "cyph"), refCyph),
  }
  const zec = {
    change24h: pctChange(priceNDaysAgo(1, "zec"), refZec),
    change7d: pctChange(priceNDaysAgo(7, "zec"), refZec),
    change30d: pctChange(priceNDaysAgo(30, "zec"), refZec),
    change90d: pctChange(priceNDaysAgo(90, "zec"), refZec),
  }

  const computeRatioStats = (
    key: "ratio" | "zecBtcRatio",
    current: number | null
  ): RatioStats => {
    // Calendar cutoffs keep CYPH's weekday-only candles from turning "7D"
    // into roughly ten elapsed days.
    const valueNDaysAgo = (daysBack: number): number | null => {
      const cutoffMs = Date.now() - daysBack * 86400_000
      let result: number | null = null
      for (const h of fullHistory) {
        if (h.timestamp > cutoffMs) break
        const value = h[key]
        if (value != null && Number.isFinite(value) && value > 0) result = value
      }
      return result
    }
    const avgInWindow = (daysBack: number): number | null => {
      const cutoffMs = Date.now() - daysBack * 86400_000
      const values = fullHistory.flatMap((h) => {
        const value = h[key]
        return h.timestamp >= cutoffMs &&
          value != null &&
          Number.isFinite(value) &&
          value > 0
          ? [value]
          : []
      })
      return values.length > 0
        ? values.reduce((sum, value) => sum + value, 0) / values.length
        : null
    }
    const latest =
      [...fullHistory]
        .reverse()
        .map((h) => h[key])
        .find((value) => value != null && Number.isFinite(value) && value > 0) ??
      null
    const avg24h = latest
    const avg7d = avgInWindow(7)
    const avg30d = avgInWindow(30)
    const avg3m = avgInWindow(90)
    const vsAvg = (avg: number | null) =>
      avg != null && avg > 0 && current != null
        ? ((current - avg) / avg) * 100
        : null

    return {
      avg24h,
      avg7d,
      avg30d,
      avg3m,
      vsAvg24h: vsAvg(avg24h),
      vsAvg7d: vsAvg(avg7d),
      vsAvg30d: vsAvg(avg30d),
      vsAvg3m: vsAvg(avg3m),
      change24h: pctChange(valueNDaysAgo(1), current),
      change7d: pctChange(valueNDaysAgo(7), current),
      change30d: pctChange(valueNDaysAgo(30), current),
      change90d: pctChange(valueNDaysAgo(90), current),
    }
  }

  return {
    cyph,
    zec,
    ratio: computeRatioStats("ratio", refRatio),
    zecBtcRatio: computeRatioStats("zecBtcRatio", refZecBtcRatio),
  }
}

interface PricesResponse {
  history: HistoryPoint[]
  current: {
    cyph: { price: number | null; change24h: number | null }
    zec: { price: number | null; change24h: number | null }
    btc: { price: number | null; change24h: number | null }
  }
  stats: PriceStats
  stale?: boolean
}

function emptyStats(): PriceStats {
  return {
    cyph: {
      change24h: null,
      change7d: null,
      change30d: null,
      change90d: null,
    },
    zec: {
      change24h: null,
      change7d: null,
      change30d: null,
      change90d: null,
    },
    ratio: {
      avg24h: null,
      avg7d: null,
      avg30d: null,
      avg3m: null,
      vsAvg24h: null,
      vsAvg7d: null,
      vsAvg30d: null,
      vsAvg3m: null,
      change24h: null,
      change7d: null,
      change30d: null,
      change90d: null,
    },
    zecBtcRatio: {
      avg24h: null,
      avg7d: null,
      avg30d: null,
      avg3m: null,
      vsAvg24h: null,
      vsAvg7d: null,
      vsAvg30d: null,
      vsAvg3m: null,
      change24h: null,
      change7d: null,
      change30d: null,
      change90d: null,
    },
  }
}

function degradedPricesResponse(): PricesResponse {
  return {
    history: [],
    current: {
      cyph: { price: null, change24h: null },
      zec: { price: null, change24h: null },
      btc: { price: null, change24h: null },
    },
    stats: emptyStats(),
    stale: true,
  }
}

function latestHistoryValue(
  fullHistory: HistoryPoint[],
  key: "cyph" | "zec" | "btc"
): number | null {
  for (let i = fullHistory.length - 1; i >= 0; i--) {
    const value = fullHistory[i][key]
    if (value != null && Number.isFinite(value)) return value
  }
  return null
}

function pctFromHistory(
  fullHistory: HistoryPoint[],
  key: "cyph" | "zec" | "btc",
  live: number | null,
  daysBack = 1
): number | null {
  const cutoffMs = Date.now() - daysBack * 86400_000
  let from: number | null = null
  for (const h of fullHistory) {
    if (h.timestamp > cutoffMs) break
    if (h[key] != null) from = h[key] ?? null
  }
  const latest = live ?? latestHistoryValue(fullHistory, key)
  if (from == null || latest == null || from === 0) return null
  return ((latest - from) / from) * 100
}

/** Format a unix-ms timestamp as "HH:MM" in the viewer's locale.
 *  Used for 1D intraday chart x-axis labels so consecutive candles
 *  read as wall-clock times rather than the same date string. */
function fmtTime(ts: number) {
  return new Date(ts).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

/**
 * Merge intraday streams by using every available ZEC, CYPH, and BTC
 * timestamp in the last 24h. CYPH contributes minute ticks, while
 * ZEC/BTC are carried forward between crypto candles. This keeps the
 * CYPH 1D chart live-looking without inventing interpolated prices.
 */
function latestBefore(
  series: { ts: number; price: number }[],
  ts: number
): number | null {
  let latest: number | null = null
  for (const point of series) {
    if (point.ts > ts) break
    latest = point.price
  }
  return latest
}

function mergeIntraday(
  zec: { ts: number; price: number }[],
  cyph: { ts: number; price: number }[],
  btc: { ts: number; price: number }[],
  fallbackCyph: number | null
): HistoryPoint[] {
  if (zec.length === 0) return []
  // Trim to the last 24 hours so a single warm fetch doesn't show 25h.
  const cutoff = Date.now() - 24 * 3600 * 1000
  const recentZec = zec.filter((z) => z.ts >= cutoff)
  const recentCyph = cyph.filter((c) => c.ts >= cutoff)
  const recentBtc = btc.filter((b) => b.ts >= cutoff)
  const timestamps = Array.from(
    new Set([
      ...recentZec.map((z) => z.ts),
      ...recentCyph.map((c) => c.ts),
      ...recentBtc.map((b) => b.ts),
    ])
  ).sort((a, b) => a - b)
  if (timestamps.length === 0) return []

  const out: HistoryPoint[] = []
  let zi = 0
  let ci = 0
  let bi = 0
  let lastZec = latestBefore(zec, cutoff)
  let lastCyph = fallbackCyph
  // A daily BTC close is suitable for the current-price fallback, but not for
  // backfilling hours before the first real intraday candle. Leaving those
  // early BTC values null prevents a partial provider response from drawing a
  // fabricated flat line across most of the chart.
  let lastBtc = latestBefore(btc, cutoff)
  for (const ts of timestamps) {
    while (zi < zec.length && zec[zi].ts <= ts) {
      lastZec = zec[zi].price
      zi++
    }
    while (ci < cyph.length && cyph[ci].ts <= ts) {
      lastCyph = cyph[ci].price
      ci++
    }
    while (bi < btc.length && btc[bi].ts <= ts) {
      lastBtc = btc[bi].price
      bi++
    }
    if (lastZec == null || (lastCyph == null && lastBtc == null)) continue
    const ratio = lastCyph != null && lastZec > 0 ? lastCyph / lastZec : null
    const zecBtcRatio = lastBtc != null && lastBtc > 0 ? lastZec / lastBtc : null
    out.push({
      timestamp: ts,
      date: fmtTime(ts),
      cyph: lastCyph,
      btc: lastBtc,
      zec: lastZec,
      ratio,
      zecBtcRatio,
    })
  }
  return out
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const rawPeriod = searchParams.get("days") ?? "7"
  const period = rawPeriod in PERIOD_DAYS ? rawPeriod : "7"
  const daysBack = PERIOD_DAYS[period]
  const isIntraday = period === "1"
  const remembered = rememberedPrices(period)
  if (remembered) {
    return NextResponse.json(remembered, { headers: PRICE_RESPONSE_HEADERS })
  }
  const kv = await getKV()

  const cached = await readCachedPrices(kv, period)
  if (cached) {
    return NextResponse.json(cached, { headers: PRICE_RESPONSE_HEADERS })
  }

  const nowUnix = Math.floor(Date.now() / 1000)
  const chartStartUnix =
    daysBack === null ? CYPH_ZEC_START_UNIX : nowUnix - daysBack * 86400
  // Always fetch enough data for stats — 90 days plus a small buffer so the
  // 90D chip still resolves when the requested period is exactly 90 days
  // (the oldest available candle inside a 90-day window can be a few days
  // short of 90 because of weekends + holidays). The chart history is sliced
  // back to the user's requested period below, so this only widens the
  // server-side stats window, not the chart.
  const statsStartUnix =
    nowUnix - (STATS_LOOKBACK_DAYS + STATS_FETCH_BUFFER_DAYS) * 86400
  // For 1D intraday, stats still need the 90D daily window — only the
  // chart switches to intraday. So always fetch from `statsStartUnix`
  // regardless of the period selector.
  const fetchStartUnix = isIntraday
    ? statsStartUnix
    : Math.min(chartStartUnix, statsStartUnix)
  const includeYear = daysBack === null || (daysBack ?? 0) > 180

  try {
    // Daily fetch — drives the 90D stats window in every mode, and the
    // chart history in non-intraday modes.
    const intradaySince = nowUnix - 25 * 3600
    const [zecByDay, btcByDay, cyphByDay, spot, cyphQuote, intradayFeeds] = await Promise.all([
      cryptoDaily("ZEC", fetchStartUnix - 86400 * 2),
      cryptoDaily("BTC", fetchStartUnix - 86400 * 2).catch((err) => {
        console.warn("[prices] BTC daily fetch failed:", err)
        return new Map<string, Candle>()
      }),
      fetchCyphYahoo(fetchStartUnix, nowUnix),
      getCryptoSpot(),
      priceJson(`${YAHOO_BASE}/${CYPH_TICKER}?interval=1d&range=5d`, 300).catch(() => null),
      isIntraday ? Promise.all([
        cryptoCandles("ZEC", intradaySince, true).catch(() => []),
        cryptoCandles("BTC", intradaySince, true).catch(() => []),
        fetchCyphYahooIntraday().catch(() => []),
      ]) : null,
    ])
    const { zec: zecPrice, btc: btcPrice } = spot

    // Build the full daily history (everything we fetched). In daily
    // modes this also becomes the chart. In intraday mode it's only
    // used for stats.
    const allDates = [...zecByDay.keys()].sort()
    const fullHistory: HistoryPoint[] = allDates.map((dateKey) => {
      const { ts, price: zec } = zecByDay.get(dateKey)!
      const cyph = cyphByDay.get(dateKey)?.price ?? null
      const btc = btcByDay.get(dateKey)?.price ?? null
      const ratio = cyph != null && zec > 0 ? cyph / zec : null
      const zecBtcRatio = btc != null && btc > 0 ? zec / btc : null
      return { timestamp: ts, date: fmtDate(ts, includeYear), cyph, btc, zec, ratio, zecBtcRatio }
    })
    let history: HistoryPoint[]
    if (intradayFeeds) {
      // 1D mode — chart is built from intraday candles, aligned to
      // ZEC's hourly grid. For each ZEC hourly candle, the matching
      // CYPH price is the most-recent Yahoo intraday tick at or
      // before that timestamp (so off-market hours show the last
      // intraday close, not a hole in the line).
      const [zecIntra, btcIntra, cyphIntra] = intradayFeeds
      const lastDailyCyph =
        fullHistory.length > 0
          ? fullHistory[fullHistory.length - 1].cyph
          : null
      const intraday = mergeIntraday(
        zecIntra,
        cyphIntra,
        btcIntra,
        lastDailyCyph
      )
      history = intraday
    } else {
      const chartStartMs = chartStartUnix * 1000
      history = fullHistory.filter((h) => h.timestamp >= chartStartMs)
    }

    // Yahoo: meta.regularMarketPrice = current price, meta.previousClose = prev close
    const cyphMeta = cyphQuote?.chart?.result?.[0]?.meta ?? {}
    const cyphPrice: number | null = cyphMeta.regularMarketPrice ?? null
    const cyphPrevClose: number | null = cyphMeta.previousClose ?? cyphMeta.chartPreviousClose ?? null

    const stats = computeStats(fullHistory, cyphPrice, zecPrice, btcPrice)
    // Surface the 24h % change from the stats block at the top level so
    // the existing UI keeps working. ZEC's 24h was previously computed
    // against Kraken's `o` field (today's UTC open, not 24h ago) which
    // gave wildly wrong values right after midnight UTC — the stats
    // version walks 1 calendar day back through the daily history, which
    // is what the user actually expects.
    const zecChange24h = stats.zec.change24h
    const cyphChange24h = stats.cyph.change24h ?? (
      cyphPrice != null && cyphPrevClose != null && cyphPrevClose > 0
        ? ((cyphPrice - cyphPrevClose) / cyphPrevClose) * 100
        : null
    )

    const payload: PricesResponse = {
      history,
      current: {
        cyph: { price: cyphPrice, change24h: cyphChange24h },
        zec: { price: zecPrice, change24h: zecChange24h },
        btc: { price: btcPrice, change24h: pctFromHistory(fullHistory, "btc", btcPrice) },
      },
      stats,
    }
    // Keep the last usable chart when candle providers return no intraday
    // data. The independently fetched quotes and daily stats are still usable.
    if (history.length === 0) {
      const previous = await readCachedPrices(kv, period, true)
      return NextResponse.json({
        ...payload, history: previous?.history ?? [], stale: true,
      }, { headers: { "Cache-Control": "no-store" } })
    }
    priceMemory.set(period, { at: Date.now(), payload })
    await writeCachedPrices(kv, period, payload)
    return NextResponse.json(payload, { headers: PRICE_RESPONSE_HEADERS })
  } catch (err) {
    console.error("[v0] Price API error:", err)
    const stale = await readCachedPrices(kv, period, true)
    if (stale) {
      return NextResponse.json(stale, { headers: PRICE_RESPONSE_HEADERS })
    }
    return NextResponse.json(degradedPricesResponse(), {
      headers: PRICE_RESPONSE_HEADERS,
    })
  }
}
