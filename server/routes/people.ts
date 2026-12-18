import { z } from "zod";
import { route } from "../router.js";
import { q, one, tx, HttpError } from "../db.js";
import { body, json } from "../http.js";
import { require } from "../auth.js";
import { audit } from "../audit.js";
import { balanceKobo, userAcct } from "../ledger.js";
import { maybeScan } from "../sla.js";

/* ---------- customers ---------- */
route("GET", "/customers", async (ctx) => {
  require(ctx, "customers.read");
  const term = (ctx.url.searchParams.get("q") || "").trim(), st = ctx.url.searchParams.get("status");
  return q(`select c.id, c.at_id, c.legal_name, c.phone, c.email, c.kyc_tier, c.status, c.risk_score, c.created_at,
      (select count(*)::int from trades t where t.customer_id = c.id) trades,
      (select coalesce(sum(usd_value),0)::float from trades t where t.customer_id = c.id and t.stage in ('credited','paying','paid')) volume_usd
    from customers c
    where ($1 = '' or c.at_id ilike '%'||$1||'%' or c.legal_name ilike '%'||$1||'%' or c.phone ilike '%'||$1||'%' or c.email ilike '%'||$1||'%')
      and ($2::text is null or c.status = $2)
    order by c.created_at desc limit 200`, [term, st || null]);
});

async function customerFile(id: string) {
  const c = await one<any>("select * from customers where id::text = $1 or at_id = $1", [id]);
  if (!c) throw new HttpError(404, "not_found");
  const [trades, payouts, kyc, chats, referrals, ledger] = await Promise.all([
    q("select id, ref, asset, network, amount::float, usd_value::float, rate_ngn, ngn_amount::float, stage, tx_hash, created_at from trades where customer_id = $1 order by created_at desc", [c.id]),
    q("select id, amount_ngn::float, fee_ngn::float, status, reason, bank, created_at from payouts where customer_id = $1 order by created_at desc", [c.id]),
    q("select id, type, target_tier, status, match_score, reason, created_at, reviewed_at from kyc_cases where customer_id = $1 order by created_at desc", [c.id]),
    q("select id, status, created_at from chats where customer_id = $1 order by created_at desc", [c.id]),
    q("select r.status, r.volume_usd::float, c2.at_id from referrals r join customers c2 on c2.id = r.referee_id where r.referrer_id = $1", [c.id]),
    q("select txn_id, account, amount_kobo::text, memo, created_at from ledger_entries where account = $1 order by id desc limit 100", [userAcct(c.id)]),
  ]);
  const balance = Number(await balanceKobo(userAcct(c.id))) / 100;
  return { ...c, balance_ngn: balance, trades, payouts, kyc, chats, referrals, ledger };
}

route("GET", "/customers/:id", async (ctx) => { require(ctx, "customers.read"); return customerFile(ctx.params.id); });

route("POST", "/customers/:id/freeze", async (ctx) => {
  require(ctx, "customers.freeze");
  const b = await body(ctx, z.object({ reason: z.string().trim().min(5).max(500) }));
  await tx(async (tq) => {
    const [c] = await tq<any>("update customers set status = 'frozen', frozen_reason = $2 where id = $1 and status = 'active' returning at_id", [ctx.params.id, b.reason]);
    if (!c) throw new HttpError(409, "not_active");
    await audit(tq, ctx, "customer.freeze", "customer", c.at_id, { status: "active" }, { status: "frozen", reason: b.reason });
  });
  return { ok: true };
});

route("POST", "/customers/:id/unfreeze", async (ctx) => {
  require(ctx, "customers.freeze");
  const b = await body(ctx, z.object({ reason: z.string().trim().min(5).max(500) }));
  await tx(async (tq) => {
    const [c] = await tq<any>("update customers set status = 'active', frozen_reason = null where id = $1 and status = 'frozen' returning at_id", [ctx.params.id]);
    if (!c) throw new HttpError(409, "not_frozen");
    await audit(tq, ctx, "customer.unfreeze", "customer", c.at_id, { status: "frozen" }, { status: "active", reason: b.reason });
  });
  return { ok: true };
});

/** Full customer file for law-enforcement / regulator requests. The export itself is audited. */
route("GET", "/customers/:id/export", async (ctx) => {
  require(ctx, "customers.export");
  const file = await customerFile(ctx.params.id);
  await tx((tq) => audit(tq, ctx, "customer.export", "customer", file.at_id, null, { reason: ctx.url.searchParams.get("reason") || null }));
  return json({ exportedAt: new Date().toISOString(), exportedBy: ctx.admin!.email, customer: file }, 200, {
    "content-disposition": `attachment; filename="ixchange-${file.at_id}-${new Date().toISOString().slice(0, 10)}.json"`,
  });
});

/* ---------- KYC ---------- */
route("GET", "/kyc", async (ctx) => {
  require(ctx, "kyc.read");
  const st = ctx.url.searchParams.get("status") || "pending";
  return q(`select k.*, c.at_id, c.legal_name, c.kyc_tier, c.phone from kyc_cases k join customers c on c.id = k.customer_id
    where k.status = $1 order by k.created_at ${st === "pending" ? "asc" : "desc"} limit 200`, [st]);
});

route("POST", "/kyc/:id/:decision", async (ctx) => {
  require(ctx, "kyc.review");
  const decision = ctx.params.decision;
  if (decision !== "approve" && decision !== "reject") throw new HttpError(404, "not_found");
  const b = await body(ctx, z.object({ reason: z.string().trim().max(500).optional() }));
  if (decision === "reject" && (!b.reason || b.reason.length < 3)) throw new HttpError(422, "reason_required", "Give the customer a reason.");
  await tx(async (tq) => {
    const [k] = await tq<any>("update kyc_cases set status = $2, reason = $3, reviewed_by = $4, reviewed_at = now() where id = $1 and status = 'pending' returning *",
      [ctx.params.id, decision === "approve" ? "approved" : "rejected", b.reason || null, ctx.admin!.id]);
    if (!k) throw new HttpError(409, "not_pending");
    if (decision === "approve") await tq("update customers set kyc_tier = greatest(kyc_tier, $2) where id = $1", [k.customer_id, k.target_tier]);
    await audit(tq, ctx, `kyc.${decision}`, "kyc_case", k.id, { status: "pending" }, { status: k.status, tier: k.target_tier, reason: b.reason });
  });
  return { ok: true };
});

/* ---------- chats ---------- */
route("GET", "/chats", async (ctx) => {
  require(ctx, "chats.read");
  await maybeScan();
  const st = ctx.url.searchParams.get("status");
  return q(`select ch.id, ch.status, ch.created_at, ch.last_customer_at, ch.last_admin_at, c.at_id, c.legal_name, a.name assignee, t.ref trade_ref,
      (select body from chat_messages m where m.chat_id = ch.id order by id desc limit 1) last_body,
      (ch.last_customer_at is not null and (ch.last_admin_at is null or ch.last_admin_at < ch.last_customer_at)) waiting
    from chats ch join customers c on c.id = ch.customer_id left join admins a on a.id = ch.assignee_id left join trades t on t.id = ch.trade_id
    where ($1::text is null and ch.status <> 'resolved' or ch.status = $1)
    order by waiting desc, greatest(ch.last_customer_at, ch.last_admin_at, ch.created_at) desc limit 100`, [st || null]);
});

route("GET", "/chats/:id", async (ctx) => {
  require(ctx, "chats.read");
  const ch = await one<any>(`select ch.*, c.at_id, c.legal_name, c.kyc_tier, a.name assignee, t.ref trade_ref, t.stage trade_stage, t.amount::float trade_amount, t.asset trade_asset
    from chats ch join customers c on c.id = ch.customer_id left join admins a on a.id = ch.assignee_id left join trades t on t.id = ch.trade_id where ch.id = $1`, [ctx.params.id]);
  if (!ch) throw new HttpError(404, "not_found");
  ch.messages = await q("select m.id, m.sender, m.body, m.created_at, a.name admin_name from chat_messages m left join admins a on a.id = m.admin_id where chat_id = $1 order by id", [ch.id]);
  return ch;
});

route("POST", "/chats/:id/messages", async (ctx) => {
  require(ctx, "chats.write");
  const b = await body(ctx, z.object({ body: z.string().trim().min(1).max(2000), internal: z.boolean().optional() }));
  // staff must never ask for secrets: block the obvious phrasing before it reaches a customer
  if (!b.internal && /\b(send|share|tell|give)\b[^.]{0,30}\b(pin|otp|password|seed|private key|recovery phrase)\b/i.test(b.body))
    throw new HttpError(422, "secret_request", "Staff never ask customers for a PIN, OTP, password or seed phrase.");
  await tx(async (tq) => {
    const [ch] = await tq<any>("select id from chats where id = $1", [ctx.params.id]);
    if (!ch) throw new HttpError(404, "not_found");
    await tq("insert into chat_messages(chat_id, sender, admin_id, body) values ($1,$2,$3,$4)", [ch.id, b.internal ? "note" : "admin", ctx.admin!.id, b.body]);
    if (!b.internal) await tq("update chats set last_admin_at = now(), sla_alerted = false, assignee_id = coalesce(assignee_id, $2), status = case when status = 'resolved' then 'open' else status end where id = $1", [ch.id, ctx.admin!.id]);
  });
  return { ok: true };
});

route("POST", "/chats/:id/assign", async (ctx) => {
  require(ctx, "chats.write");
  const b = await body(ctx, z.object({ adminId: z.string().uuid().nullable() }));
  await q("update chats set assignee_id = $2 where id = $1", [ctx.params.id, b.adminId]);
  return { ok: true };
});

route("POST", "/chats/:id/status", async (ctx) => {
  require(ctx, "chats.write");
  const b = await body(ctx, z.object({ status: z.enum(["open", "waiting", "resolved"]) }));
  await q("update chats set status = $2 where id = $1", [ctx.params.id, b.status]);
  return { ok: true };
});
