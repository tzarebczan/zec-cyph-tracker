// Node 24+: node --test scripts/test-cyph-history.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import test from "node:test"
import { PORTFOLIO_KEY, loadLocalPortfolio, savePostSplitPortfolio } from "../lib/portfolio-storage.ts"
import { CYPH_SOLANA_MINT, activeCyphMintMultiplier, readJupiterCyphUnits } from "../lib/cyph-247.ts"
import { CYPH_SPLIT_MS, CYPH_SPLIT_TRANSITION_MS, CYPH_SPLIT_MULTIPLIER, alignCyphSplitHistory, alignFirstPostSplitPreviousClose, cyphPriceOnCurrentBasis, cyphPriceFromComparisonRatio, cyphZecComparisonRatio, normalizeCyphQuoteForSplit, postSplitCommonShares } from "../lib/cyph-split.ts"
import { DAY_MS, hasDailyCoverage, parseEquityCloses, regularSessionTrades } from "../lib/cyph-daily-history.ts"

const start = Date.parse("2025-11-12T00:00:00Z")
const now = Date.parse("2026-12-10T19:00:00Z")
const dates = Array.from({ length: Math.floor((now - start) / DAY_MS) + 1 },
  (_, i) => start + DAY_MS * i)
const equity = dates.filter(time => ![0, 6].includes(new Date(time).getUTCDay()))
  .map((ts, i) => ({ ts: ts + 15 * 3600_000, price: 1 + i / 500 }))
const routeText = readFileSync(new URL("../app/api/prices/route.ts", import.meta.url), "utf8")
const routeBody = stripTypeScriptTypes(routeText.replace(/^import .*\n/gm, "").replace("export async function GET", "async function GET"))

function fixture({ fallback = false, yahoo = [equity.at(-1)], oldRows = null, seedDaily = null, yahooHourly = [], splits = {}, seedHourly = null, testNow = now, liveCyph, liveTimestamp } = {}) {
  const kvEntries = new Map()
  const writes = []
  if (seedDaily) kvEntries.set("prices.cyph-daily.v1", JSON.stringify(seedDaily))
  if (seedHourly) kvEntries.set("prices.cyph-hourly-daily.v1", JSON.stringify(seedHourly))
  if (oldRows) kvEntries.set("prices.stale.v4.all", JSON.stringify({
    history: oldRows.map(row => ({ timestamp: row.ts, cyph: row.price })),
  }))
  const kv = { get: async key => kvEntries.get(key) ?? null }
  const putMirror = async (_kv, key, value) => {
    writes.push(key)
    kvEntries.set(key, value)
  }
  const fetch = async input => {
    const url = new URL(input)
    if (url.hostname === "approved-feed.example") {
      assert.equal(url.searchParams.get("symbol"), "CYPH")
      return Response.json({ symbol: "CYPH", currency: "USD", basis: "split-adjusted", closes: equity })
    }
    if (url.hostname === "api.kraken.com") {
      const pair = url.searchParams.get("pair")
      const base = pair === "XZECZUSD" ? 500 : 90_000
      return Response.json({ result: { [pair]: dates.map((ts, i) => [ts / 1000, 0, 0, 0, base + i]) } })
    }
    assert.ok(["query1.finance.yahoo.com", "query2.finance.yahoo.com"].includes(url.hostname))
    if (url.searchParams.get("interval") === "60m") {
      return Response.json({ chart: { result: [{
        timestamp: yahooHourly.map(x => x.ts / 1000),
        indicators: { quote: [{ close: yahooHourly.map(x => x.price) }] }, events: { splits },
      }] } })
    }
    const timestamp = yahoo.map(row => row.ts / 1000)
    const close = yahoo.map(row => row.price)
    return Response.json({ chart: { result: [{ timestamp, indicators: { quote: [{ close }] }, meta: { regularMarketPrice: liveCyph, regularMarketTime: liveTimestamp } }] } })
  }
  const FixedDate = class extends Date { static now() { return testNow } }
  const get = new Function("CYPH_SPLIT_MS", "CYPH_SPLIT_TRANSITION_MS", "alignCyphSplitHistory", "cyphPriceOnCurrentBasis", "cyphZecComparisonRatio", "DAY_MS", "hasDailyCoverage", "parseEquityCloses", "regularSessionTrades",
    "getCryptoSpot", "NextResponse", "getCloudflareContext", "putMirror", "MIRROR_MIN_INTERVAL_MS", "fetch", "process", "Date",
    routeBody + "\nreturn GET")(CYPH_SPLIT_MS, CYPH_SPLIT_TRANSITION_MS, alignCyphSplitHistory, cyphPriceOnCurrentBasis, cyphZecComparisonRatio, DAY_MS, hasDailyCoverage, parseEquityCloses, regularSessionTrades,
    async () => ({ zec: 850, btc: 90_400 }), Response, async () => ({ env: { SUPPLY_CACHE: kv } }),
    putMirror, 60_000, fetch,
    { env: fallback ? { CYPH_DAILY_HISTORY_URL: "https://approved-feed.example/history" } : {} }, FixedDate)
  return { get: days => get(new Request("https://cyphzec.example/api/prices?days=" + days)), writes }
}

test("one point, capped suffix, and internally gapped equity history are rejected", () => {
  const valid = equity.map(point => point.ts)
  assert.equal(hasDailyCoverage(valid, start, now), true)
  for (const bad of [[valid.at(-1)], valid.slice(-90), valid.slice(0, -10),
    valid.filter(t => t < start + DAY_MS * 120 || t > start + DAY_MS * 142)]) {
    assert.equal(hasDailyCoverage(bad, start, now), false)
  }
  assert.equal(parseEquityCloses([{ ts: now, price: NaN }, { ts: now, price: 0 }]).size, 0)
})

test("partial Yahoo HTTP 200 cannot poison daily or per-range cache", async () => {
  const { get, writes } = fixture({ oldRows: [equity.at(-1)] })
  const response = await get("90")
  const body = await response.json()
  assert.equal(response.headers.get("Cache-Control"), "no-store")
  assert.equal(body.stale, true)
  assert.equal(body.cyphHistory, "unavailable")
  assert.equal(body.history.length, 90)
  assert.equal(body.history.filter(p => p.cyph != null).length, 0)
  assert.equal(body.stats.ratio.avg7d, null)
  assert.equal(body.stats.ratio.avg30d, null)
  assert.equal(body.stats.ratio.avg3m, null)
  assert.deepEqual(writes, [])
})

test("a configured valid feed restores all ranges and writes complete data only", async () => {
  const { get, writes } = fixture({ fallback: true })
  for (const days of ["7", "30", "90", "180", "all"]) {
    const response = await get(days)
    const body = await response.json()
    assert.equal(body.stale, undefined)
    assert.ok(body.history.filter(p => p.cyph != null).length > 2)
    assert.notEqual(body.stats.ratio.avg7d, body.stats.ratio.avg30d)
    assert.notEqual(body.stats.ratio.avg30d, body.stats.ratio.avg3m)
    assert.ok(Number.isFinite(body.stats.ratio.change90d))
  }
  assert.equal(writes.filter(key => key === "prices.cyph-daily.v1").length, 1)
  assert.ok(writes.includes("prices.stale.v7.pre.all"))
})

test("last complete stored data survives a provider regression without relabeling as fresh", async () => {
  const { get, writes } = fixture({ seedDaily: { at: now - DAY_MS, closes: equity.slice(0, -1) } })
  const response = await get("all")
  const body = await response.json()
  assert.equal(body.stale, true)
  assert.equal(body.cyphHistory, "cached")
  assert.equal(body.history.filter(p => p.cyph != null).length, equity.length - 1)
  assert.ok(Number.isFinite(body.stats.ratio.avg30d))
  assert.deepEqual(writes, [])
})

test("only the last available regular-hours trade of completed NY sessions is used", () => {
  const localNow = Date.parse("2026-07-06T18:00:00Z")
  const rows = [
    ["2026-03-06T20:30:00Z", 1], // EST 15:30
    ["2026-03-06T21:00:01Z", 10], // fake 16:00 quote
    ["2026-03-09T19:30:00Z", 2], // EDT 15:30
    ["2026-03-09T20:00:00Z", 20],
    ["2026-07-02T16:30:00Z", 3], // 12:30, e.g. a shortened session
    ["2026-07-06T17:30:00Z", 30], // still trading
  ].map(([stamp, price]) => ({ ts: Date.parse(stamp), price }))
  assert.deepEqual([...regularSessionTrades(rows, localNow).values()].map(x => x.price), [1, 2, 3])
})

const hourlyFixture = equity.map(x => ({ ts: new Date(x.ts).setUTCHours(19,30,0,0), price: x.price }))

test("hourly series repairs ranges and is labeled and cached separately", async () => {
  const { get, writes } = fixture({ yahooHourly: hourlyFixture })
  for (const days of ["7", "30", "90", "all"]) {
    const body = await (await get(days)).json()
    assert.equal(body.cyphHistoryBasis, "last-regular-trade")
    assert.equal(body.stale, undefined)
    assert.ok(body.history.filter(p => Number.isFinite(p.ratio)).length > 2)
  }
  assert.equal(writes.filter(key => key === "prices.cyph-hourly-daily.v1").length, 1)
  assert.ok(!writes.includes("prices.cyph-daily.v1"))
})

test("real daily data takes priority over a cached hourly series", async () => {
  const { get, writes } = fixture({ yahoo: equity, seedHourly: { at: now - 1000, closes: hourlyFixture } })
  const body = await (await get("90")).json()
  assert.equal(body.cyphHistoryBasis, undefined)
  assert.ok(writes.includes("prices.cyph-daily.v1"))
  assert.ok(!writes.includes("prices.cyph-hourly-daily.v1"))
})

test("a partial feed or split does not replace the last usable hourly series", async () => {
  for (const options of [{ yahooHourly: hourlyFixture.slice(-2) }, { yahooHourly: hourlyFixture, splits: { 1: {} } }]) {
    const { get, writes } = fixture({ ...options, seedHourly: { at: now - DAY_MS, closes: hourlyFixture } })
    const body = await (await get("90")).json()
    assert.equal(body.cyphHistoryBasis, "last-regular-trade")
    assert.equal(body.cyphHistory, "cached")
    assert.equal(body.stale, true)
    assert.deepEqual(writes, [])
  }
})

test("align known pre-split candles once and leave new-unit candles alone", () => {
  const make = (prior, later) => new Map([
    ["2026-12-09", { ts: 1, price: prior }],
    ["2026-12-10", { ts: 2, price: prior }],
    ["2026-12-11", { ts: 3, price: later }],
  ])
  assert.ok(Math.abs(alignCyphSplitHistory(make(11.8, 12), false).get("2026-12-10").price - 1.18) < 1e-9)
  assert.equal(alignCyphSplitHistory(make(11.8, 12), false).has("2026-12-11"), false)
  assert.ok(Math.abs(alignCyphSplitHistory(make(1.18, 12), true).get("2026-12-10").price - 11.8) < 1e-9)
  assert.equal(alignCyphSplitHistory(make(11.8, 12), true).get("2026-12-10").price, 11.8)
  assert.equal(alignCyphSplitHistory(make(1.18, 12), true).get("2026-12-11").price, 12)
  assert.equal(alignCyphSplitHistory(make(4, 12), true).size, 0)
})

test("split-day stats do not report +900% or -90% for unchanged economics", async () => {
  const oldUnit = equity.map(point => ({ ...point, price: 1.18 }))
  const newUnit = equity.map(point => ({ ...point, price: 11.8 }))
  const preTime = Date.parse("2026-12-11T04:00:00Z")
  const postTime = Date.parse("2026-12-11T16:00:00Z")
  for (const env of [
    { yahoo: newUnit, testNow: preTime, liveCyph: 1.18, liveTimestamp: preTime / 1000 },
    { yahoo: oldUnit, testNow: postTime, liveCyph: 11.8, liveTimestamp: postTime / 1000 },
  ]) {
    const { get } = fixture(env)
    const body = await (await get("90")).json()
    assert.ok(Number.isFinite(body.stats.cyph.change24h))
    assert.ok(Math.abs(body.stats.cyph.change24h) < 1e-9)
  }
  const quoteSec = postTime / 1000
  assert.ok(Math.abs(alignFirstPostSplitPreviousClose(1.18, quoteSec) - 11.8) < 1e-9)
  assert.equal(alignFirstPostSplitPreviousClose(11.8, quoteSec), 11.8)
  assert.equal(alignFirstPostSplitPreviousClose(4, quoteSec), null)
  assert.equal(postSplitCommonShares(149_041_593, "2026-11-12"), null)
  assert.equal(postSplitCommonShares(15_000_000, "2026-12-11"), 15_000_000)
})

test("Jupiter post-split price stays on display basis and rejects ambiguous units", () => {
  const multiplier = 0.10000000001684764
  const entry = {
    decimals: 6,
    usdPrice: 10.699026212407638,
    scaledUiConfig: {
      multiplier,
      newMultiplier: multiplier,
      usdPricePrescaled: 1.0699026214210172,
    },
  }
  assert.deepEqual(readJupiterCyphUnits(entry), { price: entry.usdPrice, multiplier })
  assert.throws(() => readJupiterCyphUnits({ ...entry, usdPrice: 1.0699 }), /units/)
  assert.throws(() => readJupiterCyphUnits({ decimals: 6, usdPrice: 10.7 }), /multiplier/)
  assert.throws(() => readJupiterCyphUnits({ ...entry, decimals: 7 }), /units/)
  assert.equal(activeCyphMintMultiplier({ multiplier: 1, newMultiplier: 0.1 }, 200, 199), 1)
  assert.equal(activeCyphMintMultiplier({ multiplier: 1, newMultiplier: 0.1 }, 200, 200), 0.1)
  assert.throws(() => activeCyphMintMultiplier({ multiplier: 1, newMultiplier: 0.1 }, NaN, 200))
  assert.throws(() => activeCyphMintMultiplier({ multiplier: 0, newMultiplier: 0 }, 200, 200))
})

test("DexScreener fallback converts a raw price exactly once without Gate", async t => {
  const { getCyph247Quote } = await import("../lib/cyph-247.ts?fallback-test")
  const calls = []
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input)
    calls.push(url.hostname)
    if (url.hostname === "lite-api.jup.ag") return new Response("", { status: 503 })
    if (url.hostname === "api.mainnet-beta.solana.com") {
      assert.equal(JSON.parse(options.body).params[0], CYPH_SOLANA_MINT)
      return Response.json({ result: { value: {
        owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
        data: { parsed: { info: { decimals: 6, extensions: [{
          extension: "scaledUiAmountConfig",
          state: { multiplier: "0.1", newMultiplier: "0.1", newMultiplierEffectiveTimestamp: 0 },
        }] } } },
      } } })
    }
    if (url.hostname === "api.dexscreener.com") return Response.json([{
      dexId: "raydium", baseToken: { address: CYPH_SOLANA_MINT }, priceUsd: "1.063",
      liquidity: { usd: 39630.38 },
    }])
    assert.fail("Unexpected provider")
  })
  const quote = await getCyph247Quote()
  assert.equal(quote.source, "dexscreener")
  assert.ok(Math.abs(quote.price - 10.63) < 1e-9)
  assert.equal(quote.liquidityUsd, 39630.38)
  assert.ok(!calls.some(host => host.includes("gate")))
})

test("Solana depth uses displayed shares, preserves dollars and handles a shallow sell ladder", async t => {
  const mintModule = new URL("../lib/cyph-247.ts?depth-test", import.meta.url).href
  const source = stripTypeScriptTypes(readFileSync(new URL("../lib/cyph-solana-depth.ts", import.meta.url), "utf8"))
    .replace('"./cyph-247"', JSON.stringify(mintModule))
  const { getCyphSolanaDepth } = await import(`data:text/javascript,${encodeURIComponent(source)}`)
  const sells = []
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input)
    if (url.hostname === "api.mainnet-beta.solana.com") return new Response("", { status: 429 })
    if (url.hostname === "api.dexscreener.com") return Response.json([{
      dexId: "raydium", baseToken: { address: CYPH_SOLANA_MINT }, priceUsd: "1.06",
      liquidity: { usd: 40000 },
    }])
    if (url.pathname === "/price/v3") return Response.json({ [CYPH_SOLANA_MINT]: {
      decimals: 6, usdPrice: 10.6,
      scaledUiConfig: { multiplier: 0.1, newMultiplier: 0.1, usdPricePrescaled: 1.06 },
    } })
    assert.equal(url.pathname, "/swap/v1/quote")
    const amount = Number(url.searchParams.get("amount"))
    if (url.searchParams.get("inputMint") === CYPH_SOLANA_MINT) {
      sells.push(amount)
      if (amount >= 900e6) return new Response("", { status: 400 })
      return Response.json({ inAmount: String(amount), outAmount: String(Math.round(amount * 1.05)), routePlan: [] })
    }
    return Response.json({ inAmount: String(amount), outAmount: String(Math.round(amount / 1.07)), routePlan: [] })
  })
  const book = await getCyphSolanaDepth()
  assert.ok(book)
  assert.ok(Math.abs(book.mid - 10.6) < 0.001)
  assert.ok(Math.abs(book.bestBid - 10.5) < 0.001)
  assert.ok(Math.abs(book.bestAsk - 10.7) < 0.001)
  assert.equal(book.touchNotionalUsd, 100)
  assert.equal(book.levels[0].askSz, 9)
  assert.ok(Math.abs(sells[0] / 1e6 - 100 / 1.07) < 0.001)
  assert.ok(Math.abs(book.bidNotional - 500 / 1.07 * 1.05) < 0.001)
  assert.equal(book.askNotional, 10000)
})

test("pre-market on new units, old regular metadata and old after-hours do not mix", () => {
  const t = Date.parse("2026-12-11T13:15:00Z")
  const q = normalizeCyphQuoteForSplit({
    regularMarketPrice: 1.18, regularMarketTime: 1796936401, regularMarketPreviousClose: 1.4,
    regularMarketChange: -.22, regularMarketChangePercent: -15.7, sharesOutstanding: 149_041_593,
    preMarketPrice: 10.31, preMarketTime: (t - 60_000) / 1000,
    preMarketChange: 9.13, preMarketChangePercent: 773,
    postMarketPrice: 1.17, postMarketTime: 1796947200,
    postMarketChange: -.01, postMarketChangePercent: -1,
    overnightMarketPrice: 1.18, overnightMarketTime: (t - 120_000) / 1000,
    overnightMarketChange: 0, overnightMarketChangePercent: 0,
  }, t)
  assert.ok(Math.abs(q.regularMarketPrice - 11.8) < 1e-9)
  assert.equal(q.regularMarketPreviousClose, 14)
  assert.equal(q.preMarketPrice, 10.31)
  assert.ok(Math.abs(q.preMarketChangePercent + 12.627118644) < 1e-6)
  assert.equal(q.postMarketPrice, null)
  assert.equal(q.overnightMarketPrice, null)
  assert.equal(q.sharesOutstanding, null)
})

test("same CYPH/ZEC magnitude across split, including estimator output in new units", async () => {
  const postTime = Date.parse("2026-12-11T16:00:00Z")
  const preTime = Date.parse("2026-12-10T17:00:00Z")
  const before = cyphZecComparisonRatio(1.18, 800, preTime)
  const after = cyphZecComparisonRatio(11.8, 800, postTime)
  assert.ok(Math.abs(before - after) < 1e-12)
  assert.ok(Math.abs(cyphPriceFromComparisonRatio(after, 800, postTime) - 11.8) < 1e-12)
  const { get } = fixture({ yahoo: equity.map(p => ({ ...p, price: 11.8 })),
    testNow: postTime, liveCyph: 1.18, liveTimestamp: 1796936401 })
  const body = await (await get("90")).json()
  assert.equal(body.cyphPriceBasis, "post-split")
  assert.ok(Math.abs(body.current.cyph.price - 11.8) < 1e-9)
  assert.ok(body.history.filter(row => row.ratio != null).every(row =>
    Math.abs(row.ratio - (row.cyph / 10 / row.zec)) < 1e-12
  ))
})

function sampleStorage(records = {}) {
  const values = new Map(Object.entries(records))
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
}

test("saved CYPH quantity and average cost migrate together once, without touching ZEC", () => {
  const oldHoldings = '{"cyphShares":103,"zecCoins":2.5}'
  const oldCosts = '{"cyphAvgCost":1.27,"zecAvgCost":450}'
  const store = sampleStorage({
    "cyphzec.portfolio.v1": oldHoldings,
    "cyphzec.portfolio.costBasis.v2": oldCosts,
  })
  const first = loadLocalPortfolio(store, CYPH_SPLIT_MULTIPLIER)
  assert.equal(first.cyphShares, 10.3)
  assert.ok(Math.abs(first.cyphAvgCost - 12.7) < 1e-9)
  assert.equal(first.zecCoins, 2.5)
  assert.equal(first.zecAvgCost, 450)
  assert.ok(Math.abs(first.cyphShares * first.cyphAvgCost - 103 * 1.27) < 1e-10)
  assert.deepEqual(JSON.parse(store.getItem(PORTFOLIO_KEY)), first)
  assert.deepEqual(loadLocalPortfolio(store, CYPH_SPLIT_MULTIPLIER), first)
  assert.equal(store.getItem("cyphzec.portfolio.v1"), oldHoldings)
  assert.equal(store.getItem("cyphzec.portfolio.costBasis.v2"), oldCosts)
  const updated = savePostSplitPortfolio(store, { ...first, cyphShares: 11.25 })
  assert.deepEqual(loadLocalPortfolio(store, CYPH_SPLIT_MULTIPLIER), updated)
})

test("new portfolios and legacy ZEC holdings are not treated as old CYPH units", () => {
  const fresh = sampleStorage()
  assert.equal(loadLocalPortfolio(fresh, CYPH_SPLIT_MULTIPLIER).cyphShares, 0)
  assert.equal(fresh.getItem(PORTFOLIO_KEY), null)
  const entered = savePostSplitPortfolio(fresh, { cyphShares: 12, zecCoins: 0, cyphAvgCost: 10, zecAvgCost: null })
  assert.deepEqual(loadLocalPortfolio(fresh, CYPH_SPLIT_MULTIPLIER), entered)
  const zecOnly = sampleStorage({
    "cyphzec.portfolio.v1": '{"zecCoins":3}',
    "cyphzec.beta.portfolio.costBasis": "200",
  })
  assert.deepEqual(loadLocalPortfolio(zecOnly, CYPH_SPLIT_MULTIPLIER), { cyphShares: 0, zecCoins: 3, cyphAvgCost: null, zecAvgCost: 200 })
  const cyphOnly = sampleStorage({
    "cyphzec.portfolio.v1": '{"cyphShares":99}',
    "cyphzec.beta.portfolio.costBasis": "1.4",
  })
  assert.deepEqual(loadLocalPortfolio(cyphOnly, CYPH_SPLIT_MULTIPLIER), { cyphShares: 9.9, zecCoins: 0, cyphAvgCost: 14, zecAvgCost: null })
})
