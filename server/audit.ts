import { createHash } from "node:crypto";
import { Q, q } from "./db.js";
import { Ctx } from "./http.js";

/* Append-only, hash-chained audit log. Each row's hash covers the previous
   hash and its own content, so editing or deleting any row breaks the chain
   from that point on (detected by verifyChain). */
const GENESIS = "0".repeat(64);

/** Key-sorted JSON so the hash survives Postgres jsonb reordering keys. */
function canon(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  return "{" + Object.keys(v as object).sort().map((k) => JSON.stringify(k) + ":" + canon((v as any)[k])).join(",") + "}";
}
const plain = (v: unknown) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

function digest(prev: string, r: { actor_label: string; action: string; entity: string; entity_id: string | null; before: unknown; after: unknown; at: string }) {
  return createHash("sha256").update(prev + "|" + canon([r.actor_label, r.action, r.entity, r.entity_id, r.before ?? null, r.after ?? null, r.at])).digest("hex");
}

export async function audit(qq: Q, ctx: Ctx | null, action: string, entity: string, entityId: string | null, before?: unknown, after?: unknown, actorLabel?: string) {
  await qq("select pg_advisory_xact_lock(7310002)"); // serialise chain appends (inside the caller's transaction)
  const last = await qq<{ hash: string }>("select hash from audit_log order by id desc limit 1");
  const prev = last[0]?.hash || GENESIS;
  const at = new Date().toISOString();
  const label = actorLabel || (ctx?.admin ? `${ctx.admin.name} <${ctx.admin.email}>` : "system");
  const row = { actor_label: label, action, entity, entity_id: entityId, before: plain(before), after: plain(after), at };
  const hash = digest(prev, row);
  await qq(
    "insert into audit_log(actor_id, actor_label, action, entity, entity_id, before, after, ip, at, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
    [ctx?.admin?.id || null, label, action, entity, entityId, JSON.stringify(row.before), JSON.stringify(row.after), ctx?.ip || null, at, prev, hash]);
}

export async function verifyChain() {
  const rows = await q<any>("select id, actor_label, action, entity, entity_id, before, after, at, prev_hash, hash from audit_log order by id");
  let prev = GENESIS;
  for (const r of rows) {
    const at = new Date(r.at).toISOString();
    const want = digest(prev, { ...r, at });
    if (r.prev_hash !== prev || r.hash !== want) return { ok: false, rows: rows.length, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, rows: rows.length, head: prev };
}
