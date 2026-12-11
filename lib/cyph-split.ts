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

type Candle = { ts: number; price: number }

export function alignCyphSplitHistory(
  history: Map<string, Candle>, postSplit: boolean
) {
  const anchor = history.get(CYPH_PRIOR_SESSION)?.price
  if (anchor == null) return new Map<string, Candle>()
  const near = (n: number) => Math.abs(anchor / n - 1) <= 0.05
  const adjusted = near(PRE_SPLIT_REFERENCE * CYPH_SPLIT_MULTIPLIER)
  if (!adjusted && !near(PRE_SPLIT_REFERENCE)) return new Map<string, Candle>()
  const factor = adjusted === postSplit ? 1 : postSplit ? CYPH_SPLIT_MULTIPLIER : 1 / CYPH_SPLIT_MULTIPLIER
  return new Map([...history].flatMap(([day, candle]) => {
    if (!postSplit && day >= CYPH_SPLIT_DAY) return []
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
