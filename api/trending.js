// GET /api/trending -> live trending Solana tokens for the homepage ticker strip.
// Cached at the edge for 15 minutes, so it costs about 4 Birdeye calls an hour.
const BIRDEYE = process.env.BIRDEYE_API_KEY;

export default async function handler(req, res) {
  if (!BIRDEYE) return res.status(503).json({ error: 'config', tokens: [] });
  try {
    const u = 'https://public-api.birdeye.so/defi/token_trending?sort_by=rank&sort_type=asc&offset=0&limit=20';
    const r = await fetch(u, { headers: { 'X-API-KEY': BIRDEYE, 'x-chain': 'solana', accept: 'application/json' } });
    const j = await r.json().catch(() => null);
    const list = j?.data?.tokens || j?.data?.items || [];
    const tokens = list
      .map((t) => ({
        t: String(t.symbol || '').replace(/[^\p{L}\p{N}_.\-]/gu, '').slice(0, 14),
        ch: Number(t.price24hChangePercent ?? t.priceChange24hPercent ?? t.price24h_change_percent),
      }))
      .filter((t) => t.t && !/^(SOL|WSOL|USDC|USDT)$/i.test(t.t))
      .map((t) => ({ t: t.t, ch: Number.isFinite(t.ch) ? +t.ch.toFixed(1) : null }));
    if (!r.ok || !tokens.length) return res.status(502).json({ error: 'upstream', tokens: [] });
    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');
    return res.status(200).json({ tokens });
  } catch {
    return res.status(502).json({ error: 'upstream', tokens: [] });
  }
}
