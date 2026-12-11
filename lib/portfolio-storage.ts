export const PORTFOLIO_KEY = "cyphzec.portfolio.v3"
const LEGACY_HOLDINGS_KEY = "cyphzec.portfolio.v1"
const LEGACY_COSTS_KEY = "cyphzec.portfolio.costBasis.v2"
const LEGACY_SINGLE_COST_KEY = "cyphzec.beta.portfolio.costBasis"

type PortfolioStorage = Pick<Storage, "getItem" | "setItem">

export interface PortfolioState {
  cyphShares: number
  zecCoins: number
  cyphAvgCost: number | null
  zecAvgCost: number | null
}

export const EMPTY_PORTFOLIO: PortfolioState = {
  cyphShares: 0,
  zecCoins: 0,
  cyphAvgCost: null,
  zecAvgCost: null,
}

function cleanNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === "string" ? Number(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : fallback
}

function cleanCost(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : null
}

function parseMaybeNumber(raw: string | null): number | null {
  if (raw == null || raw.trim() === "") return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function parseRecord(raw: string | null): Partial<PortfolioState> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === "object" ? parsed as Partial<PortfolioState> : {}
  } catch {
    return {}
  }
}

function cleanState(state: Partial<PortfolioState>): PortfolioState {
  return {
    cyphShares: cleanNumber(state.cyphShares),
    zecCoins: cleanNumber(state.zecCoins),
    cyphAvgCost: cleanCost(state.cyphAvgCost),
    zecAvgCost: cleanCost(state.zecAvgCost),
  }
}

export function readSavedPortfolio(storage: PortfolioStorage): PortfolioState | null {
  const raw = storage.getItem(PORTFOLIO_KEY)
  return raw == null ? null : cleanState(parseRecord(raw))
}

export function savePostSplitPortfolio(storage: PortfolioStorage, state: PortfolioState): PortfolioState {
  const clean = cleanState(state)
  storage.setItem(PORTFOLIO_KEY, JSON.stringify(clean))
  return clean
}

export function loadLocalPortfolio(storage: PortfolioStorage, splitMultiplier: 10): PortfolioState {
  const current = readSavedPortfolio(storage)
  if (current) return current

  const holdings = parseRecord(storage.getItem(LEGACY_HOLDINGS_KEY))
  const rawCosts = storage.getItem(LEGACY_COSTS_KEY)
  const costs = parseRecord(rawCosts)
  const old = cleanState({
    cyphShares: holdings.cyphShares,
    zecCoins: holdings.zecCoins,
    cyphAvgCost: costs.cyphAvgCost,
    zecAvgCost: costs.zecAvgCost,
  })
  if (!rawCosts) {
    const legacy = parseMaybeNumber(storage.getItem(LEGACY_SINGLE_COST_KEY))
    if (old.cyphShares > 0 && old.zecCoins === 0) old.cyphAvgCost = legacy
    if (old.zecCoins > 0 && old.cyphShares === 0) old.zecAvgCost = legacy
  }

  const migrated: PortfolioState = {
    ...old,
    cyphShares: old.cyphShares / splitMultiplier,
    cyphAvgCost: old.cyphAvgCost == null ? null : old.cyphAvgCost * splitMultiplier,
  }
  if (old.cyphShares === 0 && old.zecCoins === 0 &&
      old.cyphAvgCost == null && old.zecAvgCost == null) return migrated
  try {
    // The new key is both the once-only marker and the complete result.
    // Keep the two old keys untouched as a recovery copy.
    return readSavedPortfolio(storage) ?? savePostSplitPortfolio(storage, migrated)
  } catch {
    // Persistence can be blocked; render the converted copy in memory.
    return migrated
  }
}
