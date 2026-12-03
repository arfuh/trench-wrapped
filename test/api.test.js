// Exercises the API handler end to end with a fake fetch (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.HELIUS_API_KEY = 'test';
process.env.WRAPPED_YEAR = '2026';
const W = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const MINT = 'MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const T = Date.UTC(2026, 5, 1) / 1000;
const swap = (ts, tokens, sol, sig) => ({
  signature: sig, timestamp: ts, fee: 5000, feePayer: W, type: 'SWAP',
  accountData: [{ account: W, nativeBalanceChange: Math.round(sol * 1e9) - 5000,
    tokenBalanceChanges: [{ userAccount: W, mint: MINT, rawTokenAmount: { tokenAmount: String(tokens * 1e6), decimals: 6 } }] }],
});

function mockRes() {
  const r = { code: 0, body: null, headers: {} };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}

test('handler returns stats for a wallet', async () => {
  const calls = [];
  globalThis.fetch = async (u, init) => {
    const s = String(u);
    calls.push(s);
    if (s.includes('/v0/addresses/')) {
      const page = new URL(s).searchParams.get('before')
        ? [swap(Date.UTC(2025, 11, 1) / 1000, 1, -1, 'old')]           // previous year -> stop
        : [swap(T + 100, -1000, 5, 'b'), swap(T, 1000, -1, 'a')];      // newest first
      return new Response(JSON.stringify(page), { status: 200 });
    }
    if (s.includes('helius-rpc.com/?api-key')) {
      return new Response(JSON.stringify({ result: [
        { id: MINT, token_info: { symbol: 'CHONK', supply: 1e15, decimals: 6 } },
        { id: 'So11111111111111111111111111111111111111112', token_info: { price_info: { price_per_token: 150 } } },
      ] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const { default: handler } = await import('../api/wrapped.js');
  const res = mockRes();
  await handler({ url: `/api/wrapped?wallet=${W}&tz=0` }, res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(res.body.win.t, 'CHONK');
  assert.equal(res.body.win.x, 5);
  assert.equal(res.body.trades, 1);
  assert.equal(res.body.year, 2026);
  assert.ok(res.body.win.inMc > 0);

  const bad = mockRes();
  await handler({ url: '/api/wrapped?wallet=nope' }, bad);
  assert.equal(bad.code, 400);
});
