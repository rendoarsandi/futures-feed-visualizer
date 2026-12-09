# Futures Feed Visualizer

Live BTC futures prices and momentum from **Binance USD-M, Bybit, OKX, Hyperliquid, Deribit and Kraken Futures**, alongside **Binance Spot**, **Polymarket BTC 5m**, **Polymarket ETH 5m**, **Predict.fun BTC 5m** and a futures-only weighted signal. Two charts, adjustable lookback and threshold, futures venue weights, and simulated Up/Down entry counters.

**[Source](https://github.com/rendoarsandi/futures-feed-visualizer) · [Deploy on Vercel](https://vercel.com/new)**

## Run locally

Requires Node.js 22 or newer. There are no runtime dependencies, API keys or Go installation requirements.

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:5173**. For the explicitly synthetic, offline preview, open **http://127.0.0.1:5173/?demo=1**. Set `PORT=5174` to use another local port.

## Deploy on Vercel

1. Open [Vercel → New Project](https://vercel.com/new) and import `rendoarsandi/futures-feed-visualizer` from GitHub.
2. Keep the root directory at the repository root. `vercel.json` supplies the static build configuration: **Other** framework, `npm run build`, output directory `dist`.
3. Deploy. No environment variables, API keys, Functions or separate feed server are needed. Later pushes to `main` deploy through Vercel's Git integration.

The site opens ten public market-data WebSockets **from the visitor's browser**, rather than from Vercel. Supported domains are explicitly allowed in the deployment's Content Security Policy. Exchange restrictions on a visitor's region/network still apply; an unavailable stream is shown as connecting, with any previously observed price held as a dashed reference. It never silently falls back to an order book, mark or another market.

## Signal rules

- Defaults: **0.01% over 200 ms**, **1000 ms per-venue cooldown**, equal futures venue weights, and optional **Dynamic Vol** (`60s` fast / `240s` slow 1-second RMS scaled by `√lookbackSec × mult`). Binance Spot streams real-time `@trade` executions (falling back to `@aggTrade`), stays connected independently of futures weights, and never contributes to the weighted signal or its quorum, gaps, arming or execution triggers. Polymarket BTC 5m, Polymarket ETH 5m and Predict.fun BTC 5m are visual-only feeds overlaid on a right-hand axis (`0–100¢` on the price chart and their own `%` scale on the movement chart) with no simulated buy counters, and never contribute to the weighted signal. Lookback supports 100–15000 ms. Each venue uses its own accepted executed-price history and local receipt clock. Movement is `(latest − baseline) / baseline × 100`.
- History uses a bounded 8192-anchor ring, keeping the first execution in each 2 ms bucket (updating in place for same-timestamp multi-trade batches so the settled end-of-batch price is retained) plus the exact final execution before skipped buckets. The supported 15-second window remains available during bursts. A connected quiet feed remains eligible and its rolling movement becomes zero.
- Weighted movement averages eligible venues' **percentage returns**, rather than changes in their average raw price. At least two venues covering half the configured weight must have current-session lookback baselines. Zero weight disables that futures stream.
- Binance Futures and Spot forward trade/aggregate-ID gaps reset the affected stream’s history and mark counts incomplete. Duplicate/reversed Binance IDs cannot replace accepted prices or timing. All venues filter replayed batches and reversed execution timestamps. Incoming event age does not itself exclude an ordered execution. Reconnects clear the affected stream's history.
- A simulated entry occurs on an accepted execution crossing the active threshold after movement has been observed inside the re-arm band (`±50%` of threshold when cooldown > 0, preventing 1-tick edge chatter, or `±threshold` when cooldown = 0). A held excursion counts once; crossing directly from above to below the band does not rearm it. Health reads can rearm counters but cannot create live entries. Exact crossing markers (`▲`/`▼`) plot at their true execution timestamp and move on the movement chart. There are no orders, fills, fees or PnL in these counts.
- The recent-entry log shows at most one entry per second for each venue and for the weighted signal independently, with local receipt-order arrival deltas (`1st` / `+Nms`) across same-direction 500 ms clusters. Different markets can log at the same time. Entries during a market’s gap are omitted from the log; counters still include every qualifying excursion. Resetting the session clears the log and its gap.

## Sessions and limitations

Feed processing and counters run in a dedicated browser worker, separately from chart drawing. UI updates are limited to 20 Hz with at most one pending chart message. Switching tabs suppresses chart delivery while sockets, heartbeats and execution counting continue in the worker. Returning to the tab publishes fresh state and retries disconnected sockets without replacing healthy connections. Delayed background timers alone do not trigger the text-heartbeat watchdog; it requires repeated heartbeat checks without incoming messages. The **Sync lag** toggle visually delays faster feeds on the chart to match the event age of the slowest active venue, aligning real-world moments across venues during chart playback without altering counters or measuring venue latency. Pausing a chart affects presentation only. History holds at most 2600 display points, and recent signals at most 60.

Click a market name to cross it out, hide its line and disconnect its socket. Its price is held and its counters stop; existing totals and recent entries remain. Disabled futures cannot contribute to the weighted signal, which still requires two eligible venues and half the configured weight. Click again to reconnect with a fresh lookback baseline. Crossing out Weighted pauses only its own counter; individual feeds continue. These choices also apply to the offline demo and persist through Apply and Reset within the tab.

Each tab has its **own in-memory session**. Applying settings or Reset clears its counters and chart. Closing/reloading the tab ends the session; no server continues counting. You can switch tabs without intentionally disconnecting feeds. Browsers and phones can still [freeze or discard background pages](https://developer.chrome.com/docs/web-platform/page-lifecycle-api), so continuous collection during device sleep or browser suspension cannot be guaranteed by this static app. Counts can be incomplete after an interruption. WebSocket replacements discard the affected baseline and disarm counters. Binance's browser-native control Ping/Pong is handled by the browser; the app cannot measure it or enforce the Go client's control-frame read watchdog. The other venues use bounded text-heartbeat recovery. This is a deliberate hosting/runtime difference.

The worker evaluates each accepted execution synchronously. Weighted snapshots use the current state of the other streams when that execution is processed. Each route has its own publication cadence and scheduling; the numbers do not establish exchange-level order, venue latency, fill speed or profitability. Quote-currency basis is not FX-adjusted. Counters are separate from strategy cooldowns and any running trading bot.

## Origin and checks

This standalone project ports the feed window, four executed-trade parsers, weighted quorum and counter semantics from the local Poly-Bot feed visualizer and its feed implementation at commit `15fe010`. It copies no account data, credentials, orders or trading execution code, and has no imports or runtime dependency on that repository. Future upstream changes are not automatically synchronized.

```sh
npm run check
npm test
npm run build
```

Deribit uses the public [BTC_USDC-PERPETUAL executed-trade channel](https://docs.deribit.com/subscriptions/trades/tradesinstrument_nameinterval) over `wss://www.deribit.com/ws/api/v2`, with 100 ms publication batches. Its unbatched `raw` channel requires authentication and is not used. Every trade in each batch is evaluated separately. Kraken Futures uses the [PF_XBTUSD perpetual trade feed](https://docs.kraken.com/exchange/api-reference/futures-websocket/trade) over `wss://futures.kraken.com/ws/v1` (with `wss://www.cryptofacilities.com/ws/v1` as fallback); its initial historical `trade_snapshot` is ignored. Both are pushed WebSocket feeds, with no REST polling. Deribit uses public connection tests; Kraken subscribes to its server heartbeat. Subscription errors trigger reconnects, and both venues use the same replay rejection and fresh reconnect baselines as the other feeds. BTC_USDC-PERPETUAL is a USDC-quoted contract and PF_XBTUSD is a USD-quoted contract; the USDT, USDC and USD venues retain their own percentage returns without FX adjustment.

The added Spot feed uses Binance’s public [trade stream](https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams#trade-streams) (`@trade`, falling back to `@aggTrade`). Polymarket BTC 5m and ETH 5m resolve the active `btc-updown-5m-<timestamp>` and `eth-updown-5m-<timestamp>` contracts from `https://gamma-api.polymarket.com`, subscribe to the `Up` outcome token on `wss://ws-subscriptions-clob.polymarket.com/ws/market` for `last_trade_price` executions only, and automatically switch to the next contract with a fresh baseline when the current market expires. Predict.fun BTC 5m resolves the active `btc-updown-5m-<timestamp>` market ID, subscribes to `predictOrderbook/<marketId>` on `wss://ws.predict.fun/ws` for settled `lastOrderSettled` executions (deduplicated by settled order ID, ignoring pure order-book updates), echoes server heartbeats, and automatically rolls over at 5-minute market expiry.

Tests are offline and cover wire-frame acceptance, quiet windows, ID gaps and replays, weighted quorum, held-price eligibility, threshold excursions, maximum-lookback retention, exact aggregate IDs, worker reset validation and bounded display delivery. An optional `npm run smoke:live` opens real exchange streams for 15 seconds and reports accepted live executions for each venue; set `LIVE_MS=90000` for a longer observation or `LIVE_VENUES=deribit,kraken-futures` to require executions specifically from those venues. A requested venue without a live execution fails the check; quiet periods or exchange access restrictions can cause this. It is not part of the offline test suite and does not measure venue latency.
