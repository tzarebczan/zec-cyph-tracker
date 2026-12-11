"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import type { PricesHistoryPoint } from "./api-types"
import { CYPH_SPLIT_MULTIPLIER } from "@/lib/cyph-split"

import {
  EMPTY_PORTFOLIO,
  PORTFOLIO_KEY,
  loadLocalPortfolio,
  readSavedPortfolio,
  savePostSplitPortfolio,
  type PortfolioState,
} from "@/lib/portfolio-storage"
export type { PortfolioState } from "@/lib/portfolio-storage"

const PORTFOLIO_EVENT = "cyphzec:portfolio"

export type PortfolioWindow = "1D" | "1W" | "1M" | "3M" | "6M"

/** What a performance reading covers. Every number the performance panel
 *  shows is scoped, so a reading can never silently describe a different
 *  holding than the one selected. */
export type PortfolioScope = "total" | "cyph" | "zec"
export const PORTFOLIO_SCOPES: readonly PortfolioScope[] = [
  "total",
  "cyph",
  "zec",
]

export interface PortfolioWindowMetric {
  key: PortfolioWindow
  label: string
  value: number | null
  pct: number | null
  baseline: number | null
}

export interface PortfolioHistoryPoint {
  timestamp: number
  date: string
  /** Null on a day the portfolio as a whole cannot be valued - a mixed
   *  portfolio at a weekend, where CYPH has no candle. The row is still kept
   *  because the single-asset scopes can plot it; each series drops its own
   *  null points when it builds its path. */
  value: number | null
  cyph: number | null
  zec: number | null
}

export interface PortfolioMetrics {
  cyphValue: number | null
  zecValue: number | null
  totalValue: number | null
  totalCost: number | null
  costBasisComplete: boolean
  totalPnl: number | null
  totalPnlPct: number | null
  cyphPreviousCloseValue: number | null
  zecPreviousCloseValue: number | null
  previousCloseValue: number | null
  cyphDailyChange: number | null
  cyphDailyChangePct: number | null
  zecDailyChange: number | null
  zecDailyChangePct: number | null
  dailyChange: number | null
  dailyChangePct: number | null
  /** One set of windows per scope. The CYPH and ZEC sets are measured against
   *  that asset's own baseline, so switching scope moves the cells and not
   *  just the chart. */
  windows: Record<PortfolioScope, PortfolioWindowMetric[]>
  history: PortfolioHistoryPoint[]
}

/** The live value a scope's deltas are measured from. */
export function scopeValue(
  metrics: PortfolioMetrics,
  scope: PortfolioScope
): number | null {
  if (scope === "cyph") return metrics.cyphValue
  if (scope === "zec") return metrics.zecValue
  return metrics.totalValue
}

const WINDOW_DAYS: Record<PortfolioWindow, number> = {
  "1D": 1,
  "1W": 7,
  "1M": 30,
  "3M": 90,
  "6M": 180,
}

function samePortfolioState(a: PortfolioState, b: PortfolioState): boolean {
  return (
    a.cyphShares === b.cyphShares &&
    a.zecCoins === b.zecCoins &&
    a.cyphAvgCost === b.cyphAvgCost &&
    a.zecAvgCost === b.zecAvgCost
  )
}

/** History window both portfolio surfaces read. 270 days - the route's
 *  maximum - because a window baseline is the newest candle at least N days
 *  old, and a history that starts exactly N days ago has no such candle. At
 *  180 the 6M cell read "--" permanently; at 90 the dashboard tile's 90D cell
 *  did. Shared so the two surfaces hit one cache entry. */
export const PORTFOLIO_HISTORY_KEY = "/api/prices?days=270"

/** The last daily close before today. Compares UTC day keys derived from each
 *  point's timestamp, NOT the payload's `date` field: that field is a display
 *  string ("Aug 26"), so `row.date < "2026-08-27"` was false for every row and
 *  this always returned null. The daily change happened to survive on a
 *  `change24h` fallback that the route derives from this same history - but any
 *  gap in that field silently blanked the day's numbers while the close sat
 *  right here in the payload. */
export function previousCloseFromHistory(
  history: PricesHistoryPoint[],
  key: "cyph" | "zec"
): number | null {
  const today = new Date().toISOString().slice(0, 10)
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const row = history[index]
    const value = row[key]
    if (value == null || !Number.isFinite(value)) continue
    if (new Date(row.timestamp).toISOString().slice(0, 10) < today) return value
  }
  return null
}

/** Percent change over a rolling 24 hours for ZEC, in one place so the
 *  dashboard tiles and the portfolio page cannot drift apart on it - they
 *  already had, by 4 percentage points.
 *
 *  ZEC trades continuously, so its day move is a rolling 24h change and NOT a
 *  comparison against a UTC-midnight candle boundary. The `/api/prices` daily
 *  figure is that boundary comparison, which is why it sits last: measured
 *  live, it read +0.65% against yesterday's candle while the market had moved
 *  +4.51% in the preceding 24 hours. CMC (via `/api/markets`) comes first so
 *  the number matches coinmarketcap.com; CoinGecko's `/api/zec-stats` is
 *  cached for about an hour, so it is a fallback rather than a source.
 *
 *  CYPH is an equity and does NOT belong here: its day is bounded by the
 *  previous regular close, which `quote.regularMarketPreviousClose` gives. */
export function zecRollingDayPct(sources: {
  /** `/api/markets` - CMC's rolling 24h. */
  marketsPct?: number | null
  /** `/api/markets` served its last-good snapshot because CMC failed. The row
   *  is real but as old as the outage, and a non-null stale percentage would
   *  otherwise outrank a healthy fallback and freeze the day's numbers for as
   *  long as CMC is down. Skipped here rather than at each call site, so the
   *  rule cannot be applied on one surface and forgotten on the other. */
  marketsStale?: boolean
  /** `/api/zec-stats` - CoinGecko, cached ~1h. */
  zecStatsPct?: number | null
  /** `/api/prices` stats block. */
  pricesStatsPct?: number | null
  /** `/api/prices` current block - the daily-candle approximation. */
  pricesCurrentPct?: number | null
}): number | null {
  for (const pct of [
    sources.marketsStale ? null : sources.marketsPct,
    sources.zecStatsPct,
    sources.pricesStatsPct,
    sources.pricesCurrentPct,
  ]) {
    if (pct != null && Number.isFinite(pct)) return pct
  }
  return null
}

/** The price a percentage move started from. */
export function priceBeforePct(
  price: number | null | undefined,
  pct: number | null | undefined
): number | null {
  if (price == null || pct == null) return null
  if (!Number.isFinite(price) || !Number.isFinite(pct)) return null
  const divisor = 1 + pct / 100
  return divisor > 0 ? price / divisor : null
}

export function hasPortfolioData(state: PortfolioState): boolean {
  return state.cyphShares > 0 || state.zecCoins > 0
}

export function usePortfolioState(): [
  PortfolioState,
  <K extends keyof PortfolioState>(key: K, value: PortfolioState[K]) => void,
  boolean,
  boolean,
] {
  const [state, setState] = useState<PortfolioState>(EMPTY_PORTFOLIO)
  const [hydrated, setHydrated] = useState(false)
  const [saved, setSaved] = useState(false)
  const stateRef = useRef(state)
  const canReadCurrent = useRef(true)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const apply = (next: PortfolioState) => {
    stateRef.current = next
    setState(prev => samePortfolioState(prev, next) ? prev : next)
  }

  useEffect(() => {
    const refresh = () => {
      try { apply(loadLocalPortfolio(window.localStorage, CYPH_SPLIT_MULTIPLIER)) } catch { /* Keep the in-memory state. */ }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === PORTFOLIO_KEY || event.key === null) refresh()
    }
    const onPortfolio = (event: Event) => {
      const detail = (event as CustomEvent<PortfolioState>).detail
      if (detail) apply(detail)
    }
    window.addEventListener("storage", onStorage)
    window.addEventListener(PORTFOLIO_EVENT, onPortfolio)
    refresh()
    setHydrated(true)
    return () => {
      window.removeEventListener("storage", onStorage)
      window.removeEventListener(PORTFOLIO_EVENT, onPortfolio)
      clearTimeout(savedTimer.current)
    }
  }, [])

  const setField = <K extends keyof PortfolioState>(
    key: K,
    value: PortfolioState[K]
  ) => {
    if (!hydrated) return
    let next = { ...stateRef.current, [key]: value }
    try {
      const storage = window.localStorage
      const current = canReadCurrent.current ? readSavedPortfolio(storage) : null
      if (current) next = { ...current, [key]: value }
      next = savePostSplitPortfolio(storage, next)
      canReadCurrent.current = true
      window.dispatchEvent(new CustomEvent(PORTFOLIO_EVENT, { detail: next }))
      setSaved(true)
      clearTimeout(savedTimer.current)
      savedTimer.current = setTimeout(() => setSaved(false), 1100)
    } catch {
      canReadCurrent.current = false
    }
    apply(next)
  }

  return [state, setField, saved, hydrated]
}

/** A holding's worth at a price. Zero quantity is worth zero (not unknown);
 *  a held quantity with no price is unknown, which is what keeps a missing
 *  candle out of a baseline instead of counting it as $0. */
function holdingValue(
  quantity: number,
  price: number | null | undefined
): number | null {
  if (quantity <= 0) return 0
  return price != null && Number.isFinite(price) ? quantity * price : null
}

function portfolioValue(
  state: PortfolioState,
  cyphPrice: number | null | undefined,
  zecPrice: number | null | undefined
): number | null {
  const cyphPart = holdingValue(state.cyphShares, cyphPrice)
  const zecPart = holdingValue(state.zecCoins, zecPrice)
  return cyphPart == null || zecPart == null ? null : cyphPart + zecPart
}

function pointValue(state: PortfolioState, point: PricesHistoryPoint): number | null {
  return portfolioValue(state, point.cyph, point.zec)
}

/** Value of the scope's holding at the newest candle that is at least
 *  `daysBack` old. Candles the scope has no price for are skipped, which
 *  matters because CYPH does not trade on weekends: a 30-day lookback that
 *  lands on a Saturday walks back to Friday rather than reporting nothing. */
function baselineAt(
  history: PricesHistoryPoint[],
  daysBack: number,
  valueAt: (point: PricesHistoryPoint) => number | null
): number | null {
  const cutoff = Date.now() - daysBack * 86400_000
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const row = history[index]
    if (row.timestamp > cutoff) continue
    const value = valueAt(row)
    if (value != null) return value
  }
  return null
}

function buildWindows(
  live: number | null,
  previousCloseValue: number | null,
  history: PricesHistoryPoint[],
  valueAt: (point: PricesHistoryPoint) => number | null
): PortfolioWindowMetric[] {
  return (Object.keys(WINDOW_DAYS) as PortfolioWindow[]).map((key) => {
    // 1D is the only window measured off a session close rather than a
    // calendar lookback, so it agrees with the live tile above it.
    const baseline =
      key === "1D" ? previousCloseValue : baselineAt(history, WINDOW_DAYS[key], valueAt)
    return {
      key,
      label: key,
      value: live != null && baseline != null ? live - baseline : null,
      pct: pctChange(live, baseline),
      baseline,
    }
  })
}

function pctChange(value: number | null, baseline: number | null): number | null {
  if (value == null || baseline == null || baseline <= 0) return null
  return ((value - baseline) / baseline) * 100
}

export function computePortfolioMetrics({
  state,
  cyphPrice,
  zecPrice,
  cyphPreviousClose,
  zecPreviousClose,
  history,
}: {
  state: PortfolioState
  cyphPrice: number | null
  zecPrice: number | null
  cyphPreviousClose: number | null
  zecPreviousClose: number | null
  history: PricesHistoryPoint[]
}): PortfolioMetrics {
  const cyphValue = holdingValue(state.cyphShares, cyphPrice)
  const zecValue = holdingValue(state.zecCoins, zecPrice)
  const totalValue =
    cyphValue != null && zecValue != null ? cyphValue + zecValue : null

  const cyphCost =
    state.cyphShares > 0 && state.cyphAvgCost != null
      ? state.cyphShares * state.cyphAvgCost
      : state.cyphShares > 0
        ? null
        : 0
  const zecCost =
    state.zecCoins > 0 && state.zecAvgCost != null
      ? state.zecCoins * state.zecAvgCost
      : state.zecCoins > 0
        ? null
        : 0
  const costBasisComplete = cyphCost != null && zecCost != null
  const totalCost = costBasisComplete ? cyphCost + zecCost : null
  const totalPnl =
    totalValue != null && totalCost != null ? totalValue - totalCost : null

  const cyphPreviousCloseValue = holdingValue(state.cyphShares, cyphPreviousClose)
  const zecPreviousCloseValue = holdingValue(state.zecCoins, zecPreviousClose)
  const previousCloseValue =
    cyphPreviousCloseValue != null && zecPreviousCloseValue != null
      ? cyphPreviousCloseValue + zecPreviousCloseValue
      : null
  const cyphDailyChange =
    cyphValue != null && cyphPreviousCloseValue != null
      ? cyphValue - cyphPreviousCloseValue
      : null
  const zecDailyChange =
    zecValue != null && zecPreviousCloseValue != null
      ? zecValue - zecPreviousCloseValue
      : null
  const dailyChange =
    totalValue != null && previousCloseValue != null
      ? totalValue - previousCloseValue
      : null

  const windows: Record<PortfolioScope, PortfolioWindowMetric[]> = {
    total: buildWindows(totalValue, previousCloseValue, history, (point) =>
      portfolioValue(state, point.cyph, point.zec)
    ),
    cyph: buildWindows(cyphValue, cyphPreviousCloseValue, history, (point) =>
      holdingValue(state.cyphShares, point.cyph)
    ),
    zec: buildWindows(zecValue, zecPreviousCloseValue, history, (point) =>
      holdingValue(state.zecCoins, point.zec)
    ),
  }

  const chartHistory = history
    .map((point): PortfolioHistoryPoint | null => {
      const value = pointValue(state, point)
      const cyph = holdingValue(state.cyphShares, point.cyph)
      const zec = holdingValue(state.zecCoins, point.zec)
      // Keep a row any one scope can plot. Requiring a whole-portfolio value
      // dropped every weekend from a mixed portfolio, because CYPH has no
      // candle then - which left the ZEC chart weekday-only while the ZEC
      // window cells were measuring against the very candles it had discarded.
      if (value == null && cyph == null && zec == null) return null
      return { timestamp: point.timestamp, date: point.date, value, cyph, zec }
    })
    .filter((row): row is PortfolioHistoryPoint => row != null)

  if (totalValue != null || cyphValue != null || zecValue != null) {
    chartHistory.push({
      timestamp: Date.now(),
      // "NOW", not an ISO date: every other point carries the route's
      // display format ("Jul 29, 26"), and the chart prints this string
      // verbatim as its right-hand axis label.
      date: "NOW",
      value: totalValue,
      cyph: cyphValue,
      zec: zecValue,
    })
  }

  return {
    cyphValue,
    zecValue,
    totalValue,
    totalCost,
    costBasisComplete,
    totalPnl,
    totalPnlPct: pctChange(totalValue, totalCost),
    cyphPreviousCloseValue,
    zecPreviousCloseValue,
    previousCloseValue,
    cyphDailyChange,
    cyphDailyChangePct: pctChange(cyphValue, cyphPreviousCloseValue),
    zecDailyChange,
    zecDailyChangePct: pctChange(zecValue, zecPreviousCloseValue),
    dailyChange,
    dailyChangePct: pctChange(totalValue, previousCloseValue),
    windows,
    history: chartHistory,
  }
}

export function usePortfolioMetrics(input: Parameters<typeof computePortfolioMetrics>[0]) {
  return useMemo(() => computePortfolioMetrics(input), [
    input.state,
    input.cyphPrice,
    input.zecPrice,
    input.cyphPreviousClose,
    input.zecPreviousClose,
    input.history,
  ])
}
