// GET /api/wrapped?wallet=<address>&tz=<minutes from Date.getTimezoneOffset()>
// Pulls the wallet's swaps for the year from Helius, adds token names and
// price history, and returns the stats the cards render.
import { parseSwap, analyse, interestingMints, paperCandidates, WSOL } from '../lib/analyse.js';

const HELIUS = process.env.HELIUS_API_KEY;
const BIRDEYE = process.env.BIRDEYE_API_KEY; // optional: powers the paper-hands card
const YEAR = Number(process.env.WRAPPED_YEAR) || new Date().getUTCFullYear();
const API_BASE = process.env.HELIUS_API_BASE || 'https://api-mainnet.helius-rpc.com';
const RPC = `https://mainnet.helius-rpc.com/?api-key=${HELIUS}`;
const MAX_PAGES = Number(process.env.MAX_PAGES) || 40; // 100 swaps per page
const TIME_BUDGET_MS = 45000;

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchSwaps(wallet) {
  const start = Date.UTC(YEAR, 0, 1) / 1000;
  const end = Date.UTC(YEAR + 1, 0, 1) / 1000;
  const t0 = Date.now();
  const txs = [];
  let before = null, pages = 0, retries = 0, truncated = false;
  while (true) {
    if (pages >= MAX_PAGES || Date.now() - t0 > TIME_BUDGET_MS) { truncated = true; break; }
    const u = new URL(`${API_BASE}/v0/addresses/${wallet}/transactions`);
    u.searchParams.set('api-key', HELIUS);
    u.searchParams.set('type', 'SWAP');
    u.searchParams.set('limit', '100');
    if (before) u.searchParams.set('before', before);
    const r = await fetch(u);
    const body = await r.json().catch(() => null);
    if (!r.ok) {
      // Helius searches a window at a time; when that window has no swaps it
      // tells you where to continue from.
      const m = JSON.stringify(body || '').match(/before`? parameter set to ([1-9A-HJ-NP-Za-km-z]{60,100})/);
      if (m) { before = m[1]; pages++; continue; }
      if (r.status === 429 && retries < 4) { retries++; await sleep(1000 * retries); continue; }
      const err = new Error(`Helius returned ${r.status}`);
      err.status = r.status;
      throw err;
    }
    if (!Array.isArray(body) || body.length === 0) break;
    let reachedStart = false;
    for (const t of body) {
      if (t.timestamp < start) { reachedStart = true; break; }
      if (t.timestamp < end) txs.push(t);
    }
    before = body[body.length - 1].signature;
    pages++;
    if (reachedStart) break;
  }
  return { txs, truncated, start, end };
}

async function fetchMeta(mints) {
  const ids = [...new Set([WSOL, ...mints])];
  const r = await fetch(RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'tw', method: 'getAssetBatch', params: { ids } }),
  });
  const j = await r.json().catch(() => ({}));
  const meta = {};
  let solUsd = null;
  for (const a of j.result || []) {
    if (!a?.id) continue;
    const ti = a.token_info || {};
    const dec = Number(ti.decimals) || 0;
    meta[a.id] = {
      symbol: ti.symbol || a.content?.metadata?.symbol || '',
      supply: ti.supply ? Number(ti.supply) / 10 ** dec : null,
    };
    if (a.id === WSOL) solUsd = ti.price_info?.price_per_token ?? null;
  }
  return { meta, solUsd };
}

async function birdeye(path, params) {
  const u = new URL(`https://public-api.birdeye.so${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { 'X-API-KEY': BIRDEYE, 'x-chain': 'solana', accept: 'application/json' } });
  if (!r.ok) return null;
  return r.json().catch(() => null);
}

// For coins you sold: how high did the price go in the 30 days after your last sell?
async function fetchPaper(cands, yearEnd) {
  if (!BIRDEYE) return {};
  const out = {};
  // One at a time: Birdeye's free plan allows only about one request a second
  for (const { mint, lastSell } of cands) {
    const to = Math.min(lastSell + 30 * 86400, yearEnd, Math.floor(Date.now() / 1000));
    const j = await birdeye('/defi/history_price', { address: mint, address_type: 'token', type: '1H', time_from: lastSell, time_to: to });
    const items = j?.data?.items || [];
    if (items.length < 2) { await sleep(1100); continue; }
    const atSell = items[0].value;
    const peak = Math.max(...items.map((i) => i.value));
    if (atSell > 0) out[mint] = { ratio: peak / atSell };
    await sleep(1100);
  }
  return out;
}

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const wallet = (url.searchParams.get('wallet') || '').trim();
  const debug = url.searchParams.get('debug') === '1';
  const tz = Math.max(-840, Math.min(840, Number(url.searchParams.get('tz')) || 0));

  if (!B58.test(wallet)) return res.status(400).json({ error: 'bad_wallet', message: 'That doesn’t look like a Solana address.' });
  if (!HELIUS) return res.status(500).json({ error: 'config', message: 'The server is missing its HELIUS_API_KEY setting.' });

  try {
    const { txs, truncated, end } = await fetchSwaps(wallet);
    const swaps = txs.map((t) => parseSwap(t, wallet)).filter(Boolean);
    if (!swaps.length) {
      return res.status(404).json({ error: 'no_swaps', message: `No memecoin swaps found for this wallet in ${YEAR}.` });
    }
    const [{ meta, solUsd }, paper] = await Promise.all([
      fetchMeta(interestingMints(swaps)).catch(() => ({ meta: {}, solUsd: null })),
      fetchPaper(paperCandidates(swaps, 5), end).catch(() => ({})),
    ]);
    const data = analyse(swaps, { wallet, tzOffsetMin: tz, meta, solUsd, paper, yearEnd: end, debug });
    if (!data) return res.status(404).json({ error: 'no_swaps', message: `No memecoin buys found for this wallet in ${YEAR}.` });
    data.year = YEAR;
    data.truncated = truncated;
    if (debug) data.parsedSwaps = swaps.length, data.rawTxs = txs.length;
    res.setHeader('Cache-Control', debug ? 'no-store' : 'public, s-maxage=1800, stale-while-revalidate=86400');
    return res.status(200).json(data);
  } catch (e) {
    const busy = e.status === 429;
    return res.status(busy ? 503 : 502).json({
      error: busy ? 'busy' : 'upstream',
      message: busy ? 'Too many people unwrapping right now. Try again in a minute.' : 'Couldn’t reach the blockchain data provider. Try again shortly.',
    });
  }
}
