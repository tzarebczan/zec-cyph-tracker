/**
 * The arithmetic behind the time and visitor events. Pure, so it runs under
 * plain node in the tests; lib/analytics.ts owns storage and sending.
 */

/** A timer in a hidden tab may only fire once a minute. A longer gap means the
 *  machine slept or the tab was frozen, and that time was not spent here. */
export const MAX_TICK_MS = 90_000

/** Time to credit for one tick. `countedUntil` is shared by every tab, so two
 *  open tabs count one stretch of time once. */
export function creditMs(since: number, countedUntil: number, now: number): number {
  return Math.min(Math.max(0, now - Math.max(since, countedUntil)), MAX_TICK_MS)
}

/** Whole minutes to send, and the seconds to carry to the next send. */
export function takeMinutes(ms: number): { minutes: number; restMs: number } {
  const minutes = Math.floor(ms / 60_000)
  return { minutes, restMs: ms - minutes * 60_000 }
}

export interface Seen {
  day: string
  week: string
}

export type VisitorEvent =
  | "New Visitor"
  | "Returning Visitor"
  | "Daily Visitor"
  | "Weekly Visitor"

/** UTC calendar day and ISO week, e.g. "2026-12-23" and "2026-W52". */
export function seenKeys(at: number): Seen {
  const day = new Date(at).toISOString().slice(0, 10)
  const thursday = new Date(`${day}T00:00:00Z`)
  thursday.setUTCDate(thursday.getUTCDate() + 3 - ((thursday.getUTCDay() + 6) % 7))
  const year = thursday.getUTCFullYear()
  const week = 1 + Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * 86_400_000))
  return { day, week: `${year}-W${String(week).padStart(2, "0")}` }
}

/** What this browser counts as, given what it remembers. */
export function visitorEvents(before: Seen | null, now: Seen): VisitorEvent[] {
  const events: VisitorEvent[] = []
  if (!before) events.push("New Visitor")
  else if (before.day !== now.day) events.push("Returning Visitor")
  if (before?.day !== now.day) events.push("Daily Visitor")
  if (before?.week !== now.week) events.push("Weekly Visitor")
  return events
}
