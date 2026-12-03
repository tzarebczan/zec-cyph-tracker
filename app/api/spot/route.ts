import { NextResponse } from "next/server"
import { getCryptoSpot } from "@/lib/crypto-spot"

export const dynamic = "force-dynamic"

export async function GET() {
  const spot = await getCryptoSpot()
  if (spot.btc === null && spot.zec === null) {
    return NextResponse.json({ error: "Spot prices unavailable" }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    })
  }
  return NextResponse.json(spot, {
    headers: { "Cache-Control": spot.btc !== null && spot.zec !== null
      ? "public, max-age=0, s-maxage=30" : "no-store" },
  })
}
