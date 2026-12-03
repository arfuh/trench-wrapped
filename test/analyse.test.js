// Run with: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSwap, analyse, WSOL, paperCandidates } from '../lib/analyse.js';

const W = 'Wa11etAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MINT_A = 'MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MINT_B = 'MintBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

const raw = (n, d = 6) => ({ tokenAmount: String(Math.round(n * 10 ** d)), decimals: d });
// A swap tx shaped like Helius Enhanced Transactions output
function tx({ ts, mint, tokens, solDelta, viaWsol = false, fee = 5000 }) {
  const changes = [{ userAccount: W, tokenAccount: 'ata', mint, rawTokenAmount: raw(tokens) }];
  let native = Math.round(solDelta * 1e9) - fee;
  if (viaWsol) { changes.push({ userAccount: W, tokenAccount: 'wsol', mint: WSOL, rawTokenAmount: raw(solDelta, 9) }); native = -fee; }
  return { timestamp: ts, fee, feePayer: W, type: 'SWAP', accountData: [{ account: W, nativeBalanceChange: native, tokenBalanceChanges: changes }] };
}

test('parses a buy paid in native SOL, fee excluded', () => {
  const s = parseSwap(tx({ ts: 100, mint: MINT_A, tokens: 1000, solDelta: -1 }), W);
  assert.equal(s.side, 'buy');
  assert.equal(s.mint, MINT_A);
  assert.ok(Math.abs(s.sol - 1) < 1e-9);
  assert.equal(s.tokens, 1000);
});

test('parses a sell paid out in wSOL', () => {
  const s = parseSwap(tx({ ts: 100, mint: MINT_A, tokens: -1000, solDelta: 2.5, viaWsol: true }), W);
  assert.equal(s.side, 'sell');
  assert.ok(Math.abs(s.sol - 2.5) < 1e-9);
});

test('ignores failed and token-to-token swaps', () => {
  assert.equal(parseSwap({ ...tx({ ts: 1, mint: MINT_A, tokens: 5, solDelta: -1 }), transactionError: {} }, W), null);
  assert.equal(parseSwap(tx({ ts: 1, mint: MINT_A, tokens: 5, solDelta: 0.5 }), W), null);
});

test('aggregates a year into card stats', () => {
  const H = 3600;
  const swaps = [
    tx({ ts: 3 * H, mint: MINT_A, tokens: 1000, solDelta: -1 }),          // buy A 1 SOL at 3am
    tx({ ts: 3 * H + 600, mint: MINT_A, tokens: -1000, solDelta: 12 }),   // sell A for 12 SOL -> 12x
    tx({ ts: 86400 + 3 * H, mint: MINT_B, tokens: 500, solDelta: -4 }),   // buy B 4 SOL
    tx({ ts: 86400 + 3 * H + 30, mint: MINT_B, tokens: -500, solDelta: 0.5 }), // sell B, -3.5
  ].map((t) => parseSwap(t, W));
  const d = analyse(swaps, {
    wallet: W, tzOffsetMin: 0,
    meta: { [MINT_A]: { symbol: 'CHONK', supply: 1e9 }, [MINT_B]: { symbol: 'GLORP' } },
    solUsd: 200, paper: { [MINT_B]: { ratio: 10 } },
  });
  assert.equal(d.trades, 2);
  assert.equal(d.coins, 2);
  assert.equal(d.win.t, 'CHONK');
  assert.equal(d.win.x, 12);
  assert.equal(d.win.inMc, (1 / 1000) * 1e9 * 200);
  assert.equal(d.rug.t, 'GLORP');
  assert.equal(d.rug.sol, 3.5);
  assert.equal(d.pk, 3);
  assert.equal(d.flip.unit, 'seconds');
  assert.equal(d.flip.v, 30);
  assert.equal(d.ph.t, 'GLORP');
  assert.equal(d.winRate, 50);
  assert.ok(Math.abs(d.pnl - 7.5) < 1e-6);
  assert.deepEqual(paperCandidates(swaps).map((c) => c.mint), [MINT_A, MINT_B]);
});

test('symbols are sanitised', () => {
  const s = [parseSwap(tx({ ts: 1, mint: MINT_A, tokens: 10, solDelta: -1 }), W)];
  const d = analyse(s, { wallet: W, meta: { [MINT_A]: { symbol: '<img src=x>' } } });
  assert.equal(d.top[0].t, 'imgsrcx');
});

test('coins bought before the year (or airdropped) do not create fake wins', () => {
  // In 2026: buy 1,000 tokens for 1 SOL. Sell 100,000 tokens (99,000 bought in 2025) for 100 SOL.
  const s = [
    parseSwap(tx({ ts: 10, mint: MINT_A, tokens: 1000, solDelta: -1 }), W),
    parseSwap(tx({ ts: 20, mint: MINT_A, tokens: -100000, solDelta: 100 }), W),
    // rent-only "buy": 5M tokens for 0.002 SOL is a transfer in, not a buy
    parseSwap(tx({ ts: 30, mint: MINT_B, tokens: 5e6, solDelta: -0.002 }), W),
    parseSwap(tx({ ts: 40, mint: MINT_B, tokens: -5e6, solDelta: 3 }), W),
    parseSwap(tx({ ts: 50, mint: MINT_B, tokens: 10, solDelta: -1 }), W),
  ];
  assert.equal(s[2], null);
  const d = analyse(s.filter(Boolean), { wallet: W, paper: { [MINT_A]: { ratio: 4 }, [MINT_B]: { ratio: 4 } } });
  assert.equal(d.win, null);            // A matched proceeds = 1 SOL -> no profit; B incomplete
  assert.equal(d.ph, null);             // neither coin has complete history
  assert.ok(Math.abs(d.pnl - (3 * (10 / 5e6) - 1)) < 0.01);
});

test('"your one" is the biggest SOL profit, not the biggest multiple', () => {
  const s = [
    tx({ ts: 1, mint: MINT_A, tokens: 1000, solDelta: -0.4 }), tx({ ts: 2, mint: MINT_A, tokens: -1000, solDelta: 0.8 }),   // 2x, +0.4
    tx({ ts: 3, mint: MINT_B, tokens: 1000, solDelta: -20 }), tx({ ts: 4, mint: MINT_B, tokens: -1000, solDelta: 45 }),    // 2.25x, +25
  ].map((t) => parseSwap(t, W));
  const d = analyse(s, { wallet: W, meta: { [MINT_A]: { symbol: 'WRAPPED' }, [MINT_B]: { symbol: 'TROLL' } } });
  assert.equal(d.win.t, 'TROLL');
  assert.equal(d.win.sol, 25);
});
