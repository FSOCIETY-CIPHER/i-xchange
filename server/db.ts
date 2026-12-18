import pg from "pg";
import { SCHEMA } from "./schema.js";

/* One small pool per serverless instance. On Vercel use Neon's *pooled*
   connection string (…-pooler…) so many instances share few DB connections. */
let pool: pg.Pool | null = null;

export function dbConfigured() {
  return !!process.env.DATABASE_URL;
}

function getPool() {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new HttpError(503, "database_not_configured", "DATABASE_URL is not set");
    const local = /localhost|127\.0\.0\.1|\/tmp/.test(url);
    pool = new pg.Pool({
      connectionString: url,
      max: Number(process.env.DB_POOL_MAX || 3),
      idleTimeoutMillis: 10_000,
      ssl: local ? undefined : { rejectUnauthorized: true },
    });
  }
  return pool;
}

export type Q = <T = any>(text: string, params?: unknown[]) => Promise<T[]>;

export const q: Q = async (text, params) => {
  await ensureSchema();
  const r = await getPool().query(text, params as any[]);
  return r.rows;
};

export async function one<T = any>(text: string, params?: unknown[]): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}

/** Run fn inside a transaction. Rolls back on any throw. */
export async function tx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const tq: Q = async (text, params) => (await client.query(text, params as any[])).rows;
    const out = await fn(tq);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/* ---------- schema + defaults, once per instance ---------- */
let schemaReady: Promise<void> | null = null;
export function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const c = await getPool().connect();
      try {
        await c.query("select pg_advisory_lock(7310001)"); // one migrator at a time
        await c.query(SCHEMA);
        await seedDefaults(c);
      } finally {
        await c.query("select pg_advisory_unlock(7310001)").catch(() => {});
        c.release();
      }
    })().catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  spread_floor: 0.005,
  spread_ceiling: 0.03,
  approval_change_pct: 1,
  market_pause_pct: 1,
  target_spread: { t1: 0.02, t2: 0.014, t3: 0.01, t4: 0.0075 },
  payout_approval_ngn: 5_000_000,
  payout_fee_ngn: 50,
  sla_credit_sec: 180,
  sla_payout_sec: 300,
  chat_reply_sec: 180,
  float_ngn: 48_200_000,
  float_alert_ngn: 10_000_000,
  large_trade_usd: 5000,
  referral_bonus_usd: 0.5,
  referral_threshold_usd: 100,
  demo_mode: false,
};

async function seedDefaults(c: pg.PoolClient) {
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await c.query("insert into settings(key, value) values ($1, $2) on conflict (key) do nothing", [k, JSON.stringify(v)]);
  }
  const tiers = [
    ["t1", "$1 – $100", 1, 100, 1],
    ["t2", "$101 – $1k", 100.01, 1000, 2],
    ["t3", "$1k – $10k", 1000.01, 10000, 3],
    ["t4", "$10k +", 10000.01, null, 4],
  ];
  for (const t of tiers) await c.query("insert into tiers(id,label,min_usd,max_usd,sort) values ($1,$2,$3,$4,$5) on conflict (id) do nothing", t);
  const assets = [
    ["USDT", "Tether", "tether", ["TRON (TRC-20)", "BSC (BEP-20)", "Ethereum", "Solana"], 1],
    ["USDC", "USD Coin", "usd-coin", ["Ethereum", "Solana", "BSC (BEP-20)", "Base"], 2],
    ["BTC", "Bitcoin", "bitcoin", ["Bitcoin"], 3],
    ["ETH", "Ethereum", "ethereum", ["Ethereum"], 4],
    ["SOL", "Solana", "solana", ["Solana"], 5],
    ["BNB", "BNB", "binancecoin", ["BSC (BEP-20)"], 6],
    ["TRX", "TRON", "tron", ["TRON"], 7],
  ];
  for (const a of assets) await c.query("insert into assets(code,name,coingecko_id,networks,sort) values ($1,$2,$3,$4,$5) on conflict (code) do nothing", a);
  // first published rate table, so the public endpoint always has something
  const has = await c.query("select 1 from rate_versions where status='published' limit 1");
  if (!has.rowCount) {
    const v = await c.query("insert into rate_versions(status, note, decided_at) values ('published','Initial default rates', now()) returning id");
    const base: Record<string, number[]> = {
      USDT: [1322, 1330, 1336, 1340], USDC: [1318, 1327, 1333, 1337], BTC: [1305, 1316, 1325, 1331],
      ETH: [1302, 1314, 1323, 1329], SOL: [1295, 1308, 1318, 1324], BNB: [1297, 1309, 1319, 1325], TRX: [1292, 1305, 1315, 1321],
    };
    for (const [a, rs] of Object.entries(base)) for (let i = 0; i < 4; i++)
      await c.query("insert into rates(version_id, asset, tier, rate_ngn) values ($1,$2,$3,$4)", [v.rows[0].id, a, "t" + (i + 1), rs[i]]);
  }
}

export async function getSettings(qq: Q = q): Promise<Record<string, any>> {
  const rows = await qq<{ key: string; value: any }>("select key, value from settings");
  const out: Record<string, any> = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string, public details?: unknown) {
    super(message || code);
  }
}

export async function closeDb() { if (pool) { await pool.end(); pool = null; schemaReady = null; } }
