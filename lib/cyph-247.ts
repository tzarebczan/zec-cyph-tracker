// Round-the-clock CYPH price for the hours when every US equity venue is shut.
//
// Since 2026-09-18 Cypherpunk's stock also trades as a tokenized share on
// Solana (Backpack Securities issues it, Sunrise settles it, and it is
// redeemable 1:1 for the Nasdaq share). The token trades on Raydium and
// other Solana DEXes 24x7, so on weekends, holidays and the Friday-night gap
// there is finally a live market for CYPH — which is what the dashboard shows
// as the "24x7" price whenever `marketSessionState().current` is null.
//
// Jupiter's headline price is already in displayed shares. DexScreener's
// pool prices use raw units, so they need the live mint multiplier.
// The Gate perpetual is a different contract and is not used here.
// This module is server-only (fetches upstream) and keeps a per-isolate cache
// like /api/quote's Yahoo cache, so thirty clients polling every 30 s share
// one upstream call. It serves stale-while-revalidate: a caller with any
// cached print gets it immediately while the refresh runs behind the
// response, so the Nasdaq quote's 30 s fast path never waits on a DEX.

/** Solana mint of the Backpack Securities tokenized CYPH share. */
export const CYPH_SOLANA_MINT = "CYPHuMmCL1GxJWa2tsPhLKykC7GrHJTCHwbXD4g5uawK"

export type Cyph247Source = "jupiter" | "dexscreener"

export interface Cyph247Quote {
  /** USD price of one displayed tokenized share, on the Nasdaq share basis. */
  price: number
  /** Unix seconds the price was observed. None of the feeds expose a trade
   *  timestamp, so this is the fetch instant — the UI treats it as fresh for
   *  a bounded window and otherwise drops back to the last Nasdaq print. */
  time: number
  source: Cyph247Source
  /** Human venue label for tooltips, e.g. "Raydium · Solana". */
  venue: string
  /** Total USD liquidity behind the print: Jupiter's cross-pool aggregate, or
   *  the sum of every DexScreener pool above the floor. */
  liquidityUsd: number | null
}

const FRESH_TTL_MS = 30_000
/** How long a cached print stays servable after the feeds stop answering.
 *  Mirrored by `TOKEN_FRESH_MS` in components/quote-utils.ts — the client's
 *  own clock is the backstop for a tab that paused polling. */
export const CYPH_247_STALE_TTL_MS = 15 * 60_000
/** Per-feed budget. Sequential fallback is bounded for callers,
 *  and even that is bounded again by `COLD_WAIT_MS` below. */
const FETCH_TIMEOUT_MS = 4_000
/** With no cache at all, how long a response waits for the first print
 *  before going out without one. Nasdaq data must not sit behind a DEX. */
const COLD_WAIT_MS = 1_500
/** A pool thinner than this can be moved a long way by one swap; a price
 *  from it should not become the sitewide headline. Jupiter's aggregate
 *  liquidity and DexScreener's per-pool liquidity are both checked. */
const MIN_LIQUIDITY_USD = 10_000

let cache: { data: Cyph247Quote; fetchedAt: number } | null = null
let inflight: Promise<Cyph247Quote | null> | null = null

const HEADERS = {
  Accept: "application/json",
  "User-Agent": "cyphzec.com (+https://cyphzec.com/about)",
}

function finite(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v
  return typeof n === "number" && Number.isFinite(n) ? n : null
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: HEADERS,
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`)
  return res.json()
}

const JUPITER_PRICE_URL = `https://lite-api.jup.ag/price/v3?ids=${CYPH_SOLANA_MINT}`
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
const MINT_SCALE_TTL_MS = 45_000

interface ScaledUiConfig {
  multiplier?: unknown
  newMultiplier?: unknown
  newMultiplierEffectiveAt?: unknown
  newMultiplierEffectiveTimestamp?: unknown
  usdPricePrescaled?: unknown
}

export function activeCyphMintMultiplier(
  config: ScaledUiConfig | null | undefined,
  effectiveAtMs: number,
  nowMs: number
): number {
  const current = finite(config?.multiplier)
  const next = finite(config?.newMultiplier)
  // Equal values are unambiguous regardless of the scheduling metadata.
  const scale = current === next ? current
    : Number.isFinite(effectiveAtMs) ? (effectiveAtMs <= nowMs ? next : current)
    : null
  if (scale == null || scale <= 0) throw new Error("CYPH mint: invalid or ambiguous multiplier")
  return scale
}

interface JupiterCyphEntry {
  usdPrice?: unknown
  liquidity?: unknown
  decimals?: unknown
  scaledUiConfig?: ScaledUiConfig
}

export function readJupiterCyphUnits(entry: JupiterCyphEntry | undefined, now = Date.now()) {
  const price = finite(entry?.usdPrice)
  const raw = finite(entry?.scaledUiConfig?.usdPricePrescaled)
  const effective = entry?.scaledUiConfig?.newMultiplierEffectiveAt
  const multiplier = activeCyphMintMultiplier(entry?.scaledUiConfig,
    typeof effective === "string" ? Date.parse(effective) : NaN, now)
  if (entry?.decimals !== 6 || price == null || price <= 0 || raw == null || raw <= 0 ||
      Math.abs(price * multiplier / raw - 1) > 0.01) {
    throw new Error("jupiter: CYPH price units not verified")
  }
  return { price, multiplier }
}

type ObservedScale = { multiplier: number; observedAt: number }
let jupiterScale: ObservedScale | null = null
let mintScale: ObservedScale | null = null
let scaleInflight: Promise<number> | null = null

async function fetchJupiterEntry(): Promise<JupiterCyphEntry | undefined> {
  const json = (await getJson(JUPITER_PRICE_URL)) as Record<string, JupiterCyphEntry>
  return json?.[CYPH_SOLANA_MINT]
}

async function fetchOnchainCyphScale(): Promise<number> {
  const res = await fetch("https://api.mainnet-beta.solana.com", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "getAccountInfo",
      params: [CYPH_SOLANA_MINT, { commitment: "finalized", encoding: "jsonParsed" }],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`Solana mint lookup: HTTP ${res.status}`)
  const { result } = await res.json() as {
    result?: { value?: { owner?: unknown; data?: { parsed?: { info?: {
      decimals?: unknown; extensions?: Array<{ extension?: string; state?: ScaledUiConfig }>
    } } } } }
  }
  const mint = result?.value
  const info = mint?.data?.parsed?.info
  if (mint?.owner !== TOKEN_2022_PROGRAM || info?.decimals !== 6) {
    throw new Error("CYPH mint: unexpected program or decimals")
  }
  const config = info.extensions?.find(e => e.extension === "scaledUiAmountConfig")?.state
  const effectiveAt = finite(config?.newMultiplierEffectiveTimestamp)
  return activeCyphMintMultiplier(config, effectiveAt == null ? NaN : effectiveAt * 1000, Date.now())
}

/** A recent verified scale, shared by fallback spot and raw swap amounts. */
export async function getCyphMintMultiplier(): Promise<number> {
  const observed = [jupiterScale, mintScale].filter(s => s != null)
    .sort((a, b) => b.observedAt - a.observedAt)[0]
  if (observed && Date.now() - observed.observedAt < MINT_SCALE_TTL_MS) {
    return observed.multiplier
  }
  if (!scaleInflight) {
    scaleInflight = Promise.any([
      fetchOnchainCyphScale(),
      fetchJupiterEntry().then(entry => readJupiterCyphUnits(entry).multiplier),
    ]).then(multiplier => {
      mintScale = { multiplier, observedAt: Date.now() }
      return multiplier
    }).finally(() => { scaleInflight = null })
  }
  return scaleInflight
}

async function fetchJupiter(): Promise<Cyph247Quote> {
  const entry = await fetchJupiterEntry()
  const { price, multiplier } = readJupiterCyphUnits(entry)
  jupiterScale = { multiplier, observedAt: Date.now() }
  const liquidityUsd = finite(entry?.liquidity)
  if (liquidityUsd != null && liquidityUsd < MIN_LIQUIDITY_USD) {
    throw new Error(`jupiter: liquidity too thin ($${Math.round(liquidityUsd)})`)
  }
  return {
    price,
    time: Math.floor(Date.now() / 1000),
    source: "jupiter",
    venue: "Solana DEX aggregate",
    liquidityUsd,
  }
}

async function fetchDexScreener(): Promise<Cyph247Quote> {
  type Pair = {
    dexId?: string
    priceUsd?: unknown
    liquidity?: { usd?: unknown }
    baseToken?: { address?: string }
  }
  const [json, multiplier] = await Promise.all([
    getJson(`https://api.dexscreener.com/tokens/v1/solana/${CYPH_SOLANA_MINT}`) as Promise<Pair[]>,
    getCyphMintMultiplier(),
  ])
  if (!Array.isArray(json)) throw new Error("dexscreener: unexpected shape")
  // Only pools where CYPH is the base token — a CYPH-quoted pool would report
  // the *other* asset's price in CYPH — and only pools deep enough to trust.
  const pools = json
    .filter((p) => p.baseToken?.address === CYPH_SOLANA_MINT)
    .map((p) => ({
      dex: p.dexId ?? "dex",
      price: finite(p.priceUsd),
      liquidity: finite(p.liquidity?.usd) ?? 0,
    }))
    .filter(
      (p) => p.price != null && p.price > 0 && p.liquidity >= MIN_LIQUIDITY_USD
    )
    .sort((a, b) => b.liquidity - a.liquidity)
  const best = pools[0]
  if (!best || best.price == null) {
    throw new Error("dexscreener: no CYPH pool above the liquidity floor")
  }
  const dexName = best.dex.charAt(0).toUpperCase() + best.dex.slice(1)
  // Total across every pool deep enough to trust, not just the deepest one:
  // the UI reports this as "total liquidity", and one pool's depth understates
  // how much of the token is actually quoted. The dust pools filtered out
  // above are stale by hours and would only pad the figure.
  const totalLiquidity = pools.reduce((sum, p) => sum + p.liquidity, 0)
  return {
    price: best.price / multiplier,
    time: Math.floor(Date.now() / 1000),
    source: "dexscreener",
    venue: `${dexName} · Solana`,
    liquidityUsd: totalLiquidity,
  }
}

async function fetchFresh(): Promise<Cyph247Quote | null> {
  const errors: string[] = []
  for (const fn of [fetchJupiter, fetchDexScreener]) {
    try {
      return await fn()
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }
  console.warn("[cyph-247] every 24x7 feed failed:", errors)
  return null
}

/** Start (or join) the one refresh in flight for this isolate. */
function refresh(): Promise<Cyph247Quote | null> {
  if (!inflight) {
    inflight = fetchFresh()
      .then((fresh) => {
        if (fresh) cache = { data: fresh, fetchedAt: Date.now() }
        return fresh
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

function servable(at: number): Cyph247Quote | null {
  return cache && at - cache.fetchedAt < CYPH_247_STALE_TTL_MS ? cache.data : null
}

/** Latest 24x7 CYPH print, or null when nothing usable is known.
 *
 *  Fresh cache → returned at once. Stale-but-servable cache → returned at
 *  once while a refresh runs behind it (hand `waitUntil` in so the Workers
 *  runtime keeps the refresh alive past the response). No cache at all →
 *  waits at most `COLD_WAIT_MS` for the first print, then gives up for this
 *  response; the refresh keeps running for the next one.
 *
 *  Never throws: the quote route must keep serving Nasdaq data even if
 *  every crypto venue is unreachable. */
export async function getCyph247Quote(
  waitUntil?: (p: Promise<unknown>) => void
): Promise<Cyph247Quote | null> {
  const now = Date.now()
  if (cache && now - cache.fetchedAt < FRESH_TTL_MS) return cache.data

  const pending = refresh()
  const known = servable(now)
  if (known) {
    waitUntil?.(pending)
    return known
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const gaveUp = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), COLD_WAIT_MS)
  })
  try {
    const fresh = await Promise.race([pending, gaveUp])
    if (fresh) return fresh
    waitUntil?.(pending)
    // Re-read the clock: the wait above may have carried an almost-expired
    // cache past its window, and it must not be served as if it had not.
    return servable(Date.now())
  } finally {
    if (timer) clearTimeout(timer)
  }
}
