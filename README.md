# CyphZec

Free, accountless [Zcash](https://z.cash) intelligence dashboard.

**Live:** [cyphzec.com](https://cyphzec.com)

Market data, shielded-pool flows, the Ironwood / NU6.3 migration, Cypherpunk treasury figures, and on-device portfolio tools — in one mobile-first public app. No accounts. Portfolio and cost basis never leave the browser.

## What is here

| Route | What it shows |
| --- | --- |
| [`/`](https://cyphzec.com/) | Live ZEC and CYPH prices, ratios, supply, rank, plus a desktop/mobile pop-out widget |
| [`/ironwood`](https://cyphzec.com/ironwood) | Orchard → Ironwood migration tracker |
| [`/shielding`](https://cyphzec.com/shielding) | Per-pool balances and aggregate flows |
| [`/shielding/unshieldings`](https://cyphzec.com/shielding/unshieldings) | Post-unshield outcome analytics (beta) |
| [`/stats`](https://cyphzec.com/stats) | Supply, emission, transactions, rainbow |
| [`/bitcoin`](https://cyphzec.com/bitcoin) | BTC / ZEC relative performance |
| [`/holdings`](https://cyphzec.com/holdings) | Cypherpunk ZEC treasury, NAV, mNAV, mining disclosures and estimates, CYPH market depth |
| [`/what-if`](https://cyphzec.com/what-if) | ZEC market-capture scenarios |
| [`/estimator`](https://cyphzec.com/estimator) | CYPH price at a chosen ZEC target |
| [`/portfolio`](https://cyphzec.com/portfolio) | Private local CYPH / ZEC tracker |
| [`/exchanges`](https://cyphzec.com/exchanges) | ZEC venue volume share |
| [`/updates`](https://cyphzec.com/updates) | Shipped feature history |
| [`/settings`](https://cyphzec.com/settings) | Theme, nav, tiles, ticker chips |
| [`/orchard-risk`](https://cyphzec.com/orchard-risk) | Polymarket Orchard-risk signal |

Use **POP-OUT** on the dashboard footer for a small always-on-top price widget. Desktop Chrome gets a real floating window (Document Picture-in-Picture). Android and iOS get a canvas-to-video overlay so the same mini/compact/full widget works in the browser and as an installed PWA.

## Thanks

CyphZec is a dashboard on top of public Zcash and market data. It is not an explorer or indexer. The following projects and services make it possible.

**Zcash chain and privacy data**

- **[ZecBlock](https://zecblock.com) (formerly CipherScan)** — shielded pool balances, shield/deshield flows, Ironwood migration, and transaction classification. The Ironwood and shielding views would not exist without CipherScan’s public APIs and explorer.
- **[zecstats.com](https://zecstats.com)** — daily Zcash transaction counts.

**Treasury and company data**

- **[Cypherpunk Technologies](https://cypherpunk.com)** — disclosed ZEC holdings, acquisition history, mining outlay and ZEC-mined disclosures, and published mNAV. CyphZec does not speak for Cypherpunk; it only presents public figures.

**Market data**

- **Kraken** — primary BTC and ZEC spot prices and candles. **Coinbase Exchange** and **Yahoo Finance** back up spot quotes. Yahoo also supplies candles when Kraken is unavailable.
- **Yahoo Finance** — CYPH (including extended hours) and macro ticker chips.
- **Jupiter** and **DexScreener** — the tokenized CYPH share on Solana (Backpack Securities, redeemable 1:1), shown as the 24x7 price whenever every US equity venue is closed, and as a 24x7 order book probed from the pools themselves. Gate.io's CYPH/USDT perpetual is the last-resort fallback for the price.
- **CoinGecko**, **CoinPaprika**, and **CoinMarketCap** — market cap, rank, exchange volume, and fallbacks when a primary feed is rate-limited.

**Runtime**

- **[Cloudflare Workers](https://workers.cloudflare.com)** and **[OpenNext](https://opennext.js.org)** — edge hosting, KV cache, and scheduled jobs.

**Feedback and advice**

- **[Slow_n_Steady](https://x.com/seams5s)** — detailed product feedback (what-if sharing, BTC/ZEC views, shielding, Ironwood) and the most consistent public walkthroughs of the site.
- **[Ben](https://x.com/TheBookofBen)** — early advice, testing, and public shoutouts while the dashboard was still new.

If you maintain one of these sources and want a correction or a different credit line, email [thomas.zarebczan@gmail.com](mailto:thomas.zarebczan@gmail.com).

## Stack

Next.js 16 App Router, React, TypeScript, SWR. Production is a Cloudflare Worker via OpenNext (`custom-worker.ts`), with KV for shared cache and a cron (ten runs an hour) for bounded background jobs.

## Develop

Node.js ≥ 20.9 and pnpm ≥ 9. The repo pins `packageManager` in `package.json`.

```bash
corepack enable
corepack prepare pnpm@11.0.9 --activate
pnpm install
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000).

| Script | Purpose |
| --- | --- |
| `pnpm dev` | Local Next.js (Turbopack) |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm build` | Next production build |
| `pnpm cf:build` | Webpack + OpenNext Worker bundle |
| `pnpm cf:preview` | Local Worker preview |
| `pnpm cf:deploy` | Check the production domains, deploy and purge CDN cache. Never deploy with bare `wrangler deploy` |

`CF_KEY` (and optionally `CF_ZONE_ID` / `CF_ZONE_NAME`) is only needed for post-deploy cache purge. See `scripts/purge-cf-cache.mjs`.

### Automatic production deploys

[Deploy CyphZec production](.github/workflows/deploy-production.yml) runs on
pushes to `main` and can be dispatched manually from `main`. It runs tests and
the production-domain guard, builds the pushed commit, skips superseded
revisions, deploys the production Worker, and verifies the same SHA on both
public domains. It never targets beta.

Set the `CLOUDFLARE_API_TOKEN` secret and `CLOUDFLARE_ACCOUNT_ID` variable
on the GitHub `cyphzec-production` environment. Use a dedicated token for the
existing production Worker, not a personal OAuth token or Global API Key. Keep
the environment's deployment-branch policy restricted to `main`.

### Optional CYPH daily history fallback

If Yahoo's daily feed is incomplete, the dashboard can use the last available
Yahoo hourly trade in each completed New York regular session. The chart and
ratio label this series separately from official daily closes. It has its own
last-good cache, never replaces the official daily history, and cannot affect
the LIVE indicator.

Yahoo is the primary daily source. If it returns an incomplete history, the
app can fall back to an operator-approved daily feed before trying Yahoo hourly
trades and cached history. Incomplete results never overwrite the complete cache. Without
enough matching closes, the corresponding ratio averages stay unavailable.

Set `CYPH_DAILY_HISTORY_URL` only to an HTTPS feed authorized to redistribute
CYPH prices on this public site. The route requests `symbol=CYPH`, `start`,
and `end` (UTC date strings, inclusive). Return
`{ "symbol": "CYPH", "currency": "USD", "basis": "split-adjusted", "closes": [{ "ts": 1762905600000, "price": 2.05 }] }`
with all available completed market sessions in the requested range and no
synthetic weekend/holiday prices. Timestamps are Unix milliseconds and must
map to the applicable U.S. trading date; use split-adjusted USD closes across
the full series. If the feed requires bearer authentication, configure
`CYPH_DAILY_HISTORY_TOKEN` as a server-side secret. No additional provider is configured by
default; don't use consumer website endpoints without redistribution rights.

Run the deterministic API handler regressions with Node 24+:
`node --test scripts/test-cyph-history.mjs`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: `thomas.zarebczan@gmail.com`.

## License

[MIT](LICENSE) © 2026 Thomas Zarebczan
