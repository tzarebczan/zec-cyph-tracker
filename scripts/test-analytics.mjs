import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  browserSaysNoTracking,
  featureViewFor,
  isLocalOrInsecure,
} from "../lib/analytics.ts"
import {
  MAX_TICK_MS,
  creditMs,
  seenKeys,
  takeMinutes,
  visitorEvents,
} from "../lib/analytics-time.ts"

test("GPC and every Do Not Track spelling count as opting out", () => {
  assert.equal(browserSaysNoTracking({ doNotTrack: null, globalPrivacyControl: false }, {}), false)
  assert.equal(browserSaysNoTracking({ doNotTrack: "0" }, {}), false)
  assert.equal(browserSaysNoTracking({ globalPrivacyControl: true }, {}), true)
  assert.equal(browserSaysNoTracking({ doNotTrack: "1" }, {}), true)
  assert.equal(browserSaysNoTracking({ doNotTrack: "yes" }, {}), true)
  assert.equal(browserSaysNoTracking({ msDoNotTrack: "1" }, {}), true)
  assert.equal(browserSaysNoTracking({}, { doNotTrack: "1" }), true)
})

test("plain HTTP and loopback never load the SDK", () => {
  assert.equal(isLocalOrInsecure({ protocol: "http:", hostname: "cyphzec.com" }), true)
  for (const hostname of ["localhost", "127.0.0.1", "[::1]"]) {
    assert.equal(isLocalOrInsecure({ protocol: "https:", hostname }), true)
  }
  assert.equal(isLocalOrInsecure({ protocol: "https:", hostname: "cyphzec.com" }), false)
})

test("feature views by route", () => {
  assert.equal(featureViewFor("/portfolio"), "Portfolio Viewed")
  assert.equal(featureViewFor("/holdings"), "Treasury Viewed")
  assert.equal(featureViewFor("/order-flow"), "Order Flow Viewed")
  assert.equal(featureViewFor("/ironwood"), "Ironwood Viewed")
  assert.equal(featureViewFor("/shielding"), "Shielding Viewed")
  assert.equal(featureViewFor("/shielding/unshieldings"), "Shielding Viewed")
  assert.equal(featureViewFor("/orchard-risk"), "Shielding Viewed")
  assert.equal(featureViewFor("/what-if"), "Valuation Tool Viewed")
  assert.equal(featureViewFor("/estimator"), "Valuation Tool Viewed")
  assert.equal(featureViewFor("/"), null)
})

test("the vendored Stoffel SDK is exactly the reviewed copy", () => {
  const pins = {
  "stoffel-analytics.js": "dc9ca24170e7a5dcc1fa7073d94ce5093fbbde657cc9b278eef94ac280eb5607",
  "analytics_client_crypto.js": "ea8c1aafd5ab97d687177ddf8d9ef82d1f413483d7e163009070be6e389acc33",
  "analytics_client_crypto_bg.wasm": "c1c9c18f234d162a02ea7a2a6ee2126a95d8e7e23dd910cdad30954b204ae874",
  }
  for (const [file, hash] of Object.entries(pins)) {
    const bytes = readFileSync(new URL(`../public/vendor/stoffel/0.1.0-alpha.2/${file}`, import.meta.url))
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash, file)
  }
})

test("minutes are sent whole and the seconds carry over", () => {
  assert.deepEqual(takeMinutes(59_000), { minutes: 0, restMs: 59_000 })
  assert.deepEqual(takeMinutes(3 * 60_000 + 20_000), { minutes: 3, restMs: 20_000 })
})

test("a stretch of time counts once across tabs, and a sleep does not count", () => {
  assert.equal(creditMs(1_000, 0, 16_000), 15_000)
  assert.equal(creditMs(1_000, 16_000, 16_000), 0)
  assert.equal(creditMs(1_000, 0, 1_000 + 8 * 3_600_000), MAX_TICK_MS)
})

test("new, returning, daily and weekly visitors", () => {
  const wed = seenKeys(Date.parse("2026-12-23T12:00:00Z"))
  assert.deepEqual(wed, { day: "2026-12-23", week: "2026-W52" })
  assert.deepEqual(visitorEvents(null, wed), ["New Visitor", "Daily Visitor", "Weekly Visitor"])
  assert.deepEqual(visitorEvents(wed, wed), [])
  const thu = seenKeys(Date.parse("2026-12-24T12:00:00Z"))
  assert.deepEqual(visitorEvents(wed, thu), ["Returning Visitor", "Daily Visitor"])
  assert.equal(seenKeys(Date.parse("2027-01-01T00:00:00Z")).week, "2026-W53")
})
