import { NextResponse } from "next/server"

// Switched off (lib/cyph-feeds.ts). The page no longer asks; this answers tabs
// still running an older build, so they stop logging errors.
export const dynamic = "force-dynamic"

export function GET() {
  return NextResponse.json(
    { fetchedAt: Date.now(), book: null },
    { headers: { "Cache-Control": "public, max-age=300, s-maxage=3600" } }
  )
}
