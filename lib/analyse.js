// Turns a wallet's parsed swap transactions (Helius Enhanced Transactions format)
// into the numbers each Trenches Wrapped card needs. Pure functions, no network.

export const WSOL = 'So11111111111111111111111111111111111111112';
const STABLES = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

const amountOf = (raw) => {
  if (!raw) return 0;
  const n = Number(raw.tokenAmount);
  const d = Number(raw.decimals) || 0;
  return Number.isFinite(n) ? n / 10 ** d : 0;
};

/**
 * One swap tx -> { ts, mint, side: 'buy'|'sell', tokens, sol, fee } or null.
 * SOL side = the wallet's native balance change plus its net wSOL change,
 * with the network fee taken out (fees are counted separately).
 */
export function parseSwap(tx, wallet) {
  if (!tx || tx.transactionError) return null;
  let sol = 0;
  const tok = new Map();
  for (const a of tx.accountData || []) {
    if (a.account === wallet) sol += (a.nativeBalanceChange || 0) / 1e9;
    for (const c of a.tokenBalanceChanges || []) {
      if (c.userAccount !== wallet) continue;
      const amt = amountOf(c.rawTokenAmount);
      if (!amt) continue;
      if (c.mint === WSOL) sol += amt;
      else if (!STABLES.has(c.mint)) tok.set(c.mint, (tok.get(c.mint) || 0) + amt);
    }
  }
  const fee = tx.feePayer === wallet ? (tx.fee || 0) / 1e9 : 0;
  sol += fee; // remove the fee from the trade's SOL leg
  let mint = null, delta = 0;
  for (const [m, d] of tok) if (Math.abs(d) > Math.abs(delta)) { mint = m; delta = d; }
  if (!mint || !delta) return null;
  const side = delta > 0 ? 'buy' : 'sell';
  // Must be SOL for token or token for SOL; skip token-to-token and dust
  if (side === 'buy' && sol >= 0) return null;
  if (side === 'sell' && sol <= 0) return null;
  // A "buy" that only cost account rent (~0.002 SOL) is tokens arriving from
  // elsewhere (airdrop, transfer, bundle), not a real purchase.
  if (side === 'buy' && -sol < 0.003) return null;
  return { ts: tx.timestamp, mint, side, tokens: Math.abs(delta), sol: Math.abs(sol), fee };
}

export function fmtDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return null;
  if (sec < 120) return { v: Math.max(1, Math.round(sec)), unit: 'seconds' };
  if (sec < 7200) return { v: Math.round(sec / 60), unit: 'minutes' };
  if (sec < 172800) return { v: Math.round(sec / 3600), unit: 'hours' };
  return { v: Math.round(sec / 86400), unit: 'days' };
}

const TYPES = {
  exit: { n: 'The Exit Liquidity', d: 'You bought every top so someone else could sell it. A public service, honestly.' },
  sniper: { n: 'The Sniper', d: 'In before the chart even loaded. Out before the dev could blink. Terrifyingly efficient.' },
  bag: { n: 'The Bagholder', d: '“It’s a long-term play.” It was a three-hour coin. You still hold it.' },
  jeet: { n: 'The Jeet', d: 'Profit is profit, you said, selling at 1.4x. It went to 60x. You said it again.' },
  owl: { n: 'The 3am Prophet', d: 'Your best calls happen when sane people are asleep. Your worst ones too.' },
};

/**
 * Aggregate parsed swaps.
 * opts: { wallet, tzOffsetMin, now, meta: {mint:{symbol,supply}}, solUsd, paper: {mint:{ratio}} }
 * meta, solUsd and paper are optional extras fetched by the API layer.
 */
export function analyse(swaps, opts) {
  const { wallet, tzOffsetMin = 0, now = Date.now() / 1000, meta = {}, solUsd = null, paper = {} } = opts;
  const sym = (m) => {
    const s = meta[m]?.symbol;
    const clean = s ? String(s).replace(/[^\p{L}\p{N}_.\-]/gu, '').slice(0, 14) : '';
    return clean || m.slice(0, 4) + '…';
  };
  const coins = new Map();
  const hist = new Array(24).fill(0);
  const days = new Set();
  let fees = 0, volume = 0, buys = 0;

  for (const s of swaps.slice().sort((a, b) => a.ts - b.ts)) {
    let c = coins.get(s.mint);
    if (!c) coins.set(s.mint, (c = { mint: s.mint, n: 0, solIn: 0, solOut: 0, tIn: 0, tOut: 0, firstBuy: null, firstSell: null, lastSell: null }));
    c.n++;
    fees += s.fee;
    volume += s.sol;
    days.add(Math.floor(s.ts / 86400));
    if (s.side === 'buy') {
      buys++;
      c.solIn += s.sol; c.tIn += s.tokens;
      if (c.firstBuy == null) c.firstBuy = s.ts;
      const local = s.ts - tzOffsetMin * 60;
      hist[Math.floor((((local % 86400) + 86400) % 86400) / 3600)]++;
    } else {
      c.solOut += s.sol; c.tOut += s.tokens;
      if (c.firstSell == null) c.firstSell = s.ts;
      c.lastSell = s.ts;
    }
  }
  const list = [...coins.values()];
  const bought = list.filter((c) => c.solIn > 0);
  if (!bought.length) return null;
  // If a coin sold more tokens than this year's data shows it buying (bought
  // last year, airdropped, transferred in), only count the proceeds from the
  // tokens we saw bought. Otherwise those sells look like free money.
  for (const c of bought) {
    c.f = c.tOut > 0 ? Math.min(1, c.tIn / c.tOut) : 1;
    c.out = c.solOut * c.f;
    c.complete = c.tOut <= c.tIn * 1.02;
  }
  for (const c of list) if (c.out == null) { c.f = 0; c.out = 0; c.complete = false; }
  const pnlOf = (c) => c.out - c.solIn;
  const pnl = bought.reduce((a, c) => a + pnlOf(c), 0);

  // Your one: the coin that made you the most SOL. Also track the best
  // multiple on a meaningful position, shown as a side note if different.
  const minSize = Math.max(0.01, Math.min(0.1, (volume / Math.max(1, buys)) * 0.15));
  let win = null, bestX = null;
  for (const c of bought) {
    if (c.out <= c.solIn) continue;
    const profit = c.out - c.solIn, x = c.out / c.solIn;
    if (!win || profit > win.profit) win = { c, x, profit };
    if (c.solIn >= minSize && (!bestX || x > bestX.x)) bestX = { c, x };
  }
  const mcap = (c, side) => {
    const supply = meta[c.mint]?.supply;
    if (!supply || !solUsd) return null;
    const px = side === 'in' ? c.solIn / c.tIn : c.solOut / c.tOut;
    return Number.isFinite(px) ? px * supply * solUsd : null;
  };
  const winOut = win && {
    t: sym(win.c.mint),
    x: +win.x.toFixed(win.x < 10 ? 1 : 0),
    sol: +(win.c.out - win.c.solIn).toFixed(2),
    trades: win.c.n,
    bestX: bestX && bestX.c !== win.c && bestX.x >= win.x * 1.5 ? { t: sym(bestX.c.mint), x: +bestX.x.toFixed(bestX.x < 10 ? 1 : 0) } : null,
    inMc: mcap(win.c, 'in'),
    outMc: mcap(win.c, 'out'),
  };

  // Worst trade
  const worstC = bought.reduce((a, c) => (pnlOf(c) < pnlOf(a) ? c : a), bought[0]);
  const rug = pnlOf(worstC) < 0 ? {
    t: sym(worstC.mint),
    sol: +(-pnlOf(worstC)).toFixed(2),
    held: worstC.tOut < worstC.tIn * 0.05,
    mins: worstC.lastSell && worstC.firstBuy != null ? Math.max(1, Math.round((worstC.lastSell - worstC.firstBuy) / 60)) : null,
    pct: Math.round((1 - worstC.out / worstC.solIn) * 100),
  } : null;

  // Paper hands: biggest SOL left on the table, using post-sell price peaks
  let ph = null;
  for (const c of bought) {
    const p = paper[c.mint];
    if (!p || !(p.ratio >= 2) || !c.tOut || !c.complete || c.solIn < minSize) continue;
    const sellPx = c.solOut / c.tOut, buyPx = c.solIn / c.tIn;
    const soldX = sellPx / buyPx;
    if (!(soldX > 0) || soldX > 500 || p.ratio > 2000) continue; // implausible: bad price data
    const miss = c.out * (p.ratio - 1);
    if (!ph || miss > ph.miss) ph = { t: sym(c.mint), sold: +soldX.toFixed(1), peak: Math.round(soldX * p.ratio), miss: Math.round(miss) };
  }

  // Holds
  let longest = 0, fastest = null;
  for (const c of bought) {
    if (c.firstBuy == null) continue;
    const stillHeld = c.tOut < c.tIn * 0.95;
    const end = stillHeld ? Math.min(now, opts.yearEnd || now) : c.lastSell;
    if (end) longest = Math.max(longest, end - c.firstBuy);
    if (c.firstSell != null && c.firstSell >= c.firstBuy) {
      const f = c.firstSell - c.firstBuy;
      if (fastest == null || f < fastest) fastest = f;
    }
  }

  const pk = hist.indexOf(Math.max(...hist));
  const sold = bought.filter((c) => c.tOut > 0);
  const winRate = sold.length ? Math.round((sold.filter((c) => pnlOf(c) > 0).length / sold.length) * 100) : 0;
  const top = list.slice().sort((a, b) => b.n - a.n).slice(0, 5).map((c) => ({ t: sym(c.mint), n: c.n, p: +pnlOf(c).toFixed(2) }));

  // Trader type
  const holds = sold.filter((c) => c.firstBuy != null).map((c) => c.lastSell - c.firstBuy).sort((a, b) => a - b);
  const medHold = holds.length ? holds[Math.floor(holds.length / 2)] : Infinity;
  const nightShare = hist.slice(0, 5).reduce((a, b) => a + b, 0) / Math.max(1, buys);
  const bagShare = bought.filter((c) => c.tOut < c.tIn * 0.5 && pnlOf(c) < 0).length / bought.length;
  let type = TYPES.exit;
  if (medHold < 300 && winRate >= 40) type = TYPES.sniper;
  else if (nightShare >= 0.25 && pk < 5) type = TYPES.owl;
  else if (bagShare > 0.5) type = TYPES.bag;
  else if (ph && ph.sold < 2) type = TYPES.jeet;

  const tickers = list.slice().sort((a, b) => b.n - a.n).slice(0, 18).map((c) => sym(c.mint));

  const debug = opts.debug ? list.slice().sort((a, b) => (b.solIn + b.solOut) - (a.solIn + a.solOut)).slice(0, 30).map((c) => ({
    t: sym(c.mint), mint: c.mint, trades: c.n, solIn: +c.solIn.toFixed(3), solOut: +c.solOut.toFixed(3), matchedOut: +c.out.toFixed(3),
    tokensIn: Math.round(c.tIn), tokensOut: Math.round(c.tOut), complete: c.complete, paperRatio: paper[c.mint]?.ratio ?? null,
  })) : undefined;

  return {
    debug,
    addr: wallet,
    live: true,
    trades: buys,
    swaps: swaps.length,
    coins: bought.length,
    days: days.size,
    fees: +fees.toFixed(3),
    volume: +volume.toFixed(1),
    win: winOut,
    rug,
    ph,
    hold: fmtDuration(longest || null),
    flip: fmtDuration(fastest),
    pk,
    hist,
    winRate,
    pnl: +pnl.toFixed(2),
    top,
    type,
    tickers,
  };
}

// Mints worth looking up prices/metadata for (keeps API calls small)
export function interestingMints(swaps, limit = 20) {
  const byMint = new Map();
  for (const s of swaps) {
    const c = byMint.get(s.mint) || { n: 0, solIn: 0, solOut: 0 };
    c.n++;
    if (s.side === 'buy') c.solIn += s.sol; else c.solOut += s.sol;
    byMint.set(s.mint, c);
  }
  const arr = [...byMint.entries()];
  const pick = new Set();
  const add = (sorted, k) => sorted.slice(0, k).forEach(([m]) => pick.add(m));
  add(arr.slice().sort((a, b) => b[1].n - a[1].n), 18);
  add(arr.slice().sort((a, b) => (b[1].solOut / (b[1].solIn || Infinity)) - (a[1].solOut / (a[1].solIn || Infinity))), 4);
  add(arr.slice().sort((a, b) => (a[1].solOut - a[1].solIn) - (b[1].solOut - b[1].solIn)), 3);
  return [...pick].slice(0, limit + 10);
}

// Candidates for the paper-hands card: coins you sold the most SOL of
export function paperCandidates(swaps, k = 6) {
  const m = new Map();
  for (const s of swaps) {
    const c = m.get(s.mint) || { out: 0, lastSell: 0, inn: 0 };
    if (s.side === 'sell') { c.out += s.sol; c.lastSell = Math.max(c.lastSell, s.ts); } else c.inn += s.sol;
    m.set(s.mint, c);
  }
  return [...m.entries()].filter(([, c]) => c.out > 0 && c.inn > 0).sort((a, b) => b[1].out - a[1].out).slice(0, k).map(([mint, c]) => ({ mint, lastSell: c.lastSell }));
}
