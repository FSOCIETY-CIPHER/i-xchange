import { z } from "zod";
import { route } from "../router.js";
import { q, one, tx, getSettings, HttpError } from "../db.js";
import { body } from "../http.js";
import { require } from "../auth.js";
import { audit } from "../audit.js";
import { getMarket } from "../market.js";
import { getTiers, currentTable, tableFor, suggest, maxChangePct, belowFloor, spread, RateTable } from "../rates.js";
import { raiseAlert } from "../telegram.js";
import { maybeScan } from "../sla.js";

/* ---------- dashboard ---------- */
route("GET", "/dashboard", async (ctx) => {
  require(ctx, "dashboard.read");
  await maybeScan();
  const s = await getSettings();
  const [speed] = await q<any>(`
    with t as (
      select extract(epoch from (stage_times->>'credited')::timestamptz - (stage_times->>'confirming')::timestamptz) credit,
             extract(epoch from (stage_times->>'paid')::timestamptz - (stage_times->>'credited')::timestamptz) payout
      from trades where created_at > now() - interval '7 days')
    select percentile_cont(.5) within group (order by credit) c50, percentile_cont(.95) within group (order by credit) c95,
           percentile_cont(.5) within group (order by payout) p50, percentile_cont(.95) within group (order by payout) p95 from t`);
  const [today] = await q<any>(`select count(*)::int n, coalesce(sum(usd_value),0)::float usd, coalesce(sum(ngn_amount),0)::float ngn
    from trades where created_at > date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos' and stage not in ('awaiting_deposit','failed')`);
  const [counts] = await q<any>(`select
    (select count(*)::int from trades where stage in ('awaiting_deposit','confirming','screening','paying','held')) live,
    (select count(*)::int from kyc_cases where status = 'pending') kyc,
    (select count(*)::int from payouts where status = 'pending_approval') approvals,
    (select count(*)::int from chats where status <> 'resolved' and last_customer_at is not null and (last_admin_at is null or last_admin_at < last_customer_at)) chats,
    (select count(*)::int from alerts where acked_at is null) alerts`);
  const live = await q<any>(`select t.id, t.ref, t.asset, t.amount::float, t.network, t.stage, t.stage_times, t.ngn_amount::float, t.created_at, c.at_id
    from trades t join customers c on c.id = t.customer_id
    where t.stage in ('awaiting_deposit','confirming','screening','credited','paying','held') order by t.created_at desc limit 12`);
  const alerts = await q<any>("select * from alerts order by created_at desc limit 12");
  return {
    speed: { credit50: speed.c50, credit95: speed.c95, payout50: speed.p50, payout95: speed.p95 },
    sla: { credit: s.sla_credit_sec, payout: s.sla_payout_sec },
    today, counts, float: { ngn: s.float_ngn, alertBelow: s.float_alert_ngn }, live, alerts,
  };
});

/* ---------- market ---------- */
route("GET", "/market", async (ctx) => {
  require(ctx, "market.read");
  return getMarket(ctx.url.searchParams.get("refresh") === "1");
});

/* ---------- rates ---------- */
route("GET", "/rates", async (ctx) => {
  require(ctx, "rates.read");
  const [tiers, market, cur, s] = await Promise.all([getTiers(), getMarket(), currentTable(), getSettings()]);
  const assets = await q<any>("select code, name, networks, min_usd::float, enabled, paused, paused_reason from assets order by sort");
  const pending = await q<any>(`select v.*, a.name created_by_name from rate_versions v left join admins a on a.id = v.created_by where v.status = 'pending' order by v.id desc`);
  for (const p of pending) p.table = await tableFor(p.id);
  return { tiers, assets, market, published: { version: cur.version, table: cur.table }, pending,
    guard: { floor: s.spread_floor, ceiling: s.spread_ceiling, approvalChangePct: s.approval_change_pct, targetSpread: s.target_spread } };
});

route("POST", "/rates/suggest", async (ctx) => {
  require(ctx, "rates.write");
  const [tiers, market, s] = await Promise.all([getTiers(), getMarket(), getSettings()]);
  const assets = (await q<any>("select code from assets where enabled order by sort")).map((a) => a.code);
  return { table: suggest(market.data, tiers, s.target_spread, assets), market };
});

const tableSchema = z.record(z.string(), z.record(z.string(), z.number().int().positive().max(100_000)));

route("POST", "/rates", async (ctx) => {
  const admin = require(ctx, "rates.write");
  const b = await body(ctx, z.object({ table: tableSchema, note: z.string().max(300).optional(), confirmBelowFloor: z.boolean().optional() }));
  const [tiers, market, s, cur] = await Promise.all([getTiers(), getMarket(), getSettings(), currentTable()]);
  const assets = new Set((await q<any>("select code from assets")).map((a) => a.code));
  const tierIds = new Set(tiers.map((t) => t.id));
  // full table required: every asset × tier present in the current table
  const table: RateTable = {};
  for (const a of Object.keys(cur.table)) for (const t of tierIds) {
    const v = b.table[a]?.[t] ?? cur.table[a]?.[t];
    if (!v) throw new HttpError(422, "incomplete", `Missing rate for ${a} ${t}`);
    (table[a] ||= {})[t] = v;
  }
  for (const a of Object.keys(b.table)) if (!assets.has(a)) throw new HttpError(422, "unknown_asset", a);
  const low = belowFloor(table, market.data, s.spread_floor);
  if (low.length && !b.confirmBelowFloor) throw new HttpError(422, "below_floor", `Spread below ${(s.spread_floor * 100).toFixed(1)}% for ${low.join(", ")}`, { cells: low });
  const change = maxChangePct(table, cur.table);
  if (change === 0) throw new HttpError(422, "no_change", "Nothing changed.");
  const needsApproval = change > Number(s.approval_change_pct);
  const result = await tx(async (tq) => {
    const [v] = await tq<any>(
      "insert into rate_versions(status, note, created_by, max_change_pct, market_ref, decided_at) values ($1,$2,$3,$4,$5,$6) returning id, status",
      [needsApproval ? "pending" : "published", b.note || null, admin.id, change, JSON.stringify(market.data), needsApproval ? null : new Date()]);
    for (const a of Object.keys(table)) for (const t of Object.keys(table[a]))
      await tq("insert into rates(version_id, asset, tier, rate_ngn) values ($1,$2,$3,$4)", [v.id, a, t, table[a][t]]);
    if (!needsApproval) {
      await tq("update rate_versions set status = 'superseded' where status = 'published' and id <> $1", [v.id]);
      await tq("update assets set paused = false, paused_reason = null where paused_reason like 'Market moved%'");
    }
    await audit(tq, ctx, needsApproval ? "rates.proposed" : "rates.published", "rate_version", String(v.id), cur.table, { table, maxChangePct: change, belowFloor: low });
    return v;
  });
  await raiseAlert(needsApproval ? "rates_pending" : "rates_published", needsApproval ? "warn" : "info",
    needsApproval ? `Rates waiting for approval (v${result.id})` : `Rates published (v${result.id})`,
    `${admin.name} · largest change ${change}%${needsApproval ? ` · needs a second approver (over ±${s.approval_change_pct}%)` : ""}${low.length ? ` · below floor: ${low.join(", ")}` : ""}`);
  return { id: result.id, status: result.status, maxChangePct: change, needsApproval };
});

route("POST", "/rates/:id/approve", async (ctx) => {
  const admin = require(ctx, "rates.approve");
  const id = Number(ctx.params.id);
  const v = await tx(async (tq) => {
    const [v] = await tq<any>("select * from rate_versions where id = $1 for update", [id]);
    if (!v || v.status !== "pending") throw new HttpError(409, "not_pending", "This version isn't waiting for approval.");
    let solo = false;
    if (v.created_by === admin.id) {
      // maker-checker: a different approver is required, unless no other admin could approve
      const others = await tq("select 1 from admins where id <> $1 and not disabled and (roles && '{super_admin,rates}') limit 1", [admin.id]);
      if (others.length) throw new HttpError(403, "same_person", "A different admin must approve your own change.");
      solo = true;
    }
    await tq("update rate_versions set status = 'superseded' where status = 'published'");
    await tq("update rate_versions set status = 'published', approved_by = $2, decided_at = now() where id = $1", [id, admin.id]);
    await tq("update assets set paused = false, paused_reason = null where paused_reason like 'Market moved%'");
    await audit(tq, ctx, solo ? "rates.approved_single_admin" : "rates.approved", "rate_version", String(id), { status: "pending" }, { status: "published", singleAdminOverride: solo });
    return v;
  });
  await raiseAlert("rates_published", "info", `Rates published (v${v.id})`, `Approved by ${admin.name}`);
  return { ok: true };
});

route("POST", "/rates/:id/reject", async (ctx) => {
  require(ctx, "rates.approve");
  const b = await body(ctx, z.object({ reason: z.string().trim().min(3).max(300) }));
  await tx(async (tq) => {
    const r = await tq("update rate_versions set status = 'rejected', decided_at = now(), note = coalesce(note,'') || ' · rejected: ' || $2 where id = $1 and status = 'pending' returning id", [Number(ctx.params.id), b.reason]);
    if (!r.length) throw new HttpError(409, "not_pending");
    await audit(tq, ctx, "rates.rejected", "rate_version", ctx.params.id, null, { reason: b.reason });
  });
  return { ok: true };
});

route("GET", "/rates/history", async (ctx) => {
  require(ctx, "rates.read");
  return q(`select v.id, v.status, v.note, v.max_change_pct::float, v.created_at, v.decided_at, c.name created_by, a.name approved_by
    from rate_versions v left join admins c on c.id = v.created_by left join admins a on a.id = v.approved_by order by v.id desc limit 50`);
});

route("POST", "/assets/:code/:action", async (ctx) => {
  require(ctx, "assets.pause");
  const { code, action } = ctx.params;
  if (action !== "pause" && action !== "unpause") throw new HttpError(404, "not_found");
  const reason = action === "pause" ? (await body(ctx, z.object({ reason: z.string().trim().min(3).max(200) }))).reason : null;
  await tx(async (tq) => {
    const r = await tq("update assets set paused = $2, paused_reason = $3 where code = $1 returning code", [code, action === "pause", reason]);
    if (!r.length) throw new HttpError(404, "not_found");
    await audit(tq, ctx, `asset.${action}`, "asset", code, null, { reason });
  });
  return { ok: true };
});

export { spread };
