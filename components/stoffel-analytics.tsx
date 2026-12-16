"use client"

import { useEffect } from "react"
import {
  STOFFEL_PUBLISHABLE_KEY,
  STOFFEL_SDK_SRC,
  analyticsEnabled,
} from "@/lib/analytics"
import { useAnalytics } from "./use-analytics"

declare global {
  interface Window {
    stoffel?: {
      track: (label: string, count?: number) => void
      flush: () => void | Promise<unknown>
    }
  }
}

let injected = false
// Set once a visitor opts out while the SDK is running on this page. The SDK
// has no way to clear its buffer, so after that nothing is flushed again
// until the next page load, even if they opt back in.
let optedOutThisPage = false

function injectSdk() {
  if (injected) return
  injected = true
  const s = document.createElement("script")
  s.type = "module"
  s.src = STOFFEL_SDK_SRC
  s.crossOrigin = "anonymous"
  s.dataset.stoffelKey = STOFFEL_PUBLISHABLE_KEY
  // We flush ourselves (below) so an opt-out takes effect immediately,
  // including for events already buffered on the current page.
  s.dataset.stoffelAutoFlush = "off"
  document.head.appendChild(s)
}

/**
 * Loads the Stoffel SDK for visitors who haven't opted out. Mounted once in
 * the root layout. Renders nothing.
 */
export function StoffelAnalytics() {
  const { configured, enabled } = useAnalytics()

  useEffect(() => {
    if (!configured) return
    if (enabled) injectSdk()
    else if (enabled === false && injected) optedOutThisPage = true
  }, [configured, enabled])

  useEffect(() => {
    if (!configured) return
    // Same moments the SDK's own auto-flush uses: page hidden or closed.
    // Re-read storage at flush time so a choice made in another tab counts.
    const flush = () => {
      if (optedOutThisPage || !analyticsEnabled()) {
        if (injected) optedOutThisPage = true
        return
      }
      try {
        void window.stoffel?.flush()
      } catch {
        /* never let analytics break the page */
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush()
    }
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", flush)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", flush)
    }
  }, [configured])

  return null
}
