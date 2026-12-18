import { Q, q, one } from "./db.js";
import { Market } from "./market.js";

export type RateTable = Record<string, Record<string, number>>; // asset → tier → ₦ per $1
export type Tier = { id: string; label: string; min_usd: number; max_usd: number | null };

export async function getTiers(qq: Q = q): Promise<Tier[]> {
  const rows = await qq<any>("select id, label, min_usd::float, max_usd::float from tiers order by sort");
  return rows;
}

export function tierFor(usd: number, tiers: Tier[]) {
  return tiers.find((t) => t.max_usd == null || usd <= t.max_usd) || tiers[tiers.length - 1];
}

export async function publishedVersion(qq: Q = q) {
  return (await qq<any>("select * from rate_versions where status = 'published' order by id desc limit 1"))[0] || null;
}

export async function tableFor(versionId: number, qq: Q = q): Promise<RateTable> {
  const rows = await qq<any>("select asset, tier, rate_ngn from rates where version_id = $1", [versionId]);
  const t: RateTable = {};
  for (const r of rows) (t[r.asset] ||= {})[r.tier] = r.rate_ngn;
  return t;
}

export async function currentTable(qq: Q = q) {
  const v = await publishedVersion(qq);
  return { version: v, table: v ? await tableFor(v.id, qq) : {} };
}

/** Spread of our buy rate below market: (market − ours) / market. */
export const spread = (market: number, ours: number) => (market - ours) / market;

/** Suggestion algorithm: market × (1 − target spread for the tier), rounded down. */
export function suggest(market: Market, tiers: Tier[], target: Record<string, number>, assets: string[]): RateTable {
  const out: RateTable = {};
  for (const a of assets) {
    const m = market[a]?.ngnPerUsd; if (!m) continue;
    out[a] = {};
    for (const t of tiers) out[a][t.id] = Math.floor(m * (1 - (target[t.id] ?? 0.015)));
  }
  return out;
}

/** Largest absolute % change of any cell vs the current table. */
export function maxChangePct(next: RateTable, prev: RateTable) {
  let max = 0;
  for (const a of Object.keys(next)) for (const t of Object.keys(next[a])) {
    const p = prev[a]?.[t];
    if (p) max = Math.max(max, Math.abs(next[a][t] - p) / p * 100);
    else max = Math.max(max, 100);
  }
  return Math.round(max * 100) / 100;
}

export function belowFloor(next: RateTable, market: Market, floor: number) {
  const cells: string[] = [];
  for (const a of Object.keys(next)) for (const t of Object.keys(next[a])) {
    const m = market[a]?.ngnPerUsd;
    if (m && spread(m, next[a][t]) < floor) cells.push(`${a} ${t}`);
  }
  return cells;
}

export async function quote(asset: string, usd: number) {
  const a = await one<any>("select code, paused, enabled, min_usd::float from assets where code = $1", [asset]);
  if (!a || !a.enabled) return { error: "unknown_asset" };
  if (a.paused) return { error: "paused" };
  if (usd < a.min_usd) return { error: "below_minimum", minUsd: a.min_usd };
  const tiers = await getTiers();
  const { version, table } = await currentTable();
  const tier = tierFor(usd, tiers);
  const rate = table[asset]?.[tier.id];
  if (!rate) return { error: "no_rate" };
  return { asset, usd, tier: tier.id, tierLabel: tier.label, rate, ngn: Math.floor(usd * rate), version: version.id, expiresAt: new Date(Date.now() + 60_000).toISOString() };
}
