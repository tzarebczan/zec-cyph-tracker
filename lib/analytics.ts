/**
 * Stoffel Analytics (https://analytics-docs.stoffelmpc.com) — config and the
 * visitor's opt-out choice.
 *
 * Stoffel aggregates labeled events in the visitor's browser and only sends
 * masked contributions; there are no cookies, profiles or session replay.
 * The SDK has no runtime "opt out" switch, so the opt-out here works by:
 *   1. never loading the SDK for a visitor who opted out, and
 *   2. loading it with auto-flush off and flushing it ourselves only while
 *      the visitor is still opted in, so turning analytics off mid-visit
 *      drops whatever the current page had buffered.
 *
 * Event labels are fixed strings. Never put holdings, prices, addresses or
 * txids in one.
 *
 * Directive-free on purpose so server components can import the constants.
 */

// ── Stoffel config ──────────────────────────────────────────────────────
// Copy them from the Stoffel console: Settings → Workspace → Integration →
// "Plain HTML" tag. `src` is the versioned script URL and `key` is the
// `data-stoffel-key` value (starts with `spk_`). The key is a publishable
// key, so it is safe to commit. If either is emptied, analytics turn off
// and no opt-out UI is shown. Update `src` when the console shows a new
// SDK version.
// Also add https://cyphzec.com (and https://beta.cyphzec.com if you want
// the mirror counted) to the workspace's origin allowlist.
// The SDK is served from our own origin: byte-for-byte copies of Stoffel's files live in
// public/vendor/stoffel/ (a test pins their hashes). Loaded from their host, the script could change
// under us while running with full access to this page. To upgrade, copy the three files of the new
// version and update this path and the hashes.
export const STOFFEL_SDK_SRC =
  "/vendor/stoffel/0.1.0-alpha.2/stoffel-analytics.js"
/** Where the SDK submits to. */
export const STOFFEL_ENDPOINT = "https://analytics.stoffelmpc.com"
export const STOFFEL_PUBLISHABLE_KEY = "spk_f86558db822645ca9bcc17ef76f543a7"
// ───────────────────────────────────────────────────────────────────────

export const ANALYTICS_CHOICE_KEY = "cyphzec.analytics.v1"

/** Fired on `window` (same tab) whenever the stored choice changes. */
export const ANALYTICS_CHOICE_EVENT = "cyphzec:analytics-choice"

export type AnalyticsChoice = "in" | "out"

/** Each label needs a metric of the same name in the Stoffel console.
 *  "Page View" is also captured by the SDK itself on every page load. */
export type CyphZecEvent =
  | "Page View"
  | "Portfolio Viewed"
  | "Treasury Viewed"
  | "Order Flow Viewed"
  | "Ironwood Viewed"
  | "Shielding Viewed"
  | "Valuation Tool Viewed"
  | "Card Shared"
  | "PiP Opened"
  | "PWA Installed"
  | "Portfolio Configured"
  | "Ironwood Tx Inspected"

const ROUTE_EVENTS: Record<string, CyphZecEvent> = {
  "/portfolio": "Portfolio Viewed",
  "/holdings": "Treasury Viewed",
  "/order-flow": "Order Flow Viewed",
  "/ironwood": "Ironwood Viewed",
  "/shielding": "Shielding Viewed",
  "/orchard-risk": "Shielding Viewed",
  "/what-if": "Valuation Tool Viewed",
  "/estimator": "Valuation Tool Viewed",
}

/** The feature-view event for a route, if it has one. */
export function featureViewFor(pathname: string): CyphZecEvent | null {
  if (pathname.startsWith("/shielding/")) return "Shielding Viewed"
  return ROUTE_EVENTS[pathname] ?? null
}

export function analyticsConfigured(): boolean {
  return (
    STOFFEL_SDK_SRC.startsWith("/") &&
    STOFFEL_PUBLISHABLE_KEY.startsWith("spk_")
  )
}

/** Global Privacy Control or Do Not Track, if the browser sends either. */
export function browserSaysNoTracking(
  nav: object | undefined = typeof navigator === "undefined"
    ? undefined
    : navigator,
  win: object | undefined = typeof window === "undefined" ? undefined : window
): boolean {
  const n = (nav ?? {}) as {
    globalPrivacyControl?: boolean
    doNotTrack?: string | null
    msDoNotTrack?: string
  }
  const w = (win ?? {}) as { doNotTrack?: string }
  return (
    n.globalPrivacyControl === true ||
    n.doNotTrack === "1" ||
    n.doNotTrack === "yes" ||
    n.msDoNotTrack === "1" ||
    w.doNotTrack === "1"
  )
}

/** Plain HTTP and loopback never load the SDK: the origin allowlist would
 *  refuse them, and local smoke tests would log that as a console warning. */
export function isLocalOrInsecure(
  loc: { protocol: string; hostname: string } | undefined = typeof window ===
  "undefined"
    ? undefined
    : window.location
): boolean {
  if (!loc) return true
  const host = loc.hostname.toLowerCase()
  return (
    loc.protocol !== "https:" ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".localhost")
  )
}

// The choice made during this page's life. Used when storage is blocked or
// a write fails, so an opt-out still holds for the rest of the visit.
let memoryChoice: AnalyticsChoice | null = null

function readStoredChoice(): AnalyticsChoice | null {
  if (memoryChoice) return memoryChoice
  try {
    const v = localStorage.getItem(ANALYTICS_CHOICE_KEY)
    return v === "in" || v === "out" ? v : null
  } catch {
    return null
  }
}

/**
 * True when analytics should run for this visitor. An explicit choice made
 * on the site wins; with none, a GPC / DNT signal counts as opting out.
 */
export function analyticsEnabled(): boolean {
  if (!analyticsConfigured()) return false
  const stored = readStoredChoice()
  if (stored) return stored === "in"
  return !browserSaysNoTracking()
}

export function setAnalyticsEnabled(enabled: boolean): void {
  const choice: AnalyticsChoice = enabled ? "in" : "out"
  try {
    localStorage.setItem(ANALYTICS_CHOICE_KEY, choice)
    memoryChoice = null
  } catch {
    // Storage blocked: keep the choice for the rest of this visit.
    memoryChoice = choice
  }
  if (!enabled) dropPageEvents()
  window.dispatchEvent(new Event(ANALYTICS_CHOICE_EVENT))
}

// ── SDK runtime ─────────────────────────────────────────────────────────

declare global {
  interface Window {
    stoffel?: {
      track: (label: string, count?: number) => void | Promise<unknown>
      flush: () => void | Promise<unknown>
    }
  }
}

const MAX_QUEUED_EVENTS = 32
const queued: Array<{ label: CyphZecEvent; count: number }> = []
let injected = false
// Set once a visitor opts out while the SDK is running on this page. The SDK
// has no way to clear its buffer, so after that nothing is flushed again
// until the next page load, even if they opt back in.
let optedOutThisPage = false
let flushing = false

function dropPageEvents() {
  queued.length = 0
  if (injected) optedOutThisPage = true
}

function mayTrack(): boolean {
  return (
    typeof window !== "undefined" &&
    !optedOutThisPage &&
    analyticsEnabled() &&
    !isLocalOrInsecure()
  )
}

function send(label: CyphZecEvent, count: number) {
  try {
    void Promise.resolve(window.stoffel?.track(label, count)).catch(() => {})
  } catch {
    /* never let analytics break the page */
  }
}

function drainQueue() {
  if (!window.stoffel) return
  if (!mayTrack()) {
    queued.length = 0
    return
  }
  for (const event of queued.splice(0)) send(event.label, event.count)
}

export function ensureStoffelSdk(): void {
  if (injected || !mayTrack()) return
  injected = true
  const s = document.createElement("script")
  s.type = "module"
  s.src = STOFFEL_SDK_SRC
  s.crossOrigin = "anonymous"
  s.dataset.stoffelKey = STOFFEL_PUBLISHABLE_KEY
  // We flush ourselves so an opt-out takes effect immediately, including for
  // events already buffered on the current page.
  s.dataset.stoffelAutoFlush = "off"
  // Without this the SDK would submit to whatever origin served it: ours.
  s.dataset.stoffelEndpoint = STOFFEL_ENDPOINT
  s.addEventListener("load", drainQueue, { once: true })
  document.head.appendChild(s)
}

/** Buffer one event. Does nothing for visitors who haven't allowed it. */
export function trackEvent(label: CyphZecEvent, count = 1): void {
  if (!mayTrack()) return
  ensureStoffelSdk()
  if (window.stoffel) send(label, count)
  else if (queued.length < MAX_QUEUED_EVENTS) queued.push({ label, count })
}

const sentOnce = new Set<CyphZecEvent>()

/** trackEvent, at most once per browser tab session. */
export function trackOncePerSession(label: CyphZecEvent): void {
  if (!mayTrack() || sentOnce.has(label)) return
  sentOnce.add(label)
  const key = `${ANALYTICS_CHOICE_KEY}.once.${label}`
  try {
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, "1")
  } catch {
    /* storage blocked: once per page load then */
  }
  trackEvent(label)
}

/** Submit what's buffered. Reads storage again, so a choice made in another
 *  tab counts. */
export function flushStoffelAnalytics(): void {
  if (!mayTrack()) {
    dropPageEvents()
    return
  }
  // visibilitychange and pagehide both fire on unload. The SDK drops what it
  // sent only once the request returns, so a second flush in that gap would
  // submit the same events again.
  if (flushing || !window.stoffel) return
  drainQueue()
  flushing = true
  const done = () => {
    flushing = false
  }
  try {
    void Promise.resolve(window.stoffel.flush()).then(done, done)
  } catch {
    done()
  }
}
