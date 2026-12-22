import assert from "node:assert/strict"
import { test } from "node:test"
import {
  browserSaysNoTracking,
  featureViewFor,
  isLocalOrInsecure,
} from "../lib/analytics.ts"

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
