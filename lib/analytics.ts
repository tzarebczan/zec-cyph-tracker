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

// ── FILL THESE IN ──────────────────────────────────────────────────────
// Copy them from the Stoffel console: Settings → Workspace → Integration →
// "Plain HTML" tag. `src` is the versioned script URL and `key` is the
// `data-stoffel-key` value (starts with `spk_`). The key is a publishable
// key, so it is safe to commit. While either is empty, analytics stay off
// and no opt-out UI is shown.
// Also add https://cyphzec.com (and https://beta.cyphzec.com if you want
// the mirror counted) to the workspace's origin allowlist.
// Still needed: the versioned script URL, e.g.
// https://analytics.stoffelmpc.com/sdk/<version>/stoffel-analytics.js
// The <version> is only shown in the console tag.
export const STOFFEL_SDK_SRC = ""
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

function readStoredChoice(): AnalyticsChoice | null {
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
  try {
    localStorage.setItem(ANALYTICS_CHOICE_KEY, enabled ? "in" : "out")
  } catch {
    /* storage blocked — nothing to persist, and nothing loads either */
  }
  window.dispatchEvent(new Event(ANALYTICS_CHOICE_EVENT))
}
