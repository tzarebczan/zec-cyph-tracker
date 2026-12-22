"use client"

import { usePathname } from "next/navigation"
import { useEffect, useRef } from "react"
import {
  ensureStoffelSdk,
  featureViewFor,
  flushStoffelAnalytics,
  trackEvent,
} from "@/lib/analytics"
import { useAnalytics } from "./use-analytics"

/**
 * Loads the Stoffel SDK for visitors who haven't opted out and counts route
 * views. Mounted once in the root layout. Renders nothing.
 */
export function StoffelAnalytics() {
  const { configured, enabled } = useAnalytics()
  const pathname = usePathname()
  const lastPath = useRef<string | null>(null)

  useEffect(() => {
    if (configured && enabled) ensureStoffelSdk()
  }, [configured, enabled])

  useEffect(() => {
    if (!configured || lastPath.current === pathname) return
    // The SDK counts the first page load itself; App Router transitions
    // don't reload, so those are ours to count.
    if (lastPath.current !== null) trackEvent("Page View")
    lastPath.current = pathname
    const view = featureViewFor(pathname)
    if (view) trackEvent(view)
  }, [configured, pathname])

  useEffect(() => {
    if (!configured) return
    // Same moments the SDK's own auto-flush uses: page hidden or closed.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushStoffelAnalytics()
    }
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", flushStoffelAnalytics)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", flushStoffelAnalytics)
    }
  }, [configured])

  return null
}
