// Daily equity data can return HTTP 200 with only the latest quote. Require
// dated market coverage, not merely a nonempty series. Width/density/gap
// tolerances allow weekends and exchange holidays without inventing closes.
export const DAY_MS = 86_400_000
export type EquityClose = { ts: number; price: number }

export function parseEquityCloses(data: unknown): Map<string, EquityClose> {
  const byDay = new Map<string, EquityClose>()
  if (!Array.isArray(data)) return byDay
  for (const row of data) {
    if (!row || typeof row !== "object") continue
    const { ts, price } = row
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0 || ts > 8.64e15 ||
        typeof price !== "number" || !Number.isFinite(price) || price <= 0) continue
    const day = new Date(ts).toISOString().slice(0, 10)
    if ((byDay.get(day)?.ts ?? 0) <= ts) byDay.set(day, { ts, price })
  }
  return byDay
}

export function hasDailyCoverage(timestamps: Iterable<number>, startMs: number, nowMs: number) {
  const endDay = Math.floor(nowMs / DAY_MS)
  const startDay = Math.floor(startMs / DAY_MS)
  if (endDay <= startDay) return false
  const days = [...new Set([...timestamps]
    .filter(Number.isFinite)
    .map(ts => Math.floor(ts / DAY_MS))
    .filter(d => d >= startDay && d <= endDay))].sort((a, b) => a - b)
  return days.length >= Math.max(2, Math.floor((endDay - startDay) * 0.5)) &&
    days[0] - startDay <= ((endDay - startDay) <= 8 ? 3 : 7) &&
    endDay - days[days.length - 1] <= ((endDay - startDay) <= 8 ? 3 : 6) &&
    days.every((day, i) => i === 0 || day - days[i - 1] <= 10)
}

const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit",
  day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
})

function exchangeClock(ts: number) {
  const fields = Object.fromEntries(eastern.formatToParts(ts).map(({ type, value }) => [type, value]))
  return {
    day: `${fields.year}-${fields.month}-${fields.day}`,
    minute: Number(fields.hour) * 60 + Number(fields.minute),
  }
}

/** One last available hourly trade per completed New York trading session. */
export function regularSessionTrades(rows: Iterable<EquityClose>, now: number) {
  const today = exchangeClock(now)
  const sessions = new Map<string, EquityClose>()
  for (const row of rows) {
    if (!Number.isFinite(row.ts) || row.ts <= 0 || row.ts > now ||
        !Number.isFinite(row.price) || row.price <= 0) continue
    const { day, minute } = exchangeClock(row.ts)
    // Yahoo can append a synthetic 16:00 snapshot; it's not a regular bar.
    if (minute < 570 || minute >= 960 || (day === today.day && today.minute < 960)) continue
    if ((sessions.get(day)?.ts ?? 0) <= row.ts) sessions.set(day, row)
  }
  return sessions
}
