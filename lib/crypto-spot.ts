type Asset = "btc" | "zec"
export interface CryptoSpot {
  btc: number | null
  zec: number | null
  fetchedAt: number
}

const FRESH_MS = 30_000
let lastComplete: CryptoSpot | undefined

function positive(value: unknown): number | null {
  const price = typeof value === "string" ? Number(value) : value
  return typeof price === "number" && Number.isFinite(price) && price > 0 ? price : null
}

async function readJson(url: string) {
  try {
    const res = await fetch(url, {
      cache: "no-store",
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(1500),
    })
    if (res.ok) return await res.json()
  } catch {
    // A timeout or invalid response advances to the next independent feed.
  }
  return null
}

async function fallbackSpot(asset: Asset): Promise<number | null> {
  const symbol = asset.toUpperCase()
  const coinbase = await readJson(`https://api.exchange.coinbase.com/products/${symbol}-USD/ticker`)
  const last = positive(coinbase?.price)
  if (last !== null) return last
  const yahoo = await readJson(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}-USD?interval=1d&range=5d`)
  const quote = positive(yahoo?.chart?.result?.[0]?.meta?.regularMarketPrice)
  if (quote !== null) return quote
  const id = asset === "btc" ? "bitcoin" : "zcash"
  const paprika = await readJson(`https://api.coinpaprika.com/v1/tickers/${asset}-${id}`)
  const usd = positive(paprika?.quotes?.USD?.price)
  if (usd !== null) return usd
  const gecko = await readJson(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`)
  return positive(gecko?.[id]?.usd)
}

export async function getCryptoSpot(): Promise<CryptoSpot> {
  if (lastComplete && Date.now() - lastComplete.fetchedAt < FRESH_MS) return lastComplete
  const json = await readJson("https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ZECUSD")
  const pairs = json?.error?.length ? null : json?.result
  const [btc, zec] = await Promise.all([
    positive(pairs?.XXBTZUSD?.c?.[0]) ?? fallbackSpot("btc"),
    positive(pairs?.XZECZUSD?.c?.[0]) ?? fallbackSpot("zec"),
  ])
  const spot = { btc, zec, fetchedAt: Date.now() }
  if (btc !== null && zec !== null) lastComplete = spot
  return spot
}
