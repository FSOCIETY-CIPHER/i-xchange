import { q, one } from "./db.js";

export type Market = Record<string, { usd: number; ngnPerUsd: number }>;
export type MarketResult = { source: string; at: string; data: Market; stale: boolean };

const FALLBACK: Market = {
  USDT: { usd: 1, ngnPerUsd: 1377 }, USDC: { usd: 1, ngnPerUsd: 1376 }, BTC: { usd: 96000, ngnPerUsd: 1378 },
  ETH: { usd: 3400, ngnPerUsd: 1378 }, SOL: { usd: 185, ngnPerUsd: 1378 }, BNB: { usd: 700, ngnPerUsd: 1378 }, TRX: { usd: 0.25, ngnPerUsd: 1378 },
};

/** Latest market reference, cached 60 s in Postgres so every instance shares it. */
export async function getMarket(force = false): Promise<MarketResult> {
  const last = await one<any>("select source, data, at from market_snapshots order by id desc limit 1");
  if (last && !force && Date.now() - new Date(last.at).getTime() < 60_000)
    return { source: last.source, at: new Date(last.at).toISOString(), data: last.data, stale: false };
  try {
    const assets = await q<{ code: string; coingecko_id: string }>("select code, coingecko_id from assets where enabled");
    const ids = assets.map((a) => a.coingecko_id).join(",");
    const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd,ngn`, {
      headers: process.env.COINGECKO_API_KEY ? { "x-cg-demo-api-key": process.env.COINGECKO_API_KEY } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error("coingecko " + res.status);
    const j: any = await res.json();
    const data: Market = {};
    for (const a of assets) {
      const d = j[a.coingecko_id];
      if (d?.usd && d?.ngn) data[a.code] = { usd: d.usd, ngnPerUsd: Math.round(d.ngn / d.usd) };
    }
    if (!Object.keys(data).length) throw new Error("empty market");
    await q("insert into market_snapshots(source, data) values ('coingecko', $1)", [JSON.stringify(data)]);
    await q("delete from market_snapshots where at < now() - interval '7 days'");
    return { source: "coingecko", at: new Date().toISOString(), data, stale: false };
  } catch {
    if (last) return { source: last.source, at: new Date(last.at).toISOString(), data: last.data, stale: true };
    return { source: "fallback", at: new Date().toISOString(), data: FALLBACK, stale: true };
  }
}
