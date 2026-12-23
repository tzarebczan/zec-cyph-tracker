"use client"

import { usePathname } from "next/navigation"
import { useEffect, useRef } from "react"
import {
  ensureStoffelSdk,
  featureViewFor,
  flushStoffelAnalytics,
  flushTime,
  tickTime,
  trackEvent,
  trackOncePerSession,
  trackVisitor,
} from "@/lib/analytics"
import { useAnalytics } from "./use-analytics"

const TICK_MS = 15_000
const SEND_MS = 5 * 60_000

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
    if (!configured || !enabled) return
    trackOncePerSession("Visit Started")
    if (window.matchMedia("(display-mode: standalone)").matches) {
      trackOncePerSession("Installed App Visit")
    }
    // Some people leave the page up for days, so the visitor check repeats.
    const tick = () => {
      tickTime()
      if (document.visibilityState === "visible") trackVisitor()
    }
    tick()
    const every = window.setInterval(tick, TICK_MS)
    // Send now and then, not only on leaving: a closing tab can lose its last request.
    const send = window.setInterval(flushTime, SEND_MS)
    document.addEventListener("visibilitychange", tick)
    return () => {
      window.clearInterval(every)
      window.clearInterval(send)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [configured, enabled])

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
