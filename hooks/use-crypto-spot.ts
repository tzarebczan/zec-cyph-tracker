"use client"

import useSWR from "swr"
import { swrFetcher } from "@/components/format"
import type { CryptoSpot } from "@/lib/crypto-spot"

export function useCryptoSpot(enabled = true, refreshWhenHidden = false) {
  const { data } = useSWR<CryptoSpot>(enabled ? "/api/spot" : null, swrFetcher, {
    refreshInterval: 30_000,
    refreshWhenHidden,
  })
  // Allow a missed poll while giving fresh alternative feeds precedence over
  // an old SWR value after a long disconnect or a suspended tab.
  return data && Date.now() - data.fetchedAt < 90_000 ? data : undefined
}
