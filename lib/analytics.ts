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
export const STOFFEL_SDK_SRC =
  "https://analytics.stoffelmpc.com/sdk/0.1.0-alpha.1/stoffel-analytics.js"
export const STOFFEL_PUBLISHABLE_KEY = "spk_f86558db822645ca9bcc17ef76f543a7"
// ───────────────────────────────────────────────────────────────────────

export const ANALYTICS_CHOICE_KEY = "cyphzec.analytics.v1"

/** Fired on `window` (same tab) whenever the stored choice changes. */
export const ANALYTICS_CHOICE_EVENT = "cyphzec:analytics-choice"

export type AnalyticsChoice = "in" | "out"

export function analyticsConfigured(): boolean {
  return (
    STOFFEL_SDK_SRC.startsWith("https://") &&
    STOFFEL_PUBLISHABLE_KEY.startsWith("spk_")
  )
}

/** Global Privacy Control or Do Not Track, if the browser sends either. */
function browserSaysNoTracking(): boolean {
  if (typeof navigator === "undefined") return false
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean }
  return nav.globalPrivacyControl === true || nav.doNotTrack === "1"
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
  window.dispatchEvent(new Event(ANALYTICS_CHOICE_EVENT))
}
