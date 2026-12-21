// ZecBlock (formerly CipherScan) public API.
//
// `api.mainnet.cipherscan.app/api` is the deprecated legacy host. The
// versioned API needs no key and allows any CORS origin. Keyless clients share
// a site-wide limit of 600 requests per minute.
//
// Every /v1 response is `{ data, meta }`. `data` holds what the legacy route
// returned at the top level, without `success` and `_notice`. List routes
// return `data` as an array and put cursor pagination in `meta.page`.
// Docs: https://zecblock.com/docs

export const ZECBLOCK_API = "https://api.zecblock.com/v1"
export const ZECBLOCK_SITE = "https://zecblock.com"

interface V1Page {
  total?: number
  hasNext?: boolean
  nextCursor?: string | null
}

interface V1Envelope {
  data?: unknown
  meta?: { page?: V1Page }
}

/** The `data` payload of a /v1 response. */
export function v1Data<T>(body: unknown): T {
  return ((body as V1Envelope | null)?.data ?? {}) as T
}

export interface V1FlowList<F> {
  flows: F[]
  pagination: {
    total?: number
    hasNext?: boolean
    /** Opaque; pass back as `cursor` unchanged. */
    nextCursor?: string
  }
}

/** `/v1/transactions/shielded` in the `{ flows, pagination }` shape of the
 *  legacy `/api/shielded/list`. */
export function v1FlowList<F>(body: unknown): V1FlowList<F> {
  const envelope = body as V1Envelope | null
  const page = envelope?.meta?.page
  return {
    flows: Array.isArray(envelope?.data) ? (envelope.data as F[]) : [],
    pagination: {
      total: page?.total,
      hasNext: page?.hasNext,
      nextCursor: page?.nextCursor ?? undefined,
    },
  }
}
