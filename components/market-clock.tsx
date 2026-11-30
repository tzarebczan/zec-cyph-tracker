"use client"

import { useEffect, useState } from "react"
import { usePageVisible } from "@/hooks/use-page-visible"
import { paletteVar } from "./theme"
import {
  fmtCountdown,
  fmtEtSessionTime,
  marketSessionState,
  sessionBadge,
  sessionName,
  type SessionState,
} from "@/lib/market-session"

/** The countdown only ever renders whole minutes, so a 20s tick is enough to
 *  keep it honest while costing four renders a minute. Session boundaries are
 *  woken for exactly rather than waited out — see the read loop below. */
const TICK_MS = 20_000

/** Live US equity session state, recomputed on a timer.
 *
 *  Returns null on the server and on the first client render so the markup
 *  hydrates identically either way — the schedule depends on the viewer's
 *  clock, which the server can't know, and rendering a server-side guess
 *  would produce a hydration mismatch on every load.
 *
 *  The timer stops while the tab is hidden (nobody is reading a stale
 *  countdown), and re-reads immediately on the way back so a backgrounded
 *  PWA doesn't flash yesterday's session on resume. */
export function useMarketSession(): SessionState | null {
  const visible = usePageVisible()
  const [state, setState] = useState<SessionState | null>(null)

  useEffect(() => {
    if (!visible) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => {
      const next = marketSessionState()
      setState(next)
      // The usual cadence, but never sleeping past a boundary. On a fixed
      // interval this hook reports a window for up to TICK_MS after that
      // window has ended, and downstream that is not a cosmetic lag: the
      // depth gates read "a session is running" as permission to keep
      // drawing a book as LIVE, so at 20:00 ET the strip kept the
      // after-hours curve for twenty seconds into the overnight session.
      const boundary = next
        ? Math.min(
            next.msToClose ?? next.msToOpen ?? Infinity,
            next.msToEarlyClose ?? Infinity,
            next.msToEarlyOpen ?? Infinity
          )
        : Infinity
      timer = setTimeout(read, Math.max(250, Math.min(TICK_MS, boundary + 250)))
    }
    read()
    return () => {
      if (timer) clearTimeout(timer)
    }
  }, [visible])

  return state
}

/** Compact session countdown for a tile header.
 *
 *  In a session it counts down to that session's close; between sessions it
 *  names the next venue to open and counts down to it, so the tile always
 *  answers "how long have I got / when does it wake up" in one glance. The
 *  exact boundary lives in the tooltip rather than the label, which has to
 *  survive a 320px-wide tile alongside the title, status chip and mining
 *  chip.
 *
 *  IBKR's EARLY hour counts as somewhere to trade, so between sessions the
 *  clock runs to whichever opens first, labelled EARLY rather than folded into
 *  OVN because only Interactive Brokers customers can use it — the tooltip
 *  says so. Inside EARLY it counts to the overnight open. */
export function SessionClock({ className = "" }: { className?: string }) {
  const state = useMarketSession()
  if (!state) return null

  const { current, next, msToClose, msToOpen, ibkrEarly, nextIbkrEarly } = state
  const IBKR_ONLY = "Interactive Brokers only"
  // EARLY opening before the next exchange session — the window worth naming.
  const earlyFirst =
    nextIbkrEarly != null && state.msToEarlyOpen != null &&
    (next == null || nextIbkrEarly.start < next.start)
      ? nextIbkrEarly
      : null
  let text: string
  let title: string

  if (current && msToClose != null) {
    text = fmtCountdown(msToClose)
    title =
      `${sessionName(current.session)} closes ${fmtEtSessionTime(current.end)}` +
      (current.earlyClose ? " (early close)" : "") +
      (earlyFirst ? ` · IBKR EARLY opens ${fmtEtSessionTime(earlyFirst.start)} (${IBKR_ONLY})` : "") +
      (next ? ` · ${sessionName(next.session)} opens ${fmtEtSessionTime(next.start)}` : "")
  } else if (ibkrEarly && state.msToEarlyClose != null) {
    // Counts to the exchanges' open, not "EARLY 42M": badge-plus-time already
    // means "opens in" on this clock, and EARLY is open. The two instants
    // coincide anyway — EARLY ends as the overnight session starts.
    text =
      next && msToOpen != null
        ? `${sessionBadge(next.session)} ${fmtCountdown(msToOpen)}`
        : fmtCountdown(state.msToEarlyClose)
    title =
      `IBKR EARLY session trading now (${IBKR_ONLY}; exchanges are closed) · ` +
      `closes ${fmtEtSessionTime(ibkrEarly.end)}` +
      (next ? ` · ${sessionName(next.session)} opens ${fmtEtSessionTime(next.start)}` : "")
  } else if (earlyFirst && state.msToEarlyOpen != null) {
    text = `EARLY ${fmtCountdown(state.msToEarlyOpen)}`
    title =
      `IBKR EARLY opens ${fmtEtSessionTime(earlyFirst.start)} (${IBKR_ONLY})` +
      (next ? ` · ${sessionName(next.session)} opens ${fmtEtSessionTime(next.start)}` : "") +
      (state.holiday ? " · market holiday today" : "")
  } else if (next && msToOpen != null) {
    text = `${sessionBadge(next.session)} ${fmtCountdown(msToOpen)}`
    title =
      `${sessionName(next.session)} opens ${fmtEtSessionTime(next.start)}` +
      (state.holiday ? " · market holiday today" : "")
  } else {
    return null
  }

  return (
    <span
      // `min-w-0 truncate`, not `shrink-0`: this is the one item in the tile
      // header that may give up width. Title, status chip and DEPTH are all
      // fixed-size, so if nothing yields, a long pairing — HOLIDAY beside
      // "OVN 2D 10H", reachable on Good Friday — overflows a 211px four-column
      // tile and laps the DEPTH button. Truncating here bounds the row for any
      // content rather than for the strings that happened to be live when it
      // was measured.
      className={`min-w-0 truncate text-[9px] font-bold leading-none tracking-[0.1em] tabular-nums ${className}`}
      style={{ color: paletteVar("text"), opacity: 0.55 }}
      title={title}
    >
      {text}
    </span>
  )
}
