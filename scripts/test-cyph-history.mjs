// Node 24+: node --test scripts/test-cyph-history.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import test from "node:test"
import { CYPH_247_ENABLED, getCyph247Quote } from "../lib/cyph-247.ts"
import { CYPH_SPLIT_MS, CYPH_SPLIT_TRANSITION_MS, alignCyphSplitHistory, alignFirstPostSplitPreviousClose, postSplitCommonShares } from "../lib/cyph-split.ts"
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
    assert.equal(url.hostname, "query1.finance.yahoo.com")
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
  const get = new Function("CYPH_SPLIT_MS", "CYPH_SPLIT_TRANSITION_MS", "alignCyphSplitHistory", "DAY_MS", "hasDailyCoverage", "parseEquityCloses", "regularSessionTrades",
    "getCryptoSpot", "NextResponse", "getCloudflareContext", "putMirror", "MIRROR_MIN_INTERVAL_MS", "fetch", "process", "Date",
    routeBody + "\nreturn GET")(CYPH_SPLIT_MS, CYPH_SPLIT_TRANSITION_MS, alignCyphSplitHistory, DAY_MS, hasDailyCoverage, parseEquityCloses, regularSessionTrades,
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
  assert.ok(writes.includes("prices.stale.v6.pre.all"))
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

test("during the split pause, no 24x7 quote or upstream refresh can escape", async t => {
  if (CYPH_247_ENABLED) return t.skip("24x7 feed has been restored")
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("paused feed must not fetch")
  })
  const waitUntil = t.mock.fn()
  assert.equal(await getCyph247Quote(waitUntil), null)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(waitUntil.mock.callCount(), 0)
})
