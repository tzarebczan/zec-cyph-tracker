import { cyphZecComparisonRatio } from "@/lib/cyph-split"
import { ImageResponse } from "next/og"
import {
  isFiniteNumber,
  missingOgDataResponse,
  ogHeaders,
  wantsCompleteOgImage,
} from "@/lib/og-complete"
import {
  dislocationMark,
  liveCyphSessionBadge,
  pickLiveCyphSession,
} from "@/components/quote-utils"
import type { QuoteSnapshot } from "@/components/api-types"

// 1200x630 is the canonical Open Graph / Twitter Card size. We render a
// fresh snapshot of the live prices + ratio every time CF edge cache
// expires (s-maxage below). Naturally rate-limits to "every few hours per
// edge" without needing a cron — exactly what the user asked for.
//
// Note: no `runtime = "edge"` export — on OpenNext for Cloudflare every
// route already runs on workerd. Declaring the edge runtime would force
// this route into a separate function bundle.

interface Summary {
  cyphPrice: number | null
  cyphChange24h: number | null
  zecPrice: number | null
  zecChange24h: number | null
  ratio: number | null
  ratioVsAvg7d: number | null
  marketState: string | null
  // Tertiary stats rendered in the accessory row under the three main
  // cards. Source: /api/zec-stats. All optional — accessory row hides
  // entries individually so a partial fetch still produces a clean image.
  zecRank: number | null
  zecMcap: number | null
  shieldedPct: number | null
  mcap7d: number | null
}

async function fetchSummary(origin: string): Promise<Summary> {
  const s: Summary = {
    cyphPrice: null,
    cyphChange24h: null,
    zecPrice: null,
    zecChange24h: null,
    ratio: null,
    ratioVsAvg7d: null,
    marketState: null,
    zecRank: null,
    zecMcap: null,
    shieldedPct: null,
    mcap7d: null,
  }
  // Hit our own cached endpoints — they handle Yahoo rate limiting and
  // fallbacks. settled() so a partial outage still produces an image.
  const [pricesRes, quoteRes, zecStatsRes] = await Promise.allSettled([
    fetch(`${origin}/api/prices?days=7`, { cache: "no-store" }),
    fetch(`${origin}/api/quote`, { cache: "no-store" }),
    fetch(`${origin}/api/zec-stats`, { cache: "no-store" }),
  ])

  if (pricesRes.status === "fulfilled" && pricesRes.value.ok) {
    const d = await pricesRes.value.json()
    s.zecPrice = d?.current?.zec?.price ?? null
    s.zecChange24h = d?.current?.zec?.change24h ?? null
    s.cyphPrice = d?.current?.cyph?.price ?? null
    s.cyphChange24h = d?.current?.cyph?.change24h ?? null
    if (Array.isArray(d?.history) && d.history.length > 0) {
      s.ratio = d.history[d.history.length - 1].ratio ?? null
    }
    if (
      s.ratio == null &&
      s.cyphPrice != null &&
      s.zecPrice != null &&
      s.zecPrice > 0
    ) {
      s.ratio = cyphZecComparisonRatio(s.cyphPrice, s.zecPrice)
    }
    s.ratioVsAvg7d = d?.stats?.ratio?.vsAvg7d ?? null
  }

  // Quote endpoint carries the live extended-hours / overnight tick and, when
  // every US venue is shut, the 24x7 Solana print. Pick with the same helper
  // the dashboard uses so the OG headline matches what the page shows.
  if (quoteRes.status === "fulfilled" && quoteRes.value.ok) {
    const d = (await quoteRes.value.json()) as QuoteSnapshot
    const detail = pickLiveCyphSession(d)
    if (detail.price != null) {
      s.cyphPrice = detail.price
      s.ratio = cyphZecComparisonRatio(s.cyphPrice, s.zecPrice)
      // Badge names the session the price came from, in the dashboard's
      // vocabulary, instead of Yahoo's raw marketState — which reads CLOSED
      // beside a live Solana print all weekend. For 24x7 the 24h figure is
      // the print's own move vs the last close; the daily-candle change
      // describes Friday's session, not the number shown above it.
      s.marketState =
        detail.session === "REGULAR" && d?.marketState !== "REGULAR"
          ? d?.marketState ?? null
          : // A 24x7 print far from the Nasdaq close is marked here too: the
            // card is the version that travels to Twitter and Slack without
            // the tile beside it to explain the gap.
            `${liveCyphSessionBadge(detail.session)}${
              detail.session === "24X7"
                ? dislocationMark(detail.changePct)
                : ""
            }`
      if (detail.changePct != null) {
        s.cyphChange24h = detail.changePct
      }
    } else {
      s.marketState = d?.marketState ?? null
    }
  }

  if (zecStatsRes.status === "fulfilled" && zecStatsRes.value.ok) {
    const d = await zecStatsRes.value.json()
    s.zecRank = d?.rank ?? null
    s.zecMcap = d?.marketCap ?? null
    s.shieldedPct = d?.shieldedPct ?? null
    s.mcap7d = d?.mcapChange7d ?? null
  }

  return s
}

function missingSummaryFields(s: Summary): string[] {
  const required: Array<[keyof Summary, unknown]> = [
    ["cyphPrice", s.cyphPrice],
    ["cyphChange24h", s.cyphChange24h],
    ["zecPrice", s.zecPrice],
    ["zecChange24h", s.zecChange24h],
    ["ratio", s.ratio],
    ["ratioVsAvg7d", s.ratioVsAvg7d],
    ["zecRank", s.zecRank],
    ["zecMcap", s.zecMcap],
    ["shieldedPct", s.shieldedPct],
    ["mcap7d", s.mcap7d],
  ]
  const missing = required
    .filter(([, value]) => !isFiniteNumber(value))
    .map(([name]) => name)
  return missing
}

function fmtPrice(p: number | null) {
  if (p == null) return "—"
  return p < 1
    ? `$${p.toFixed(4)}`
    : `$${p.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`
}

function fmtChange(pct: number | null) {
  if (pct == null) return "—"
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`
}

function fmtRatio(r: number | null) {
  if (r == null) return "—"
  return r < 0.001 ? r.toExponential(3) : r.toPrecision(4)
}

function fmtMcap(n: number | null) {
  if (n == null || !Number.isFinite(n)) return "—"
  const abs = Math.abs(n)
  if (abs >= 1e12) return `$${(n / 1e12).toFixed(2)}T`
  if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `$${(n / 1e6).toFixed(2)}M`
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
}

const CYPH = "#34d399"
const ZEC = "#fde047"
const SKY = "#67e8f9"
const GREEN = "#34d399"
const RED = "#f87171"
const FG = "#dcfce7"
const MUTED = "#86efac"
const BG = "#000000"
const CARD = "rgba(0,0,0,0.72)"
const SCANLINE = "rgba(52, 211, 153, 0.08)"

export async function GET(request: Request) {
  const url = new URL(request.url)
  const origin = `${url.protocol}//${url.host}`
  const requireComplete = wantsCompleteOgImage(request)
  const s = await fetchSummary(origin)
  if (requireComplete) {
    const missing = missingSummaryFields(s)
    if (missing.length > 0) {
      return missingOgDataResponse("/api/og", missing)
    }
  }

  const now = new Date()
  const stamp =
    now.toLocaleString("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }) + " UTC"

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          backgroundColor: BG,
          color: FG,
          padding: "48px 64px",
          fontFamily: "monospace",
          backgroundImage: `repeating-linear-gradient(0deg, ${SCANLINE} 0px, ${SCANLINE} 1px, transparent 1px, transparent 4px)`,
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: "40px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "20px" }}>
            {/* Mini Z logo: two coloured horizontal bars in a rounded box,
                matches the favicon's two-tone signature. */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                width: "72px",
                height: "72px",
                justifyContent: "space-between",
                padding: "14px 12px",
                backgroundColor: BG,
                borderRadius: "0px",
                border: `2px solid ${CYPH}66`,
              }}
            >
              <div
                style={{
                  display: "flex",
                  height: "10px",
                  backgroundColor: CYPH,
                  borderRadius: "2px",
                }}
              />
              <div
                style={{
                  display: "flex",
                  height: "10px",
                  backgroundColor: ZEC,
                  borderRadius: "2px",
                }}
              />
            </div>
            <div style={{ display: "flex", fontSize: "52px", fontWeight: 800 }}>
              <span style={{ color: CYPH }}>$CYPH</span>
              <span style={{ color: "#475569", margin: "0 16px" }}>/</span>
              <span style={{ color: ZEC }}>$ZEC</span>
            </div>
          </div>
          {s.marketState && (
            <div
              style={{
                display: "flex",
                fontSize: "20px",
                color: MUTED,
                padding: "8px 16px",
                border: `1px solid ${CYPH}66`,
                borderRadius: "0px",
              }}
            >
              {s.marketState}
            </div>
          )}
        </div>

        {/* Three stat blocks */}
        <div
          style={{
            display: "flex",
            flexDirection: "row",
            gap: "20px",
            flex: 1,
            alignItems: "stretch",
          }}
        >
          <StatBlock
            ticker="$CYPH"
            name="Cypherpunk Holdings"
            color={CYPH}
            price={fmtPrice(s.cyphPrice)}
            changeText={`${fmtChange(s.cyphChange24h)} 24h`}
            changeColor={(s.cyphChange24h ?? 0) >= 0 ? GREEN : RED}
          />
          <StatBlock
            ticker="$ZEC"
            name="Zcash"
            color={ZEC}
            price={fmtPrice(s.zecPrice)}
            changeText={`${fmtChange(s.zecChange24h)} 24h`}
            changeColor={(s.zecChange24h ?? 0) >= 0 ? GREEN : RED}
          />
          <StatBlock
            ticker="CYPH/ZEC"
            name="Ratio"
            color={SKY}
            price={fmtRatio(s.ratio)}
            changeText={`${fmtChange(s.ratioVsAvg7d)} vs 7d avg`}
            changeColor={(s.ratioVsAvg7d ?? 0) >= 0 ? GREEN : RED}
          />
        </div>

        {/* Accessory row — tertiary ZEC stats that complement the three
            main cards above without competing for attention. Hides
            individual chips when their data is unavailable so a
            partial /api/zec-stats outage just shrinks the row. */}
        {(s.zecRank != null ||
          s.zecMcap != null ||
          s.shieldedPct != null ||
          s.mcap7d != null) && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "12px",
              marginTop: "20px",
              flexWrap: "wrap",
            }}
          >
            {s.zecRank != null && (
              <AccessoryChip label="ZEC rank" value={`#${s.zecRank}`} accent={ZEC} />
            )}
            {s.zecMcap != null && (
              <AccessoryChip label="ZEC mcap" value={fmtMcap(s.zecMcap)} />
            )}
            {s.shieldedPct != null && (
              <AccessoryChip
                label="Shielded"
                value={`${s.shieldedPct.toFixed(1)}%`}
                accent={GREEN}
              />
            )}
            {s.mcap7d != null && (
              <AccessoryChip
                label="Mcap 7D"
                value={`${s.mcap7d >= 0 ? "+" : ""}${s.mcap7d.toFixed(1)}%`}
                accent={s.mcap7d >= 0 ? GREEN : RED}
              />
            )}
          </div>
        )}

        {/* Footer */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginTop: "16px",
            fontSize: "20px",
            color: MUTED,
          }}
        >
          <div style={{ display: "flex" }}>cyphzec.com</div>
          <div style={{ display: "flex" }}>Updated {stamp}</div>
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      headers: {
        // CF edge caches this for 1 hour, then serves stale-while-revalidate
        // for up to 24h while a fresh render runs in the background. Paired
        // with the layout's hour-grain ?h=YYYYMMDDHH cache buster so each
        // hour Twitter / Facebook see a new URL and re-fetch — combined,
        // the OG snapshot refreshes hourly on socials.
        ...ogHeaders(
          requireComplete,
          "public, s-maxage=3600, stale-while-revalidate=86400"
        ),
      },
    }
  )
}

function AccessoryChip({
  label,
  value,
  accent,
}: {
  label: string
  value: string
  accent?: string
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "10px 18px",
        borderRadius: "0px",
        border: `2px solid ${(accent ?? "#1f2937") + "55"}`,
        backgroundColor: `${(accent ?? "#1f2937") + "11"}`,
        fontSize: "20px",
      }}
    >
      <span style={{ display: "flex", color: MUTED }}>{label}</span>
      <span
        style={{
          display: "flex",
          color: accent ?? FG,
          fontWeight: 700,
        }}
      >
        {value}
      </span>
    </div>
  )
}

function StatBlock({
  ticker,
  name,
  color,
  price,
  changeText,
  changeColor,
}: {
  ticker: string
  name: string
  color: string
  price: string
  changeText: string
  changeColor: string
}) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        backgroundColor: CARD,
        borderRadius: "0px",
        border: `2px solid ${color}33`,
        padding: "32px 28px",
        justifyContent: "space-between",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
        <div
          style={{
            display: "flex",
            width: "12px",
            height: "12px",
            borderRadius: "100%",
            backgroundColor: color,
          }}
        />
        <div style={{ display: "flex", fontSize: "22px", color: MUTED }}>
          {ticker} · {name}
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ display: "flex", fontSize: "60px", fontWeight: 800 }}>
          {price}
        </div>
        <div style={{ display: "flex", fontSize: "24px", color: changeColor }}>
          {changeText}
        </div>
      </div>
    </div>
  )
}
