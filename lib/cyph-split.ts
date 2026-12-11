// SEC 8-K, 2026-12-09: 1-for-10 effective 2026-12-11 00:01 ET.
// https://www.sec.gov/Archives/edgar/data/1509745/000110465926135755/tm2631523d1_8k.htm
export const CYPH_SPLIT_TRANSITION_MS = Date.parse("2026-12-10T21:00:00Z")
export const CYPH_SPLIT_MS = Date.parse("2026-12-11T05:01:00Z")
export const CYPH_SPLIT_DAY = "2026-12-11"
export const CYPH_PRIOR_SESSION = "2026-12-10"
export const CYPH_SPLIT_MULTIPLIER = 10
// Last regular pre-split price, checked against the independent quote path.
// Used only to identify the units of the provider's Dec 10 daily candle.
const PRE_SPLIT_REFERENCE = 1.18
const POST_SPLIT_REFERENCE = PRE_SPLIT_REFERENCE * CYPH_SPLIT_MULTIPLIER
const FIRST_SPLIT_DAY_END = Date.parse("2026-12-12T05:00:00Z")

// Some Yahoo responses have not adjusted the old close, even when their
// extended-hours fields already carry new shares. Never multiply a new trade.
export function cyphPriceOnCurrentBasis(
  price: number | null | undefined, time: number | null | undefined, now = Date.now()
): number | null {
  if (price == null || !Number.isFinite(price) || price <= 0) return null
  if (now < CYPH_SPLIT_MS) return price
  if (time == null || !Number.isFinite(time) || time > now + 60_000) return null
  if (time < CYPH_SPLIT_MS) {
    // A stale regular quote can supply the known split-adjusted Dec 10 close.
    if (time < Date.parse("2026-12-10T20:55:00Z") ||
        time > Date.parse("2026-12-10T21:05:00Z")) return null
    if (Math.abs(price / PRE_SPLIT_REFERENCE - 1) <= 0.005) return POST_SPLIT_REFERENCE
    if (Math.abs(price / POST_SPLIT_REFERENCE - 1) <= 0.005) return POST_SPLIT_REFERENCE
    return null
  }
  // In the split session, reject old-unit stragglers, not multiply them.
  if (time < FIRST_SPLIT_DAY_END && (price < POST_SPLIT_REFERENCE * 0.3 || price > POST_SPLIT_REFERENCE * 3)) return null
  return price
}

export function cyphZecComparisonRatio(
  cyph: number | null | undefined, zec: number | null | undefined, now = Date.now()
) {
  return cyph != null && Number.isFinite(cyph) && cyph > 0 &&
    zec != null && Number.isFinite(zec) && zec > 0
    ? cyph / (now >= CYPH_SPLIT_MS ? CYPH_SPLIT_MULTIPLIER : 1) / zec : null
}

export function cyphPriceFromComparisonRatio(ratio: number, zec: number, now = Date.now()) {
  return ratio * zec * (now >= CYPH_SPLIT_MS ? CYPH_SPLIT_MULTIPLIER : 1)
}

type Candle = { ts: number; price: number }

export function alignCyphSplitHistory(
  history: Map<string, Candle>, postSplit: boolean
) {
  const lastClose = history.get(CYPH_PRIOR_SESSION)?.price
  const previousClose = history.get("2026-12-09")?.price
  const anchor = lastClose ?? previousClose
  const reference = lastClose != null ? PRE_SPLIT_REFERENCE : 1.40
  if (anchor == null) return new Map<string, Candle>()
  const near = (n: number) => Math.abs(anchor / n - 1) <= 0.05
  const adjusted = near(reference * CYPH_SPLIT_MULTIPLIER)
  if (!adjusted && !near(reference)) return new Map<string, Candle>()
  const factor = adjusted === postSplit ? 1 : postSplit ? CYPH_SPLIT_MULTIPLIER : 1 / CYPH_SPLIT_MULTIPLIER
  return new Map([...history].flatMap(([day, candle]) => {
    if (!postSplit && day >= CYPH_SPLIT_DAY) return []
    if (day === CYPH_SPLIT_DAY &&
        (candle.price < POST_SPLIT_REFERENCE * 0.3 || candle.price > POST_SPLIT_REFERENCE * 3)) return []
    return [[day, day < CYPH_SPLIT_DAY && factor !== 1
      ? { ...candle, price: candle.price * factor }
      : candle] as const]
  }))
}

/** During the first split session Yahoo can still attach an old-unit prior close. */
export function alignFirstPostSplitPreviousClose(price: number | null | undefined, quoteTime: number | null | undefined) {
  if (price == null || !Number.isFinite(price) || price <= 0) return null
  if (quoteTime == null || quoteTime * 1000 < CYPH_SPLIT_MS ||
      quoteTime * 1000 >= Date.parse("2026-12-12T05:00:00Z")) return price
  if (Math.abs(price / PRE_SPLIT_REFERENCE - 1) <= 0.05) return price * CYPH_SPLIT_MULTIPLIER
  if (Math.abs(price / (PRE_SPLIT_REFERENCE * CYPH_SPLIT_MULTIPLIER) - 1) <= 0.05) return price
  return null
}

export function postSplitCommonShares(shares: number | null | undefined, asOf?: string | null) {
  return shares != null && Number.isFinite(shares) && shares > 0 &&
    asOf && asOf >= CYPH_SPLIT_DAY ? shares : null
}

type SplitQuote = {
  regularMarketPreviousClose: number | null
  sharesOutstanding: number | null
} & Record<`${"regular" | "pre" | "post" | "overnight"}Market${"Price" | "Time" | "Change" | "ChangePercent"}`, number | null>

export function normalizeCyphQuoteForSplit<T extends SplitQuote>(quote: T, now = Date.now()): T {
  if (now < CYPH_SPLIT_MS) return quote
  const q = { ...quote }
  const regularTime = q.regularMarketTime == null ? null : q.regularMarketTime * 1000
  q.regularMarketPrice = cyphPriceOnCurrentBasis(q.regularMarketPrice, regularTime, now)
  if (q.regularMarketPrice == null) q.regularMarketTime = null
  if (regularTime == null) {
    q.regularMarketPreviousClose = null
  } else if (regularTime < CYPH_SPLIT_MS) {
    const prior = q.regularMarketPreviousClose
    // If the regular quote is the old Dec 10 close, its prior close is Dec 9.
    q.regularMarketPreviousClose = q.regularMarketPrice != null && prior != null &&
      (Math.abs(prior / 1.4 - 1) <= 0.005 || Math.abs(prior / 14 - 1) <= 0.005) ? 14 : null
  } else {
    q.regularMarketPreviousClose = alignFirstPostSplitPreviousClose(
      q.regularMarketPreviousClose, q.regularMarketTime
    )
  }
  const regularClose = q.regularMarketPrice
  const priorClose = q.regularMarketPreviousClose
  q.regularMarketChange = regularClose != null && priorClose != null ? regularClose - priorClose : null
  q.regularMarketChangePercent = q.regularMarketChange != null && priorClose != null
    ? q.regularMarketChange / priorClose * 100 : null
  for (const session of ["pre", "post", "overnight"] as const) {
    const reported = q[`${session}MarketTime`]
    const time = reported == null ? null : reported * 1000
    const price = time != null && time >= CYPH_SPLIT_MS
      ? cyphPriceOnCurrentBasis(q[`${session}MarketPrice`], time, now) : null
    q[`${session}MarketPrice`] = price
    q[`${session}MarketTime`] = price != null ? reported : null
    const close = time != null && regularTime != null && time < regularTime ? priorClose : regularClose
    q[`${session}MarketChange`] = price != null && close != null ? price - close : null
    q[`${session}MarketChangePercent`] = price != null && close != null ? (price / close - 1) * 100 : null
  }
  // Yahoo doesn't include the share-count as-of date. Use SEC-backed
  // /api/cyph-shares for any per-share valuation, not an unverified count.
  q.sharesOutstanding = null
  return q
}
