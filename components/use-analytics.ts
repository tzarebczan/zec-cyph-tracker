"use client"

import { useSyncExternalStore } from "react"
import {
  ANALYTICS_CHOICE_EVENT,
  ANALYTICS_CHOICE_KEY,
  analyticsConfigured,
  analyticsEnabled,
  setAnalyticsEnabled,
} from "@/lib/analytics"

function subscribe(onChange: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === ANALYTICS_CHOICE_KEY) onChange()
  }
  window.addEventListener(ANALYTICS_CHOICE_EVENT, onChange)
  window.addEventListener("storage", onStorage)
  return () => {
    window.removeEventListener(ANALYTICS_CHOICE_EVENT, onChange)
    window.removeEventListener("storage", onStorage)
  }
}

/**
 * The visitor's analytics choice, kept in sync across components and tabs.
 * `enabled` is null during SSR / before hydration so callers can render
 * nothing instead of a toggle that flips on mount.
 */
export function useAnalytics(): {
  configured: boolean
  enabled: boolean | null
  setEnabled: (v: boolean) => void
} {
  const enabled = useSyncExternalStore<boolean | null>(
    subscribe,
    analyticsEnabled,
    () => null
  )
  return {
    configured: analyticsConfigured(),
    enabled,
    setEnabled: setAnalyticsEnabled,
  }
}
