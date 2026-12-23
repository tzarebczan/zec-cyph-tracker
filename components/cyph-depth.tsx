"use client"

import { useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import useSWR from "swr"
import { usePageVisible } from "@/hooks/use-page-visible"
import { CornerBox, ETabs, InfoTip, Skeleton } from "./primitives"
import { paletteVar, withAlpha, E_STATIC } from "./theme"
import { fmtCompactNumber, fmtCompactUSD, swrFetcher } from "./format"
import { useMarketSession } from "./market-clock"
import { useSolanaBookState } from "./use-cyph-solana-depth"
import { useCyphFlow } from "./cyph-flow"
import { CYPH_LIVE_FEEDS } from "@/lib/cyph-feeds"
import {
  fmtEtSessionTime,
  sessionName,
  type MarketSession,
  type SessionWindow,
} from "@/lib/market-session"
import { CYPH_SNAPSHOT_MAX_AGE_MS } from "./api-types"
import type {
  CyphDepthBook,
  CyphDepthResponse,
  CyphLiveBook,
  CyphLiveBookResponse,
  CyphLevel1,
  CyphSolanaBook,
} from "./api-types"

// CYPH depth of book. Everything here is the LAST COMPLETED session, never a
// live book — the upstream embargoes equity depth for 24 hours (see
// /api/cyph-depth). That is stated on every surface rather than in a footnote,
// because a book that looks live and isn't is worse than no book: the whole
// point of a depth chart is what you could trade against right now.

const BID = () => paletteVar("cyph")
const ASK = () => E_STATIC.red

/** The payload only changes once a day, so this polls slowly and exists
 *  mainly to pick up the new session after a publish. */
const POLL_MS = 10 * 60_000

const SESSION_ORDER = ["OVERNIGHT", "PRE", "REGULAR", "AFTER"] as const
type DepthSessionId = (typeof SESSION_ORDER)[number]

const SESSION_LABEL: Record<DepthSessionId, string> = {
  OVERNIGHT: "OVN",
  PRE: "PRE",
  REGULAR: "REG",
  AFTER: "AFT",
}

const VENUE_NAME: Record<CyphDepthBook["venue"], string> = {
  XNAS: "Nasdaq",
  OCEA: "Blue Ocean ATS",
}

export function useCyphDepth() {
  const visible = usePageVisible()
  return useSWR<CyphDepthResponse>("/api/cyph-depth", swrFetcher, {
    refreshInterval: visible ? POLL_MS : 0,
    keepPreviousData: true,
  })
}

/** The server's own explanation, when it gave one. `swrFetcher` throws with
 *  the response body's `error` field as the message, so this is the route's
 *  wording — including its `needsKey` line — rather than a guess at the
 *  cause. Anything unrecognisable is dropped in favour of the caller's
 *  generic text; an internal message is not worth showing a reader. */
function errorText(err: unknown): string | null {
  const msg = err instanceof Error ? err.message.trim() : ""
  if (!msg || msg.length > 120) return null
  return /^[\w\s.,'’:/()-]+$/.test(msg) ? msg : null
}

/** The live book from the depth bridge. Polled fast — this is the current
 *  session, and the whole reason it exists is that the Databento book cannot
 *  be. Errors are swallowed by the callers: every surface that uses it falls
 *  back to the delayed book rather than showing a gap. */
const LIVE_POLL_MS = 15_000

/** When a payload arrived, by this client's clock.
 *
 *  Deliberately not the response's `fetchedAt`: this gets compared against
 *  session boundaries the client computed, and reading one side of that
 *  comparison off the server's clock reintroduces, at every boundary, exactly
 *  the mismatch the comparison exists to catch.
 *
 *  Stamped when the fetch resolves, which is the only moment that is the
 *  answer rather than an approximation of it. Stamping on first read looked
 *  equivalent and was not: a request can resolve after its last consumer
 *  unmounts — close the depth strip, navigate off the flow panel — and SWR
 *  keeps the response with nobody there to observe it. Mounting a panel on
 *  Monday would then stamp Friday's payload "now" and hand it straight back
 *  as current.
 *
 *  So an unstamped payload is not stamped late; it is refused. The only
 *  payloads reaching a reader are ones this module fetched, and refusing an
 *  unrecognised one costs a delayed book until the next poll, where guessing
 *  costs a stale book labelled LIVE. */
const ARRIVED_AT = new WeakMap<object, number>()

const stampingFetcher = async (url: string) => {
  const payload = await swrFetcher(url)
  if (payload && typeof payload === "object") ARRIVED_AT.set(payload, Date.now())
  return payload
}

function arrivedAt(payload: object | undefined): number | null {
  return payload ? ARRIVED_AT.get(payload) ?? null : null
}

export function useCyphLiveBook() {
  const visible = usePageVisible()
  return useSWR<CyphLiveBookResponse>(CYPH_LIVE_FEEDS ? "/api/cyph-live-book" : null, stampingFetcher, {
    refreshInterval: visible ? LIVE_POLL_MS : 0,
    keepPreviousData: true,
  })
}

function fmtSessionDate(iso: string): string {
  // `iso` is a bare ET calendar date. Parsing it as a Date would drag the
  // viewer's timezone in and can render the day before, so format the parts.
  const [y, m, d] = iso.split("-").map(Number)
  if (!y || !m || !d) return iso
  const month = [
    "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
    "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
  ][m - 1]
  return `${month} ${d}`
}

function fmtPx(n: number | null): string {
  return n == null ? "—" : `$${n.toFixed(2)}`
}

/** Shared "this is not live" caption. Names the session the book is from and
 *  what is trading right now, so the two are never confused. */
function NotLiveNote({
  what,
  compact = false,
}: {
  /** How to name the book on offer — see `describeDepthBook` and
   *  `describeSnapshot`. Naming it matters: "AUG 24 close" reads as the 4pm
   *  regular close, but the book on offer during a trading day is usually the
   *  overnight one that ended at 04:00 ET that morning — a different session,
   *  eight hours earlier, on a different venue. */
  what: string
  compact?: boolean
}) {
  const state = useMarketSession()
  // Null is "not known yet", not "nothing is running" — see useLiveSession.
  // Until the schedule resolves, say only what the book is; claiming the
  // market is closed beside a live after-hours book is the one reading this
  // note must never produce.
  const live = state
    ? state.current
      ? `${sessionName(state.current.session)} is trading now`
      : "Market closed now"
    : null
  return (
    <span
      className={compact ? "text-[9px] tracking-[0.12em]" : "text-[10px] tracking-[0.12em]"}
      style={{ color: paletteVar("text"), opacity: 0.5 }}
    >
      {live ? `${live} · ` : ""}book is {what}
    </span>
  )
}

/** Name a Databento session book: which day, and which session's close. */
function describeDepthBook(sessionDate: string, book?: CyphDepthBook): string {
  const which = book ? `${SESSION_LABEL[book.session]} close` : "close"
  return `${fmtSessionDate(sessionDate)} ${which}`
}

/** Name a bridge snapshot: the moment it was taken, and nothing more.
 *
 *  Deliberately not called a close. The snapshot is written periodically
 *  while a session runs, so the stored one can predate the actual close by
 *  minutes — labelling it "AFT close" would be a small lie told every night,
 *  and the whole point of this book is that it is honest about its age. */
function describeSnapshot(book: CyphLiveBook): string {
  return fmtEtSessionTime(book.at)
}

/** Which session is trading right now, and whether that is known yet.
 *
 *  Three states, and each one is a different sentence on screen, so none of
 *  them may be folded into another:
 *
 *  - `known: false` — `useMarketSession` computes in an effect, so the first
 *    client render has no schedule, and a hidden tab never starts the interval
 *    at all. Reading that as "no session" made every mount inside one assert
 *    the opposite of the truth — the tile flashing NO LIVE QUOTE THIS SESSION
 *    over a live quote, the dashboard claiming no live book.
 *  - `session: "OVERNIGHT"` — Blue Ocean may be printing, and Nasdaq's book
 *    does not cover it. The depth chart for that window is the Solana pools.
 *  - `session: null` — every venue is shut: a weekend, a holiday, or the gap
 *    after an early close. Explaining Blue Ocean here was simply wrong, and
 *    Friday 20:00 through Sunday 20:00 is the widest window the tile has. */
interface LiveSessionState {
  /** The window trading right now — its identity, not just its name. Two
   *  Mondays apart are both "REGULAR"; their `start` values are not. */
  window: SessionWindow | null
  session: MarketSession | null
  known: boolean
}

function useLiveSession(): LiveSessionState {
  const state = useMarketSession()
  if (!state) return { window: null, session: null, known: false }
  const current = state.current ?? null
  return { window: current, session: current?.session ?? null, known: true }
}


/** Whether the live feeds cover a session at all: pre-market, regular and
 *  after-hours. Overnight trades on Blue Ocean, where the bridge answers
 *  `marketSession: "closed"` with empty sides and Nasdaq does not quote, so
 *  one predicate governs both live sources. */
function coversLiveFeeds(session: MarketSession | null): boolean {
  return session === "PRE" || session === "REGULAR" || session === "AFTER"
}

/** Whether the chart should ask the Solana pools for a book.
 *
 *  The pools are the book only when Nasdaq is not quoting. A live top of
 *  book — the bridge's touch, or Nasdaq's own bid and ask — is what the
 *  chart shows for that session, even with no Level 2 behind it. A stored
 *  snapshot does not count: it is the previous session's touch, and
 *  overnight the pools are what is trading.
 *
 *  No while a covered session is still loading, and no when TotalView
 *  levels are already in hand. The first paint must not be a pool curve
 *  that a Nasdaq quote then replaces. */
function wantsPoolDepth(opts: {
  known: boolean
  covered: boolean
  noLive: boolean
  hasNasdaqDepth: boolean
  hasLiveL1: boolean
  /** The Nasdaq quote has not answered yet. A pool curve must not land in that gap. */
  l1Pending: boolean
}): boolean {
  if (!opts.known || opts.hasNasdaqDepth || opts.hasLiveL1 || opts.l1Pending) return false
  return !opts.covered || opts.noLive
}

/** The bridge's book, but only while it can be the market as it stands.
 *
 *  `book.live` says the book was live *when it was fetched*, which is not the
 *  same claim. Two ways a stale one survives to render: SWR keeps the last
 *  successful payload (`keepPreviousData`), so when the bridge begins 503ing
 *  at 20:00 ET the after-hours book stays in `data`, `live: true` intact, for
 *  the rest of the night; and with the tab backgrounded the poll interval goes
 *  to zero, so returning hours later finds that same book with no error at all
 *  to mark it. Measured: two poll intervals after the bridge started failing,
 *  the strip still drew the curve and the same top of book, unchanged.
 *
 *  So the calendar decides whether a book CAN be live, and the fetch state
 *  decides whether this one still is. */
function useLiveBook(): CyphLiveBook | null {
  const { data, error } = useCyphLiveBook()
  const { window: current, known } = useLiveSession()
  // Stamped at fetch resolution, so it advances on every successful poll and
  // stands still through an outage that `keepPreviousData` papers over.
  const arrived = arrivedAt(data)
  const book = data?.book
  if (!book || !book.live || error) return null
  if (!known || !current || !coversLiveFeeds(current.session)) return null
  // The session the book belongs to, not merely a session the feeds cover.
  // A cached PRE book satisfies every other test at 09:31 — live when fetched,
  // no error yet, and REGULAR is covered too.
  if (book.session !== current.session) return null
  // And this occurrence of that session, not the name of it. `book.session` is
  // one of three labels with no date attached, so Friday's REGULAR book equals
  // Monday's: leave a tab open over a weekend, where polling stops while it is
  // hidden and resumes with the old payload still in hand, and the name alone
  // readmits a book three days old. Arrival inside the window that is running
  // now is the occurrence test, and both sides of it are this client's clock.
  if (arrived == null || arrived < current.start || arrived >= current.end) return null
  // And the window is still running. `useMarketSession` wakes at each boundary
  // rather than only on its interval, so this is belt and braces — but it is
  // the actual invariant, it costs a comparison, and a timer that fires late
  // (a long task, a throttled background frame) would otherwise hand back a
  // session that has already closed.
  const now = Date.now()
  if (now < current.start || now >= current.end) return null
  return book
}

/** The feed has answered and has no live book to give.
 *
 *  This used to be an error and no longer is: the route now replies 200 with
 *  `book: null` whenever it has a snapshot to offer instead, so a mid-session
 *  bridge outage arrives with no error attached. Surfaces that fell back on
 *  `error` would otherwise wait forever on a book that is not coming, so they
 *  ask this instead — a definitive negative, distinct from still loading.
 *
 *  A book that is present but refused by the gates is deliberately NOT this:
 *  that is a cached book being rejected while a live one is on its way, which
 *  is a wait, not an absence. */
function useNoLiveBook(): boolean {
  const { data, error } = useCyphLiveBook()
  if (!CYPH_LIVE_FEEDS || error) return true
  return data != null && data.book == null
}

/** Whether any Nasdaq book is available to draw at all — a live one, the
 *  bridge's stored snapshot, or the delayed session book from Databento.
 *
 *  Deliberately optimistic while the feeds are still answering: a false here
 *  hands the surface over to the Solana book, and flipping that on and off
 *  across the first paint would be worse than waiting a beat. It only reports
 *  false once both feeds have definitively come back empty.
 *
 *  Exported because the Solana panel needs the same answer, and a second
 *  copy of this condition would drift from this one the first time either
 *  feed changed shape. */
export function useNasdaqBookAvailable(): boolean {
  const { data: depth, error: depthError } = useCyphDepth()
  const liveBook = useLiveBook()
  const noLive = useNoLiveBook()
  const snapshot = useLastLiveBook()
  if (liveBook || snapshot) return true
  if ((depth?.sessions?.length ?? 0) > 0) return true
  // Still waiting on one of them. Both have to have answered before we can
  // say there is nothing.
  const depthAnswered = depth != null || depthError != null
  return !(depthAnswered && noLive)
}

/** The last genuinely live book the bridge served, for the hours when there
 *  is no live book at all.
 *
 *  No session gate on this one, and that is the point: it is never rendered
 *  as the current market, only as a dated record of where the book stood. The
 *  route only stores books that were live when taken, and only serves this
 *  when it has no live book to give. */
function useLastLiveBook(): CyphLiveBook | null {
  const { data, error } = useCyphLiveBook()
  const last = data?.lastLive
  if (!last || !Number.isFinite(last.at)) return null
  // The server expiring its copy does not expire this one. SWR keeps the last
  // successful payload, so once the stored book lapses and the route starts
  // refusing, a viewer would go on rendering the retained one forever — the
  // same `keepPreviousData` trap that let a dead live book survive its own
  // session, now with a field that outlives the label describing it.
  //
  // Two clocks meet here, which elsewhere in this file is a reason not to
  // compare: `at` is the server's, `Date.now()` the viewer's. At a four-day
  // tolerance the skew that matters for a session boundary is noise.
  if (Date.now() - last.at > CYPH_SNAPSHOT_MAX_AGE_MS) return null
  // And an error is the route saying it has nothing — it only refuses when it
  // has neither a live book nor a stored one — so a retained snapshot is
  // contradicting the server rather than standing in for it.
  if (error) return null
  return last
}

/** Nasdaq's quote, but only while Nasdaq is the venue quoting.
 *
 *  `isRealTime` cannot carry this on its own. Nasdaq keeps asserting it after
 *  its own day ends, and overnight CYPH trades on Blue Ocean, which Nasdaq
 *  does not quote at all - so the endpoint just repeats the last after-hours
 *  quote with a frozen timestamp. Measured at 20:46 ET: `isRealTime: true`,
 *  `marketStatus: "After-Hours"`, `asOf: "Aug 27, 2026 7:55 PM ET"`. Fifty-one
 *  minutes old, an hour into a session Nasdaq has no part in, and labelled
 *  LIVE. The calendar is the authority on which session is running, so the
 *  quote is only shown during the three Nasdaq covers. */
export function useLevel1(): { quote: CyphLevel1 | null; pending: boolean } {
  const { data, error } = useCyphFlow()
  const { session, known } = useLiveSession()
  const covered = known && coversLiveFeeds(session)
  const l1 = data?.level1
  const live =
    !!l1 &&
    l1.isRealTime &&
    !data?.stale &&
    (l1.bid != null || l1.ask != null)
  // Outside pre-market, regular and after-hours the cached quote is the
  // previous close repeating itself. Pending is only the covered session
  // whose quote has not arrived yet, so overnight does not wait on it.
  return {
    quote: covered && live ? l1 : null,
    pending: CYPH_LIVE_FEEDS && covered && !live && error == null && data == null,
  }
}

/** Live top-of-book from Nasdaq, shown beside the historical ten-level book.
 *  Deliberately separate from the book rather than merged into it: this is one
 *  level and current, that one is ten levels and hours old, and averaging the
 *  two labels into something vague would misrepresent both. */
function Level1Row({ compact = false }: { compact?: boolean }) {
  const { quote: l1 } = useLevel1()
  if (!l1) return null

  const sz = (n: number | null) => (n == null ? "" : ` \u00d7${fmtCompactNumber(n)}`)
  return (
    <div
      className={`flex items-baseline justify-between gap-2 tabular-nums ${compact ? "text-[9px]" : "mt-2 text-[10px]"}`}
      title={`Live top of book from Nasdaq${l1.asOf ? ` \u00b7 ${l1.asOf}` : ""}`}
    >
      <span className="tracking-[0.15em] shrink-0" style={{ color: paletteVar("cyph") }}>
        LIVE
      </span>
      <span className="min-w-0 truncate text-right">
        <span style={{ color: BID() }}>
          {l1.bid == null ? "\u2014" : `$${l1.bid.toFixed(2)}`}
          {sz(l1.bidSize)}
        </span>
        <span style={{ color: paletteVar("text"), opacity: 0.4 }}>{" / "}</span>
        <span style={{ color: ASK() }}>
          {l1.ask == null ? "\u2014" : `$${l1.ask.toFixed(2)}`}
          {sz(l1.askSize)}
        </span>
      </span>
    </div>
  )
}

/** The fields the ladder, curve and imbalance bar actually read. Both the
 *  delayed session book and the live bridge book satisfy it, so one set of
 *  components draws either — they differ in provenance and labelling, not in
 *  shape. */
export type BookLike = Pick<
  CyphDepthBook,
  | "levels"
  | "bestBid"
  | "bestAsk"
  | "mid"
  | "spread"
  | "bidShares"
  | "askShares"
  | "bidNotional"
  | "askNotional"
  | "imbalancePct"
>

/** One Nasdaq quote, shaped like a book so the strip's bar and prices can
 *  draw it. One level has no curve; the sizes are the quoted bid and ask
 *  size, not a ladder summed across ten prices. */
function bookFromLevel1(quote: CyphLevel1): BookLike {
  const bidSz = quote.bidSize ?? 0
  const askSz = quote.askSize ?? 0
  const total = bidSz + askSz
  const spread =
    quote.bid != null && quote.ask != null ? quote.ask - quote.bid : null
  return {
    levels: [
      {
        bidPx: quote.bid,
        bidSz,
        bidCt: 0,
        askPx: quote.ask,
        askSz,
        askCt: 0,
      },
    ],
    bestBid: quote.bid,
    bestAsk: quote.ask,
    mid:
      quote.bid != null && quote.ask != null
        ? (quote.bid + quote.ask) / 2
        : (quote.bid ?? quote.ask),
    spread,
    bidShares: bidSz,
    askShares: askSz,
    bidNotional: (quote.bid ?? 0) * bidSz,
    askNotional: (quote.ask ?? 0) * askSz,
    imbalancePct: total > 0 ? ((bidSz - askSz) / total) * 100 : null,
  }
}

/** Bid-vs-ask split of the resting size across the ten visible levels. */
export function ImbalanceBar({ book }: { book: BookLike }) {
  const total = book.bidShares + book.askShares
  const bidPct = total > 0 ? (book.bidShares / total) * 100 : 50
  return (
    <div className="flex h-[6px] w-full overflow-hidden" title={
      `${book.bidShares.toLocaleString()} shares bid vs ${book.askShares.toLocaleString()} offered across the ten visible levels`
    }>
      <div style={{ width: `${bidPct}%`, background: withAlpha(BID(), 85) }} />
      <div style={{ width: `${100 - bidPct}%`, background: withAlpha(ASK(), 85) }} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// CyphDepthStrip — the CYPH tile's opt-in depth row.
// ---------------------------------------------------------------------------

export function CyphDepthStrip() {
  const { data, error } = useCyphDepth()
  // The live book wins the strip whenever a session is matching: a tile that
  // shows yesterday's close while the market is open is the wrong tile. The
  // delayed book stays the fallback outside a session — as text, not as a
  // curve, so it cannot be mistaken for the market as it stands.
  const liveBook = useLiveBook()
  const noLive = useNoLiveBook()
  const { session, known } = useLiveSession()
  const { quote, pending: l1Pending } = useLevel1()
  // Nasdaq's own bid and ask win whenever they are live. Level 2, when the
  // bridge actually has levels, still draws the curve. The pools are the
  // chart only once neither of those is here — overnight, a closed market,
  // or a covered session whose quote came back empty. A stored snapshot is
  // none of these: it is the previous touch, and it must not cover the live one.
  const covered = known && coversLiveFeeds(session)
  const nasdaqDepth = covered && liveBook && !liveBook.l1Only ? liveBook : null
  const bridgeL1 = covered && liveBook?.l1Only ? liveBook : null
  const quoteBook = quote ? bookFromLevel1(quote) : null
  const hasLiveL1 = bridgeL1 != null || quoteBook != null
  const poolWanted = wantsPoolDepth({
    known,
    covered,
    noLive,
    hasNasdaqDepth: nasdaqDepth != null,
    hasLiveL1,
    l1Pending,
  })
  const { book: solanaBook, pending: solanaPending } = useSolanaBookState(poolWanted)
  const showSolana = nasdaqDepth == null && !hasLiveL1 && solanaBook != null
  const showL1 = hasLiveL1 && nasdaqDepth == null
  const useLive = nasdaqDepth != null || showL1 || showSolana
  const awaiting =
    !useLive && (l1Pending || (poolWanted && solanaPending))
  const topOnly = showL1
  const snapshot = useLastLiveBook()

  // Prefer the latest session of the day for the strip — it is the closest
  // thing to "where the book left off".
  const sessionBook = data
    ? [...data.sessions].sort(
        (a, b) => SESSION_ORDER.indexOf(b.session) - SESSION_ORDER.indexOf(a.session)
      )[0]
    : undefined

  // Two candidates for "where the book left off", and the newer one wins.
  //
  // They are usually hours apart, not minutes. Nasdaq depth is embargoed a
  // full day, so from 20:00 ET the session book is the PREVIOUS day's close —
  // while the bridge snapshot is from the session that ended moments ago, and
  // is the book this very strip was drawing at the time. Overnight that is
  // the difference between a book ~28 hours old and one ~15 minutes old.
  const delayed: { book: BookLike; what: string } | null =
    snapshot && (!sessionBook || snapshot.at > sessionBook.at)
      ? { book: snapshot, what: describeSnapshot(snapshot) }
      : data && sessionBook
        ? { book: sessionBook, what: describeDepthBook(data.sessionDate, sessionBook) }
        : null

  // Only when there is nothing at all to draw. The three sources are
  // independent — a live book from the bridge, a stored one from the same
  // bridge, and the delayed session book from Databento — so the strip waits
  // on whichever it has rather than on any particular one. Returning early on
  // the Databento request alone put DEPTH FEED UNAVAILABLE over a live
  // market whenever that one binding failed, and would now bury a perfectly
  // good stored book behind the same message.
  // A failed pool probe is an answer, same as a failed Databento fetch.
  // Neither one should leave the skeleton up.
  const poolFailed = poolWanted && !solanaPending && solanaBook == null
  const stillLoading = data == null && error == null
  // A covered session waits on Nasdaq's quote before it will draw yesterday's
  // book or the pools. The quote is one request behind the headline price.
  if (!useLive && (awaiting || !delayed)) {
    const giveUp = !awaiting && (error != null || poolFailed) && !stillLoading
    return (
      <div className="mt-3 space-y-1.5" aria-busy={awaiting || stillLoading || undefined}>
        {giveUp ? (
          <div
            className="text-[9px] tracking-[0.15em]"
            style={{ color: paletteVar("text"), opacity: 0.5 }}
          >
            DEPTH FEED UNAVAILABLE
          </div>
        ) : (
          <>
            <Skeleton height={8} />
            <Skeleton height={26} />
          </>
        )}
      </div>
    )
  }

  // Nasdaq depth, then Nasdaq's own top of book, then the pool curve, then
  // the dated record. While the quote is still in flight none of these draw.
  const shown: BookLike | null =
    nasdaqDepth ??
    bridgeL1 ??
    quoteBook ??
    (showSolana ? solanaBook : !awaiting ? delayed?.book ?? null : null)

  return (
    // The strip IS the link, mirroring the ZEC tile's depth strip: `z-[2]`
    // beats the tile's own stretched overlay, which points at a bare
    // /holdings and would otherwise land a reader on whichever treasury group
    // they last had selected rather than on the book they just clicked.
    <Link
      href="/holdings?view=depth"
      className="relative z-[2] mt-3 block focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2"
      style={{ outlineColor: paletteVar("cyph") }}
      title="Open the CYPH order book"
    >
      {/* The whole row goes when live: the top of book is stated right below
          with sizes attached, which is strictly more than this said. Delayed,
          it is the only place the book's own prices appear, because the curve
          that used to carry them is gone. "LAST BOOK" rather than the session
          name — NotLiveNote at the foot of the strip names the session and the
          date, and a tile this tight cannot afford to say it twice. */}
      {!useLive && delayed && !awaiting && (
        <div className="flex items-baseline justify-between gap-2 text-[9px] tracking-[0.15em]">
          <span style={{ color: paletteVar("text"), opacity: 0.6 }}>
            LAST BOOK
          </span>
          <span className="tabular-nums" style={{ color: paletteVar("text"), opacity: 0.65 }}>
            {fmtPx(delayed.book.bestBid)} / {fmtPx(delayed.book.bestAsk)}
          </span>
        </div>
      )}
      {/* A curve only for a live book. A depth curve is a picture of a market
          right now, and drawing a session that closed hours ago as one made
          the whole strip read as live — the row beneath it saying LIVE, about
          a different and genuinely current source, sealed that. Delayed, the
          book gets the line of text above and no picture.
          When it is drawn: the curve rather than a flat proportional bar,
          because the ZEC tile's strip shows a mirrored depth curve at this
          exact height and a split bar beside it read as a different kind of
          readout rather than the same one for another asset. It also shows
          WHERE the size sits, which on a ten-level book is the interesting
          part; the split stays legible from the areas. */}
      {awaiting && <Skeleton height={34} className="mt-1" />}
      {useLive && shown &&
        (topOnly ? (
          // One level has no shape; the split bar shows the same sizes honestly.
          <div className="mt-1">
            <ImbalanceBar book={shown} />
          </div>
        ) : (
          <DepthCurve
            book={shown}
            height={34}
            showAxis={false}
            fallback={
              <div className="mt-1">
                <ImbalanceBar book={shown} />
              </div>
            }
          />
        ))}
      {/* Top of book. Taken from the live book itself when there is one, so the
          prices, the sizes and the curve are all one snapshot of one venue.
          Level1Row is a second source — Nasdaq's own quote — and pairing its
          prices with this book's curve invited the two to disagree on screen.
          It stays as the fallback for the delayed book, where there is no live
          book to read and a current quote is the only live thing available. */}
      <div className="mt-1">
        {awaiting ? (
          <Skeleton height={12} className="mt-1" />
        ) : known && session === "OVERNIGHT" && !showSolana ? (
          // The pool probe is the live book overnight. This line is only what
          // remains when that probe did not answer: the bridge serves nothing
          // between 20:00 and 04:00 ET, so there is no Nasdaq number to put
          // here either.
          <div
            className="text-[9px] tracking-[0.15em]"
            style={{ color: paletteVar("text"), opacity: 0.5 }}
          >
            NO LIVE QUOTE THIS SESSION
          </div>
        ) : useLive && shown ? (
          <div className="flex items-baseline justify-between gap-2 text-[9px] tabular-nums">
            {/* LIVE means Nasdaq; 24X7 means the Solana pools. Two different
                markets must not wear the same word on the same tile. */}
            <span className="tracking-[0.15em] shrink-0" style={{ color: paletteVar("cyph") }}>
              {showSolana ? "24X7" : topOnly ? "LIVE · L1" : "LIVE"}
            </span>
            <span className="min-w-0 truncate text-right">
              <span style={{ color: BID() }}>
                {fmtPx(shown.bestBid)}
                {shown.levels[0]?.bidSz
                  ? ` \u00d7${fmtCompactNumber(shown.levels[0].bidSz)}`
                  : ""}
              </span>
              <span style={{ color: paletteVar("text"), opacity: 0.4 }}>{" / "}</span>
              <span style={{ color: ASK() }}>
                {fmtPx(shown.bestAsk)}
                {shown.levels[0]?.askSz
                  ? ` \u00d7${fmtCompactNumber(shown.levels[0].askSz)}`
                  : ""}
              </span>
            </span>
          </div>
        ) : (
          <Level1Row compact />
        )}
      </div>
      {useLive && shown && (
        <div className="mt-1 flex items-baseline justify-between gap-2 text-[9px] tabular-nums">
          <span style={{ color: BID() }}>{fmtCompactNumber(shown.bidShares)} BID</span>
          <span style={{ color: paletteVar("text"), opacity: 0.5 }}>
            {shown.spread != null ? `$${shown.spread.toFixed(2)} SPR` : "—"}
          </span>
          <span style={{ color: ASK() }}>{fmtCompactNumber(shown.askShares)} ASK</span>
        </div>
      )}
      {/* Nothing when live. The staleness note exists to warn, and the header
          already says LIVE — a provenance line under it just spent a row of a
          tile that has none to spare. The whole row goes, not just its text,
          so it costs no height either. */}
      {!useLive && delayed && !awaiting && (
        <div className="mt-1">
          <NotLiveNote what={delayed.what} compact />
        </div>
      )}
    </Link>
  )
}

// ---------------------------------------------------------------------------
// Ladder — the ten levels, bids mirrored left and asks right of the mid.
// ---------------------------------------------------------------------------

export function Ladder({ book }: { book: BookLike }) {
  // Bars are scaled to the single largest resting size on either side, so the
  // two halves stay directly comparable. Scaling each side to its own max
  // would make a thin bid look as deep as a thick offer.
  const peak = useMemo(
    () =>
      book.levels.reduce(
        (m, l) => Math.max(m, l.bidPx != null ? l.bidSz : 0, l.askPx != null ? l.askSz : 0),
        0
      ),
    [book]
  )
  const width = (sz: number, present: boolean) =>
    present && peak > 0 ? `${Math.max((sz / peak) * 100, 1.5)}%` : "0%"

  return (
    <div className="mt-2 space-y-px">
      <div
        className="grid grid-cols-[1fr_auto_auto_auto_1fr] items-center gap-x-2 text-[9px] tracking-[0.14em] pb-1"
        style={{ color: paletteVar("text"), opacity: 0.5 }}
      >
        <span className="text-right">BID SIZE</span>
        <span className="text-right tabular-nums w-[52px]">BID</span>
        <span className="text-center w-[18px]" />
        <span className="text-left tabular-nums w-[52px]">ASK</span>
        <span>ASK SIZE</span>
      </div>
      {book.levels.map((l, i) => (
        <div
          key={i}
          className="grid grid-cols-[1fr_auto_auto_auto_1fr] items-center gap-x-2 text-[10px]"
        >
          {/* Bid size bar, grown right-to-left so both sides meet at the mid. */}
          <div className="flex justify-end items-center gap-1 min-w-0">
            <span
              className="tabular-nums shrink-0"
              style={{ color: paletteVar("text"), opacity: l.bidPx != null ? 0.75 : 0.25 }}
            >
              {l.bidPx != null ? l.bidSz.toLocaleString() : "—"}
            </span>
            <div className="h-[9px] flex-1 min-w-0 flex justify-end">
              <div
                style={{ width: width(l.bidSz, l.bidPx != null), background: withAlpha(BID(), 55) }}
              />
            </div>
          </div>
          <span
            className="tabular-nums text-right w-[52px]"
            style={{ color: l.bidPx != null ? BID() : paletteVar("text"), opacity: l.bidPx != null ? 1 : 0.25 }}
          >
            {l.bidPx != null ? l.bidPx.toFixed(2) : "—"}
          </span>
          <span
            className="text-center w-[18px] text-[9px] tabular-nums"
            style={{ color: paletteVar("text"), opacity: 0.3 }}
          >
            {i + 1}
          </span>
          <span
            className="tabular-nums text-left w-[52px]"
            style={{ color: l.askPx != null ? ASK() : paletteVar("text"), opacity: l.askPx != null ? 1 : 0.25 }}
          >
            {l.askPx != null ? l.askPx.toFixed(2) : "—"}
          </span>
          <div className="flex items-center gap-1 min-w-0">
            <div className="h-[9px] flex-1 min-w-0 flex">
              <div
                style={{ width: width(l.askSz, l.askPx != null), background: withAlpha(ASK(), 55) }}
              />
            </div>
            <span
              className="tabular-nums shrink-0"
              style={{ color: paletteVar("text"), opacity: l.askPx != null ? 0.75 : 0.25 }}
            >
              {l.askPx != null ? l.askSz.toLocaleString() : "—"}
            </span>
          </div>
        </div>
      ))}
    </div>
  )
}

/** Mirrored cumulative depth — the classic depth-chart shape. Bids run left
 *  from the mid and asks right, each plotted as the cumulative shares resting
 *  at or inside that price.
 *
 *  The x axis is price, not level index, so a level three cents away sits
 *  three cents away: on a book this sparse the gaps between levels are the
 *  interesting part, and an index axis would hide them by spacing every level
 *  evenly. Both sides share one y scale so the taller wall is visibly the
 *  taller wall. */
export function DepthCurve({
  book,
  height = 92,
  showAxis = true,
  live,
  fallback,
}: {
  book: BookLike
  /** 34 in the tile strip, matching the ZEC tile's curve; 92 in the card. */
  height?: number
  /** The price axis under the curve. Suppressed in the strip, where the touch
   *  is already on the row above and three more numbers would crowd it. */
  showAxis?: boolean
  /** Live inside market to mark on the curve, when there is one. The curve
   *  itself is the last published session's resting depth and is hours old;
   *  these two ticks are current. Showing them together is the point — you can
   *  read where the market is now against the size that was resting. Marks
   *  outside the curve's price window are dropped rather than clamped, since a
   *  clamped tick would assert a price the market is not at. */
  live?: { bid: number | null; ask: number | null } | null
  /** Drawn instead of the curve when the book has no drawable geometry — no
   *  mid, or every level resting at zero size. The route accepts such a book
   *  (it only rejects one with no prices at all), so this is a real state and
   *  not a defensive branch. Taking it here rather than testing a predicate at
   *  each call site keeps the "is it drawable" question in the one place that
   *  actually answers it. */
  fallback?: ReactNode
}) {
  const geom = useMemo(() => {
    const mid = book.mid
    if (mid == null) return null

    // Cumulative steps outward from the mid on each side.
    const bids: { px: number; cum: number }[] = []
    const asks: { px: number; cum: number }[] = []
    let bc = 0
    let ac = 0
    for (const l of book.levels) {
      if (l.bidPx != null && l.bidSz > 0) {
        bc += l.bidSz
        bids.push({ px: l.bidPx, cum: bc })
      }
      if (l.askPx != null && l.askSz > 0) {
        ac += l.askSz
        asks.push({ px: l.askPx, cum: ac })
      }
    }
    if (bids.length === 0 && asks.length === 0) return null

    // Symmetric x window so the mid sits dead centre and the two sides are
    // directly comparable.
    //
    // Guard against extreme outlier quotes (e.g. joke asks placed at $111 on
    // a $2.45 stock) that would otherwise blow out `reach`, drive `lo` into
    // negative territory, and compress the opposite side into a sub-pixel sliver.
    const maxBidDist = bids.length > 0 ? Math.max(...bids.map((b) => mid - b.px)) : 0
    const maxAskDist = asks.length > 0 ? Math.max(...asks.map((a) => a.px - mid)) : 0
    const maxReachFromMid = mid * 0.8 // Never let the window reach zero or negative prices

    let reach: number
    if (maxBidDist > 0 && maxAskDist > 0) {
      // Don't let one side exceed 2.5x the reach of the other side (or at least 15% of mid)
      const balancedCap = Math.max(
        Math.min(maxBidDist, maxAskDist) * 2.5,
        mid * 0.15
      )
      reach = Math.min(
        Math.max(maxBidDist, maxAskDist),
        balancedCap,
        maxReachFromMid
      )
    } else {
      reach = Math.min(Math.max(maxBidDist, maxAskDist), maxReachFromMid)
    }
    reach = Math.max(reach, 0.01)

    const lo = mid - reach
    const hi = mid + reach
    const clampPx = (px: number) => Math.max(lo, Math.min(hi, px))

    // Scale peak volume to the cumulative size within the visible reach
    // so an outlier order far outside the chart window doesn't crush the y-axis.
    const visibleBc = bids.find((b) => b.px <= lo)?.cum ?? (bids.length > 0 ? bids[bids.length - 1].cum : 0)
    const visibleAc = asks.find((a) => a.px >= hi)?.cum ?? (asks.length > 0 ? asks[asks.length - 1].cum : 0)
    const peak = Math.max(visibleBc, visibleAc, 1)

    const W = 100
    const H = 100
    const x = (px: number) => ((px - lo) / (2 * reach)) * W
    const y = (cum: number) => H - (cum / peak) * H

    // Stepped path: a resting level is flat until the next price is reached,
    // which is what the book actually is — not a smooth curve. Outlier levels
    // past the reach boundary step up to the edge and terminate.
    const path = (pts: { px: number; cum: number }[], side: "bid" | "ask") => {
      if (pts.length === 0) return null
      const d: string[] = [`M ${x(mid).toFixed(2)} ${H}`]
      let prevY = H
      let lastX = x(mid)
      for (const p of pts) {
        const isPastBoundary = side === "bid" ? p.px < lo : p.px > hi
        const px = clampPx(p.px)
        lastX = x(px)
        d.push(`L ${lastX.toFixed(2)} ${prevY.toFixed(2)}`)
        prevY = y(p.cum)
        d.push(`L ${lastX.toFixed(2)} ${prevY.toFixed(2)}`)
        if (isPastBoundary) break
      }
      // Close down to the baseline under the outermost level.
      d.push(`L ${lastX.toFixed(2)} ${H}`, "Z")
      return d.join(" ")
    }

    return {
      bidPath: path(bids, "bid"),
      askPath: path(asks, "ask"),
      midX: x(mid),
      lo,
      hi,
      peak,
    }
  }, [book])

  if (!geom) return <>{fallback}</>
  return (
    <div className="mt-3">
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="w-full block"
        style={{ height }}
        role="img"
        aria-label={`Cumulative resting depth around a mid of ${book.mid?.toFixed(2)}`}
      >
        {geom.bidPath && (
          <path d={geom.bidPath} fill={withAlpha(BID(), 30)} stroke={BID()} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
        )}
        {([
          ["bid", live?.bid, BID()] as const,
          ["ask", live?.ask, ASK()] as const,
        ]).map(([side, px, colour]) =>
          px == null || px < geom.lo || px > geom.hi ? null : (
            <line
              key={side}
              x1={((px - geom.lo) / (geom.hi - geom.lo)) * 100}
              x2={((px - geom.lo) / (geom.hi - geom.lo)) * 100}
              y1={0}
              y2={100}
              stroke={colour}
              strokeWidth={1}
              strokeDasharray="3 2"
              vectorEffect="non-scaling-stroke"
              opacity={0.9}
            />
          )
        )}
        {geom.askPath && (
          <path d={geom.askPath} fill={withAlpha(ASK(), 30)} stroke={ASK()} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
        )}
        <line
          x1={geom.midX}
          x2={geom.midX}
          y1={0}
          y2={100}
          stroke={paletteVar("text")}
          strokeWidth={0.5}
          strokeDasharray="2 2"
          opacity={0.35}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {showAxis && (
        <div
          className="flex items-baseline justify-between text-[9px] tabular-nums"
          style={{ color: paletteVar("text"), opacity: 0.45 }}
        >
          <span>${geom.lo.toFixed(2)}</span>
          <span>mid ${book.mid?.toFixed(2)}</span>
          <span>${geom.hi.toFixed(2)}</span>
        </div>
      )}
    </div>
  )
}

export function Stat({
  label,
  value,
  color,
  tip,
}: {
  label: string
  value: string
  color?: string
  tip?: string
}) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1 text-[9px] tracking-[0.16em] leading-none">
        <span style={{ color: paletteVar("text"), opacity: 0.65 }}>{label}</span>
        {tip && (
          <InfoTip label={label} align="center">
            {tip}
          </InfoTip>
        )}
      </div>
      <div
        className="mt-1 text-[13px] font-bold tabular-nums leading-none truncate"
        style={{ color: color ?? paletteVar("text") }}
      >
        {value}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// CyphLiveBookPanel — the current session's book, from the depth bridge.
// ---------------------------------------------------------------------------

function LiveBookBadge({ book }: { book: CyphLiveBook }) {
  return (
    <span
      className="border px-1.5 py-0.5 text-[9px] font-bold tracking-[0.14em] leading-none"
      style={{
        // Live and not-live must not look alike. The resting snapshot the
        // bridge serves outside a session is real depth, but it is not the
        // current market and is coloured as the delayed book is.
        borderColor: book.live ? paletteVar("cyph") : withAlpha(paletteVar("text"), 40),
        color: book.live ? paletteVar("cyph") : paletteVar("text"),
        background: book.live ? withAlpha(paletteVar("cyph"), 14) : "transparent",
        opacity: book.live ? 1 : 0.6,
      }}
    >
      {book.live ? "LIVE" : "RESTING BOOK"}
      {/* Best bid and ask only: Webull gave no depth, which happens when the
          account's TotalView entitlement lapses. Still live, still the real
          top of book, but one level is not a ladder and must say so. */}
      {book.l1Only ? " · TOP OF BOOK" : ""}
      {book.phaseDesc ? ` · ${book.phaseDesc.split(" (")[0].toUpperCase()}` : ""}
    </span>
  )
}

function CyphLiveBookBody({ book }: { book: CyphLiveBook }) {
  const age = Math.max(0, Math.round((Date.now() - book.at) / 1000))
  return (
    <>
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3">
        <Stat label="BID" value={fmtPx(book.bestBid)} color={BID()} />
        <Stat label="ASK" value={fmtPx(book.bestAsk)} color={ASK()} />
        <Stat
          label="SPREAD"
          value={
            book.spread == null
              ? "—"
              : `$${book.spread.toFixed(2)}${book.spreadBps == null ? "" : ` · ${Math.round(book.spreadBps)}bp`}`
          }
        />
        <Stat
          label="IMBALANCE"
          value={book.imbalancePct == null ? "—" : `${book.imbalancePct >= 0 ? "+" : ""}${Math.round(book.imbalancePct)}%`}
          color={
            book.imbalancePct == null
              ? undefined
              : book.imbalancePct >= 0
                ? BID()
                : ASK()
          }
          tip="Resting shares bid minus offered, over their total, across the levels shown. Positive means more size waiting to buy than to sell — at this horizon only, not the whole book."
        />
      </div>

      <div className="mt-3">
        <ImbalanceBar book={book} />
        <div className="mt-1 flex items-baseline justify-between text-[10px] tabular-nums">
          <span style={{ color: BID() }}>
            {book.bidShares.toLocaleString()} sh · {fmtCompactUSD(book.bidNotional)}
          </span>
          <span style={{ color: ASK() }}>
            {fmtCompactUSD(book.askNotional)} · {book.askShares.toLocaleString()} sh
          </span>
        </div>
      </div>

      {/* One level has no shape to draw: a curve through a single step on
          each side would be two flat lines pretending to be depth. The ladder
          below still shows the one row with its sizes. */}
      {!book.l1Only && <DepthCurve book={book} />}

      <Ladder book={book} />

      <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span
          className="text-[10px] tracking-[0.12em]"
          style={{ color: paletteVar("text"), opacity: 0.5 }}
        >
          {book.l1Only
            ? `Nasdaq Level 1 · best bid and ask only · Level 2 depth unavailable · ${
                age < 120 ? `${age}s ago` : fmtEtSessionTime(book.at)
              }`
            : book.live
              ? `Nasdaq TotalView · ${book.levels.length} levels · ${
                  // A live book is seconds old and "12s ago" is the useful
                  // reading. The same body also draws a stored one, which is
                  // hours old — "62,000s ago" is technically true and useless,
                  // so past a couple of minutes it states the time instead.
                  age < 120 ? `${age}s ago` : fmtEtSessionTime(book.at)
                }`
              : `Nasdaq TotalView · last resting book · ${book.phaseDesc ?? "no session matching"}`}
        </span>
        {book.last != null && (
          <span
            className="text-[10px] tracking-[0.12em] tabular-nums"
            style={{ color: paletteVar("text"), opacity: 0.4 }}
          >
            LAST ${book.last.toFixed(2)}
            {/* Against the prior close, which is why that field had to come
                from `raw.preClose` — the bridge's own `regularClose` is the
                current close during a session and this would read +0.0% all
                day. */}
            {book.previousClose != null && book.previousClose > 0
              ? ` · ${book.last >= book.previousClose ? "+" : ""}${(((book.last - book.previousClose) / book.previousClose) * 100).toFixed(1)}%`
              : ""}
            {book.volume == null ? "" : ` · VOL ${fmtCompactNumber(book.volume)}`}
            {book.high != null && book.low != null
              ? ` · ${book.low.toFixed(2)}\u2013${book.high.toFixed(2)}`
              : ""}
          </span>
        )}
      </div>
    </>
  )
}

/** Nasdaq's live bid and ask, when that is the whole book we have.
 *  One level is a bar, not a curve: two flat steps would pretend to be depth. */
function NasdaqL1Body({ quote }: { quote: CyphLevel1 }) {
  const book = bookFromLevel1(quote)
  return (
    <>
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3">
        <Stat label="BID" value={fmtPx(book.bestBid)} color={BID()} />
        <Stat label="ASK" value={fmtPx(book.bestAsk)} color={ASK()} />
        <Stat
          label="SPREAD"
          value={book.spread == null ? "—" : `$${book.spread.toFixed(2)}`}
        />
        <Stat
          label="IMBALANCE"
          value={
            book.imbalancePct == null
              ? "—"
              : `${book.imbalancePct >= 0 ? "+" : ""}${Math.round(book.imbalancePct)}%`
          }
          color={
            book.imbalancePct == null
              ? undefined
              : book.imbalancePct >= 0
                ? BID()
                : ASK()
          }
          tip="Quoted bid size minus ask size, over their total. One level only."
        />
      </div>
      <div className="mt-3">
        <ImbalanceBar book={book} />
        <div className="mt-1 flex items-baseline justify-between text-[10px] tabular-nums">
          <span style={{ color: BID() }}>
            {book.bidShares.toLocaleString()} sh
            {book.bestBid != null ? ` · ${fmtCompactUSD(book.bidNotional)}` : ""}
          </span>
          <span style={{ color: ASK() }}>
            {book.bestAsk != null ? `${fmtCompactUSD(book.askNotional)} · ` : ""}
            {book.askShares.toLocaleString()} sh
          </span>
        </div>
      </div>
      <div
        className="mt-3 text-[10px] tracking-[0.12em]"
        style={{ color: paletteVar("text"), opacity: 0.5 }}
      >
        Nasdaq Level 1 · best bid and ask only · Level 2 depth unavailable
        {quote.asOf ? ` · ${quote.asOf}` : ""}
      </div>
    </>
  )
}

function L1Badge() {
  return (
    <span
      className="border px-1.5 py-0.5 text-[9px] font-bold tracking-[0.14em] leading-none"
      style={{
        borderColor: paletteVar("cyph"),
        color: paletteVar("cyph"),
        background: withAlpha(paletteVar("cyph"), 14),
      }}
    >
      LIVE · L1
    </span>
  )
}

/** The pool curve, for the hours Nasdaq has no quote to draw. */
function PoolDepthBody({ book }: { book: CyphSolanaBook }) {
  const venue = (book.routedVia[0] ?? "Solana").toUpperCase()
  return (
    <>
      <div
        className="text-[11px] leading-relaxed"
        style={{ color: paletteVar("text"), opacity: 0.6 }}
      >
        {venue} pool depth. This is fillable size on Solana, not resting Nasdaq
        orders, and the liquidity behind it can be withdrawn.
      </div>
      <DepthCurve book={book} />
      <Ladder book={book} />
    </>
  )
}

/** Dashboard FLOW PANEL, CYPH side. Own card so it can sit beside the ZEC
 *  flow without nesting CornerBoxes, and so the live poll only runs while
 *  this tab is the one on screen. */
export function CyphDashboardFlow({
  onHide,
  toggle,
}: {
  onHide: () => void
  toggle: ReactNode
}) {
  // The gated book, like the strip and the holdings panel. Reading
  // `useCyphLiveBook().data` directly is what this card used to do, and it is
  // the same trap: SWR keeps the last successful payload, so a card headed
  // LIVE BOOK went on drawing the after-hours ladder and its LIVE badge for
  // the whole overnight session.
  const { error } = useCyphLiveBook()
  const noBook = useNoLiveBook()
  const { session, known } = useLiveSession()
  const book = useLiveBook()
  const { quote, pending: l1Pending } = useLevel1()
  const covered = known && coversLiveFeeds(session)
  const nasdaqDepth = covered && book && !book.l1Only ? book : null
  const bridgeL1 = covered && book?.l1Only ? book : null
  const poolWanted = wantsPoolDepth({
    known,
    covered,
    noLive: noBook,
    hasNasdaqDepth: nasdaqDepth != null,
    hasLiveL1: bridgeL1 != null || quote != null,
    l1Pending,
  })
  const { book: pool, pending: poolPending } = useSolanaBookState(poolWanted)
  const showPool = nasdaqDepth == null && bridgeL1 == null && quote == null && pool != null
  const color = paletteVar("cyph")
  const poolVenue = (pool?.routedVia[0] ?? "Solana").toUpperCase()

  return (
    <CornerBox
      label={CYPH_LIVE_FEEDS ? "ORDER FLOW · LIVE BOOK" : "CYPH DEPTH"}
      color={color}
      action={
        <span className="inline-flex flex-wrap items-center gap-1.5">
          {toggle}
          {showPool ? (
            <span
              className="border px-1.5 py-0.5 text-[9px] font-bold tracking-[0.14em] leading-none"
              style={{
                borderColor: paletteVar("cyph"),
                color: paletteVar("cyph"),
                background: withAlpha(paletteVar("cyph"), 14),
              }}
            >
              {`24X7 · ${poolVenue}`}
            </span>
          ) : quote && !nasdaqDepth && !bridgeL1 ? (
            <L1Badge />
          ) : (
            book && <LiveBookBadge book={book} />
          )}
          <Link
            href="/holdings?view=depth"
            className="border px-1.5 text-[9px] font-bold leading-[16px] tracking-[0.1em] transition-colors hover:bg-white/5"
            style={{ color, borderColor: withAlpha(color, 33) }}
          >
            FULL VIEW -&gt;
          </Link>
          <button
            type="button"
            onClick={onHide}
            className="border px-1.5 text-[9px] font-bold leading-[16px] tracking-[0.1em] transition-colors hover:bg-white/5"
            style={{
              color: paletteVar("text"),
              borderColor: withAlpha(paletteVar("text"), 27),
            }}
            title="Hide this section (Settings → ORDER DEPTH brings it back)"
          >
            HIDE
          </button>
        </span>
      }
    >
      {nasdaqDepth ? (
        <CyphLiveBookBody book={nasdaqDepth} />
      ) : bridgeL1 ? (
        <CyphLiveBookBody book={bridgeL1} />
      ) : quote ? (
        <NasdaqL1Body quote={quote} />
      ) : showPool && pool ? (
        <PoolDepthBody book={pool} />
      ) : l1Pending || (poolWanted && poolPending) ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton height={44} />
          <Skeleton height={110} />
        </div>
      ) : known && !covered ? (
        // The pool probe is the live book outside a Nasdaq session. The
        // sentence is only what remains when that probe did not answer.
        <div
          className="text-[11px] leading-relaxed"
          style={{ color: paletteVar("text"), opacity: 0.5 }}
        >
          {session === "OVERNIGHT" ? (
            <>
              No live book this session. Nasdaq does not quote the overnight
              market, and the Solana pool probe did not answer — the last
              published book is under FULL VIEW.
            </>
          ) : (
            <>
              No live book — the market is closed, and the Solana pool probe
              did not answer. The last published book is under FULL VIEW.
            </>
          )}
        </div>
      ) : noBook ? (
        // Both Nasdaq quotes missed and the pools did not fill in. Inside a
        // covered session that is the bridge and the quote together.
        <div
          className="text-[11px]"
          style={{ color: paletteVar("text"), opacity: 0.5 }}
        >
          {CYPH_LIVE_FEEDS
            ? (errorText(error) ?? "Order-book feed unavailable right now.")
            : "No live CYPH book. The last published session book is under FULL VIEW."}
        </div>
      ) : (
        <div className="space-y-2" aria-busy="true">
          <Skeleton height={44} />
          <Skeleton height={110} />
        </div>
      )}
    </CornerBox>
  )
}

/** Twenty live levels of CYPH, drawn with the same ladder and curve as the
 *  delayed session book. Sits above that one rather than replacing it: this is
 *  the market now, that is where the last completed session finished, and
 *  during pre-market the two are genuinely different books worth comparing. */
export function CyphLiveBookPanel({ className }: { className?: string }) {
  const noBook = useNoLiveBook()
  const { session, known } = useLiveSession()
  const book = useLiveBook()
  const snapshot = useLastLiveBook()
  const { quote, pending: l1Pending } = useLevel1()

  // The bridge has no ladder, but Nasdaq is posting a bid and ask. That quote
  // is the live book. The stored touch from the previous session stays off
  // this card — it is the same kind of number, older, and drawing both would
  // put $3.30 under a market that is quoting $3.44.
  if (!book && l1Pending) {
    return (
      <CornerBox label="LIVE ORDER BOOK" color={paletteVar("cyph")} className={className}>
        <Skeleton className="mt-2" height={160} />
      </CornerBox>
    )
  }
  if (!book && quote) {
    return (
      <>
        <CornerBox
          label="LIVE ORDER BOOK"
          color={paletteVar("cyph")}
          className={className}
          action={<L1Badge />}
        >
          <NasdaqL1Body quote={quote} />
        </CornerBox>
        <CyphDepthPanel className={className} />
      </>
    )
  }

  // The bridge failing is exactly when the delayed book is worth showing. It
  // is an independent feed, so it is usually healthy when this one is not, and
  // an error box where a book should be is strictly worse than a book that
  // says how old it is. This is the fallback the live route's 503 path
  // promises; without it, removing the always-on delayed panel would have left
  // the tab with no book at all.
  //
  // A session the feeds do not cover takes the same road for a different
  // reason: the bridge serves nothing between 20:00 and 04:00 ET, and less
  // than that on a weekend, so there is no live book to wait for and a
  // skeleton would spin until the next open.
  if (!book && (noBook || (known && !coversLiveFeeds(session)))) {
    // The last live book goes above it when there is one. This is the page
    // the tile's strip links to, and the strip now offers that book by name —
    // sending a reader from "book is Thu 7:52 PM ET" to a panel whose newest
    // Nasdaq book is the previous day's close would make the link a
    // disappointment. The session browser stays underneath: it is four
    // sessions and a venue breakdown, which the snapshot is not.
    if (!snapshot) return <CyphDepthPanel className={className} />
    return (
      <>
        <CornerBox label="LAST BOOK" color={paletteVar("text")} className={className}>
          <div className="mt-1">
            <NotLiveNote what={describeSnapshot(snapshot)} />
          </div>
          <CyphLiveBookBody book={snapshot} />
        </CornerBox>
        <CyphDepthPanel className={className} />
      </>
    )
  }

  if (!book) {
    return (
      <CornerBox label="LIVE ORDER BOOK" color={paletteVar("cyph")} className={className}>
        <Skeleton className="mt-2" height={240} />
      </CornerBox>
    )
  }

  return (
    <CornerBox
      label="LIVE ORDER BOOK"
      color={paletteVar("cyph")}
      className={className}
      action={<LiveBookBadge book={book} />}
    >
      <CyphLiveBookBody book={book} />
    </CornerBox>
  )
}

// ---------------------------------------------------------------------------
// CyphDepthPanel — the full per-session book. Used by /holdings → DEPTH.
// ---------------------------------------------------------------------------

export function CyphDepthPanel({ className }: { className?: string }) {
  const { data, error } = useCyphDepth()
  const [picked, setPicked] = useState<DepthSessionId | null>(null)

  const sessions = useMemo(
    () =>
      [...(data?.sessions ?? [])].sort(
        (a, b) => SESSION_ORDER.indexOf(a.session) - SESSION_ORDER.indexOf(b.session)
      ),
    [data]
  )
  // Open on the session that is actually trading — during pre-market that is
  // PRE, not whichever session happens to sit last in the day's set. Falls
  // back to the last session when nothing is trading (overnight into a
  // weekend) or when the live session has not published a book yet, and a
  // stored pick that is not in this day's set is discarded rather than
  // stranding the reader on an empty tab (a holiday closes no pre or regular
  // session, so yesterday's choice can vanish).
  const live = useMarketSession()?.current?.session ?? null
  // The very same hook Level1Row reads, not a second copy of its condition:
  // the ticks and the numbers must never disagree, and a duplicated gate only
  // holds that until one of the two is changed - which is exactly what
  // happened when the session check was added to one of them.
  const { quote: live1 } = useLevel1()
  const active =
    sessions.find((s) => s.session === picked)?.session ??
    sessions.find((s) => s.session === live)?.session ??
    sessions[sessions.length - 1]?.session ??
    null
  const book = sessions.find((s) => s.session === active) ?? null

  if (!data) {
    return (
      <CornerBox label="ORDER BOOK" color={paletteVar("cyph")} className={className}>
        {error ? (
          <div
            className="text-[11px] py-8 text-center"
            style={{ color: paletteVar("text"), opacity: 0.5 }}
          >
            {/* The server says why. Naming the binding unconditionally, as
                this did, told readers their secret was missing whenever the
                feed hiccuped for any other reason — which is exactly what it
                claimed during an outage caused by a session-planning bug,
                with the binding present and the upstream healthy. */}
            {errorText(error) ?? "Depth feed unavailable."}
          </div>
        ) : (
          <Skeleton className="mt-2" height={260} />
        )}
      </CornerBox>
    )
  }

  return (
    <CornerBox
      label="ORDER BOOK"
      color={paletteVar("cyph")}
      className={className}
      action={
        <span className="flex flex-wrap items-center gap-2 justify-end">
          {/* Not-live badge sits in the header, not the footer: it qualifies
              every number in the card. */}
          <span
            className="border px-1.5 py-0.5 text-[9px] font-bold tracking-[0.12em] whitespace-nowrap"
            style={{
              borderColor: withAlpha(paletteVar("amber"), 85),
              color: paletteVar("amber"),
              background: withAlpha(paletteVar("amber"), 12),
            }}
            title="Equity depth of book is published 24 hours in arrears, so this is the last completed session's closing book — not a live book."
          >
            NOT LIVE · {fmtSessionDate(data.sessionDate)}{book ? ` ${SESSION_LABEL[book.session]}` : ""} CLOSE
          </span>
          {sessions.length > 1 && (
            <ETabs
              items={sessions.map(
                (s) => [s.session, SESSION_LABEL[s.session]] as const
              )}
              active={active as DepthSessionId}
              onChange={setPicked}
              compact
            />
          )}
        </span>
      }
    >
      {!book ? (
        <div
          className="text-[11px] py-8 text-center"
          style={{ color: paletteVar("text"), opacity: 0.5 }}
        >
          No resting book published for this session.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-1">
            <Stat label="BID" value={fmtPx(book.bestBid)} color={BID()} />
            <Stat label="ASK" value={fmtPx(book.bestAsk)} color={ASK()} />
            <Stat
              label="SPREAD"
              value={
                book.spread == null
                  ? "—"
                  : `$${book.spread.toFixed(2)}${
                      book.spreadBps != null ? ` · ${Math.round(book.spreadBps)}bp` : ""
                    }`
              }
              tip="Best ask minus best bid at the session close, and the same gap as a fraction of the mid. A wide spread on a thin book means the quoted price is further from what you would actually pay."
            />
            <Stat
              label="IMBALANCE"
              value={
                book.imbalancePct == null
                  ? "—"
                  : `${book.imbalancePct > 0 ? "+" : ""}${book.imbalancePct.toFixed(0)}%`
              }
              color={
                book.imbalancePct == null
                  ? undefined
                  : book.imbalancePct >= 0
                    ? BID()
                    : ASK()
              }
              tip="Resting shares bid minus offered, over their total, across the ten visible levels. Positive means more size waiting to buy than to sell — at this horizon only, not the whole book."
            />
          </div>

          <div className="mt-3">
            <ImbalanceBar book={book} />
            <div className="mt-1 flex items-baseline justify-between text-[10px] tabular-nums">
              <span style={{ color: BID() }}>
                {book.bidShares.toLocaleString()} sh · {fmtCompactUSD(book.bidNotional)}
              </span>
              <span style={{ color: ASK() }}>
                {fmtCompactUSD(book.askNotional)} · {book.askShares.toLocaleString()} sh
              </span>
            </div>
          </div>

          {/* The delayed book and the live quote, read together: the curve is
              the last published session's resting depth, the dashed ticks are
              where the inside market is right now. */}
          <DepthCurve book={book} live={live1} />

          {/* The margin belongs to the row, not to a wrapper that outlives it:
              Level1Row renders nothing outside a Nasdaq session, and an empty
              div still spent its 8px. */}
          <Level1Row />

          <Ladder book={book} />

          <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <NotLiveNote what={describeDepthBook(data.sessionDate, book)} />
            <span
              className="text-[10px] tracking-[0.12em]"
              style={{ color: paletteVar("text"), opacity: 0.4 }}
            >
              {sessionName(book.session)} on {VENUE_NAME[book.venue]} ·{" "}
              {/* Three states, not two. A day in progress is normally
                  incomplete because its later sessions have not published
                  yet, and calling that "a feed is down" cried wolf on the
                  ordinary case. `?? 0` guards a payload cached before this
                  field existed. */}
              {data.complete
                ? `${sessions.length} of ${data.sessionsTotal} sessions held a book`
                : (data.pending ?? 0) > 0
                  ? `${sessions.length} of ${data.sessionsTotal} sessions · ${data.pending} still to publish`
                  : `${sessions.length}/${data.sessionsTotal} sessions · a feed is down, retrying`}
            </span>
          </div>
        </>
      )}
    </CornerBox>
  )
}
