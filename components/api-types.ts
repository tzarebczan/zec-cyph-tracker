// Subsets of the existing /api/* responses that the beta UI consumes.
// Kept narrow so SWR caches dedupe cleanly with the legacy components
// using the same keys, and so adding a new field upstream never
// breaks the beta types.

export interface PricesHistoryPoint {
  timestamp: number
  date: string
  cyph: number | null
  btc: number | null
  zec: number
  ratio: number | null
  zecBtcRatio: number | null
}

export interface PriceRatioStats {
  avg24h: number | null
  avg7d: number | null
  avg30d: number | null
  avg3m: number | null
  vsAvg24h: number | null
  vsAvg7d: number | null
  vsAvg30d: number | null
  vsAvg3m: number | null
  // Optional for compatibility with price payloads cached before ratio
  // window changes and ZEC/BTC statistics were added.
  change24h?: number | null
  change7d?: number | null
  change30d?: number | null
  change90d?: number | null
}

export interface PricesResponse {
  cyphPriceBasis?: "post-split"
  /** Set when the route served its no-TTL stale mirror after an upstream
   *  failure. That entry never expires, so a consumer with a fresher
   *  alternative source should prefer the alternative. */
  stale?: boolean
  /** Status of daily equity history, independent of live and crypto quotes. */
  cyphHistory?: "cached" | "unavailable"
  cyphHistoryBasis?: "last-regular-trade"
  cyphQuoteOnHistoryBasis?: false
  history: PricesHistoryPoint[]
  current?: {
    cyph: { price: number | null; change24h: number | null }
    zec: { price: number | null; change24h: number | null }
    btc?: { price: number | null; change24h: number | null }
  }
  stats?: {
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
    ratio: PriceRatioStats
    zecBtcRatio?: PriceRatioStats
  }
}

export interface QuoteSnapshot {
  marketState: string
  regularMarketPrice: number | null
  /** Absolute $ change of the regular session vs the prior close.
   *  Used by the dashboard's "Today (regular)" line so users see
   *  the real intraday move regardless of which extended-hours
   *  session is currently driving the headline price. */
  regularMarketChange: number | null
  regularMarketChangePercent: number | null
  regularMarketPreviousClose: number | null
  /** Unix seconds of the most recent regular-session tick. Surfaced
   *  so the dashboard can detect "Yahoo says REGULAR but no trading
   *  is actually happening" days (US market holidays like Memorial
   *  Day or Thanksgiving, where Yahoo's marketState is on the wrong
   *  side of the calendar). */
  regularMarketTime: number | null
  preMarketPrice: number | null
  /** Yahoo's `preMarketChange` is `preMarketPrice - regularMarketPreviousClose`.
   *  Surfacing it lets the dashboard render an "AFT/PRE/OVN +$X.XX"
   *  delta line whenever the headline is sourced from extended hours,
   *  without having to re-derive the math client-side. */
  preMarketChange: number | null
  preMarketChangePercent: number | null
  preMarketTime: number | null
  postMarketPrice: number | null
  postMarketChange: number | null
  postMarketChangePercent: number | null
  postMarketTime: number | null
  overnightMarketPrice: number | null
  overnightMarketChange: number | null
  overnightMarketChangePercent: number | null
  overnightMarketTime: number | null
  /** 24x7 print from the tokenized CYPH share on Solana (Backpack
   *  Securities, redeemable 1:1) — or, as a last resort, the CYPH/USDT perp.
   *  Populated around the clock; the client only surfaces it while every US
   *  equity venue is shut (weekends, holidays, the Friday-night gap), when
   *  it is the only live market for CYPH. Change is vs the last regular
   *  close, matching Yahoo's extended-hours convention. */
  tokenMarketPrice: number | null
  tokenMarketChange: number | null
  tokenMarketChangePercent: number | null
  /** Unix seconds the 24x7 price was observed (fetch instant — the DEX
   *  feeds don't expose a trade timestamp). */
  tokenMarketTime: number | null
  tokenMarketSource: "jupiter" | "dexscreener" | "gate-perp" | null
  /** Venue label for tooltips, e.g. "Raydium · Solana". */
  tokenMarketVenue: string | null
  tokenMarketLiquidityUsd: number | null
  /** Route meta. `_stale` marks a payload whose Nasdaq data is a cached or
   *  fallback serve rather than a live fetch — the token fields beside it are
   *  still current, since the route attaches them per response. */
  _stale?: boolean
  _ageSec?: number
  _source?: string
  sharesOutstanding: number | null
  marketCap: number | null
  /** Shares traded during the most recent regular session. */
  regularMarketVolume: number | null
  /** Shares traded during pre-market (if available). */
  preMarketVolume: number | null
  /** Shares traded during after-hours (if available). */
  postMarketVolume: number | null
}

/** One price level of the book, ten of which make an MBP-10 snapshot. A side
 *  is null when the book was not that deep — Databento pads unfilled levels
 *  with a null sentinel, which is a real distinction from "zero size here". */
export interface CyphDepthLevel {
  bidPx: number | null
  bidSz: number
  /** Number of distinct orders resting at this level. */
  bidCt: number
  askPx: number | null
  askSz: number
  askCt: number
}

/** The closing book of one trading session. */
export interface CyphDepthBook {
  session: "OVERNIGHT" | "PRE" | "REGULAR" | "AFTER"
  /** Which venue's book this is. Nasdaq runs 04:00-20:00 ET; Blue Ocean ATS
   *  runs the overnight session, and they are genuinely different books
   *  rather than two views of one. */
  venue: "XNAS" | "OCEA"
  /** When this snapshot was taken, ms. The last book update inside the
   *  session, so effectively the session's closing book. */
  at: number
  /** The session bounds the snapshot was drawn from, ms. */
  windowStart: number
  windowEnd: number
  levels: CyphDepthLevel[]
  bestBid: number | null
  bestAsk: number | null
  mid: number | null
  spread: number | null
  spreadBps: number | null
  /** Resting shares / notional summed across the ten visible levels. Not the
   *  whole book — ten levels is the horizon, and on a thin name that can be a
   *  large fraction of it, but it is a horizon nonetheless. */
  bidShares: number
  askShares: number
  bidNotional: number
  askNotional: number
  /** Positive = more resting size bid than offered across those levels. */
  imbalancePct: number | null
}

export interface CyphDepthResponse {
  fetchedAt: number
  /** ET calendar date of the session set, `YYYY-MM-DD`. */
  sessionDate: string
  /** Latest instant the upstream has published, ms. Depth is embargoed 24h,
   *  so this trails real time by about a day and the UI must not present the
   *  book as live. */
  publishedThrough: number
  sessions: CyphDepthBook[]
  sessionsOk: number
  sessionsTotal: number
  /** Sessions of this day that have not published yet. Distinct from a
   *  failure: the venue simply has not released them, so the count exists to
   *  keep `sessionsOk` of `sessionsTotal` from reading as breakage while a
   *  day is still filling in. */
  pending: number
  /** True when every session of the day either produced a book or was
   *  definitively empty — i.e. nothing is missing because a request failed.
   *  An incomplete payload is still served (it is the best available) but is
   *  never pinned in the per-date cache, so the missing session is retried
   *  instead of being frozen in for the rest of the day. */
  complete: boolean
}

/** Which trading session a flow reading belongs to. Overnight is absent
 *  deliberately: Nasdaq does not publish the Blue Ocean ATS tape, so there is
 *  no overnight flow to report even though there is an overnight price. */
export type CyphFlowSessionId = "PRE" | "REGULAR" | "POST"

/** One executed print off the tape. */
export interface CyphPrint {
  /** ET clock as Nasdaq reports it, e.g. "16:28:53". Kept as the given string
   *  rather than parsed to an instant: the endpoint states no date, and
   *  inventing one would silently mis-stamp every print after a session
   *  rolls past midnight ET. */
  time: string
  price: number
  /** Shares. */
  size: number
  /** Tick-rule direction vs the last print at a different price. Null only
   *  for the oldest print we hold, which has nothing to compare against. */
  tick: "up" | "down" | null
}

/** Volume by price, aggregated over the prints held for one session. */
export interface CyphPriceLevel {
  price: number
  /** Total shares printed at this price. */
  size: number
  /** Shares that printed on an uptick / downtick. */
  upSize: number
  downSize: number
}

export interface CyphFlowSession {
  session: CyphFlowSessionId
  /** Consolidated last print of the session. */
  last: number | null
  /** Session change vs the prior regular close, as Nasdaq computes it.
   *  Null on REGULAR, where the endpoint does not carry it. */
  change: number | null
  changePct: number | null
  /** Official session totals. Unlike `prints`, these cover the WHOLE session
   *  and are the right basis for "how big was this session". */
  volume: number | null
  high: number | null
  low: number | null
  /** ET clock the session high / low printed at, when Nasdaq states it. */
  highAt: string | null
  lowAt: string | null
  /** Most recent prints, newest first — a sample, not the session. */
  prints: CyphPrint[]
  levels: CyphPriceLevel[]
  /** True whenever `prints` is non-empty, as a standing reminder that the
   *  tape is the most recent ~100 trades rather than the full session. Any
   *  histogram built from `levels` describes those prints only. */
  sampled: boolean
  /** Nasdaq's own freshness line, e.g. "Data last updated Aug 20, 2026 08:00
   *  PM ET." Surfaced verbatim so a closed-market reading can say which
   *  session it is showing instead of looking live. */
  asOf: string | null
  /** Upstream note, e.g. "Real-Time trades not available" outside hours. */
  message: string | null
}

/** Live top-of-book for CYPH, from Nasdaq's own public quote endpoint. One
 *  level per side — not depth — but genuinely current during a session, which
 *  the ten-level Databento book is not: that one is bounded by a publication
 *  boundary hours behind. The two are complements, so both are shown. */
export interface CyphLevel1 {
  bid: number | null
  ask: number | null
  bidSize: number | null
  askSize: number | null
  last: number | null
  /** Nasdaq's own words for the session, e.g. "Pre-Market", "Market Open". */
  marketStatus: string | null
  /** Nasdaq's `lastTradeTimestamp`, verbatim — it states a wall-clock ET time
   *  with no date on some paths, so re-stamping it would invent one. */
  asOf: string | null
  /** Nasdaq's own real-time assertion for this quote. False outside a
   *  session, when the fields describe the previous close rather than a live
   *  market, so the UI must not label those live. */
  isRealTime: boolean
}

/** How long a stored last-live book may be kept OR shown.
 *
 *  One constant for both ends on purpose. The server expiring the KV entry
 *  does not bind the client: SWR keeps the last successful payload, so once
 *  the entry lapses and the route starts refusing, a viewer would go on
 *  rendering the retained snapshot indefinitely — past the seven days at
 *  which its weekday-and-time label stops being unambiguous.
 *
 *  Four days: longer than the worst gap it must cover — a Friday close to a
 *  Tuesday open across a Monday holiday, about 3 days 8 hours — and short of
 *  the point where the label lies. */
export const CYPH_SNAPSHOT_MAX_AGE_MS = 4 * 24 * 60 * 60 * 1_000

/** A live CYPH order book from the depth bridge (Webull / Nasdaq TotalView).
 *  Shaped to match `CyphDepthBook`'s level fields so the same ladder, curve
 *  and imbalance components render either one. It is not the same thing
 *  though: this is the current session at full speed, that one is a closing
 *  snapshot of a session the venue has already published. */
export interface CyphLiveBook {
  venue: "XNAS"
  /** Calendar session name, or null outside a matching session. */
  session: "PRE" | "REGULAR" | "AFTER" | null
  /** The bridge's own phase string, e.g. "pre_market". */
  phase: string | null
  phaseDesc: string | null
  /** False when no session is matching. CYPH has no overnight ATS book, so the
   *  endpoint then serves the last resting post-market book — a snapshot, and
   *  it must not be labelled live. */
  live: boolean
  at: number
  levels: CyphDepthLevel[]
  bestBid: number | null
  bestAsk: number | null
  mid: number | null
  spread: number | null
  spreadBps: number | null
  bidShares: number
  askShares: number
  bidNotional: number
  askNotional: number
  imbalancePct: number | null
  last: number | null
  /** The prior session's close, taken from the upstream `raw.preClose`. The
   *  bridge's own `regularClose` is NOT this during regular hours — it reports
   *  the current close there, so a change computed against it would read 0%
   *  all session. */
  previousClose: number | null
  open: number | null
  high: number | null
  low: number | null
  /** Extended-session change as a ratio, as the bridge reports it. */
  extendedChangePct: number | null
  volume: number | null
  tradeTime: string | null
  /** True when the levels are the quote's best bid and ask only, because
   *  Webull returned no depth. That happens when the account's Nasdaq
   *  TotalView entitlement lapses (`ntvSize` 0) or when the depth call fails
   *  outright; the Level 1 quote still carries the top of book. Optional
   *  because stored snapshots predate the field: absent means full depth. */
  l1Only?: boolean
  /** Webull's own count of TotalView levels this account may see, passed
   *  through by the bridge when it has it. 0 with empty sides is a missing
   *  entitlement, not an empty market. */
  ntvSize?: number | null
}

/** One pool backing the tokenized CYPH share on Solana. */
export interface CyphSolanaPool {
  /** DEX name as DexScreener labels it, e.g. "raydium". */
  dex: string
  pairAddress: string
  /** The pool's other side — SOL, USDC, and so on. */
  quoteSymbol: string
  liquidityUsd: number | null
  volume24hUsd: number | null
}

/** Depth of the Solana CYPH pools, probed through Jupiter.
 *
 *  An AMM has no resting orders, so these levels are not a queue of
 *  counterparties: each is the size fillable between the previous rung's
 *  average price and this one's, derived from real routed quotes. The
 *  cumulative shape a depth chart draws from it is the genuine fillable
 *  depth, which is what the equity curve plots too — see lib/cyph-solana-depth. */
export interface CyphSolanaBook {
  /** Midpoint of the two touch rungs — the average fill on the smallest probe
   *  each way. Close to the pool's spot price but not identical to it: the two
   *  differ by roughly half the touch spread, so this will not match the
   *  headline 24x7 price to the cent. */
  mid: number | null
  bestBid: number | null
  bestAsk: number | null
  spread: number | null
  spreadBps: number | null
  /** Notional both touch prices were measured at. An AMM's spread is a
   *  function of trade size, so the size travels with the number. */
  touchNotionalUsd: number
  /** Realized USD at the outermost rung that survived, per side. A depth
   *  figure equal to it was never actually crossed — the probe simply ran out
   *  of ladder — so it is a floor ("at least this much"), and the UI marks it
   *  as one. */
  probedTopUsd: { bid: number; ask: number }
  levels: CyphDepthLevel[]
  bidShares: number
  askShares: number
  bidNotional: number
  askNotional: number
  imbalancePct: number | null
  /** Realized USD tradeable before the average fill is 1% / 2% from mid.
   *  Zero means the band is narrower than the smallest probe, so the honest
   *  answer is "under the probe size" rather than "none". Null only when the
   *  side has no rungs at all. */
  depth1PctUsd: { bid: number | null; ask: number | null }
  depth2PctUsd: { bid: number | null; ask: number | null }
  /** Venues the routed quotes touched CYPH through. */
  routedVia: string[]
  pools: CyphSolanaPool[]
  totalLiquidityUsd: number | null
  volume24hUsd: number | null
  /** When the probe ran, ms. */
  at: number
}

export interface CyphSolanaDepthResponse {
  fetchedAt: number
  book: CyphSolanaBook
}

export interface CyphLiveBookResponse {
  fetchedAt: number
  /** Null when the bridge has no live book to give — overnight, a weekend, or
   *  an outage. A null book is not an error: `lastLive` may still describe
   *  where the market actually finished. */
  book: CyphLiveBook | null
  /** The most recent genuinely live book the bridge served, kept so the
   *  overnight and weekend gaps have something truthful to show.
   *
   *  This is what the market last looked like, not what it looks like now,
   *  and `at` says when. It exists because the alternative fallback — the
   *  delayed Databento session book — is embargoed a full day for Nasdaq, so
   *  between 20:00 and 04:00 ET the best it can offer is the PREVIOUS day's
   *  close rather than the one a few minutes old. */
  lastLive?: CyphLiveBook
}

export interface CyphFlowResponse {
  fetchedAt: number
  /** Prior regular-session close, the reference the session changes are
   *  measured against. */
  previousClose: number | null
  sessions: CyphFlowSession[]
  sourcesOk: number
  sourcesTotal: number
  /** Live top-of-book, when Nasdaq answered. Null when it did not — the tape
   *  and the quote are separate requests and either can fail alone. */
  level1: CyphLevel1 | null
  /** Set when the payload is a mirror served because upstream was down. */
  stale?: boolean
}

export interface CyphVolumeResponse {
  volume24h: number | null
  volume1w: number | null
  avg7d: number | null
  deltaVs7dAvgPct: number | null
  fetchedAt: number
  error?: string
}

export interface CypherpunkMnavResponse {
  mnav: number | null
  enterpriseValue: number | null
  netAssetValue: number | null
  marketCap: number | null
  fullyDilutedShares: number | null
  zecHoldings: number | null
  source: string
  fetchedAt: number
  stale?: boolean
  message?: string
}

export interface MarketCoin {
  rank: number
  symbol: string
  name: string
  marketCap: number | null
  fdv?: number | null
  circulatingSupply: number | null
  price?: number | null
  change24h?: number | null
  /** Coin logo URL (CoinMarketCap or CoinPaprika depending on which
   *  upstream the /api/markets route served from). May be null when the
   *  upstream omitted an id; the `CoinLogo` primitive handles missing
   *  URLs + 404s with a monogram fallback. */
  image?: string | null
}

export interface MarketsResponse {
  coins: MarketCoin[]
  /** Set when the route served its last-good CMC snapshot after the upstream
   *  failed (`app/api/markets/route.ts`). The rows are real but as old as the
   *  outage, so a consumer with a live alternative should prefer it. */
  stale?: boolean
}

export interface ShieldedBreakdown {
  /** Total on-chain ZEC supply (circulating / mined) from cipherscan's
   *  Zebra node. Optional for back-compat with older cached payloads. */
  chainSupply?: number
  total: number
  sprout: number
  sapling: number
  orchard: number
  ironwood: number
  lockbox: number
  transparent: number
  pct: number
  source: string
}

export interface ZecStatsResponse {
  rank: number | null
  marketCap: number | null
  price: number | null
  change24h: number | null
  mcapChange24h: number | null
  mcapChange7d: number | null
  mcapChange30d: number | null
  mcapSeries: [number, number][]
  volume24h: number | null
  volumeSeries: [number, number][]
  circulating: number | null
  total: number | null
  max: number
  ath: number | null
  athChangePct: number | null
  shielded: number | null
  shieldedPct: number | null
  shieldedBreakdown: ShieldedBreakdown | null
  shieldedSource: string | null
  fetchedAt: number
  stale?: boolean
}

export interface HoldingsTx {
  id: string
  date: string
  /** `mined` rows carry an amount and no price: they are cypherpunk.com's
   *  periodic ZEC-mined disclosures, dated at the end of the period covered. */
  type: "buy" | "sell" | "mined"
  assetSymbol: string
  assetName: string
  amount: number | null
  unitPrice: number | null
  totalValue: number | null
}

export interface HoldingsResponse {
  transactions: HoldingsTx[]
  summary: {
    /** Bought minus sold plus mined — cypherpunk.com's `zecHoldings` basis. */
    totalZec: number
    /** ZEC from mining disclosures, already counted in `totalZec`. */
    minedZec: number
    totalCostUSD: number
    /** Per ZEC bought; mined coins are not in the denominator. */
    avgCostPerZec: number | null
    transactionCount: number
    buyCount: number
    sellCount: number
    firstTransactionAt: string | null
    lastTransactionAt: string | null
  }
  supply: {
    circulating: number | null
    max: number
    pctOfCirculating: number | null
    pctOfMax: number | null
    targetPct: number
    progressTowardTarget: number | null
  }
  /** Disclosed mining capital deployment plus the published ZEC-mined
   *  figures. Null until cypherpunk reports an outlay. */
  mining: {
    investedUSD: number
    startedAt: string
    outlays: number
    /** Oldest first. Each covers `from`..`to` inclusive (YYYY-MM-DD). */
    disclosures: { zec: number; from: string; to: string; days: number }[]
    officialMinedZec: number
    officialThrough: string | null
  } | null
  /** Network pool shares as listed on cypherpunk.com, largest first. */
  miningPools: { name: string; share: number; blocks: number }[]
  /** Total non-ZEC investment at cost (mining plus other stakes). */
  investmentsAtCost: number | null
  fetchedAt: number
}

/** A single ZEC trading pair on a single exchange, normalised across
 *  upstreams. Powers both the at-a-glance "TOP MARKETS" strip on the dashboard
 *  and the full `/stats` exchanges treemap. */
export interface ZecMarketTicker {
  /** Display name of the exchange (e.g. "Binance", "Coinbase Exchange"). */
  exchange: string
  /** CoinGecko's stable identifier for the exchange, used as a stable key. */
  exchangeId: string
  /** Optional exchange logo URL — CG returns one for most major exchanges. */
  exchangeLogo: string | null
  /** Base / target asset symbols (e.g. ZEC / USDT). */
  base: string
  target: string
  /** Concatenated `BASE/TARGET` for display. */
  pair: string
  /** Last reported trade price in USD (CoinGecko's `converted_last.usd`). */
  lastPriceUsd: number | null
  /** 24h volume converted to USD. */
  volumeUsd24h: number | null
  /** Share of the total ZEC volume across all tracked exchanges, [0, 1]. */
  volumeShare: number
  /** CoinGecko's confidence rating: "green" | "yellow" | "red" | null.
   *  Surfaced so the heat-map can dim untrusted exchanges without removing
   *  them entirely. */
  trustScore: string | null
  /** Spread between bid + ask, percent (CG's `bid_ask_spread_percentage`). */
  bidAskSpread: number | null
  /** Hyperlink to the trading pair on the exchange's site (CG's
   *  `trade_url`). */
  tradeUrl: string | null
}

/** Aggregation across all pairs hosted by a single exchange. */
export interface ZecExchangeAgg {
  exchange: string
  exchangeId: string
  exchangeLogo: string | null
  /** Sum of all pair volumes (USD) hosted by this exchange. */
  volumeUsd24h: number
  /** Share of the total ZEC volume (across all exchanges), [0, 1]. */
  share: number
  /** Number of distinct ZEC pairs the exchange lists. */
  marketCount: number
  /** Worst trust score across this exchange's ZEC pairs, lowercased. */
  trustScore: string | null
  /** Percent change of this exchange's 24h-rolling volume vs the
   *  reference snapshot picked from the rolling KV ring. Picked entry
   *  is the one closest to T-24h within ±2h when steady state; during
   *  warm-up (first day after deploy) we fall back to the OLDEST
   *  snapshot in the ring, so this field can read e.g. "+8% vs 4h
   *  ago" before settling on a true "vs prev day" compare. The actual
   *  window the change was computed over is in
   *  `volumeChangeWindowHours`. `null` when no reference snapshot is
   *  available (very first fetch on an empty ring) or when the exchange
   *  wasn't in the reference snapshot. */
  volumeChange24h: number | null
  /** Hours of history the change was computed over. ~24 in steady
   *  state; smaller during the first ~24h after deploy. UI uses this
   *  to label tooltips honestly ("vs 4h ago" rather than misleading
   *  "vs prev day"). null whenever volumeChange24h is null. */
  volumeChangeWindowHours: number | null
}

/** Aggregation across all exchanges for a single trading pair. */
export interface ZecPairAgg {
  pair: string
  volumeUsd24h: number
  share: number
  marketCount: number
}

export interface ZecExchangesResponse {
  /** Sum of `volumeUsd24h` across every tracked pair. */
  total24hVolumeUsd: number
  /** Total number of distinct pairs tracked. */
  marketCount: number
  /** Distinct exchange count. */
  exchangeCount: number
  /** All pairs, sorted by `volumeUsd24h` descending. */
  markets: ZecMarketTicker[]
  /** Per-exchange aggregations, sorted by `volumeUsd24h` descending. */
  byExchange: ZecExchangeAgg[]
  /** Per-pair aggregations (ZEC/USDT, ZEC/USD, ...) sorted descending. */
  byPair: ZecPairAgg[]
  /** "coingecko" | "stale" — which path served this payload. */
  source: string
  fetchedAt: number
  /** True when the long-lived stale mirror was served because the
   *  upstream call failed. */
  stale?: boolean
}

export interface ShieldingFlowTotals {
  inZec: number
  outZec: number
  netZec: number
  inUsd: number
  outUsd: number
  netUsd: number
  inTx: number
  outTx: number
}

export interface ShieldingBucket extends ShieldingFlowTotals {
  key: string
  label: string
}

export interface ShieldingBlockBucket extends ShieldingFlowTotals {
  block: number
  time: string | null
}

export interface ShieldingTransferOutput {
  recipient: string | null
  valueZec: number
  valueUsd: number | null
}

export interface ShieldingTransfer {
  direction: "in" | "out"
  hash: string
  block: number
  time: string
  amountZec: number
  amountUsd: number | null
  inputCount: number | null
  outputCount: number | null
  recipients: ShieldingTransferOutput[]
  explorerUrl: string
}

export type PostUnshieldStatus =
  | "held"
  | "spent"
  | "reshielded"
  | "reused"
  | "unknown"

export type PostUnshieldReshieldType = "full" | "partial"

export interface PostUnshieldEvent {
  hash: string
  block: number
  time: string
  amountZec: number
  shieldedTouch: boolean
}

export interface PostUnshieldTrace {
  hash: string
  block: number
  time: string
  amountZec: number
  amountUsd: number | null
  address: string
  status: PostUnshieldStatus
  outputSpent: boolean | null
  balanceZec: number | null
  totalReceivedZec: number | null
  totalSentZec: number | null
  txCount: number | null
  lastSeen: string | null
  nextSpend: PostUnshieldEvent | null
  reshield: PostUnshieldEvent | null
  reshieldType: PostUnshieldReshieldType | null
  priorShieldSource: PostUnshieldEvent | null
  explorerUrl: string
  addressUrl: string
}

export interface PostUnshieldSummary {
  traced: number
  held: number
  spent: number
  reshielded: number
  reshieldedFull: number
  reshieldedPartial: number
  reused: number
  unknown: number
  priorShieldSource: number
  tracedZec: number
  heldZec: number
  spentZec: number
  reshieldedZec: number
  reusedZec: number
}

export interface ShieldingDetailsResponse {
  activation: {
    label: string
    block: number
    time: string
    outQuery: string
    inQuery: string
  }
  network: {
    blockHeight: number | null
    bestBlockTime: string | null
    priceUsd: number | null
    hashrate24h: number | null
  }
  totals: {
    sinceActivation: ShieldingFlowTotals
    lastHour: ShieldingFlowTotals
    last24h: ShieldingFlowTotals
    last7d: ShieldingFlowTotals
  }
  series: {
    hourly: ShieldingBucket[]
    daily: ShieldingBucket[]
  }
  blocks: {
    latest: ShieldingBlockBucket[]
    topOut: ShieldingBlockBucket[]
    topNet: ShieldingBlockBucket[]
  }
  recentOut: ShieldingTransfer[]
  recentIn: ShieldingTransfer[]
  counts: {
    outFetched: number
    outTotalRows: number | null
    inFetched: number
    inTotalRows: number | null
    maxRows: number
    truncated: boolean
    rateLimited: boolean
    errors: string[]
    recipientDetails: number
  }
  source: {
    stats: string
    out: string
    in: string
    details: string
  }
  notes: string[]
  fetchedAt: number
  stale?: boolean
}

/** `/api/shielding-details?summary` — the totals without the series and
 *  transfer rows. What the dashboard banner reads. */
export type ShieldingSummaryResponse = Pick<
  ShieldingDetailsResponse,
  "activation" | "network" | "totals" | "fetchedAt" | "stale"
>

export type UnshieldingPeriod = "1h" | "12h" | "1d" | "1w" | "1m" | "all"
export type UnshieldingSort = "recent" | "largest"

export interface UnshieldingsResponse {
  activation: {
    label: string
    block: number
    time: string
  }
  pool: "ironwood" | "orchard" | "sapling" | "all"
  period: UnshieldingPeriod
  sort: UnshieldingSort
  cutoffTime: string
  fetchedAt: number
  totals: {
    outZec: number
    outUsd: number | null
    outTx: number
  }
  postUnshield: {
    summary: PostUnshieldSummary
    traces: PostUnshieldTrace[]
  }
  analysis: {
    total: number
    analyzed: number
    remaining: number
    complete: boolean
    warming: boolean
    cacheHits: number
    inventoryComplete: boolean
    refreshing: number
  }
  pagination: {
    limit: number
    total: number
    returned: number
    hasNext: boolean
    nextCursor: number | null
    nextCursorId: number | null
    reachedPeriodEnd: boolean
  }
  source: {
    flows: string
    list: string
  }
  notes: string[]
  stale?: boolean
}

export interface OrchardRiskHistoryPoint {
  timestamp: number
  price: number
}

export interface OrchardRiskResponse {
  question: string
  slug: string
  url: string
  description: string
  yesPrice: number | null
  noPrice: number | null
  yesBid: number | null
  yesAsk: number | null
  spread: number | null
  lastTradePrice: number | null
  volume: number | null
  volume24h: number | null
  liquidity: number | null
  openInterest: number | null
  startDate: string | null
  endDate: string | null
  updatedAt: string | null
  fetchedAt: number
  history: OrchardRiskHistoryPoint[]
  source: {
    event: string
    history: string | null
  }
  stale?: boolean
}

// ---------------------------------------------------------------------------
// /api/zec-depth — aggregated order-book depth, trade tape and intraday
// microstructure. Mirrors the wire shape built in app/api/zec-depth/route.ts;
// see that file's header for how the exchange books are stitched together.
// ---------------------------------------------------------------------------

export interface DepthBin {
  /** Outer edge of the bin, in bps from the consensus mid. */
  bps: number
  bidUsd: number
  askUsd: number
  bidCumUsd: number
  askCumUsd: number
}

export interface DepthLadderRow {
  bps: number
  bidUsd: number
  askUsd: number
  bidZec: number
  askZec: number
  /** (bid - ask) / (bid + ask) inside this distance. Positive = bid-heavy. */
  imbalance: number | null
}

export interface DepthWall {
  side: "bid" | "ask"
  price: number
  usd: number
  zec: number
  bps: number
  exchanges: number
}

export interface DepthImpactRow {
  usd: number
  buyBps: number | null
  sellBps: number | null
  buyPrice: number | null
  sellPrice: number | null
}

export interface DepthMarket {
  /** e.g. "ZEC/USDC". */
  pair: string
  ok: boolean
  carried: boolean
  ageMs: number
  fallback: boolean
  error: string | null
  /** Resting within ±1% of this market's mid, converted to dollars. */
  depthUsd: number
  spreadBps: number | null
  /** This market's mid against the consensus mid, in bps. For a non-USD
   *  quote this includes the exchange rate, which is why a EUR or BTC book
   *  can show a basis far larger than any USD book's. */
  basisBps: number | null
  levels: number
}

export interface DepthExchange {
  id: string
  name: string
  pair: string
  /** Whether we have a usable book at all — live or carried. */
  ok: boolean
  /** True when this exchange failed to refresh and its last good book is
   *  being carried forward. Depth still counts; touch and basis are `ageMs`
   *  old. */
  carried: boolean
  /** Age of the book in ms. Zero for a live fetch. */
  ageMs: number
  /** True when the primary host failed and a fallback host answered. */
  fallback: boolean
  /** Set whenever the live fetch failed, including when a book was carried. */
  error: string | null
  mid: number | null
  bestBid: number | null
  bestAsk: number | null
  spreadBps: number | null
  bidUsd: number
  askUsd: number
  depthUsd: number
  share: number
  /** Exchange mid vs consensus mid, in bps. Positive = trading rich. */
  basisBps: number | null
  /** Summed across this exchange's markets. */
  levels: number
  /** Every ZEC market we read on this exchange, so a row that is up on its
   *  main book but down on a thin pair can say so. */
  markets: DepthMarket[]
}

export interface TapeWindow {
  minutes: number
  buyUsd: number
  sellUsd: number
  deltaUsd: number
  /** buyUsd / (buyUsd + sellUsd), or null when the window saw no volume. */
  pressure: number | null
  trades: number
  /** Exchange names actually summed for this window. */
  exchanges: string[]
  /** How many live tape exchanges had trade history reaching back the whole
   *  window. Fewer than `exchangesLive` means the totals under-state real
   *  flow; zero means not even the summed exchanges had the full window. */
  covered: number
  /** Live tape exchanges in this snapshot, whether or not they covered. */
  exchangesLive: number
}

export interface TapePrint {
  id: string
  ts: number
  side: "buy" | "sell"
  usd: number
  price: number
  zec: number
  exchange: string
}

export interface CvdPoint {
  ts: number
  cum: number
}

export interface DepthMicroStats {
  price: number | null
  high24h: number | null
  low24h: number | null
  rangePct24h: number | null
  vwap24h: number | null
  vwapPremiumBps: number | null
  vol24hPct: number | null
  vol7dPct: number | null
  vol30dPct: number | null
  atr24hPct: number | null
  volumeZec24h: number | null
  high7d: number | null
  low7d: number | null
  high30d: number | null
  low30d: number | null
  trend: {
    m5: number | null
    m15: number | null
    h1: number | null
    h4: number | null
    h24: number | null
  }
  candles: {
    startTs: number
    endTs: number
    stepMs: number
    closes: number[]
  } | null
}

export interface ZecDepthResponse {
  mid: number | null
  bestBid: number | null
  bestAsk: number | null
  spreadBps: number | null
  bins: DepthBin[]
  ladder: DepthLadderRow[]
  imbalance1pct: number | null
  walls: DepthWall[]
  impact: DepthImpactRow[]
  exchanges: DepthExchange[]
  tape: {
    windows: TapeWindow[]
    prints: TapePrint[]
    cvd: CvdPoint[]
    /** Notional floor a trade had to clear to appear in `prints`. */
    minPrintUsd: number
    /** How far back `prints` looks. */
    printWindowMinutes: number
  }
  micro: DepthMicroStats | null
  totals: { bidUsd: number; askUsd: number }
  maxBps: number
  /** How far out the market-impact walk was allowed to fill, in bps. */
  impactMaxBps: number
  /** Exchanges contributing a book, live or carried. */
  exchangesOk: number
  /** Of those, how many answered this poll. */
  exchangesLive: number
  exchangesTotal: number
  /** Individual order books contributing, across all exchanges. An exchange
   *  usually hosts more than one ZEC market. */
  marketsOk: number
  marketsTotal: number
  fetchedAt: number
  stale?: boolean
}
