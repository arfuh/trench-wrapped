# Trenches Wrapped

Spotify Wrapped for memecoin trenchers. Paste a Solana wallet and get the year as tap-through story cards: how many times you aped, your degen hour, your best trade, the rug, the coin you paper-handed, diamond vs jeet, top coins, trader type and a shareable trench receipt.

Read-only: no wallet connect, nothing to sign.

## How it works

```
public/index.html   the whole front end (one file, no build step)
api/wrapped.js      Vercel function: fetches the wallet's data, returns card stats
lib/analyse.js      turns swaps into stats (pure, tested)
test/               node --test, no network needed
```

1. `api/wrapped.js` pages through the wallet's `SWAP` transactions for the year from Helius (100 per call, up to 4,000 swaps or about 45 seconds).
2. Each swap becomes a buy or sell: the wallet's SOL change (native plus wSOL, fees taken out) against its token change. Token-to-token and stablecoin swaps are skipped.
3. Helius `getAssetBatch` adds real ticker symbols, token supply (for market caps) and the SOL price.
4. If a Birdeye key is set, it checks how high your sold coins went in the 30 days after you sold. That powers the paper-hands card. Without the key, that card is left out.
5. Results are cached at Vercel's edge for 30 minutes per wallet.

The front end has a "See a demo first" button that uses made-up data, so it works with no keys at all.

## Launch from your phone (Vercel)

1. Open **vercel.com** in your phone's browser and sign in with GitHub.
2. Tap **Add New… → Project**, pick the `trench-wrapped` repo and tap **Import**.
3. Leave the framework as **Other**. Open **Environment Variables** and add:
   - `HELIUS_API_KEY`: your key from dashboard.helius.dev (required)
   - `BIRDEYE_API_KEY`: your key from bds.birdeye.so (optional, for the paper-hands card)
4. Tap **Deploy**. You get a link like `trench-wrapped.vercel.app` in about a minute.
5. Optional: **Settings → Domains → add** your own domain, then add the CNAME record Vercel shows you at your domain registrar.

Every push to `main` redeploys on its own.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `HELIUS_API_KEY` | none | Required. Swap history and token metadata |
| `BIRDEYE_API_KEY` | none | Optional. Paper-hands price history and the live trending ticker strip on the homepage |
| `WRAPPED_YEAR` | current year | Which calendar year (UTC) to wrap |
| `MAX_PAGES` | 40 | Swap pages of 100 to read per wallet |
| `HELIUS_API_BASE` | `https://api-mainnet.helius-rpc.com` | Helius REST base URL |

## Costs and limits

- Each unwrap uses one Helius call per 100 swaps, plus one metadata call. Very active wallets use more. Check your Helius plan's credits before you share the link widely; the 30-minute cache stops repeat lookups of the same wallet from costing anything.
- Helius's Enhanced Transactions API is in maintenance mode. It still works; if it's ever switched off, only `fetchSwaps()` in `api/wrapped.js` needs to change.
- Profit and loss is SOL out minus SOL in for each coin, so coins you still hold count at what you paid for them (that is, as a loss). Swaps routed through stablecoins aren't counted.

## Run it locally

```bash
npm test                # unit tests, no keys needed
npx vercel dev          # serves the page and the API at localhost:3000 (needs a .env file)
```
