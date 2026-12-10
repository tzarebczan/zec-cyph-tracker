// Node 24+: node --test scripts/test-cyph-history.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import test from "node:test"
import { DAY_MS, hasDailyCoverage, parseEquityCloses } from "../lib/cyph-daily-history.ts"

const start = Date.parse("2025-11-12T00:00:00Z")
const now = Date.parse("2026-12-10T19:00:00Z")
const dates = Array.from({ length: Math.floor((now - start) / DAY_MS) + 1 },
  (_, i) => start + DAY_MS * i)
const equity = dates.filter(time => ![0, 6].includes(new Date(time).getUTCDay()))
  .map((ts, i) => ({ ts: ts + 15 * 3600_000, price: 1 + i / 500 }))
const routeText = readFileSync(new URL("../app/api/prices/route.ts", import.meta.url), "utf8")
const routeBody = stripTypeScriptTypes(routeText.replace(/^import .*\n/gm, "").replace("export async function GET", "async function GET"))

function fixture({ fallback = false, yahoo = [equity.at(-1)], oldRows = null, seedDaily = null } = {}) {
  const kvEntries = new Map()
  const writes = []
  if (seedDaily) kvEntries.set("prices.cyph-daily.v1", JSON.stringify(seedDaily))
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
    const timestamp = yahoo.map(row => row.ts / 1000)
    const close = yahoo.map(row => row.price)
    return Response.json({ chart: { result: [{ timestamp, indicators: { quote: [{ close }] } }] } })
  }
  const FixedDate = class extends Date { static now() { return now } }
  const get = new Function("DAY_MS", "hasDailyCoverage", "parseEquityCloses",
    "getCryptoSpot", "NextResponse", "getCloudflareContext", "putMirror", "MIRROR_MIN_INTERVAL_MS", "fetch", "process", "Date",
    routeBody + "\nreturn GET")(DAY_MS, hasDailyCoverage, parseEquityCloses,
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
  assert.ok(writes.includes("prices.stale.v5.all"))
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
